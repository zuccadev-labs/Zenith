/**
 * @module @zenith/traits/calendar/recurrence
 *
 * When a repeated event happens between two dates (RFC 5545 §3.3.10), with its time zone: a meeting at 10:00 in Madrid stays at
 * 10:00 when the clocks change. The rule may come from an invitation of anybody, so the work has a limit whatever it
 * says, for each event and for all the ones of a request ({@link Work}), and reaching it is told, never silent.
 *
 * Read: DAILY, WEEKLY, MONTHLY and YEARLY with INTERVAL, COUNT, UNTIL, WKST, BYMONTH, BYMONTHDAY, BYDAY and BYSETPOS. Any other rule
 * (hourly, by week number, by day of the year) counts only as its first date.
 */

/**
 * The work one request may spend on events that repeat. It counts steps, not time (one is some 50 ns): the same calendar
 * always gives the same answer, however busy the server is.
 */
export class Work {
  /** The last event was not looked at to the end: what it answered may lack occurrences. */
  short = false;
  /** Offsets already asked for, by zone and day. They last as long as the request. */
  readonly offsets = new Map<string, number>();
  constructor(public left = REQUEST_WORK) {}
}
/** Of one request: 2,000 daily events over a year fit. */
export const REQUEST_WORK = 20_000_000;
/** Of one conflict check, that needs only one time of each: 2,000 events take less than half. */
export const CONFLICT_WORK = 5_000_000;
/** Of one event: more than five hundred years of any rule. */
export const SERIES_WORK = 200_000;
/** What asking the platform for the hour of a zone costs, and what writing an occurrence does. */
const ZONE_COST = 150;
const WRITE_COST = 20;

/** Longest rule that is read. */
const MAX_RULE = 500;
const DAY_MS = 86_400_000;
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

const formats = new Map<string, Intl.DateTimeFormat | null>();
function formatOf(zone: string): Intl.DateTimeFormat | null {
  let f = formats.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    } catch {
      f = null;
    }
    // Names come from files of anybody: only real zones stay, and there are a few hundred.
    if (f || formats.size < 2000) formats.set(zone, f);
  }
  return f;
}

/** Whether the platform knows the zone (`Europe/Madrid`). */
export const knownZone = (zone: unknown): zone is string =>
  typeof zone === "string" && /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(zone) && !!formatOf(zone);

/** What a clock of `zone` shows at `utc`, as if it were UTC. */
export function toLocal(utc: number, zone: string): number {
  if (zone === "UTC") return utc;
  const f = formatOf(zone);
  if (!f) return utc;
  const p: Record<string, number> = {};
  for (const { type, value } of f.formatToParts(utc)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) +
    (((utc % 1000) + 1000) % 1000);
}

/** The moment at which a clock of `zone` shows `local`. An hour that the change skips is the one after it. */
export function fromLocal(local: number, zone: string): number {
  if (zone === "UTC") return local;
  const before = toLocal(local - DAY_MS, zone) - (local - DAY_MS);
  const after = toLocal(local + DAY_MS, zone) - (local + DAY_MS);
  const early = local - before, late = local - after;
  if (toLocal(early, zone) === local) return early;
  if (toLocal(late, zone) === local) return late;
  return early;
}

interface Rule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count?: number;
  /** As a clock of the event's zone shows it. */
  until?: number;
  weekStart: number;
  months?: Set<number>;
  monthDays?: Set<number>;
  /** Of {@link dayKey}: each day of the week once, however many times the rule says it. */
  days?: Set<number>;
  weekDays?: Set<number>;
  positions?: Set<number>;
}

const dayKey = (day: number, nth: number) => day * 1000 + nth;
/** Whether `BYDAY` names a day of the week that is the `nth` of its month (or year), and the `last` from the end. */
const named = (days: Set<number>, day: number, nth: number, last: number) =>
  days.has(dayKey(day, 0)) || days.has(dayKey(day, nth)) || days.has(dayKey(day, last));

/** `20270131`, `20270131T100000` or `20270131T100000Z`, as if it were UTC. */
export function parseIcsDate(v: string): { at: number; utc: boolean; allDay: boolean } | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(v.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map((x) => Number(x ?? 0));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
  const at = Date.UTC(y, mo - 1, d, h, mi, Math.min(s, 59));
  const back = new Date(at);
  if (y < 1000 || back.getUTCDate() !== d) return null;
  return { at, utc: m[7] === "Z", allDay: m[4] === undefined };
}

function parseRule(rule: string, zone: string): Rule | null {
  if (rule.length > MAX_RULE) return null;
  const parts = new Map<string, string>();
  for (const p of rule.toUpperCase().split(";")) {
    const i = p.indexOf("=");
    if (i > 0) parts.set(p.slice(0, i), p.slice(i + 1));
  }
  const freq = parts.get("FREQ");
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") return null;
  for (const unread of ["BYWEEKNO", "BYYEARDAY", "BYHOUR", "BYMINUTE", "BYSECOND"]) {
    if (parts.has(unread)) return null;
  }
  const numbers = (name: string, min: number, max: number): number[] | undefined | null => {
    const v = parts.get(name);
    if (v === undefined) return undefined;
    const list = v.split(",").map(Number);
    return list.every((n) => Number.isInteger(n) && n !== 0 && n >= min && n <= max) ? list : null;
  };
  const months = numbers("BYMONTH", 1, 12);
  const monthDays = numbers("BYMONTHDAY", -31, 31);
  const positions = numbers("BYSETPOS", -366, 366);
  const count = numbers("COUNT", 1, 1e9);
  const interval = numbers("INTERVAL", 1, 1e6);
  if ([months, monthDays, positions, count, interval].includes(null)) return null;
  let days: Rule["days"], weekDays: Rule["weekDays"];
  if (parts.has("BYDAY")) {
    days = new Set();
    weekDays = new Set();
    for (const d of parts.get("BYDAY")!.split(",")) {
      const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d);
      if (!m) return null;
      const day = DAYS.indexOf(m[2]);
      days.add(dayKey(day, Number(m[1] ?? 0)));
      weekDays.add(day);
    }
  }
  let until: number | undefined;
  if (parts.has("UNTIL")) {
    const u = parseIcsDate(parts.get("UNTIL")!);
    if (!u) return null;
    until = u.utc ? toLocal(u.at, zone) : u.allDay ? u.at + DAY_MS - 1 : u.at;
  }
  return {
    freq,
    interval: interval?.[0] ?? 1,
    count: count?.[0],
    until,
    weekStart: Math.max(0, DAYS.indexOf(parts.get("WKST") ?? "MO")),
    months: months ? new Set(months) : undefined,
    monthDays: monthDays ? new Set(monthDays) : undefined,
    days,
    weekDays,
    positions: positions ? new Set(positions) : undefined,
  };
}

const dayOf = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;
const monthLength = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** The days of the month `y`-`m` (0-11) that the rule names, or `fallback` when it names none. */
function daysOfMonth(rule: Rule, y: number, m: number, fallback: number): number[] {
  const length = monthLength(y, m);
  const dates = rule.monthDays;
  if (!dates && !rule.days) return fallback <= length ? [Date.UTC(y, m, fallback)] : [];
  const out: number[] = [];
  const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
  for (let d = 1; d <= length; d++) {
    if (dates && !dates.has(d) && !dates.has(d - length - 1)) continue;
    if (rule.days) {
      const day = (first + d - 1) % 7;
      const nth = Math.ceil(d / 7), last = -Math.ceil((length - d + 1) / 7);
      if (!named(rule.days, day, nth, last)) continue;
    }
    out.push(Date.UTC(y, m, d));
  }
  return out;
}

/** The days of the year that `BYDAY` names without `BYMONTH` (`20MO` is the twentieth Monday of the year). */
function daysOfYear(rule: Rule, y: number): number[] {
  const first = Date.UTC(y, 0, 1);
  const length = (Date.UTC(y + 1, 0, 1) - first) / DAY_MS;
  const start = new Date(first).getUTCDay();
  const out: number[] = [];
  for (let d = 0; d < length; d++) {
    const day = (start + d) % 7;
    const nth = Math.floor(d / 7) + 1, last = -(Math.floor((length - 1 - d) / 7) + 1);
    if (named(rule.days!, day, nth, last)) out.push(first + d * DAY_MS);
  }
  return out;
}

/** The days of the period number `k` (from the one of `start`), in order. */
function periodDays(rule: Rule, start: number, k: number): { from: number; days: number[] } {
  const s = new Date(start);
  const [y, m, d] = [s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()];
  const step = k * rule.interval;
  const inMonth = (at: number) => !rule.months || rule.months.has(new Date(at).getUTCMonth() + 1);
  if (rule.freq === "DAILY") {
    const at = start + step * DAY_MS;
    const day = new Date(at);
    const length = monthLength(day.getUTCFullYear(), day.getUTCMonth());
    const ok = inMonth(at) &&
      (!rule.weekDays || rule.weekDays.has(day.getUTCDay())) &&
      (!rule.monthDays || rule.monthDays.has(day.getUTCDate()) ||
        rule.monthDays.has(day.getUTCDate() - length - 1));
    return { from: at, days: ok ? [at] : [] };
  }
  if (rule.freq === "WEEKLY") {
    const from = start - ((s.getUTCDay() - rule.weekStart + 7) % 7) * DAY_MS + step * 7 * DAY_MS;
    const wanted = rule.weekDays ?? new Set([s.getUTCDay()]);
    const days: number[] = [];
    for (let i = 0; i < 7; i++) {
      const at = from + i * DAY_MS;
      if (wanted.has((rule.weekStart + i) % 7) && inMonth(at)) days.push(at);
    }
    return { from, days };
  }
  if (rule.freq === "MONTHLY") {
    const from = Date.UTC(y, m + step, 1);
    const at = new Date(from);
    return {
      from,
      days: inMonth(from) ? daysOfMonth(rule, at.getUTCFullYear(), at.getUTCMonth(), d) : [],
    };
  }
  const year = y + step;
  const from = Date.UTC(year, 0, 1);
  if (rule.days && !rule.months && !rule.monthDays) return { from, days: daysOfYear(rule, year) };
  const months = rule.months
    ? [...rule.months].sort((a, b) => a - b).map((x) => x - 1)
    : rule.monthDays
    ? Array.from({ length: 12 }, (_, i) => i)
    : [m];
  return { from, days: months.flatMap((x) => daysOfMonth(rule, year, x, d)) };
}

/** An event as `occurrences` reads it: the fields of `CalendarEvent`. */
export interface Repeated {
  startAt: string | Date;
  endAt: string | Date;
  recurrence?: string | null;
  isAllDay?: boolean;
  /** Its time zone; UTC without one. */
  timezone?: string | null;
  /** Starts that do not happen, or that are another event. */
  exdates?: string[] | null;
}

/** Steps of one period of `rule`, at most. */
function periodCost(rule: Rule): number {
  const own = {
    DAILY: 4,
    WEEKLY: 14,
    MONTHLY: 31,
    YEARLY: rule.days || rule.monthDays ? 366 : 31 * (rule.months?.size ?? 1),
  }[rule.freq];
  return 10 + own + (rule.positions?.size ?? 0);
}

/** `fromLocal`, asking the platform once for each day of a zone and only near a change of its clocks for the hour. */
function toUtc(local: number, zone: string, work: Work, spend: (n: number) => boolean): number {
  if (zone === "UTC") return local;
  const day = Math.floor(local / DAY_MS);
  const offsetOn = (d: number): number => {
    const key = `${zone} ${d}`;
    let offset = work.offsets.get(key);
    if (offset === undefined) {
      spend(ZONE_COST);
      offset = toLocal(d * DAY_MS, zone) - d * DAY_MS;
      work.offsets.set(key, offset);
    }
    return offset;
  };
  const offset = offsetOn(day - 1);
  if (offset === offsetOn(day) && offset === offsetOn(day + 1) && offset === offsetOn(day + 2)) {
    return local - offset;
  }
  spend(4 * ZONE_COST);
  return fromLocal(local, zone);
}

/**
 * The occurrences of `event` that overlap `[from, to)`, in order, `max` at most. Of an event that does not repeat (or whose
 * rule is not read), itself. When `work.short` is set after it, the limit of work came first and some may be missing.
 */
export function occurrences(
  event: Repeated,
  from: Date,
  to: Date,
  max = 366,
  work: Work = new Work(),
): Array<{ startAt: string; endAt: string }> {
  let own = Math.min(SERIES_WORK, work.left);
  /** Spends `n` steps. False when there are none left: whoever asked stops there. */
  const spend = (n: number): boolean => {
    own -= n;
    work.left -= n;
    if (own < 0) work.short = true;
    return own >= 0;
  };
  work.short = false;
  const out: Array<{ startAt: string; endAt: string }> = [];
  if (!spend(100)) return out;
  const first = new Date(event.startAt).getTime();
  const length = new Date(event.endAt).getTime() - first;
  const [lo, hi] = [from.getTime(), to.getTime()];
  if (![first, length, lo, hi].every(Number.isFinite) || length < 0) return out;
  const zone = !event.isAllDay && knownZone(event.timezone) ? event.timezone : "UTC";
  let skipped: Set<number> | undefined;
  /** False when there is no work left. */
  const add = (at: number): boolean => {
    if (at >= hi || at + length <= lo) return true;
    if (!skipped) {
      const dates = event.exdates ?? [];
      if (!spend(dates.length * 10)) return false;
      skipped = new Set(dates.map((d) => new Date(d).getTime()));
    }
    if (!spend(WRITE_COST)) return false;
    if (!skipped.has(at)) {
      out.push({
        startAt: new Date(at).toISOString(),
        endAt: new Date(at + length).toISOString(),
      });
    }
    return true;
  };
  const rule = event.recurrence ? parseRule(event.recurrence, zone) : null;
  if (!rule) {
    add(first);
    return out;
  }
  const local = toLocal(first, zone);
  const start = dayOf(local), time = local - start;
  // Nothing before `from` matters: straight to the periods around it.
  const span = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[rule.freq] * rule.interval;
  const near = Math.max(0, Math.floor((lo - length - first) / DAY_MS / span) - 2);
  let k = rule.count ? 0 : near;
  let seen = 0;
  // The first date always counts, also when the rule does not name it.
  if (k === 0) {
    if (!add(first)) return out;
    seen = 1;
  }
  // With COUNT, the ones before `from` count: by arithmetic where every period has as many.
  const plain = !rule.months && !rule.monthDays && !rule.positions;
  const each = !plain
    ? 0
    : rule.freq === "WEEKLY"
    ? rule.weekDays?.size ?? 1
    : rule.freq === "DAILY" && !rule.days
    ? 1
    : 0;
  const cost = periodCost(rule);
  while (out.length < max) {
    if (rule.count && each && k === 1 && near > 1) {
      seen += (near - 1) * each;
      k = near;
      if (seen >= rule.count) return out;
    }
    if (!spend(cost)) return out;
    const period = periodDays(rule, start, k++);
    // A day of margin for the difference of the zone.
    if (!Number.isFinite(period.from) || period.from - DAY_MS >= hi) break;
    let days = period.days;
    if (rule.positions) {
      const size = days.length;
      days = days.filter((_, i) => rule.positions!.has(i + 1) || rule.positions!.has(i - size));
    }
    for (const day of days) {
      const when = day + time;
      if (when <= local) continue;
      if (rule.until !== undefined && when > rule.until) return out;
      if (rule.count !== undefined && ++seen > rule.count) return out;
      // Far from the window the zone does not matter, and asking for it is what costs.
      if (when + length < lo - DAY_MS || when > hi + DAY_MS) continue;
      if (!add(toUtc(when, zone, work, spend)) || out.length >= max) return out;
    }
  }
  return out;
}

/** Steps after which the server attends to others before going on. */
const TURN = 200_000;

/**
 * The occurrences of each event of `events`, under one limit of work for all, and attending to other requests meanwhile.
 * `short` in the ones that were not looked at to the end.
 */
export async function occurrencesOf<T extends Repeated>(
  events: T[],
  from: Date,
  to: Date,
  max?: number,
  work: Work = new Work(),
): Promise<Array<{ event: T; times: Array<{ startAt: string; endAt: string }>; short: boolean }>> {
  const out = [];
  let turn = work.left;
  for (const event of events) {
    if (turn - work.left >= TURN) {
      await new Promise((r) => setTimeout(r, 0));
      turn = work.left;
    }
    const times = occurrences(event, from, to, max, work);
    out.push({ event, times, short: work.short });
  }
  return out;
}
