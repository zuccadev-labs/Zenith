/** Whether the server is well, and what it has answered since it started. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback } from "react";
import { Alert, Badge, Button, DescriptionList, EmptyState, Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { useMoment } from "../books/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { type Figures, serverAtom, type ServerState, TRAFFIC_ORDERS, trafficAtom, trafficViewAtom } from "./data";
import { type OperateText, operateTexts } from "./texts";

const NAMES = { database: "c_database", cache: "c_cache" } as const;
const nameOf = (t: OperateText, name: string) => name in NAMES ? t(NAMES[name as keyof typeof NAMES]) : name;

function State({ state }: { state: ServerState }) {
  const t = operateTexts.useText();
  const moment = useMoment();
  const links = useLinks();
  const well = state.status === "ready";
  const { jobs, runsFailed } = state;
  return (
    <>
      <Alert tone={well ? "success" : "danger"} title={t(well ? "ready" : "unavailable")}>{t(well ? "readyHint" : "unavailableHint")}</Alert>
      <div className="record record--even">
        <div className="record__main">
          <section className="panel">
            <h2>{t("needs")}</h2>
            <DescriptionList
              divided
              items={[
                ...state.checks.map((c) => ({
                  term: nameOf(t, c.name),
                  description: c.ok
                    ? t("answersIn", { ms: c.latencyMs })
                    : <Badge tone="danger">{t(c.error === "timeout" ? "c_timeout" : "c_error")}</Badge>,
                })),
                { term: t("since"), description: moment(state.startedAt) },
                { term: t("version"), description: <span className="figure">{state.version}</span> },
              ]}
            />
          </section>
        </div>
        <div className="record__side">
          <section className="panel">
            <h2>{t("toLookAt")}</h2>
            <ul className="plain-list">
              {jobs?.failed ? <li><a className="z-link" {...links.to("background")}>{t("jobsFailed", { n: jobs.failed })}</a></li> : null}
              {runsFailed ? <li><a className="z-link" {...links.to("background")}>{t("runsFailed", { n: runsFailed })}</a></li> : null}
              {!jobs?.failed && !runsFailed ? <li>{t("nothingFailed")}</li> : null}
              {jobs?.waiting ? <li className="quiet">{t("jobsWaiting", { n: jobs.waiting })}</li> : null}
            </ul>
          </section>
        </div>
      </div>
    </>
  );
}

function Traffic() {
  const t = operateTexts.useText();
  const f = useFormat();
  const moment = useMoment();
  const [view, setView] = useAtom(trafficViewAtom);
  const list = useAtomValue(trafficAtom);
  const reload = useSetAtom(trafficAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const figures = (r: Figures) => ({
    requests: f.number(r.requests),
    refused: f.number(r.refused),
    failed: f.number(r.failed),
    average: r.averageMs === null ? "" : t("ms", { n: f.number(r.averageMs) }),
  });
  const total = list.data && figures(list.data.total);
  return (
    <section className="panel">
      <h2>{t("traffic")}</h2>
      {list.data ? <p className="quiet">{t("trafficHint", { date: moment(list.data.since) })}</p> : null}
      {total
        ? (
          <DescriptionList
            items={[
              { term: t("requests"), description: <span className="figure">{total.requests}</span> },
              { term: t("refusedOnes"), description: <span className="figure">{total.refused}</span> },
              { term: t("failedOnes"), description: <span className="figure">{total.failed}</span> },
              { term: t("average"), description: <span className="figure">{total.average}</span> },
            ]}
          />
        )
        : null}
      <div className="filters">
        <Field label={t("order")}>
          <NativeSelect
            name="order"
            value={view.order}
            onChange={(e) => setView({ order: e.target.value as typeof view.order })}
            options={TRAFFIC_ORDERS.map((o) => ({ value: o, label: t(`order_${o}`) }))}
          />
        </Field>
      </div>
      <ListTable
        list={list}
        reload={reload}
        page={view.page}
        onPage={goTo}
        caption={t("traffic")}
        rowKey={(r) => `${r.method} ${r.route}`}
        empty={<EmptyState icon="check-circle" headingLevel={3} title={t("noTraffic")} description={t("noTrafficHint")} />}
        columns={[
          {
            key: "route",
            header: t("route"),
            pinned: "start",
            render: (r) => r.route === "unmatched" ? <>{r.method} {t("noRoute")}</> : <code className="route" translate="no">{r.method} {r.route}</code>,
          },
          { key: "requests", header: t("requests"), align: "end", render: (r) => <span className="figure">{figures(r).requests}</span> },
          { key: "refused", header: t("refusedOnes"), align: "end", render: (r) => <span className="figure">{figures(r).refused}</span> },
          { key: "failed", header: t("failedOnes"), align: "end", render: (r) => r.failed ? <Badge tone="danger">{figures(r).failed}</Badge> : <span className="figure">0</span> },
          { key: "average", header: t("average"), align: "end", render: (r) => <span className="figure">{figures(r).average}</span> },
        ]}
      />
    </section>
  );
}

export default function ServerPage() {
  const t = operateTexts.useText();
  const c = texts.useText();
  const state = useAtomValue(serverAtom);
  const reload = useSetAtom(serverAtom);
  const reloadTraffic = useSetAtom(trafficAtom);
  const again = () => (reload(), reloadTraffic());
  return (
    <Screen wide title={c("server")} actions={<Button icon="arrow-path" loading={state.status === "loading"} onClick={again}>{t("refresh")}</Button>}>
      <div className="stack">
        <Loaded of={state} reload={reload} rows={4}>{(s) => <State state={s} />}</Loaded>
        <Traffic />
      </div>
    </Screen>
  );
}
