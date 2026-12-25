/** Prometheus text from `/metrics`, turned into what the charts draw. No DOM and no network here. */

export interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export function parseMetrics(text: string): Sample[] {
  const out: Sample[] = [];
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z_:][\w:]*)(?:\{(.*)\})?\s+(\S+)/.exec(line);
    if (!m || (m[3] !== "+Inf" && Number.isNaN(Number(m[3])))) continue;
    const labels: Record<string, string> = {};
    for (const [, k, v] of (m[2] ?? "").matchAll(/([A-Za-z_]\w*)="((?:[^"\\]|\\.)*)"/g)) {
      labels[k!] = v!.replace(/\\(.)/g, (_, c: string) => (c === "n" ? "\n" : c));
    }
    out.push({ name: m[1]!, labels, value: m[3] === "+Inf" ? Infinity : Number(m[3]) });
  }
  return out;
}

export interface RouteTotals {
  requests: number;
  /** Answers with a 5xx. */
  failed: number;
  seconds: number;
  timed: number;
  /** Cumulative counts by upper bound, as Prometheus gives them. */
  buckets: Map<number, number>;
}
export interface Snapshot {
  at: number;
  /** By `GET /classes/:className`. */
  routes: Map<string, RouteTotals>;
  gauges: Map<string, number>;
}

const empty = (): RouteTotals => ({ requests: 0, failed: 0, seconds: 0, timed: 0, buckets: new Map() });

export function snapshot(samples: Sample[], at: number): Snapshot {
  const routes = new Map<string, RouteTotals>();
  const gauges = new Map<string, number>();
  const of = (l: Record<string, string>) => {
    const key = `${l.method} ${l.route}`;
    let r = routes.get(key);
    if (!r) routes.set(key, r = empty());
    return r;
  };
  for (const { name, labels, value } of samples) {
    if (name === "http_requests_total") {
      const r = of(labels);
      r.requests += value;
      if (labels.code?.startsWith("5")) r.failed += value;
    } else if (name === "http_request_duration_seconds_sum") of(labels).seconds += value;
    else if (name === "http_request_duration_seconds_count") of(labels).timed += value;
    else if (name === "http_request_duration_seconds_bucket") {
      const { buckets } = of(labels);
      const le = labels.le === "+Inf" ? Infinity : Number(labels.le);
      buckets.set(le, (buckets.get(le) ?? 0) + value);
    } else if (name.startsWith("zenith_") && !name.includes("_bucket")) {
      gauges.set(labels.status ? `${name}:${labels.status}` : name, value);
    }
  }
  return { at, routes, gauges };
}

export function total(routes: Iterable<RouteTotals>): RouteTotals {
  const sum = empty();
  for (const r of routes) {
    sum.requests += r.requests;
    sum.failed += r.failed;
    sum.seconds += r.seconds;
    sum.timed += r.timed;
    for (const [le, n] of r.buckets) sum.buckets.set(le, (sum.buckets.get(le) ?? 0) + n);
  }
  return sum;
}

/** What happened between two readings. A counter that went down belongs to a server that restarted: it starts at 0. */
export function between(before: RouteTotals, now: RouteTotals): RouteTotals {
  if (now.requests < before.requests || now.timed < before.timed) return now;
  return {
    requests: now.requests - before.requests,
    failed: now.failed - before.failed,
    seconds: now.seconds - before.seconds,
    timed: now.timed - before.timed,
    buckets: new Map([...now.buckets].map(([le, n]) => [le, n - (before.buckets.get(le) ?? 0)])),
  };
}

/** The time, in seconds, under which `q` of the answers came: interpolated inside its bucket, as Prometheus does. */
export function quantile(q: number, { buckets }: RouteTotals): number | undefined {
  const sorted = [...buckets].sort((a, b) => a[0] - b[0]);
  const all = sorted.at(-1)?.[1] ?? 0;
  if (!all) return undefined;
  const rank = q * all;
  let low = 0, under = 0;
  for (const [le, n] of sorted) {
    if (n >= rank) return le === Infinity ? low : low + (le - low) * ((rank - under) / (n - under || 1));
    low = le;
    under = n;
  }
  return low;
}

export interface Point {
  at: string;
  perSecond: number;
  failed: number;
  p50?: number;
  p95?: number;
}
const ms = (s: number | undefined) => (s === undefined ? undefined : Math.round(s * 10_000) / 10);

/** One point per pair of readings. */
export function points(readings: readonly Snapshot[]): Point[] {
  return readings.slice(1).map((now, i) => {
    const d = between(total(readings[i]!.routes.values()), total(now.routes.values()));
    const seconds = (now.at - readings[i]!.at) / 1000 || 1;
    return {
      at: new Date(now.at).toISOString(),
      perSecond: Math.round((d.requests / seconds) * 100) / 100,
      failed: Math.round((d.failed / seconds) * 100) / 100,
      p50: ms(quantile(0.5, d)),
      p95: ms(quantile(0.95, d)),
    };
  });
}
