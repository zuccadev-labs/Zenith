/**
 * @module @zenith/traits/erp/erp-money
 *
 * What an invoice has been paid, what was given back and what is still owed. The sums live in the invoice and change
 * in one conditional write, so two payments at once never go over what is owed nor two refunds over what was paid.
 * Each one leaves its `Payment`: it is written first, as `recording`, the invoice names it in the same write that
 * counts it (`lastPayment`), and only then is it `completed`. One left in `recording` by a process that died is
 * either named by the invoice (it counts, and the next step completes it) or it is not (it never counted, and it is
 * not listed).
 */
import { ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { conflict } from "./erp-stock.ts";

type Doc = Record<string, any>;

export const PAYMENT_METHODS = ["bank_transfer", "card", "cash", "crypto"] as const;
const AMOUNT = { type: "number", min: 0.01, max: 1e12 } as const;
export const PAYMENT_RULES: FieldRules = {
  method: { type: "enum", values: PAYMENT_METHODS },
  amount: AMOUNT,
  transactionId: { type: "string", max: 200, nullable: true },
};
export const REFUND_RULES: FieldRules = {
  method: { type: "enum", values: PAYMENT_METHODS },
  amount: AMOUNT,
  reason: { type: "string", max: 300 },
  stillOwed: { type: "boolean" },
  transactionId: { type: "string", max: 200, nullable: true },
};

const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);
const money = (c: number) => c / 100;

/** The sums of an invoice, in cents. One marked as paid before partial payments existed was paid whole. */
export function sumsOf(invoice: Doc) {
  const total = cents(invoice.total);
  const paid = invoice.paidAmount == null && invoice.status === "paid"
    ? total
    : cents(invoice.paidAmount);
  const refunded = cents(invoice.refundedAmount), waived = cents(invoice.waivedAmount);
  return {
    paid,
    refunded,
    waived,
    /** What the business still has of it: the most that can be given back. */
    held: paid - refunded,
    pending: invoice.status === "cancelled" ? 0 : Math.max(0, total - paid + refunded - waived),
  };
}

/** The invoice with what is paid, given back and pending, whatever it was stored with. */
export function withSums<T extends Doc>(invoice: T): T & Doc {
  const { paid, refunded, pending } = sumsOf(invoice);
  return {
    ...invoice,
    paidAmount: money(paid),
    refundedAmount: money(refunded),
    pendingAmount: money(pending),
  };
}

/** The invoice is still as it was read: nobody paid, refunded, moved or changed it since. */
export const asRead = (i: Doc): Doc => ({
  status: i.status,
  total: i.total ?? null,
  paidAmount: i.paidAmount ?? null,
  refundedAmount: i.refundedAmount ?? null,
});

export interface MoneyDeps {
  db: any;
  events: any;
  create: (cls: string, doc: Doc) => Promise<Doc>;
  audit: (
    action: string,
    id: string,
    cls: string,
    user: any,
    prev?: unknown,
    next?: unknown,
  ) => void;
  /** Sends a draft, that takes its number. */
  send: (invoice: Doc, user: any) => Promise<unknown>;
}

export function erpMoney({ db, events, create, audit, send }: MoneyDeps) {
  const read = async (id: string): Promise<Doc> => {
    const invoice = await db.read("Invoice", id);
    if (!invoice) throw ZenithErrors.notFound("Invoice", id);
    return invoice;
  };
  const complete = (paymentId: string) =>
    db.updateIf("Payment", paymentId, { status: "recording" }, { status: "completed" });

  /** Counts `amount` cents in the invoice, with the payment behind it; `recorded` is one that exists already. */
  const move = async (
    id: string,
    type: "payment" | "refund",
    ask: { amount?: number; doc: Doc; stillOwed?: boolean; recorded?: string; user?: any },
  ): Promise<Doc> => {
    let amount = ask.amount === undefined ? undefined : cents(ask.amount);
    if (amount !== undefined && Math.abs(ask.amount! * 100 - amount) > 1e-4) {
      throw ZenithErrors.validationFailed("amount takes two decimals at most.");
    }
    const at = new Date().toISOString();
    let payment = ask.recorded;
    try {
      for (let attempt = 0; attempt < 50; attempt++) {
        const invoice = await read(id);
        const s = sumsOf(invoice);
        const from = String(invoice.status);
        if (type === "payment") {
          if (from !== "sent" && from !== "overdue") {
            throw conflict(
              `It is ${from}: only an invoice that was sent can be paid.`,
              "wrong_state",
              {
                status: from,
              },
            );
          }
          amount ??= s.pending;
          if (amount > s.pending) {
            throw conflict(`Only ${money(s.pending)} is pending.`, "over_pending", {
              pending: money(s.pending),
            });
          }
        } else {
          if (!["sent", "overdue", "paid"].includes(from)) {
            throw conflict(`It is ${from}: there is nothing to give back.`, "wrong_state", {
              status: from,
            });
          }
          amount ??= s.held;
          if (!s.held || amount > s.held) {
            throw conflict(`Only ${money(s.held)} can be given back.`, "over_held", {
              held: money(s.held),
            });
          }
        }
        payment ??= (await create("Payment", {
          ...ask.doc,
          type,
          amount: money(amount),
          currency: invoice.currency ?? null,
          invoice: { __type: "Pointer", className: "Invoice", objectId: id },
          status: "recording",
          processedAt: at,
          ACL: {},
        })).objectId;
        // The one before is complete before the invoice stops naming it.
        if (invoice.lastPayment) await complete(invoice.lastPayment);
        const next: Doc = {
          paidAmount: money(s.paid + (type === "payment" ? amount : 0)),
          refundedAmount: money(s.refunded + (type === "refund" ? amount : 0)),
          waivedAmount: money(s.waived + (type === "refund" && !ask.stillOwed ? amount : 0)),
          lastPayment: payment,
        };
        const { pending } = sumsOf({ ...invoice, ...next });
        next.status = pending === 0 ? "paid" : from === "paid" ? "sent" : from;
        if (next.status !== from) next.paidAt = next.status === "paid" ? at : null;
        if (!(await db.updateIf("Invoice", id, asRead(invoice), next))) {
          // Somebody else moved it: read again, after a moment so that not all of them ask at once.
          await new Promise((r) => setTimeout(r, Math.random() * 10));
          continue;
        }
        await complete(payment!);
        const after = withSums(await read(id));
        const whole = type === "payment" && next.status === "paid";
        audit(
          type === "refund" ? "INVOICE_REFUNDED" : whole ? "INVOICE_PAID" : "INVOICE_PAYMENT",
          id,
          "Invoice",
          ask.user,
          { status: from, paidAmount: money(s.paid), refundedAmount: money(s.refunded) },
          {
            status: next.status,
            paidAmount: next.paidAmount,
            refundedAmount: next.refundedAmount,
            amount: money(amount),
            paymentId: payment,
            ...(ask.doc.method ? { method: ask.doc.method } : {}),
            ...(ask.doc.reason ? { reason: ask.doc.reason } : {}),
          },
        );
        const event = { invoiceId: id, paymentId: payment, amount: money(amount) };
        events?.emit?.(
          type === "refund" ? "ERP.invoiceRefunded" : "ERP.invoicePayment",
          event,
        );
        if (whole) events?.emit?.("ERP.invoicePaid", { invoiceId: id, paymentId: payment });
        return after;
      }
      throw conflict("Somebody changes it at the same time: try again.", "changed_meanwhile");
    } catch (e) {
      if (payment && !ask.recorded) await forget(id, payment);
      throw e;
    }
  };

  /** Takes away a payment that was not counted; one the invoice names, or that is complete, did count. */
  const forget = async (id: string, payment: string) => {
    const invoice = await db.read("Invoice", id).catch(() => null);
    if (!invoice || invoice.lastPayment === payment) return;
    const doc = await db.read("Payment", payment).catch(() => null);
    if (doc?.status === "recording") {
      await db.delete("Payment", { objectId: payment }).catch(() => {});
    }
  };

  return {
    /** Without an amount, all that is pending. */
    pay: (id: string, body: unknown, ctx: any) => {
      const { amount, method, transactionId } = pickFields(body, PAYMENT_RULES, ["method"]);
      return move(id, "payment", {
        amount,
        doc: { method, ...(transactionId ? { transactionId } : {}) },
        user: ctx.user,
      });
    },
    /** Gives money back. What was given back is no longer owed, unless `stillOwed` (a payment by mistake). */
    refund: (id: string, body: unknown, ctx: any) => {
      const { amount, method, reason, stillOwed, transactionId } = pickFields(body, REFUND_RULES, [
        "amount",
        "method",
        "reason",
      ]);
      if (!reason.trim()) throw ZenithErrors.validationFailed("reason is required.");
      return move(id, "refund", {
        amount,
        stillOwed,
        doc: { method, reason, ...(transactionId ? { transactionId } : {}) },
        user: ctx.user,
      });
    },
    /**
     * A `Payment` written by hand with the master key, as completed: it is counted once, and never over what is
     * pending.
     */
    recorded: async (paymentId: string, user: any): Promise<void> => {
      const payment = await db.read("Payment", paymentId);
      const id = payment?.invoice?.objectId;
      if (!id || payment.status !== "completed" || payment.type) return;
      if (!(await db.updateIf("Payment", paymentId, { type: null }, { type: "payment" }))) return;
      try {
        const invoice = await read(id);
        if (invoice.status === "draft") await send(invoice, user);
        const amount = Math.min(cents(payment.amount), sumsOf(invoice).pending);
        await move(id, "payment", {
          amount: money(amount),
          doc: { method: payment.method },
          recorded: paymentId,
          user,
        });
      } catch (e) {
        const invoice = await db.read("Invoice", id).catch(() => null);
        if (invoice && invoice.lastPayment !== paymentId) {
          await db.updateIf("Payment", paymentId, {}, { type: null });
        }
        throw e;
      }
    },
    /** The payments and refunds of an invoice, the newest first. */
    where: async (id: string): Promise<Doc> => {
      const invoice = await read(id);
      return {
        "invoice.objectId": id,
        $or: [
          { status: { $ne: "recording" } },
          ...(invoice.lastPayment ? [{ objectId: invoice.lastPayment }] : []),
        ],
      };
    },
  };
}
