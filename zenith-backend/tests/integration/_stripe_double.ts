// deno-lint-ignore-file no-explicit-any
/** Stripe, as much of it as the panel asks for. `waitMs` is what it takes to answer. */
export function stripe(waitMs = 0) {
  const calls: string[] = [];
  const subs = new Map<string, Record<string, any>>();
  /** What was given back of the only invoice there is. */
  let refunded = 0;
  const end = Math.floor(Date.now() / 1000) + 86_400 * 30;
  const price = (id: string, name: string, extra = {}) => ({
    id,
    unit_amount: 2900,
    currency: "eur",
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
    product: { name, active: true },
    ...extra,
  });
  const answer = (method: string, path: string, form: URLSearchParams): [number, unknown] => {
    if (path === "/v1/prices") {
      return [200, {
        data: [
          price("price_team", "Team"),
          price("price_pro", "Pro", { unit_amount: 5900 }),
          price("price_old", "Old", { product: { active: false } }),
        ],
      }];
    }
    if (path === "/v1/customers") return [200, { id: `cus_${calls.length}` }];
    if (path === "/v1/invoices") {
      return [200, {
        data: [{
          id: "in_1",
          status: "paid",
          currency: "eur",
          amount_due: 2900,
          amount_paid: 2900,
          post_payment_credit_notes_amount: refunded,
          created: end - 86_400 * 30,
          hosted_invoice_url: "https://invoice.example.test/in_1",
        }],
      }];
    }
    if (path === "/v1/subscriptions" && method === "GET") {
      return [200, { data: [...subs.values()].filter((s) => s.customer === form.get("customer")) }];
    }
    if (path === "/v1/subscriptions") {
      if (form.get("items[0][price]") !== "price_team") {
        return [400, { error: { type: "invalid_request_error", message: "No such price." } }];
      }
      const id = `sub_${subs.size + 1}`;
      subs.set(id, {
        id,
        status: "active",
        customer: form.get("customer"),
        items: { data: [{ id: `si_${id}`, price: { id: "price_team" }, current_period_end: end }] },
      });
      return [200, subs.get(id)];
    }
    if (path === "/v1/credit_notes") {
      refunded += Number(form.get("refund_amount"));
      return [200, { id: `cn_${refunded}` }];
    }
    const sub = subs.get(path.split("/").at(-1)!);
    const to = form.get("items[0][price]");
    if (sub && to) {
      if (to === "price_declined") {
        return [402, { error: { type: "card_error", message: "Your card was declined." } }];
      }
      const { items: { data: [item] } } = sub;
      // As Stripe does: without the id of the item, the price is one more.
      if (form.get("items[0][id]") !== item.id) sub.items.data.push({ ...item, price: { id: to } });
      else item.price.id = to;
    }
    return sub ? [200, sub] : [404, { error: { message: "No such subscription." } }];
  };
  const fetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    const { pathname, search } = new URL(String(url));
    calls.push(`${init.method} ${pathname} ${init.body ?? ""}`);
    const form = new URLSearchParams(String(init.body ?? search));
    if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
    const [status, body] = answer(init.method ?? "GET", pathname, form);
    return Response.json(body, { status });
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}
