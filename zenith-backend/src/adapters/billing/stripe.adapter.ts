/**
 * @module @zenith/adapters/billing/stripe
 *
 * Stripe client over `fetch`, against the REST API (https://docs.stripe.com/api), without the npm SDK:
 *
 * - Bodies are `application/x-www-form-urlencoded` with Stripe's bracket notation
 *   (`metadata[userId]=…`, `items[0][price]=…`); the key goes as `Authorization: Bearer`.
 * - `Stripe-Version` is pinned ({@link STRIPE_API_VERSION}), so an account upgrade does not change
 *   the shape of the responses under us.
 * - Every POST carries an `Idempotency-Key`. A network error, a 409, a 429 or a 5xx is retried with
 *   the same key (exponential backoff), so a retry never creates a second customer or charge. Stripe's
 *   `Stripe-Should-Retry` header wins when present.
 * - Each attempt has a timeout (20 s by default). Errors become {@link StripeError}, with Stripe's
 *   `type`, `code` and request id, and an HTTP status for Zenith's own answer ({@link StripeError.httpStatus}).
 *
 * Webhooks are verified with Stripe's scheme ({@link verifyStripeSignature}).
 */
import { hmacSha256Hex, randomHex, timingSafeEqual } from "../../core/crypto.ts";
import type { BillingAdapter, BillingInvoice, BillingPrice } from "./types.ts";

/** The Stripe API version this client is written against. */
export const STRIPE_API_VERSION = "2025-09-30.clover";
export const STRIPE_API_BASE = "https://api.stripe.com";
/** Tolerance between a webhook's signed timestamp and our clock (Stripe's default). */
export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 2;

type FormValue = string | number | boolean | null | undefined | FormObject | FormValue[];
interface FormObject {
  [key: string]: FormValue;
}

/** Stripe's form encoding: nested objects and arrays in bracket notation; `undefined` is left out. */
export function encodeStripeForm(params: FormObject): string {
  const out = new URLSearchParams();
  const walk = (prefix: string, value: FormValue) => {
    if (value === undefined) return;
    if (value === null) {
      out.append(prefix, ""); // Stripe's way to unset a field
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(`${prefix}[${i}]`, v));
    } else if (typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(prefix ? `${prefix}[${k}]` : k, v);
    } else {
      out.append(prefix, String(value));
    }
  };
  walk("", params);
  return out.toString();
}

/** A failed call to Stripe. `httpStatus` is what Zenith answers its own caller. */
export class StripeError extends Error {
  override name = "StripeError";
  constructor(
    message: string,
    /** Stripe's HTTP status; 0 for a network error or a timeout. */
    readonly status: number,
    /** Stripe's error type (`card_error`, `invalid_request_error`, `api_error`…), or `network_error`. */
    readonly type: string,
    readonly code?: string,
    readonly requestId?: string,
  ) {
    super(message);
  }

  /**
   * The status for Zenith's response: a declined card is 402 and a bad request 400 (the caller's
   * data); a wrong key (401/403) is our configuration, so 502; rate limits 503; network 504.
   */
  get httpStatus(): number {
    if (this.status === 0) return 504;
    if (this.status === 402) return 402;
    if (this.status === 401 || this.status === 403) return 502;
    if (this.status === 404) return 404;
    if (this.status === 429) return 503;
    if (this.status >= 500) return 502;
    return 400;
  }
}

export interface StripeClientOptions {
  apiKey: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** Per-attempt timeout. Default 20 000 ms. */
  timeoutMs?: number;
  /** Retries after the first attempt. Default 2. */
  maxRetries?: number;
  /** Default {@link STRIPE_API_BASE}. */
  baseUrl?: string;
  /** Wait before retry `n` (0-based). Default 500 ms × 2^n; injectable for tests. */
  backoffMs?: (attempt: number) => number;
}

/** What a Stripe list endpoint returns. */
export interface StripeList<T> {
  object: "list";
  data: T[];
  has_more: boolean;
}

// deno-lint-ignore no-explicit-any
type StripeObject = Record<string, any>;

/** A minimal Stripe client: the calls BillingTrait makes, plus `request` for anything else. */
export function createStripeClient(opts: StripeClientOptions) {
  if (!opts.apiKey) throw new Error("Stripe: an API key is required.");
  const doFetch = opts.fetch ?? fetch;
  const base = (opts.baseUrl ?? STRIPE_API_BASE).replace(/\/+$/, "");
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const backoff = opts.backoffMs ?? ((n: number) => 500 * 2 ** n);

  async function request<T = StripeObject>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params: FormObject = {},
    options: { idempotencyKey?: string } = {},
  ): Promise<T> {
    const form = encodeStripeForm(params);
    const url = method === "POST" || !form ? `${base}${path}` : `${base}${path}?${form}`;
    const headers: Record<string, string> = {
      "Authorization": `Bearer ${opts.apiKey}`,
      "Stripe-Version": STRIPE_API_VERSION,
      "Accept": "application/json",
    };
    if (method === "POST") {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      headers["Idempotency-Key"] = options.idempotencyKey ?? `zenith-${randomHex(16)}`;
    }

    let last: StripeError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, backoff(attempt - 1)));
      let res: Response;
      try {
        res = await doFetch(url, {
          method,
          headers,
          body: method === "POST" ? form : undefined,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        const timedOut = e instanceof DOMException && e.name === "TimeoutError";
        last = new StripeError(
          timedOut
            ? `Stripe did not answer within ${timeoutMs} ms.`
            : `Stripe is unreachable: ${(e as Error).message}`,
          0,
          "network_error",
        );
        continue; // same idempotency key: safe to retry
      }
      const requestId = res.headers.get("request-id") ?? undefined;
      const text = await res.text();
      let body: StripeObject = {};
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        body = {};
      }
      if (res.ok) return body as T;

      const err = body.error ?? {};
      last = new StripeError(
        String(err.message ?? `Stripe answered ${res.status}.`),
        res.status,
        String(err.type ?? "api_error"),
        err.code ? String(err.code) : undefined,
        requestId,
      );
      const hint = res.headers.get("stripe-should-retry");
      const retryable = hint !== null
        ? hint === "true"
        : res.status === 409 || res.status === 429 || res.status >= 500;
      if (!retryable) throw last;
    }
    throw last!;
  }

  return {
    request,
    customers: {
      create: (
        params: { email?: string; name?: string; metadata?: Record<string, string> },
        options?: { idempotencyKey?: string },
      ) => request("POST", "/v1/customers", params as FormObject, options),
      retrieve: (id: string) => request("GET", `/v1/customers/${encodeURIComponent(id)}`),
    },
    subscriptions: {
      create: (
        params: { customer: string; items: { price: string }[]; trial_period_days?: number },
        options?: { idempotencyKey?: string },
      ) => request("POST", "/v1/subscriptions", params as unknown as FormObject, options),
      list: (params: { customer: string; limit?: number }) =>
        request<StripeList<StripeObject>>("GET", "/v1/subscriptions", params),
      retrieve: (id: string) => request("GET", `/v1/subscriptions/${encodeURIComponent(id)}`),
      update: (id: string, params: FormObject) =>
        request("POST", `/v1/subscriptions/${encodeURIComponent(id)}`, params),
    },
    prices: {
      list: (params: { active: boolean; type: "recurring"; limit: number; expand: string[] }) =>
        request<StripeList<StripeObject>>("GET", "/v1/prices", params),
    },
    paymentIntents: {
      create: (params: FormObject, options?: { idempotencyKey?: string }) =>
        request("POST", "/v1/payment_intents", params, options),
    },
    invoices: {
      list: (params: { customer: string; limit?: number }) =>
        request<StripeList<StripeObject>>("GET", "/v1/invoices", params),
    },
    creditNotes: {
      create: (params: { invoice: string; amount: number; refund_amount: number }) =>
        request("POST", "/v1/credit_notes", params),
    },
    meterEvents: {
      create: (
        params: {
          event_name: string;
          payload: { stripe_customer_id: string; value: string };
          identifier?: string;
          timestamp?: number;
        },
        options?: { idempotencyKey?: string },
      ) => request("POST", "/v1/billing/meter_events", params as unknown as FormObject, options),
    },
  };
}

export type StripeClient = ReturnType<typeof createStripeClient>;

/** The parts of a `Stripe-Signature` header: `t=<unix seconds>,v1=<hex>,v1=<hex>,v0=…`. */
export function parseStripeSignature(header: string): { timestamp: number; v1: string[] } | null {
  let timestamp: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t" && /^\d+$/.test(value)) timestamp = Number(value);
    else if (key === "v1" && /^[0-9a-f]{64}$/i.test(value)) v1.push(value.toLowerCase());
  }
  return timestamp === null || v1.length === 0 ? null : { timestamp, v1 };
}

/** `t=…,v1=…` for `payload`: what Stripe sends. For tests and local tooling. */
export async function signStripePayload(
  payload: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000),
): Promise<string> {
  return `t=${timestamp},v1=${await hmacSha256Hex(secret, `${timestamp}.${payload}`)}`;
}

/**
 * Stripe's webhook verification: HMAC-SHA256 of `${t}.${rawBody}` with the endpoint secret
 * (`whsec_…`, used as is), compared in constant time with every `v1` of the header. The timestamp
 * must be within `toleranceSeconds` of now (both ways). With several secrets (rotation) any of them
 * may match. Fails closed.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null | undefined,
  secrets: string | readonly string[],
  options: { toleranceSeconds?: number; nowMs?: number } = {},
): Promise<boolean> {
  const keys = (typeof secrets === "string" ? [secrets] : secrets).filter(Boolean);
  if (!header || keys.length === 0) return false;
  const parsed = parseStripeSignature(header);
  if (!parsed) return false;
  const now = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const tolerance = options.toleranceSeconds ?? STRIPE_WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(now - parsed.timestamp) > tolerance) return false;

  const enc = new TextEncoder();
  const candidates = parsed.v1.map((s) => enc.encode(s));
  let ok = false;
  for (const secret of keys) {
    const expected = enc.encode(await hmacSha256Hex(secret, `${parsed.timestamp}.${rawBody}`));
    // No short-circuit: timing does not tell which signature or secret matched.
    for (const c of candidates) ok = timingSafeEqual(expected, c) || ok;
  }
  return ok;
}

/** Since 2025-03-31 the billing period lives on each item, not on the subscription. */
function periodEnd(sub: StripeObject): Date | null {
  const end = sub.items?.data?.[0]?.current_period_end ?? sub.current_period_end;
  return typeof end === "number" ? new Date(end * 1000) : null;
}

export interface StripeAdapterOptions extends Omit<StripeClientOptions, "apiKey"> {
  /** Endpoint secrets (`whsec_…`) of the webhook; several during a rotation. */
  webhookSecrets?: readonly string[];
}

/**
 * The Stripe {@link BillingAdapter}: customers, subscriptions, off-session charges, billing meter
 * events, invoices and webhook verification.
 *
 * @param apiKey Stripe secret key (`sk_live_…`, `sk_test_…` or a restricted `rk_…`)
 */
export function createStripeAdapter(
  apiKey: string,
  options: StripeAdapterOptions = {},
): BillingAdapter & { client: StripeClient } {
  const client = createStripeClient({ ...options, apiKey });
  const secrets = options.webhookSecrets ?? [];

  return {
    client,
    init: async () => {},

    createCustomer: async (userId, data) => {
      const customer = await client.customers.create({
        email: data.email,
        name: data.name,
        metadata: { ...(data.metadata ?? {}), zenithUserId: userId },
      });
      return String(customer.id);
    },

    createSubscription: async (customerId, planId, opts = {}) => {
      const sub = await client.subscriptions.create({
        customer: customerId,
        items: [{ price: planId }],
        trial_period_days: opts.trialDays,
      });
      return {
        subscriptionId: String(sub.id),
        status: String(sub.status),
        currentPeriodEnd: periodEnd(sub),
      };
    },

    cancelSubscription: async (subscriptionId) => {
      const sub = await client.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
      return { status: String(sub.status), currentPeriodEnd: periodEnd(sub) };
    },

    changePrice: async (subscriptionId, priceId) => {
      const now = await client.subscriptions.retrieve(subscriptionId);
      const items: StripeObject[] = now.items?.data ?? [];
      if (items.length !== 1) {
        throw new StripeError(
          "This subscription has several prices: change it in Stripe.",
          400,
          "invalid_request_error",
          "several_prices",
        );
      }
      const sub = await client.subscriptions.update(subscriptionId, {
        // With the id of its item: without it Stripe adds the new price and charges both.
        items: [{
          id: String(items[0].id),
          price: priceId,
          // Stripe goes back to 1 unless it is said again.
          ...(Number(items[0].quantity) > 1 ? { quantity: Number(items[0].quantity) } : {}),
        }],
        // Charged now. Left for the next invoice, somebody who goes from monthly to yearly would not pay for a year.
        proration_behavior: "always_invoice",
        payment_behavior: "error_if_incomplete",
      });
      return { status: String(sub.status), currentPeriodEnd: periodEnd(sub) };
    },

    // A credit note, and not a bare refund: the invoice then says what was given back, and Stripe refuses going over.
    refundInvoice: async (invoiceId, amount) => {
      const note = await client.creditNotes.create({
        invoice: invoiceId,
        amount,
        refund_amount: amount,
      });
      return { refundId: String(note.id) };
    },

    // Without `status`, Stripe leaves out the canceled ones.
    listSubscriptions: async (customerId) =>
      (await client.subscriptions.list({ customer: customerId, limit: 100 })).data,

    listPrices: async (): Promise<BillingPrice[]> => {
      const list = await client.prices.list({
        active: true,
        type: "recurring",
        limit: 100,
        expand: ["data.product"],
      });
      return list.data.filter((p) => p.product?.active !== false).map((p) => ({
        id: String(p.id),
        name: String(p.nickname || p.product?.name || ""),
        amount: typeof p.unit_amount === "number" ? p.unit_amount : null,
        currency: String(p.currency).toUpperCase(),
        interval: p.recurring?.interval ?? "month",
        intervalCount: Number(p.recurring?.interval_count ?? 1),
        metered: p.recurring?.usage_type === "metered",
      }));
    },

    charge: async (customerId, amount, currency, description) => {
      if (!Number.isInteger(amount) || amount <= 0) {
        throw new StripeError(
          "amount must be a positive integer in the currency's minor unit.",
          400,
          "invalid_request_error",
        );
      }
      const customer = await client.customers.retrieve(customerId);
      const paymentMethod = customer.invoice_settings?.default_payment_method;
      if (!paymentMethod) {
        throw new StripeError(
          "The customer has no default payment method to charge.",
          400,
          "invalid_request_error",
          "no_default_payment_method",
        );
      }
      const intent = await client.paymentIntents.create({
        customer: customerId,
        amount,
        currency: currency.toLowerCase(),
        description,
        payment_method: typeof paymentMethod === "string" ? paymentMethod : paymentMethod.id,
        off_session: true,
        confirm: true,
      });
      return String(intent.id);
    },

    reportUsage: async (customerId, metricName, quantity, opts = {}) => {
      const identifier = opts.identifier ?? `zenith-${randomHex(16)}`;
      await client.meterEvents.create({
        event_name: metricName,
        payload: { stripe_customer_id: customerId, value: String(quantity) },
        identifier,
        timestamp: opts.timestamp,
      }, { idempotencyKey: identifier });
    },

    listInvoices: async (customerId, opts = {}): Promise<BillingInvoice[]> => {
      const list = await client.invoices.list({ customer: customerId, limit: opts.limit ?? 10 });
      return list.data.map((i) => ({
        id: String(i.id),
        status: i.status ?? null,
        currency: String(i.currency),
        amountDue: Number(i.amount_due ?? 0),
        amountPaid: Number(i.amount_paid ?? 0),
        amountRefunded: Number(i.post_payment_credit_notes_amount ?? 0),
        created: Number(i.created ?? 0),
        hostedInvoiceUrl: i.hosted_invoice_url ?? null,
      }));
    },

    verifyWebhookSignature: (payload, signature) =>
      verifyStripeSignature(payload, signature, secrets),
  };
}

/** What `features.saas` needs from the environment. */
export interface StripeEnv {
  apiKey?: string;
  webhookSecret?: string;
}

/**
 * Decides how billing boots. Production without `STRIPE_API_KEY` or `STRIPE_WEBHOOK_SECRET` throws:
 * a payments layer without its key, or a webhook nobody can verify, is not something to discover
 * later. In development it returns `null` (billing stays off and its routes answer 503) and warns.
 * `STRIPE_WEBHOOK_SECRET` may hold several secrets separated by commas (rotation).
 */
export function resolveStripeConfig(
  env: StripeEnv,
  production: boolean,
  warn: (m: string) => void = console.warn,
): { apiKey: string; webhookSecrets: string[] } | null {
  const apiKey = env.apiKey?.trim();
  const webhookSecrets = (env.webhookSecret ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const missing = [
    ...(apiKey ? [] : ["STRIPE_API_KEY"]),
    ...(webhookSecrets.length ? [] : ["STRIPE_WEBHOOK_SECRET"]),
  ];
  if (missing.length === 0) return { apiKey: apiKey!, webhookSecrets };
  if (production) {
    throw new Error(
      `[ZenithBoot] features.saas needs ${missing.join(" and ")} in production.`,
    );
  }
  warn(
    `[ZenithBoot] features.saas: ${
      missing.join(" and ")
    } not set, billing is off (its routes answer 503).`,
  );
  return null;
}
