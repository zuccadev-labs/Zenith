/** A customer: what it is called and how it stands, its people, its licences and what it uses. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Alert, Badge, Button, ConfirmDialog, DescriptionList, EmptyState, Field, Input, Item, ItemGroup, Pagination, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { PAGE } from "../ui/list";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useLinks } from "../ui/links";
import { useQuickTask } from "../ui/use-task";
import { CustomerAiPanel } from "./Ai";
import { CustomerBucketPanel } from "./Bucket";
import { allowsAtom, appsAtom, type Customer, customerAtom, customerLicencesAtom, customerLicencesPageAtom, customerPath, goneAtom, nameOfApp } from "./data";
import { LicenceForm } from "./LicenceForm";
import { LicenceMenu, useTerm } from "./Licences";
import { Members } from "./People";
import { caps, CustomerStatus, LicenceStatus } from "./show";
import { customerTexts } from "./texts";
import { CustomerUsage } from "./Usage";

function Rename({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(customerAtom);
  const [name, setName] = useState(customer.name);
  const [tried, setTried] = useState(false);
  return (
    <Ask
      title={t("rename")}
      hint={null}
      action={t("save")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!name.trim()) return;
        await zenith.call(customerPath(customer.tenantId), { method: "PUT", body: { name: name.trim() } });
        toast({ title: t("saved"), intent: "success" });
        onClose();
        reload();
      }}
    >
      <Field label={t("name")} required error={tried && !name.trim() ? t("requiredField") : undefined}>
        <Input name="name" maxLength={200} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
    </Ask>
  );
}

/** Its data goes only by writing its name, and only once it is suspended: Zenith asks for both again. */
function Erase({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const links = useLinks();
  const zenith = useAtomValue(zenithAtom)!;
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const same = name.trim() === customer.name.trim();
  return (
    <Ask
      title={t("eraseTitle", { name: customer.name })}
      hint={t("eraseHint")}
      action={t("eraseNow")}
      danger
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!same) return;
        await zenith.call(customerPath(customer.tenantId, "/erase"), { method: "POST", body: { name } });
        toast({ title: t("erased", { name: customer.name }), intent: "success" });
        links.go("customers", true);
      }}
    >
      <Field label={t("eraseConfirm", { name: customer.name })} required error={tried && !same ? t("eraseWrong") : undefined}>
        <Input name="confirm" autoComplete="off" autoCapitalize="none" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
    </Ask>
  );
}

function LicencesOf({ customer }: { customer: Customer }) {
  const t = customerTexts.useText();
  const c = texts.useText();
  const term = useTerm();
  const allows = useAtomValue(allowsAtom);
  const list = useAtomValue(customerLicencesAtom);
  const reload = useSetAtom(customerLicencesAtom);
  const [page, setPage] = useAtom(customerLicencesPageAtom);
  const apps = useAtomValue(appsAtom).data ?? [];
  const [creating, setCreating] = useState(false);
  if (list.data === null) return null;
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{c("licences")}</h2>
        {allows.licences && apps.length ? <Button size="sm" icon="plus" onClick={() => setCreating(true)}>{t("newLicence")}</Button> : null}
      </div>
      <Loaded of={list} reload={reload} rows={2}>
        {(all) =>
          all!.count
            ? (
              <>
              <ItemGroup divided aria-label={c("licences")}>
                {all!.results.map((l) => (
                  <Item
                    key={l.objectId}
                    size="sm"
                    title={`${nameOfApp(apps, l.app)}, ${l.plan}`}
                    description={term(l)}
                    meta={
                      <span className="dash-row">
                        {l.unlimited ? <Badge tone="info">{t("noLimits")}</Badge> : caps(l.limits).length ? <Badge>{t("ownLimits")}</Badge> : null}
                        <LicenceStatus of={l} />
                      </span>
                    }
                    actions={allows.licences ? <LicenceMenu licence={l} name={customer.name} apps={apps} onDone={reload} /> : undefined}
                  />
                ))}
              </ItemGroup>
              {all!.count > PAGE ? <Pagination page={page} pageCount={Math.ceil(all!.count / PAGE)} onPageChange={setPage} /> : null}
              </>
            )
            : <p className="quiet">{t("noLicencesHere")}</p>}
      </Loaded>
      {creating
        ? (
          <LicenceForm
            apps={apps}
            customer={{ id: customer.tenantId, name: customer.name }}
            onClose={() => setCreating(false)}
            onDone={() => {
              setCreating(false);
              reload();
            }}
          />
        )
        : null}
    </section>
  );
}

function One({ customer }: { customer: Customer }) {
  const t = customerTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const allows = useAtomValue(allowsAtom);
  const reload = useSetAtom(customerAtom);
  const [doing, setDoing] = useState<"rename" | "suspend" | "erase" | null>(null);
  const { name } = customer;
  const off = customer.status === "suspended";
  const set = useQuickTask(async (status: Customer["status"]) => {
    await zenith.call(customerPath(customer.tenantId), { method: "PUT", body: { status } });
    toast({ title: t(status === "active" ? "nowActive" : "nowSuspended", { name }), intent: "success" });
    reload();
  });
  const close = () => setDoing(null);
  return (
    <Screen
      wide
      title={name}
      above={<a className="z-link" {...links.to("customers")}>{c("customers")}</a>}
      beside={<CustomerStatus of={customer.status} />}
      actions={allows.customers
        ? (
          <div className="dash-row">
            {off
              ? <Button variant="primary" loading={set.busy} onClick={() => void set.start("active")}>{t("reactivate")}</Button>
              : <Button icon="pause" onClick={() => setDoing("suspend")}>{t("suspend")}</Button>}
            <Button icon="pencil" onClick={() => setDoing("rename")}>{t("rename")}</Button>
          </div>
        )
        : null}
    >
      {off
        ? (
          <Alert
            tone="warning"
            title={t("nowSuspended", { name })}
            actions={allows.customers ? <Button size="sm" onClick={() => setDoing("erase")}>{t("erase")}</Button> : undefined}
          >
            {t("suspendedSays")}
          </Alert>
        )
        : null}
      <div className="record">
        <div className="record__main">
          <section className="panel">
            <h2>{t("details")}</h2>
            <DescriptionList
              divided
              items={[
                { term: t("address"), description: customer.tenantId },
                ...(customer.createdAt ? [{ term: t("since"), description: f.day(customer.createdAt) }] : []),
                ...(customer.oauth ? [{ term: t("ownSignIn"), description: customer.oauth.issuer }] : []),
              ]}
            />
          </section>
          <Members customer={customer} />
        </div>
        <div className="record__side">
          <LicencesOf customer={customer} />
          <CustomerAiPanel customer={customer} />
          <CustomerBucketPanel customer={customer} />
          <CustomerUsage id={customer.tenantId} />
        </div>
      </div>
      {doing === "rename" ? <Rename customer={customer} onClose={close} /> : null}
      {doing === "erase" ? <Erase customer={customer} onClose={close} /> : null}
      <ConfirmDialog
        open={doing === "suspend"}
        onOpenChange={(o) => o || close()}
        intent="danger"
        title={t("suspendTitle", { name })}
        description={t("suspendHint")}
        confirmLabel={t("suspend")}
        cancelLabel={c("cancel")}
        onConfirm={() => void set.start("suspended")}
      />
    </Screen>
  );
}

export default function CustomerPage() {
  const t = customerTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const customer = useAtomValue(customerAtom);
  const reload = useSetAtom(customerAtom);
  if (useAtomValue(goneAtom)) {
    return (
      <Screen title={c("customers")}>
        <EmptyState
          icon="building-storefront"
          headingLevel={2}
          title={t("gone")}
          description={t("goneHint")}
          action={<Button onClick={() => links.go("customers")}>{t("backToCustomers")}</Button>}
        />
      </Screen>
    );
  }
  if (!customer.data) return <Screen title={c("customers")}><Loaded of={customer} reload={reload} rows={6}>{() => null}</Loaded></Screen>;
  return <One key={customer.data.tenantId} customer={customer.data} />;
}
