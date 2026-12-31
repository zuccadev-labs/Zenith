/** What the team has done, and whether each line is as it was written. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { type ReactNode, useCallback } from "react";
import { Alert, Badge, Button, DateInput, EmptyState, Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { UserPicker } from "../customers/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { type Entry, mayAtom, NO_FILTERS, trailAtom, trailViewAtom, USERS } from "./data";
import { useRoleName } from "./give";
import { phrase, teamTexts } from "./texts";

const ABOUT = [
  "tenants", "licenses", "plans", "billing/subscriptions", "users", "roles", "crm/deals", "crm/leads", "crm/contacts", "crm/accounts",
  "crm/activities", "erp/orders", "erp/invoices", "erp/products", "erp/warehouses", "erp/suppliers", "erp/employees", "erp/series", "automations", "workflows", "push", "community/posts", "community/threads", "community/replies",
  "community/categories", "community/premium", "workspaces", "apps", "devices", "system",
];
const TONES = { success: "success", failure: "warning", denied: "danger" } as const;
const CHECKS = { valid: "success", altered: "danger", unknown: "neutral" } as const;
type Outcome = keyof typeof TONES;
const isOutcome = (x: unknown): x is Outcome => typeof x === "string" && x in TONES;

/** What was done and to what: with its name when Zenith knows it, and the way to it when there is a screen. */
function What({ entry, names }: { entry: Entry; names: Record<string, string | null> }) {
  const t = teamTexts.useText();
  const links = useLinks();
  const nameOfRole = useRoleName();
  const { action, resource, resourceId, metadata } = entry;
  const params = metadata?.params ?? {};
  const [method = ""] = action.split(" ");
  const said = phrase(t, "d", action);
  const about = phrase(t, "r", resource) ?? resource;
  const link = (to: string, text: string) => <a className="z-link" {...links.to(to)}>{text}</a>;
  const person = params.userId && names[params.userId] ? link(`people/${encodeURIComponent(params.userId)}`, names[params.userId]!) : null;
  const target: ReactNode[] = [];
  if (resource === "tenants" && resourceId) target.push(link(`customers/${encodeURIComponent(resourceId)}`, resourceId));
  else if (resource === "roles" && resourceId) target.push(link(`roles/${encodeURIComponent(resourceId)}`, nameOfRole(resourceId)));
  else if (resource === "plans") target.push(params.plan);
  else if (resource === "users") target.push(names[resourceId] ? link(`people/${encodeURIComponent(resourceId)}`, names[resourceId]!) : t("missingAccount"));
  else if (params.tenantId) target.push(link(`customers/${encodeURIComponent(params.tenantId)}`, params.tenantId));
  if (person) target.push(person);
  return (
    <span className="book__name">
      {said ?? `${phrase(t, "d", method) ?? method}: ${about}`}
      {target.length ? <span className="quiet under">{target.map((x, i) => <span key={i}>{i ? ", " : null}{x}</span>)}</span> : null}
    </span>
  );
}

export default function AuditPage() {
  const t = teamTexts.useText();
  const c = texts.useText();
  const { locale } = useFormat();
  const may = useAtomValue(mayAtom);
  const [view, setView] = useAtom(trailViewAtom);
  const list = useAtomValue(trailAtom);
  const reload = useSetAtom(trailAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const moment = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" });
  const filtered = !!(view.actor || view.resource || view.outcome || view.from || view.to);
  const count = (check: Entry["check"]) => list.data?.results.filter((e) => e.check === check).length ?? 0;
  const altered = count("altered");
  const clear = () => setView(NO_FILTERS);
  const badDates = !!(view.from && view.to && view.to < view.from);
  return (
    <Screen wide title={c("audit")}>
      <div className="stack">
        <p className="quiet">{t("auditHint")}</p>
        <search className="filters filters--stacked">
          {may.users
            ? (
              <Field label={t("who")}>
                <UserPicker
                  from={USERS}
                  value={view.actor ? { objectId: view.actor, username: view.actorName, email: null } : null}
                  onChange={(p) => setView({ actor: p?.objectId ?? "", actorName: p?.username || p?.email || "" })}
                />
              </Field>
            )
            : null}
          <Field label={t("area")}>
            <NativeSelect
              name="resource"
              value={view.resource}
              onChange={(e) => setView({ resource: e.target.value })}
              options={[{ value: "", label: t("anyArea") }, ...ABOUT.map((r) => ({ value: r, label: phrase(t, "r", r) ?? r }))]}
            />
          </Field>
          <Field label={t("outcome")}>
            <NativeSelect
              name="outcome"
              value={view.outcome}
              onChange={(e) => setView({ outcome: e.target.value })}
              options={[{ value: "", label: t("anyOutcome") }, ...(["success", "failure", "denied"] as const).map((o) => ({ value: o, label: t(`o_${o}`) }))]}
            />
          </Field>
          <Field label={t("from")}>
            <DateInput type="date" name="from" value={view.from} onChange={(e) => setView({ from: e.target.value })} />
          </Field>
          <Field label={t("to")} error={badDates ? t("badDates") : undefined}>
            <DateInput type="date" name="to" value={view.to} onChange={(e) => setView({ to: e.target.value })} />
          </Field>
          {filtered ? <Button variant="ghost" onClick={clear}>{t("clearFilters")}</Button> : null}
        </search>
        {list.data?.missing
          ? <Alert tone="danger" title={t("someMissing", { n: list.data.missing })}>{t("someMissingHint")}</Alert>
          : null}
        {altered ? <Alert tone="danger" title={t("someAltered", { n: altered })}>{t("someAlteredHint")}</Alert> : null}
        {count("unknown") ? <Alert tone="warning" title={t("noKey")}>{t("noKeyHint")}</Alert> : null}
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("audit")}
          rowKey={(e) => e.objectId}
          empty={
            <EmptyState
              icon={filtered ? "magnifying-glass" : "clipboard"}
              headingLevel={2}
              title={t(filtered ? "noMatches" : "noTrail")}
              description={t(filtered ? "noMatchesHint" : "noTrailHint")}
              action={filtered ? <Button onClick={clear}>{t("clearFilters")}</Button> : undefined}
            />
          }
          columns={[
            {
              key: "what",
              header: t("what"),
              pinned: "start",
              render: (e) => <What entry={e} names={list.data?.names ?? {}} />,
            },
            { key: "who", header: t("who"), render: (e) => list.data?.names[e.actor] ?? <span className="quiet">{t("missingAccount")}</span> },
            { key: "when", header: t("when"), render: (e) => <time className="figure" dateTime={e.timestamp}>{moment.format(new Date(e.timestamp))}</time> },
            {
              key: "outcome",
              header: t("outcome"),
              render: (e) => {
                const o = e.metadata?.outcome;
                return isOutcome(o) ? <Badge tone={TONES[o]}>{t(`o_${o}`)}</Badge> : null;
              },
            },
            { key: "where", header: t("where"), render: (e) => <span className="figure">{e.ipAddress}</span> },
            { key: "check", header: t("signature"), render: (e) => <Badge tone={CHECKS[e.check]}>{t(e.check)}</Badge> },
          ]}
        />
      </div>
    </Screen>
  );
}
