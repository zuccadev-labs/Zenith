/** Which plan of which app each customer has. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import { Badge, Button, EmptyState, Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { allowsAtom, appsAtom, licencesAtom, licencesViewAtom, nameOfApp } from "./data";
import { LicenceForm } from "./LicenceForm";
import { LicenceMenu } from "./Licences";
import { caps, CustomerLink, LicenceStatus } from "./show";
import { customerTexts } from "./texts";

export default function LicencesPage() {
  const t = customerTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const allows = useAtomValue(allowsAtom);
  const apps = useAtomValue(appsAtom);
  const reloadApps = useSetAtom(appsAtom);
  const [view, setView] = useAtom(licencesViewAtom);
  const list = useAtomValue(licencesAtom);
  const reload = useSetAtom(licencesAtom);
  const [creating, setCreating] = useState(false);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const filtered = !!(view.app || view.status);
  // Giving one starts by finding the customer.
  const create = allows.licences && allows.readCustomers && apps.data?.length
    ? <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{t("newLicence")}</Button>
    : undefined;
  return (
    <Screen wide title={c("licences")} actions={create}>
      <Loaded of={apps} reload={reloadApps} rows={8}>
        {(all) => (
          <div className="stack">
            <search className="filters">
              {all.length > 1
                ? (
                  <Field label={t("app")} layout="inline">
                    <NativeSelect
                      block={false}
                      value={view.app}
                      onChange={(e) => setView({ app: e.target.value })}
                      options={[{ value: "", label: t("allApps") }, ...all.map((a) => ({ value: a.id, label: a.name ?? a.id }))]}
                    />
                  </Field>
                )
                : null}
              <Field label={t("status")} layout="inline">
                <NativeSelect
                  block={false}
                  value={view.status}
                  onChange={(e) => setView({ status: e.target.value })}
                  options={[
                    { value: "", label: t("any") },
                    ...(["active", "suspended", "revoked"] as const).map((s) => ({ value: s, label: t(`is_${s}`) })),
                  ]}
                />
              </Field>
            </search>
            <ListTable
              list={list}
              reload={reload}
              page={view.page}
              onPage={goTo}
              caption={c("licences")}
              rowKey={(l) => l.objectId}
              empty={
                <EmptyState
                  icon={filtered ? "magnifying-glass" : "key"}
                  headingLevel={2}
                  title={t(filtered ? "noMatches" : all.length ? "noLicences" : "noApps")}
                  description={t(filtered ? "noMatchesHint" : all.length ? "noLicencesHint" : "noAppsHint")}
                  action={filtered ? <Button onClick={() => setView({ app: "", status: "" })}>{t("clearFilters")}</Button> : create}
                />
              }
              columns={[
                {
                  key: "customer",
                  header: t("customer"),
                  pinned: "start",
                  render: (l) => {
                    const name = list.data?.names[l.tenantId];
                    return (
                      <span className="book__name">
                        {name ? <CustomerLink id={l.tenantId}>{name}</CustomerLink> : <span className="quiet">{t("deletedCustomer")}</span>}
                      </span>
                    );
                  },
                },
                { key: "app", header: t("app"), render: (l) => nameOfApp(all, l.app) },
                {
                  key: "plan",
                  header: t("plan"),
                  render: (l) => (
                    <span className="dash-row">
                      {l.plan}
                      {l.unlimited ? <Badge tone="info">{t("noLimits")}</Badge> : caps(l.limits).length ? <Badge>{t("ownLimits")}</Badge> : null}
                    </span>
                  ),
                },
                { key: "status", header: t("status"), render: (l) => <LicenceStatus of={l} /> },
                {
                  key: "until",
                  header: t("until"),
                  render: (l) => (
                    <span className="dash-row">
                      {l.expiresAt ? <span className="figure">{f.day(l.expiresAt)}</span> : <span className="quiet">{t("noEnd")}</span>}
                      {l.subscriptionId ? <Badge tone="info">{t("bySubscription")}</Badge> : null}
                    </span>
                  ),
                },
                ...(allows.licences
                  ? [{
                    key: "actions",
                    header: <span className="z-sr-only">{t("actions")}</span>,
                    align: "end" as const,
                    render: (l: Parameters<typeof LicenceMenu>[0]["licence"]) => {
                      const name = list.data?.names[l.tenantId];
                      return name ? <LicenceMenu licence={l} name={name} apps={all} onDone={reload} /> : null;
                    },
                  }]
                  : []),
              ]}
            />
            {creating
              ? (
                <LicenceForm
                  apps={all}
                  onClose={() => setCreating(false)}
                  onDone={() => {
                    setCreating(false);
                    reload();
                  }}
                />
              )
              : null}
          </div>
        )}
      </Loaded>
    </Screen>
  );
}
