/** What can be done with a record besides changing its fields: each step says what it does before doing it. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Alert, Button, Field, Input, Radio, RadioGroup, useToast } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { permissionsAtom, zenithAtom } from "../state";
import { Figure } from "../ui/Figure";
import { useLinks } from "../ui/links";
import { useTask } from "../ui/use-task";
import { type Book, BOOKS, routeOf } from "./definitions";
import { mayManage, mayRead, nameOf, type Row } from "./state";
import { Ask } from "./Ask";
import { PaymentStep, RefundStep, SendStep } from "./Billing";
import { MAIN, placesAtom } from "./warehouses";
import { PlaceSelect } from "./Stock";
import { bookTexts } from "./texts";
import { RecordForm } from "./RecordForm";

function StockStep({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const t = bookTexts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const places = useAtomValue(placesAtom).data ?? [];
  const reloadPlaces = useSetAtom(placesAtom);
  const [warehouse, setWarehouse] = useState(MAIN);
  const there = places.length ? places.find((p) => p.warehouse.objectId === warehouse)?.quantity ?? 0 : Number(row.stockQty ?? 0);
  const [way, setWay] = useState("in");
  const [units, setUnits] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const wrong = !units ? t("requiredField") : way === "out" && units > there ? t("tooManyThere", { n: f.number(there) }) : undefined;
  return (
    <Ask
      title={t("moveStock")}
      hint={t("moveStockHint", { n: f.number(Number(row.stockQty ?? 0)) })}
      action={t("save")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!units || wrong || !reason.trim()) return;
        const now = await zenith.call<Row>(`${routeOf(BOOKS.products, row.objectId)}/stock`, {
          method: "POST",
          body: { change: way === "in" ? units : -units, reason: reason.trim(), ...(places.length ? { warehouseId: warehouse } : {}) },
        });
        reloadPlaces();
        toast({ title: t("stockMoved", { n: f.number(Number(now.stockQty)) }), intent: "success" });
        onDone();
      }}
    >
      {places.length
        ? (
          <Field label={t("f_warehouse")} required>
            <PlaceSelect name="warehouse" places={places} value={warehouse} onChange={setWarehouse} withStock />
          </Field>
        )
        : null}
      <RadioGroup
        aria-label={t("moveStock")}
        value={way}
        onValueChange={setWay}
      >
        <Radio value="in">{t("stockIn")}</Radio>
        <Radio value="out">{t("stockOut")}</Radio>
      </RadioGroup>
      <Field label={t("units")} required error={tried ? wrong : undefined}>
        <Figure kind="units" name="units" value={units} onChange={setUnits} invalid={tried && !!wrong} />
      </Field>
      <Field label={t("reason")} hint={t("reasonHint")} required error={tried && !reason.trim() ? t("requiredField") : undefined}>
        <Input name="reason" maxLength={300} value={reason} autoComplete="off" onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Ask>
  );
}

function ConvertStep({ row, onClose }: { row: Row; onClose: () => void }) {
  const t = bookTexts.useText();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [name, setName] = useState(nameOf(row.contact, row.names));
  const [tried, setTried] = useState(false);
  return (
    <Ask
      title={t("convert")}
      hint={t("convertHint")}
      action={t("convert")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!name.trim()) return;
        const { deal } = await zenith.call<{ deal: Row }>(`${routeOf(BOOKS.leads, row.objectId)}/convert`, {
          method: "POST",
          body: { dealTitle: name.trim() },
        });
        toast({ title: t("converted"), intent: "success" });
        links.go(`deals/${encodeURIComponent(deal.objectId)}`);
      }}
    >
      <Field label={t("dealName")} required error={tried && !name.trim() ? t("requiredField") : undefined}>
        <Input name="dealTitle" maxLength={200} value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </Field>
    </Ask>
  );
}

interface Step {
  id: string;
  label: string;
  /** Asked first when it cannot be undone. */
  hint?: string;
  danger?: boolean;
  primary?: boolean;
  route: string;
  /** The record itself is changed, without a route of its own. */
  put?: boolean;
  body?: Record<string, unknown>;
  done: string;
}

/** The steps this record can take now. */
export function Steps({ book, row, onDone }: { book: Book; row: Row; onDone: () => void }) {
  const t = bookTexts.useText();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const permissions = useAtomValue(permissionsAtom);
  const [asking, setAsking] = useState<string | null>(null);
  const status = String(row.status ?? "");
  const held = Number(row.paidAmount ?? 0) > Number(row.refundedAmount ?? 0);
  const steps: Step[] = [];
  const to = (id: string, status: string, label: string, done: string, more: Partial<Step> = {}): Step => ({
    id,
    label,
    done,
    route: "status",
    body: { status },
    ...more,
  });
  if (book.id === "leads" && !["won", "lost"].includes(String(row.stage))) {
    steps.push(
      { id: "qualify", label: t("score"), route: "qualify", done: "" },
    );
  }
  if (book.id === "warehouses" && !row.isDefault) {
    steps.push(
      status === "inactive"
        ? to("on", "active", t("switchOn"), t("switchedOnNow"), { put: true, primary: true })
        : to("off", "inactive", t("switchOff"), t("switchedOffNow"), { put: true, hint: t("switchOffHint"), danger: true }),
    );
  }
  if (book.id === "orders") {
    const sale = row.type === "sale";
    const place = nameOf(row.warehouse, row.names);
    if (status === "draft") steps.push(to("approve", "approved", t("approve"), t("approved"), { primary: true }));
    if (status === "approved") {
      steps.push(
        {
          id: "fulfil",
          label: t(sale ? "fulfilSale" : "fulfilPurchase"),
          hint: place ? t(sale ? "fulfilSaleFrom" : "fulfilPurchaseInto", { place }) : t(sale ? "fulfilSaleHint" : "fulfilPurchaseHint"),
          primary: true,
          route: "fulfill",
          done: t("fulfilled"),
        },
        to("draft", "draft", t("backToDraft"), t("backToDraftDone")),
      );
    }
    if (status === "draft" || status === "approved") {
      steps.push(to("cancel", "cancelled", t("cancelOrder"), t("cancelledOrder"), { hint: t("cancelOrderHint"), danger: true }));
    }
  }
  if (book.id === "invoices") {
    if (status === "draft") steps.push({ ...to("send", "sent", t("markSent"), "", { primary: true }), hint: t("markSentHint") });
    if (status === "sent") steps.push(to("late", "overdue", t("markOverdue"), t("markedOverdue")));
    // What was paid of it is given back first.
    if (["draft", "sent", "overdue"].includes(status) && !held) {
      steps.push(to("cancel", "cancelled", t("cancelInvoice"), t("cancelledInvoice"), { hint: t("cancelInvoiceHint"), danger: true }));
    }
  }
  const take = async (step: Step) => {
    const answer = await zenith.call<Record<string, unknown>>(step.put ? routeOf(book, row.objectId) : `${routeOf(book, row.objectId)}/${step.route}`, {
      method: step.put ? "PUT" : "POST",
      ...(step.body ? { body: step.body } : {}),
    });
    toast({ title: step.done || t("scored", { score: Number(answer.score) }), intent: "success" });
    setAsking(null);
    onDone();
  };
  const now = useTask(take);
  if (!mayManage(permissions, book)) return null;
  const asked = steps.find((s) => s.id === asking);
  const close = () => setAsking(null);
  const done = () => {
    close();
    onDone();
  };
  return (
    <>
      {now.error ? <Alert tone="danger" role="alert">{now.error}</Alert> : null}
      {book.id === "leads" && !["won", "lost"].includes(String(row.stage))
        ? <Button variant="primary" onClick={() => setAsking("convert")}>{t("convert")}</Button>
        : null}
      {book.id === "products" ? <Button variant="primary" onClick={() => setAsking("stock")}>{t("moveStock")}</Button> : null}
      {book.id === "invoices" && ["sent", "overdue"].includes(status)
        ? <Button variant="primary" onClick={() => setAsking("pay")}>{t("recordPayment")}</Button>
        : null}
      {steps.map((s) => (
        <Button
          key={s.id}
          variant={s.primary ? "primary" : "secondary"}
          disabled={now.busy}
          onClick={() => s.hint ? setAsking(s.id) : void now.start(s)}
        >
          {s.label}
        </Button>
      ))}
      {book.id === "orders" && row.type === "sale" && ["approved", "fulfilled"].includes(status) && row.account &&
          mayRead(permissions, BOOKS.accounts)
        ? <Button onClick={() => setAsking("invoice")}>{t("invoiceIt")}</Button>
        : null}
      {book.id === "invoices" && held ? <Button onClick={() => setAsking("refund")}>{t("recordRefund")}</Button> : null}
      {asking === "send" ? <SendStep row={row} onClose={close} onDone={done} /> : null}
      {asking === "refund" ? <RefundStep row={row} onClose={close} onDone={done} /> : null}
      {asked && asked.id !== "send" ? <Ask title={asked.label} hint={asked.hint} action={asked.label} danger={asked.danger} run={() => take(asked)} onClose={close} /> : null}
      {asking === "convert" ? <ConvertStep row={row} onClose={close} /> : null}
      {asking === "stock" ? <StockStep row={row} onClose={close} onDone={done} /> : null}
      {asking === "pay" ? <PaymentStep row={row} onClose={close} onDone={done} /> : null}
      {asking === "invoice"
        ? (
          <RecordForm
            book={BOOKS.invoices}
            start={{
              account: row.account,
              order: { className: BOOKS.orders.className, objectId: row.objectId },
              currency: row.currency,
              lines: (row.items as Record<string, unknown>[]).map((i) => ({ description: i.name, qty: i.qty, price: i.price, tax: i.tax })),
            }}
            names={{ ...row.names, [BOOKS.orders.className]: { [row.objectId]: String(row.number ?? "") } }}
            onClose={close}
            onDone={(invoice) => links.go(`invoices/${encodeURIComponent(invoice.objectId)}`)}
          />
        )
        : null}
    </>
  );
}
