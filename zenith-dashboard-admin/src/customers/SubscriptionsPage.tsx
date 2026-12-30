/** What people pay for through the payments provider. */
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  IconButton,
  Item,
  ItemGroup,
  Menu,
  Modal,
  NativeSelect,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { resourceAtom } from "@core/state/resource";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { ownerOf, zenithAtom } from "../state";
import { Figure } from "../ui/Figure";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import {
  allowsAtom,
  type Bill,
  fromMinor,
  minorMoney,
  type Price,
  pricesAtom,
  type Subscription,
  SUBSCRIPTIONS,
  subscriptionsAtom,
  subscriptionsViewAtom,
  toMinor,
} from "./data";
import { type Person, saying, UserPicker } from "./show";
import { customerTexts, wordOf } from "./texts";

const STATES = ["active", "trialing", "past_due", "unpaid", "canceled"];
const OVER = ["canceled", "incomplete_expired"];
const TONES: Record<string, "success" | "info" | "danger" | "neutral" | "warning"> = {
  active: "success",
  trialing: "info",
  past_due: "danger",
  unpaid: "danger",
  incomplete: "warning",
  paid: "success",
  open: "warning",
};

/** "Team, €29.00 a month". */
function usePriceName() {
  const t = customerTexts.useText();
  const { locale } = useFormat();
  return (p: Price): string => {
    const every = ["day", "week", "month", "year"].includes(p.interval)
      ? t(`every_${p.interval as "day"}`, { n: p.intervalCount })
      : p.interval;
    const sum = p.amount === null || p.metered ? t("byUse") : `${minorMoney(p.amount, p.currency, locale)} ${every}`;
    return `${p.name}, ${sum}`;
  };
}

function NewSubscription({ prices, onClose, onDone }: { prices: Price[]; onClose: () => void; onDone: () => void }) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const priceName = usePriceName();
  const [person, setPerson] = useState<Person | null>(null);
  const [price, setPrice] = useState(prices[0]?.id ?? "");
  const [days, setDays] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const badDays = days !== null && (days < 1 || days > 730);
  return (
    <Ask
      title={t("newSubscription")}
      hint={t("subscribeHint")}
      action={t("subscribe")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!prices.length) throw new Error(t("noPrices"));
        if (!person || badDays) return;
        await saying(
          zenith.call(SUBSCRIPTIONS, {
            method: "POST",
            body: { userId: person.objectId, priceId: price, ...(days ? { trialDays: days } : {}) },
          }),
          { 409: t("repeated") },
        );
        toast({ title: t("subscribed"), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("subscriber")} required error={tried && !person ? t("requiredField") : undefined}>
        <UserPicker from="/admin/billing/people" value={person} onChange={setPerson} />
      </Field>
      {prices.length
        ? (
          <Field label={t("price")} required>
            <NativeSelect
              block
              name="price"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              options={prices.map((p) => ({ value: p.id, label: priceName(p) }))}
            />
          </Field>
        )
        : <p className="quiet">{t("noPrices")}</p>}
      <Field label={t("trial")} hint={t("trialHint")} error={tried && badDays ? t("badTrial") : undefined}>
        <Figure kind="whole" name="trial" value={days} onChange={setDays} />
      </Field>
    </Ask>
  );
}

/** Moves a subscription to another price. */
function ChangePrice({ of, name, prices, onClose, onDone }: {
  of: Subscription;
  name: string;
  prices: Price[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const priceName = usePriceName();
  const others = prices.filter((p) => !of.priceIds.includes(p.id));
  const [price, setPrice] = useState(others[0]?.id ?? "");
  return (
    <Ask
      title={t("changePriceOf", { name })}
      hint={t("changePriceHint")}
      action={t("changePrice")}
      onClose={onClose}
      run={async () => {
        await saying(
          zenith.call(`${SUBSCRIPTIONS}/${encodeURIComponent(of.subscriptionId)}/price`, { method: "POST", body: { priceId: price } }),
          { 402: t("cardDeclined"), 409: t("priceRepeated") },
        );
        toast({ title: t("priceChanged", { name, price: priceName(others.find((p) => p.id === price)!) }), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("newPrice")} required>
        <NativeSelect
          block
          name="price"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          options={others.map((p) => ({ value: p.id, label: priceName(p) }))}
        />
      </Field>
    </Ask>
  );
}

/** What is left to give back of a bill. */
const leftOf = (b: Bill): number => b.amountPaid - (b.amountRefunded ?? 0);

/** Gives back part or all of a bill. */
function Refund({ bill, name, subscriptionId, onClose }: { bill: Bill; name: string; subscriptionId: string; onClose: () => void }) {
  const t = customerTexts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(billsAtom);
  const left = leftOf(bill);
  const money = (amount: number) => minorMoney(amount, bill.currency, f.locale);
  const [sum, setSum] = useState<number | null>(fromMinor(left, bill.currency));
  const [tried, setTried] = useState(false);
  const amount = sum === null ? 0 : toMinor(sum, bill.currency);
  const bad = amount < 1 || amount > left;
  return (
    <Ask
      title={t("refundOf", { name })}
      hint={t("refundHint", { paid: money(bill.amountPaid), date: f.day(new Date(bill.created * 1000).toISOString()), left: money(left) })}
      action={t("giveBack")}
      danger
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (bad) return;
        await saying(
          zenith.call(`${SUBSCRIPTIONS}/${encodeURIComponent(subscriptionId)}/invoices/${encodeURIComponent(bill.id)}/refund`, {
            method: "POST",
            body: { amount, refunded: bill.amountRefunded ?? 0 },
          }),
          { 409: t("refundRace") },
        );
        toast({ title: t("refundedNow", { sum: money(amount), name }), intent: "success" });
        reload();
        onClose();
      }}
    >
      <Field label={`${t("howMuch")} (${bill.currency.toUpperCase()})`} required error={tried && bad ? t("badRefund", { left: money(left) }) : undefined}>
        <Figure kind="money" name="amount" value={sum} onChange={setSum} invalid={tried && bad} />
      </Field>
    </Ask>
  );
}

const billsOfAtom = atom<string | null>(null);
const billsAtom = resourceAtom<Bill[]>((get, signal) => {
  const id = get(billsOfAtom);
  return id
    ? get(zenithAtom)?.call<{ results: Bill[] }>(`${SUBSCRIPTIONS}/${encodeURIComponent(id)}/invoices`, { signal }).then((r) => r.results)
    : undefined;
}, (get) => `${ownerOf(get)}\0${get(billsOfAtom)}`);

function Bills({ name, onRefund, onClose }: { name: string; onRefund?: (b: Bill) => void; onClose: () => void }) {
  const t = customerTexts.useText();
  const f = useFormat();
  const bills = useAtomValue(billsAtom);
  const reload = useSetAtom(billsAtom);
  return (
    <Modal
      open
      onOpenChange={(o) => o || onClose()}
      size="md"
      title={t("billsOf", { name })}
      description={t("billsHint")}
      footer={<Button onClick={onClose}>{t("close")}</Button>}
    >
      <Loaded of={bills} reload={reload}>
        {(all) =>
          all.length
            ? (
              <ItemGroup divided aria-label={t("bills")}>
                {all.map((b) => (
                  <Item
                    key={b.id}
                    size="sm"
                    title={minorMoney(b.amountDue, b.currency, f.locale)}
                    description={[
                      f.day(new Date(b.created * 1000).toISOString()),
                      b.amountRefunded ? t("refundedBefore", { sum: minorMoney(b.amountRefunded, b.currency, f.locale) }) : null,
                    ].filter(Boolean).join(". ")}
                    meta={b.status ? <Badge tone={TONES[b.status] ?? "neutral"}>{wordOf(t, "b", b.status)}</Badge> : undefined}
                    actions={
                      <span className="dash-row">
                        {b.hostedInvoiceUrl?.startsWith("https://")
                          ? <a className="z-link" href={b.hostedInvoiceUrl} target="_blank" rel="noreferrer">{t("openBill")}</a>
                          : null}
                        {onRefund && b.amountRefunded !== undefined && leftOf(b) > 0
                          ? <Button size="sm" onClick={() => onRefund(b)}>{t("refund")}</Button>
                          : null}
                      </span>
                    }
                  />
                ))}
              </ItemGroup>
            )
            : <p className="quiet">{t("noBills")}</p>}
      </Loaded>
    </Modal>
  );
}

export default function SubscriptionsPage() {
  const t = customerTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const allows = useAtomValue(allowsAtom);
  const [view, setView] = useAtom(subscriptionsViewAtom);
  const list = useAtomValue(subscriptionsAtom);
  const reload = useSetAtom(subscriptionsAtom);
  const prices = useAtomValue(pricesAtom);
  const priceName = usePriceName();
  const showBillsOf = useSetAtom(billsOfAtom);
  const [doing, setDoing] = useState<"new" | { bills: string; of: string; refund?: Bill } | { price: Subscription; name: string } | null>(null);
  const [ending, setEnding] = useState<Subscription | null>(null);
  const [end, setEnd] = useState({ name: "", date: "" });
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const close = () => setDoing(null);
  const stop = useQuickTask(async (s: Subscription) => {
    await zenith.call(`${SUBSCRIPTIONS}/${encodeURIComponent(s.subscriptionId)}/cancel`, { method: "POST" });
    toast({ title: t("stopped"), intent: "success" });
    reload();
  });
  const configured = list.data?.configured;
  const nameOf = (s: Subscription): string => (s.userId && list.data?.names[s.userId]) || t("unknownPerson");
  const create = allows.licences && configured && prices.data
    ? <Button variant="primary" icon="plus" onClick={() => setDoing("new")}>{t("newSubscription")}</Button>
    : undefined;
  return (
    <Screen wide title={c("billing")} actions={create}>
      <div className="stack">
        {configured === false ? <Alert tone="info" title={t("noKey")}>{t("noKeyHint")}</Alert> : null}
        {prices.status === "error" ? <Loaded of={prices} reload={reload}>{() => null}</Loaded> : null}
        <search className="filters">
          <Field label={t("status")} layout="inline">
            <NativeSelect
              block={false}
              value={view.status}
              onChange={(e) => setView({ status: e.target.value })}
              options={[{ value: "", label: t("any") }, ...STATES.map((s) => ({ value: s, label: wordOf(t, "s", s) }))]}
            />
          </Field>
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("billing")}
          rowKey={(s) => s.subscriptionId}
          empty={
            <EmptyState
              icon={view.status ? "magnifying-glass" : "credit-card"}
              headingLevel={2}
              title={t(view.status ? "noMatches" : "noSubscriptions")}
              description={t(view.status ? "noMatchesHint" : "noSubscriptionsHint")}
              action={view.status ? <Button onClick={() => setView({ status: "" })}>{t("clearFilters")}</Button> : create}
            />
          }
          columns={[
            { key: "person", header: t("subscriber"), pinned: "start", render: (s) => <span className="book__name">{nameOf(s)}</span> },
            {
              key: "price",
              header: t("price"),
              render: (s) =>
                s.priceIds.map((id) => prices.data?.find((p) => p.id === id)).filter((p) => p !== undefined).map(priceName).join("; "),
            },
            { key: "status", header: t("status"), render: (s) => <Badge tone={TONES[s.status] ?? "neutral"}>{wordOf(t, "s", s.status)}</Badge> },
            {
              key: "end",
              header: t("until"),
              render: (s) =>
                OVER.includes(s.status)
                  ? <span className="quiet">{t("over")}</span>
                  : s.currentPeriodEnd
                  ? t(s.cancelAtPeriodEnd ? "ends" : "renews", { date: f.day(s.currentPeriodEnd) })
                  : null,
            },
            {
              key: "actions",
              header: <span className="z-sr-only">{t("actions")}</span>,
              align: "end",
              render: (s) => {
                const name = nameOf(s);
                const items = [
                  ...(configured
                    ? [{
                      id: "bills",
                      label: t("bills"),
                      icon: "document-text" as const,
                      onSelect: () => {
                        showBillsOf(s.subscriptionId);
                        setDoing({ bills: name, of: s.subscriptionId });
                      },
                    }]
                    : []),
                  ...(configured && allows.licences && !OVER.includes(s.status) && s.priceIds.length === 1 &&
                      prices.data?.some((p) => !s.priceIds.includes(p.id))
                    ? [{
                      id: "price",
                      label: t("changePrice"),
                      icon: "credit-card" as const,
                      onSelect: () => setDoing({ price: s, name }),
                    }]
                    : []),
                  ...(configured && allows.licences && !s.cancelAtPeriodEnd && !OVER.includes(s.status)
                    ? [{
                      id: "stop",
                      label: t("stop"),
                      icon: "no-circle" as const,
                      danger: true,
                      onSelect: () => {
                        setEnd({ name, date: f.day(s.currentPeriodEnd) });
                        setEnding(s);
                      },
                    }]
                    : []),
                ];
                return items.length
                  ? (
                    <Menu
                      label={t("actionsOf", { name })}
                      align="end"
                      trigger={<IconButton icon="ellipsis-horizontal" variant="ghost" label={t("actionsOf", { name })} />}
                      items={items}
                    />
                  )
                  : null;
              },
            },
          ]}
        />
      </div>
      {doing === "new"
        ? (
          <NewSubscription
            prices={prices.data ?? []}
            onClose={close}
            onDone={() => {
              close();
              reload();
            }}
          />
        )
        : null}
      {doing && typeof doing === "object" && "price" in doing
        ? (
          <ChangePrice
            of={doing.price}
            name={doing.name}
            prices={prices.data ?? []}
            onClose={close}
            onDone={() => {
              close();
              reload();
            }}
          />
        )
        : null}
      {doing && typeof doing === "object" && "bills" in doing
        ? doing.refund
          ? (
            <Refund
              bill={doing.refund}
              name={doing.bills}
              subscriptionId={doing.of}
              onClose={() => setDoing({ bills: doing.bills, of: doing.of })}
            />
          )
          : (
            <Bills
              name={doing.bills}
              onRefund={allows.refunds ? (refund) => setDoing({ bills: doing.bills, of: doing.of, refund }) : undefined}
              onClose={close}
            />
          )
        : null}
      <ConfirmDialog
        open={!!ending}
        onOpenChange={(o) => o || setEnding(null)}
        intent="danger"
        title={t("stopTitle", { name: end.name })}
        description={t("stopHint", { date: end.date })}
        confirmLabel={t("stop")}
        cancelLabel={t("goBack")}
        onConfirm={() => ending && void stop.start(ending)}
      />
    </Screen>
  );
}
