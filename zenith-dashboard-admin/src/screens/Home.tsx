import { useAtomValue, useSetAtom, type WritableAtom } from "jotai";
import type { ReactNode } from "react";
import { BarList, Button, EmptyState, ItemGroup, Item, Skeleton } from "@zuccadev-labs/zuix/zui";
import { coreTexts } from "@core/i18n/core";
import type { Resource } from "@core/state/resource";
import { dateOf, useFormat } from "../format";
import { known, texts, useDescribe } from "../i18n";
import { accessAtom, appAtom, permissionsAtom, unreadAtom } from "../state";
import { useMoney } from "../books/show";
import { useLinks } from "../ui/links";
import { Screen } from "../ui/Screen";
import { AboutLink } from "../books/show";
import { customersAtom, licencesAtom, peopleAtom, stagesAtom, tasksAtom, usageAtom } from "./home-data";
import { listAtom } from "./notifications-data";

type ResourceAtom<T> = WritableAtom<Resource<T>, [], void>;

/** What could not be read, in the place of the figure, with the way to ask again. */
function Unread({ error, retry }: { error?: Error; retry: () => void }) {
  const c = coreTexts.useText();
  const describe = useDescribe();
  return (
    <span className="failed" role="alert">
      {describe(error)}
      <Button size="sm" variant="ghost" icon="arrow-path" onClick={retry}>{c("retry")}</Button>
    </span>
  );
}

/** A line of the ledger: the figure in its column and, next to it, what it counts. */
function Line<T>({ of, figure, children }: {
  of: ResourceAtom<T | null>;
  figure: (data: T) => number;
  children: (data: T, n: number) => ReactNode;
}) {
  const f = useFormat();
  const state = useAtomValue(of);
  const reload = useSetAtom(of);
  if (state.status === "error") return <li className="ledger__line"><span /><Unread error={state.error} retry={reload} /></li>;
  if (state.data === null) return null;
  if (state.data === undefined) {
    return <li className="ledger__line" aria-hidden="true"><Skeleton width="100%" height={32} /><Skeleton width="60%" height={20} /></li>;
  }
  const n = figure(state.data);
  return (
    <li className="ledger__line">
      <span className="ledger__figure">{f.number(n)}</span>{" "}
      <span className="ledger__label">{children(state.data, n)}</span>
    </li>
  );
}

function Panel({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="panel">
      <h2>{title}</h2>
      {children}
      {action}
    </section>
  );
}

function Requests() {
  const t = texts.useText();
  const f = useFormat();
  const usage = useAtomValue(usageAtom).data;
  if (!usage) return null;
  return (
    <Panel title={t("requestsByCustomer", { month: f.month(usage.month) })}>
      {usage.byCustomer.length
        ? (
          <BarList
            label={t("requestsByCustomer", { month: f.month(usage.month) })}
            locale={f.locale}
            items={usage.byCustomer.slice(0, 8).map((r) => ({
              label: usage.names[r.id] ?? r.id,
              value: r.requests,
            }))}
          />
        )
        : <p className="quiet">{t("noRequests")}</p>}
    </Panel>
  );
}

function Opportunities() {
  const money = useMoney();
  const links = useLinks();
  const t = texts.useText();
  const f = useFormat();
  const state = useAtomValue(stagesAtom);
  const reload = useSetAtom(stagesAtom);
  if (state.status === "error") return <Panel title={t("opportunities")}><Unread error={state.error} retry={reload} /></Panel>;
  if (!state.data?.length) return null;
  return (
    <Panel title={t("opportunities")} action={<a className="z-link" {...links.to("deals")}>{t("seeDeals")}</a>}>
      <BarList
        label={t("opportunities")}
        locale={f.locale}
        items={state.data.map((s) => ({ label: [known(t, "stage", s.stage), ...s.totals.filter((x) => x.amount).map((x) => money(x.amount, x.currency))].join(", "),
          value: s.count, }))}
      />
    </Panel>
  );
}

const SHOWN = 5;

function Tasks() {
  const t = texts.useText();
  const f = useFormat();
  const state = useAtomValue(tasksAtom);
  const reload = useSetAtom(tasksAtom);
  if (state.status === "error") return <Panel title={t("tasks")}><Unread error={state.error} retry={reload} /></Panel>;
  if (!state.data?.length) return null;
  const rest = state.data.length - SHOWN;
  return (
    <Panel title={t("tasks")}>
      <ItemGroup divided aria-label={t("tasks")}>
        {state.data.slice(0, SHOWN).map((task) => (
          <Item
            key={task.objectId}
            size="sm"
            title={<AboutLink of={task}>{task.title}</AboutLink>}
            description={dateOf(task.dueAt) ? t("due", { date: f.day(task.dueAt) }) : undefined}
          />
        ))}
      </ItemGroup>
      {rest > 0 ? <p className="quiet">{t("moreTasks", { n: rest })}</p> : null}
    </Panel>
  );
}

function Latest() {
  const t = texts.useText();
  const links = useLinks();
  const unread = useAtomValue(unreadAtom).data;
  const list = useAtomValue(listAtom).data;
  if (!unread || !list) return null;
  const news = list.results.filter((n) => !n.isRead).slice(0, 3);
  if (!news.length) return null;
  return (
    <Panel
      title={t("latest")}
      action={<a className="z-link" {...links.to("notifications")}>{t("seeAll")}</a>}
    >
      <ItemGroup divided aria-label={t("latest")}>
        {news.map((n) => <Item key={n.objectId} size="sm" title={<AboutLink of={n}>{n.title || n.body}</AboutLink>} description={n.title ? n.body : undefined} />)}
      </ItemGroup>
    </Panel>
  );
}

export default function Home() {
  const t = texts.useText();
  const f = useFormat();
  const app = useAtomValue(appAtom)!;
  const access = useAtomValue(accessAtom).data!;
  const none = useAtomValue(permissionsAtom).length === 0;
  return (
    <Screen title={t("glance", { app: app.appName })}>
      {none
        ? (
          <EmptyState
            icon={access.kind === "off" ? "power" : "key"}
            headingLevel={2}
            title={t(access.kind === "off" ? "pieceOff" : "noRole")}
            description={t(access.kind === "off" ? "pieceOffHint" : "noRoleHint")}
          />
        )
        : (
          <ul className="ledger" role="list">
            <Line of={customersAtom} figure={(c) => c.total}>
              {(c, n) => c.suspended ? t("customersSuspended", { n, off: c.suspended }) : t("nCustomers", { n })}
            </Line>
            <Line of={licencesAtom} figure={(n) => n}>{(_l, n) => t("nLicences", { n })}</Line>
            <Line of={peopleAtom} figure={(n) => n}>{(_p, n) => t("people", { n })}</Line>
            <Line of={usageAtom} figure={(u) => u.byCustomer.reduce((sum, r) => sum + r.requests, 0)}>
              {(u, n) => t("requests", { n, month: f.month(u.month) })}
            </Line>
          </ul>
        )}
      <div className="panels">
        <Requests />
        <Opportunities />
        <Tasks />
        <Latest />
      </div>
    </Screen>
  );
}
