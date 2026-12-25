/** What an invoice goes through once it is ready: its number, what is paid of it and what is given back. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Badge, Field, Input, NativeSelect, Radio, RadioGroup, Table, useToast } from "@zuccadev-labs/zuix/zui";
import { resourceAtom } from "@core/state/resource";
import { useFormat, type When } from "../format";
import { ownerOf, zenithAtom } from "../state";
import { Figure } from "../ui/Figure";
import { Loaded } from "../ui/Loaded";
import { Ask } from "./Ask";
import { BOOKS, routeOf } from "./definitions";
import { seriesAtom } from "./numbering";
import { useMoney } from "./show";
import { type Page, placeAtom, type Row } from "./state";
import { bookTexts } from "./texts";

interface Asked {
  row: Row;
  onClose: () => void;
  onDone: () => void;
}
const METHODS = ["bank_transfer", "card", "cash", "crypto"] as const;
const SHOWN = 100;
const book = BOOKS.invoices;

export function SendStep({ row, onClose, onDone }: Asked) {
  const t = bookTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const series = (useAtomValue(seriesAtom).data?.results ?? []).filter((s) => s.kind === "invoice");
  const inUse = series.find((s) => s.isDefault);
  const [chosen, setChosen] = useState<string | null>(null);
  const one = series.find((s) => s.objectId === chosen) ?? inUse;
  return (
    <Ask
      title={t("markSent")}
      hint={t("markSentHint")}
      action={t("markSent")}
      onClose={onClose}
      run={async () => {
        const sent = await zenith.call<Row>(`${routeOf(book, row.objectId)}/status`, {
          method: "POST",
          body: { status: "sent", ...(chosen ? { seriesId: chosen } : {}) },
        });
        toast({ title: t("markedSent", { number: String(sent.number ?? "") }), intent: "success" });
        onDone();
      }}
    >
      {row.number || !one ? null : series.length > 1
        ? (
          <Field label={t("series")} hint={t("nextNumber", { number: one.next })}>
            <NativeSelect
              block
              value={one.objectId}
              onChange={(e) => setChosen(e.target.value)}
              options={series.map((s) => ({ value: s.objectId, label: s.name }))}
            />
          </Field>
        )
        : <p className="quiet">{t("nextNumber", { number: one.next })}</p>}
    </Ask>
  );
}

function Method({ value, label, onChange }: { value: string; label: string; onChange: (m: string) => void }) {
  const t = bookTexts.useText();
  return (
    <Field label={label}>
      <NativeSelect
        block
        value={value}
        onChange={(e) => onChange(e.target.value)}
        options={METHODS.map((m) => ({ value: m, label: t(`m_${m}`) }))}
      />
    </Field>
  );
}

/** A sum of money up to a limit, and what is wrong with it. */
function useAmount(limit: number, start: number | null) {
  const t = bookTexts.useText();
  const [amount, setAmount] = useState<number | null>(start);
  const [tried, setTried] = useState(false);
  const wrong = !amount || amount < 0.01 ? t("requiredField") : amount > limit ? t("tooMuch") : undefined;
  return {
    amount,
    wrong,
    setTried,
    tried,
    field: (hint: string) => (
      <Field label={t("f_amount")} hint={hint} required error={tried ? wrong : undefined}>
        <Figure kind="money" name="amount" value={amount} onChange={setAmount} />
      </Field>
    ),
  };
}

export function PaymentStep({ row, onClose, onDone }: Asked) {
  const t = bookTexts.useText();
  const money = useMoney();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const pending = Number(row.pendingAmount ?? 0);
  const { amount, wrong, setTried, field } = useAmount(pending, pending);
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  return (
    <Ask
      title={t("recordPayment")}
      hint={t("recordPaymentHint")}
      action={t("recordPayment")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        // An invoice of nothing is paid as it is.
        if (wrong && pending) return;
        const now = await zenith.call<Row>(`${routeOf(book, row.objectId)}/payment`, {
          method: "POST",
          body: { method, ...(pending ? { amount } : {}), ...(reference.trim() ? { transactionId: reference.trim() } : {}) },
        });
        toast({
          title: now.pendingAmount ? t("paidPart", { pending: money(now.pendingAmount, now.currency) }) : t("paid"),
          intent: "success",
        });
        onDone();
      }}
    >
      {field(t("pendingNow", { pending: money(pending, row.currency) }))}
      <Method label={t("method")} value={method} onChange={setMethod} />
      <Field label={t("paymentRef")}>
        <Input name="reference" maxLength={200} value={reference} autoComplete="off" onChange={(e) => setReference(e.target.value)} />
      </Field>
    </Ask>
  );
}

export function RefundStep({ row, onClose, onDone }: Asked) {
  const t = bookTexts.useText();
  const money = useMoney();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const held = Math.round((Number(row.paidAmount ?? 0) - Number(row.refundedAmount ?? 0)) * 100) / 100;
  const { amount, wrong, tried, setTried, field } = useAmount(held, null);
  const [method, setMethod] = useState("bank_transfer");
  const [owed, setOwed] = useState("no");
  const [reason, setReason] = useState("");
  return (
    <Ask
      title={t("recordRefund")}
      hint={t("recordRefundHint")}
      action={t("recordRefund")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (wrong || !reason.trim()) return;
        await zenith.call(`${routeOf(book, row.objectId)}/refund`, {
          method: "POST",
          body: { amount, method, reason: reason.trim(), stillOwed: owed === "yes" },
        });
        toast({ title: t("refunded"), intent: "success" });
        onDone();
      }}
    >
      {field(t("heldNow", { held: money(held, row.currency) }))}
      <Method label={t("refundMethod")} value={method} onChange={setMethod} />
      <Field label={t("reason")} required error={tried && !reason.trim() ? t("requiredField") : undefined}>
        <Input name="reason" maxLength={300} value={reason} autoComplete="off" onChange={(e) => setReason(e.target.value)} />
      </Field>
      <fieldset className="lines">
        <legend>{t("stillOwed")}</legend>
        <RadioGroup aria-label={t("stillOwed")} value={owed} onValueChange={setOwed}>
          <Radio value="no">{t("notOwed")}</Radio>
          <Radio value="yes">{t("owedAgain")}</Radio>
        </RadioGroup>
      </fieldset>
    </Ask>
  );
}

const paymentsAtom = resourceAtom<Page>((get, signal) => {
  const place = get(placeAtom);
  if (place?.book.id !== "invoices" || !place.id) return undefined;
  return get(zenithAtom)?.call<Page>(`${routeOf(book, place.id)}/payments`, { query: { limit: SHOWN, count: 1 }, signal });
}, (get) => `${ownerOf(get)}\0${get(placeAtom)?.id}`);
/** To ask again for them once one is recorded. */
export const useReloadPayments = () => useSetAtom(paymentsAtom);

export function Payments({ row }: { row: Row }) {
  const t = bookTexts.useText();
  const f = useFormat();
  const money = useMoney();
  const state = useAtomValue(paymentsAtom);
  const reload = useSetAtom(paymentsAtom);
  if (state.data?.count === 0) return null;
  return (
    <section className="panel">
      <h2>{t("payments")}</h2>
      <Loaded of={state} reload={reload} rows={2}>
        {(page) => (
          <>
            <Table caption={t("payments")} captionHidden>
              <thead>
                <tr>
                  <th scope="col">{t("f_date")}</th>
                  <th scope="col">{t("method")}</th>
                  <th scope="col">{t("paymentNote")}</th>
                  <th scope="col" className="end">{t("f_amount")}</th>
                </tr>
              </thead>
              <tbody>
                {page.results.map((p) => {
                  const back = p.type === "refund";
                  return (
                    <tr key={p.objectId}>
                      <th scope="row" className="figure">{f.day((p.processedAt ?? p.createdAt) as When)}</th>
                      <td>{METHODS.includes(p.method as typeof METHODS[number]) ? t(`m_${p.method as typeof METHODS[number]}`) : String(p.method ?? "")}</td>
                      <td>
                        <span className="dash-row">
                          {back ? <Badge tone="warning">{t("refund")}</Badge> : null}
                          {String(p.reason ?? p.transactionId ?? "")}
                        </span>
                      </td>
                      <td className="end figure">{money(Number(p.amount ?? 0) * (back ? -1 : 1), p.currency ?? row.currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            {page.count > page.results.length ? <p className="quiet">{t("andMore", { n: page.count - page.results.length })}</p> : null}
          </>
        )}
      </Loaded>
    </section>
  );
}
