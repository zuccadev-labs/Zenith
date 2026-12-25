import { useAtom, useAtomValue, useStore } from "jotai";
import { useMemo } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert, Badge, BarChart, Button, EmptyState, Field, Input, type MenuEntry, StatGroup } from "@zuccadev-labs/zuix/zui";
import { send } from "@core/api/client";
import { localeAtom } from "@core/state/preferences";
import { useAction } from "@core/ui/use-action";
import {
  canWriteAtom,
  type CustomersTab,
  customersTabsAtom,
  type License,
  licensesAtom,
  microAppsAtom,
  type Tally,
  type Tenant,
  tenantsAtom,
  usageAtom,
  usageMonthAtom,
} from "../../state";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { useSlug } from "../../ui/navigation";
import { Loaded, Page, Refresh } from "../../ui/Page";
import { download } from "../browser/export";
import { useDates } from "../tools/format";
import { Listing, type Reloadable, useCall, useOpen, useOperate } from "./parts";

const LISTS: Record<CustomersTab, Reloadable> = { tenants: tenantsAtom, licenses: licensesAtom, usage: usageAtom };

export default function Customers() {
  const z = zen.useText();
  const slug = useSlug();
  const store = useStore();
  const navigate = useNavigate();
  const open = useOpen();
  const canWrite = useAtomValue(canWriteAtom);
  const tabs = useAtomValue(customersTabsAtom);
  const { tab = tabs[0] ?? "tenants" } = useParams() as { tab?: CustomersTab };
  const apps = useAtomValue(microAppsAtom).data;
  return (
    <Page
      title={z("section_customers")}
      tabs={tabs.map((value) => ({ value, label: z(`tab_${value}` as ZenKey) }))}
      tab={tab}
      onTab={(next) => navigate(`/apps/${encodeURIComponent(slug)}/customers/${next}`)}
      actions={
        <>
          <Refresh onClick={() => store.set(LISTS[tab] ?? tenantsAtom)} />
          {canWrite && tab === "tenants"
            ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "tenant" })}>{z("newTenant")}</Button>
            : canWrite && tab === "licenses" && apps?.length
            ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "license" })}>{z("newLicense")}</Button>
            : null}
        </>
      }
    >
      {tab === "licenses" ? <Licenses /> : tab === "usage" ? <UsagePanel /> : <Tenants />}
    </Page>
  );
}

function Tenants() {
  const z = zen.useText();
  const t = tools.useText();
  const { date } = useDates();
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const operate = useOperate();
  const menu = (c: Tenant): MenuEntry[] => {
    const at = `/tenants/${encodeURIComponent(c.tenantId)}`;
    const see: MenuEntry = { type: "item", id: "members", label: z("members"), icon: "users", onSelect: () => open({ kind: "members", tenant: c }) };
    if (!canWrite) return [see];
    return [
      see,
      c.status === "suspended"
        ? { type: "item", id: "activate", label: z("activate"), icon: "play", onSelect: () => void operate(at, "PUT", { body: { status: "active" }, reload: [tenantsAtom] }) }
        : {
          type: "item",
          id: "suspend",
          label: z("suspend"),
          icon: "pause",
          onSelect: () =>
            open({
              kind: "confirm",
              title: z("suspendTenant", { name: c.name }),
              description: z("suspendHint"),
              action: z("suspend"),
              danger: true,
              run: () => call(at, "PUT", { status: "suspended" }, [tenantsAtom]),
            }),
        },
      { type: "separator" },
      { type: "item", id: "delete", label: t("remove"), icon: "trash", danger: true, onSelect: () => open({ kind: "deleteTenant", tenant: c }) },
    ];
  };
  return (
    <Listing
      atom={tenantsAtom}
      caption={z("tab_tenants")}
      rowKey={(c) => c.tenantId}
      nameOf={(c) => c.name}
      empty={{ icon: "building-office", title: z("noTenants"), description: z("noTenantsHint") }}
      menu={menu}
      columns={[
        {
          key: "name",
          header: t("name"),
          render: (c) => (
            <span className="stack">
              <span translate="no">{c.name}</span>
              <code className="muted" translate="no">{c.tenantId}</code>
            </span>
          ),
        },
        {
          key: "status",
          header: z("status"),
          render: (c) => <Badge tone={c.status === "active" ? "success" : "warning"}>{c.status === "active" || c.status === "suspended" ? z(`tenant_${c.status}`) : c.status}</Badge>,
        },
        { key: "created", header: z("created"), render: (c) => date(c.createdAt) },
      ]}
    />
  );
}

function Licenses() {
  const z = zen.useText();
  const t = tools.useText();
  const { date } = useDates();
  const canWrite = useAtomValue(canWriteAtom);
  const apps = useAtomValue(microAppsAtom);
  const open = useOpen();
  if (apps.data?.length === 0) {
    return <EmptyState icon="squares-2x2" headingLevel={2} title={z("noMicroApps")} description={z("noMicroAppsHint")} />;
  }
  return (
    <Listing<License>
      atom={licensesAtom}
      caption={z("tab_licenses")}
      rowKey={(l) => l.objectId}
      nameOf={(l) => `${l.tenantId} ${l.app}`}
      empty={{ icon: "key", title: z("noLicenses"), description: z("noLicensesHint") }}
      menu={canWrite ? (l) => [{ type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "license", license: l }) }] : undefined}
      columns={[
        { key: "tenant", header: z("customer"), render: (l) => <span translate="no">{l.tenantId}</span> },
        { key: "app", header: z("app"), render: (l) => <span translate="no">{l.app}</span> },
        {
          key: "plan",
          header: z("plan"),
          render: (l) => (
            <span className="stack">
              <span translate="no">{l.plan}</span>
              {l.unlimited ? <Badge>{z("unlimited")}</Badge> : null}
            </span>
          ),
        },
        { key: "status", header: z("status"), render: (l) => <Badge tone={l.status === "active" ? "success" : "warning"}>{z(`license_${l.status}`)}</Badge> },
        { key: "ends", header: z("ends"), render: (l) => (l.expiresAt ? date(l.expiresAt) : z("never")) },
      ]}
    />
  );
}

function UsagePanel() {
  const z = zen.useText();
  const slug = useSlug();
  const locale = useAtomValue(localeAtom);
  const [month, setMonth] = useAtom(usageMonthAtom);
  const [usage, reload] = useAtom(usageAtom);
  const number = new Intl.NumberFormat(locale);
  const csv = useAction(async () => {
    const res = await send(`/apps/${encodeURIComponent(slug)}/z/metering/usage.csv`, { query: { month } });
    download(`usage-${month}.csv`, [await res.blob()], "text/csv");
  });
  const days = useMemo(
    () => Object.entries(usage.data?.byDay ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([day, n]) => ({ day, answered: n.ok, errors: n.error, denied: n.denied })),
    [usage.data],
  );
  return (
    <>
      <div className="page__bar">
        <Field label={z("month")}>
          <Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </Field>
        <Button icon="arrow-down-tray" loading={csv.busy} onClick={() => void csv.start()}>{z("csv")}</Button>
      </div>
      {csv.error ? <Alert tone="danger" role="alert">{csv.error}</Alert> : null}
      <Loaded of={usage} reload={reload}>
        {(u) =>
          !u || !days.length
            ? <EmptyState icon="signal" headingLevel={2} title={z("noUsage")} />
            : (
              <>
                <StatGroup
                  align="start"
                  items={[
                    { label: z("billable"), value: number.format(u.totals.billable) },
                    { label: z("answered"), value: number.format(u.totals.ok) },
                    { label: z("errors"), value: number.format(u.totals.error) },
                    { label: z("denied"), value: number.format(u.totals.denied) },
                  ]}
                />
                <BarChart
                  data={days}
                  xKey="day"
                  xType="category"
                  title={z("usageByDay")}
                  locale={locale}
                  stacked
                  series={[{ key: "answered", label: z("answered") }, { key: "errors", label: z("errors"), color: 5 }, { key: "denied", label: z("denied"), color: 3 }]}
                />
                <Totals title={z("byTenant")} of={u.byTenant} />
                <Totals title={z("byApp")} of={u.byMicroApp} />
              </>
            )}
      </Loaded>
    </>
  );
}

function Totals({ title, of }: { title: string; of: Record<string, Tally> }) {
  const locale = useAtomValue(localeAtom);
  const number = new Intl.NumberFormat(locale);
  const rows = Object.entries(of).sort((a, b) => b[1].billable - a[1].billable);
  if (!rows.length) return null;
  return (
    <section>
      <h2 className="section__title">{title}</h2>
      <ul className="plain">
        {rows.map(([name, n]) => (
          <li key={name}>
            <span translate="no">{name}</span>
            <span>{number.format(n.billable)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
