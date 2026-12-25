/** Every customer of the business. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import { Button, EmptyState, Field, Input, NativeSelect, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { Search } from "../ui/Search";
import { useLinks } from "../ui/links";
import { addressOf, allowsAtom, type Customer, CUSTOMERS, customersAtom, customersViewAtom, goodAddress } from "./data";
import { CustomerStatus, saying } from "./show";
import { customerTexts } from "./texts";

function NewCustomer({ onClose }: { onClose: () => void }) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const links = useLinks();
  const zenith = useAtomValue(zenithAtom)!;
  const [name, setName] = useState("");
  /** Follows the name until somebody writes another. */
  const [own, setOwn] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const address = own ?? addressOf(name);
  const noName = tried && !name.trim() ? t("requiredField") : undefined;
  const badAddress = tried && !goodAddress(address) ? t(address ? "badAddress" : "requiredField") : undefined;
  return (
    <Ask
      title={t("newCustomer")}
      hint={t("createHint")}
      action={t("create")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!name.trim() || !goodAddress(address)) return;
        const made = await saying(
          zenith.call<Customer>(CUSTOMERS, { method: "POST", body: { tenantId: address, name: name.trim() } }),
          { 137: t("takenAddress") },
        );
        toast({ title: t("created", { name: made.name }), intent: "success" });
        links.go(`customers/${encodeURIComponent(made.tenantId)}`);
      }}
    >
      <Field label={t("name")} required error={noName}>
        <Input name="name" maxLength={200} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t("address")} hint={t("addressHint")} required error={badAddress}>
        <Input
          name="address"
          maxLength={64}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={address}
          onChange={(e) => setOwn(e.target.value.trim())}
        />
      </Field>
    </Ask>
  );
}

export default function CustomersPage() {
  const t = customerTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const allows = useAtomValue(allowsAtom);
  const [view, setView] = useAtom(customersViewAtom);
  const list = useAtomValue(customersAtom);
  const reload = useSetAtom(customersAtom);
  const [creating, setCreating] = useState(false);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const filtered = !!(view.q || view.status);
  const create = allows.customers
    ? <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{t("newCustomer")}</Button>
    : undefined;
  return (
    <Screen wide title={c("customers")} actions={create}>
      <div className="stack">
        <search className="filters">
          <Search value={view.q} label={t("searchCustomers")} onChange={(q) => setView({ q })} />
          <Field label={t("status")} layout="inline">
            <NativeSelect
              block={false}
              value={view.status}
              onChange={(e) => setView({ status: e.target.value })}
              options={[{ value: "", label: t("any") }, { value: "active", label: t("active") }, { value: "suspended", label: t("suspended") }]}
            />
          </Field>
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("customers")}
          rowKey={(x) => x.tenantId}
          empty={
            <EmptyState
              icon={filtered ? "magnifying-glass" : "building-storefront"}
              headingLevel={2}
              title={t(filtered ? "noMatches" : "noCustomers")}
              description={t(filtered ? "noMatchesHint" : "noCustomersHint")}
              action={filtered ? <Button onClick={() => setView({ q: "", status: "" })}>{t("clearFilters")}</Button> : create}
            />
          }
          columns={[
            {
              key: "name",
              header: t("name"),
              pinned: "start",
              render: (x) => (
                <span className="book__name">
                  <a className="z-link" {...links.to(`customers/${encodeURIComponent(x.tenantId)}`)}>{x.name || x.tenantId}</a>
                </span>
              ),
            },
            { key: "address", header: t("address"), render: (x) => x.tenantId },
            { key: "status", header: t("status"), render: (x) => <CustomerStatus of={x.status} /> },
            { key: "since", header: t("since"), render: (x) => <span className="figure">{f.day(x.createdAt)}</span> },
          ]}
        />
      </div>
      {creating ? <NewCustomer onClose={() => setCreating(false)} /> : null}
    </Screen>
  );
}
