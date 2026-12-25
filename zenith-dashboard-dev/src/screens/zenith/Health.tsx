import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useMemo } from "react";
import { DataTable, EmptyState, LineChart, StatGroup } from "@zuccadev-labs/zuix/zui";
import { localeAtom } from "@core/state/preferences";
import { appAtom, healthAtom, points, quantile, readingsAtom, readMetricsAtom, total } from "../../state";
import { zen } from "../../i18n/zenith";
import { Loaded, Page, Refresh } from "../../ui/Page";

const EVERY = 5000;

export default function Health() {
  const z = zen.useText();
  const slug = useAtomValue(appAtom)?.slug;
  const [health, reload] = useAtom(healthAtom);
  const read = useSetAtom(readMetricsAtom);
  useEffect(() => {
    const stop = new AbortController();
    // A reading that fails leaves a gap; what is wrong shows in the state above.
    const tick = () => void (document.hidden ? undefined : read(stop.signal).catch(() => {}));
    tick();
    const timer = setInterval(tick, EVERY);
    return () => {
      stop.abort();
      clearInterval(timer);
    };
  }, [read, slug]);
  return (
    <Page title={z("section_health")} actions={<Refresh onClick={reload} />}>
      <div className="health">
        <Loaded of={health} reload={reload}>
          {(h) => h ? <Summary ready={h.ready} version={h.version} uptime={h.uptime} /> : null}
        </Loaded>
        <Traffic />
      </div>
    </Page>
  );
}

function Summary({ ready, version, uptime }: { ready: { status: string; checks?: Record<string, { status: string; latencyMs?: number; error?: string }> }; version: string; uptime: number }) {
  const z = zen.useText();
  const locale = useAtomValue(localeAtom);
  const last = useAtomValue(readingsAtom).at(-1);
  const all = useMemo(() => (last ? total(last.routes.values()) : undefined), [last]);
  const number = new Intl.NumberFormat(locale);
  const db = ready.checks?.database;
  return (
    <StatGroup
      align="start"
      items={[
        { label: z("state"), value: ready.status === "ready" ? z("state_ready") : z("state_other") },
        { label: z("database"), value: db?.latencyMs === undefined ? db?.error ?? db?.status ?? "–" : `${number.format(db.latencyMs)} ms` },
        { label: z("uptime"), value: duration(uptime, locale) },
        { label: z("requests"), value: all ? number.format(all.requests) : "–", hint: z("sinceStart") },
        { label: z("failures"), value: all ? number.format(all.failed) : "–", hint: z("sinceStart") },
        { label: z("version"), value: version },
      ]}
    />
  );
}

/** The two largest units, such as «3 h 12 min». */
export function duration(seconds: number, locale: string): string {
  const units = [["day", 86_400], ["hour", 3600], ["minute", 60], ["second", 1]] as const;
  const from = Math.max(0, units.findIndex(([, s]) => seconds >= s));
  let rest = Math.floor(seconds);
  return units.slice(from, from + 2).map(([unit, s]) => {
    const n = Math.floor(rest / s);
    rest -= n * s;
    return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(n);
  }).join(" ");
}

function Traffic() {
  const z = zen.useText();
  const locale = useAtomValue(localeAtom);
  const readings = useAtomValue(readingsAtom);
  const line = useMemo(() => points(readings) as unknown as Record<string, unknown>[], [readings]);
  const last = readings.at(-1);
  const routes = useMemo(
    () =>
      [...(last?.routes ?? [])]
        .map(([route, r]) => ({ route, requests: r.requests, failed: r.failed, mean: r.timed ? r.seconds / r.timed : 0, p95: quantile(0.95, r) }))
        .sort((a, b) => b.requests - a.requests),
    [last],
  );
  if (!last) return <EmptyState icon="signal" headingLevel={2} title={z("waiting")} description={z("waitingHint")} />;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const ms = (s: number | undefined) => (s === undefined ? "–" : `${number.format(s * 1000)} ms`);
  return (
    <>
      {line.length
        ? (
          <div className="charts">
            <LineChart
              data={line}
              xKey="at"
              xType="time"
              title={z("traffic")}
              description={z("trafficHint")}
              locale={locale}
              yMin={0}
              series={[{ key: "perSecond", label: z("requests") }, { key: "failed", label: z("failed"), color: 5 }]}
            />
            <LineChart
              data={line}
              xKey="at"
              xType="time"
              title={z("latency")}
              locale={locale}
              yMin={0}
              series={[{ key: "p50", label: "p50" }, { key: "p95", label: "p95" }]}
            />
          </div>
        )
        : <EmptyState icon="signal" headingLevel={2} title={z("waiting")} description={z("waitingHint")} />}
      <section>
        <h2 className="section__title">{z("byRoute")}</h2>
        <DataTable
          caption={z("byRoute")}
          captionHidden
          rows={routes}
          rowKey={(r) => r.route}
          columns={[
            { key: "route", header: z("route"), render: (r) => <code translate="no">{r.route}</code>, sortable: true, accessor: (r) => r.route },
            { key: "requests", header: z("requests"), align: "end", render: (r) => number.format(r.requests), sortable: true, accessor: (r) => r.requests },
            { key: "failed", header: z("failures"), align: "end", render: (r) => number.format(r.failed), sortable: true, accessor: (r) => r.failed },
            { key: "mean", header: z("mean"), align: "end", render: (r) => ms(r.mean), sortable: true, accessor: (r) => r.mean },
            { key: "p95", header: z("p95"), align: "end", render: (r) => ms(r.p95), sortable: true, accessor: (r) => r.p95 ?? 0 },
          ]}
        />
      </section>
      {last.gauges.size
        ? (
          <section>
            <h2 className="section__title">{z("counters")}</h2>
            <ul className="plain">
              {[...last.gauges].map(([name, value]) => (
                <li key={name}>
                  <code translate="no">{name}</code>
                  <span>{number.format(value)}</span>
                </li>
              ))}
            </ul>
          </section>
        )
        : null}
    </>
  );
}
