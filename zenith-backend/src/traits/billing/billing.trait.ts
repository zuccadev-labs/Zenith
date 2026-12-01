/**
 * SaaS billing over a payments adapter (Stripe): customers, subscriptions, metered usage, invoices and the provider's webhook.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { BillingAdapter } from "../../adapters/billing/types.ts";
import { createStripeAdapter, StripeError } from "../../adapters/billing/stripe.adapter.ts";
import { createMeter } from "./metering.ts";

/** A verified provider event, as Stripe sends it. */
export interface BillingEvent {
  id: string;
  type: string;
  created?: number;
  livemode?: boolean;
  data?: { object?: Record<string, unknown> };
  [key: string]: unknown;
}

export type BillingEventHandler = (event: BillingEvent) => void | Promise<void>;

const json = (body: unknown, status = 200) => Response.json(body, { status });

const notConfigured = () =>
  json({
    code: 109,
    error: "Billing is not configured (STRIPE_API_KEY and STRIPE_WEBHOOK_SECRET).",
  }, 503);

/** A provider error as Zenith's answer: Stripe's message and code, with a status for our caller. */
function providerError(e: unknown): Response {
  if (e instanceof StripeError) {
    return json({
      code: 143,
      error: e.message,
      provider: { type: e.type, code: e.code, requestId: e.requestId },
    }, e.httpStatus);
  }
  throw e;
}

/**
 * @barrits-trait ZenithBilling
 * @barrits-summary ZenithBilling
 * @barrits-provides billing-routes, billing, billingManager, billing-metering
 * @barrits-consumes db
 * @barrits-state billingAdapter
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const BillingTrait = createTraitDescriptor({
  name: "ZenithBilling",
  provides: ["billing-routes", "billing", "billingManager", "billing-metering"],
  consumes: ["db"],
  state: ["billingAdapter"],
  runtimes: ["deno"],
  summary:
    "SaaS billing over a payments adapter (Stripe): customers, subscriptions, metered usage, invoices and the provider's webhook.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    let adapter: BillingAdapter | null = null;
    const handlers = new Map<string, BillingEventHandler[]>();

    // Usage of every signed-in request (core/server.trait.ts), counted in MongoDB and reported to Stripe
    // (metering.ts). The piece is only composed with `features.saas`, so neither runs without it.
    const meter = createMeter(db, () => adapter);

    const need = (): BillingAdapter => {
      if (!adapter) throw new Error("billing not initialized");
      return adapter;
    };

    const traitApi = {
      get adapter() {
        return adapter;
      },
      /** Installs the payments adapter (the boot does it with Stripe when `features.saas` is on). */
      useAdapter: (a: BillingAdapter | null) => {
        adapter = a;
      },
      /** Same as `useAdapter(createStripeAdapter(…))`. */
      init: async (config: { stripeSecretKey: string; webhookSecret: string | string[] }) => {
        const secrets = Array.isArray(config.webhookSecret)
          ? config.webhookSecret
          : [config.webhookSecret];
        adapter = createStripeAdapter(config.stripeSecretKey, { webhookSecrets: secrets });
        return { initialized: true };
      },
      /** Window length, intervals and Stripe meters of the usage metering (metering.ts). */
      configureMetering: meter.configure,
      /** Installs the usage quota policy (metering.ts, QuotaPolicy); `null` removes it. */
      setQuotaPolicy: meter.setQuotaPolicy,
      /** Usage metering: counting, aggregation in MongoDB and reporting to Stripe. */
      meter,

      /** Runs `handler` for every verified webhook event of `type` (`"*"` for all). */
      onEvent: (type: string, handler: BillingEventHandler) => {
        handlers.set(type, [...(handlers.get(type) ?? []), handler]);
      },

      createCustomer: async (userId: string, email?: string, name?: string) => {
        const customerId = await need().createCustomer(userId, { email, name });
        await db.create("_BillingCustomer", { userId, stripeCustomerId: customerId, email });
        return { customerId, userId };
      },

      createSubscription: (
        customerId: string,
        priceId: string,
        options: { trialDays?: number } = {},
      ) => need().createSubscription(customerId, priceId, options),

      /** Usage of a metered price: one Stripe billing meter event (`eventName` is the meter's). */
      recordUsage: (
        customerId: string,
        eventName: string,
        quantity: number,
        options: { timestamp?: number; identifier?: string } = {},
      ) => need().reportUsage(customerId, eventName, quantity, options),

      listInvoices: (customerId: string) => need().listInvoices(customerId),

      /**
       * Handles a webhook delivery. The signature is checked on the raw body before anything else.
       * Each event runs its handlers once: a repeated `id` (Stripe retries) is acknowledged without
       * running them again. A failing handler answers 500 and Stripe retries later.
       */
      handleWebhook: async (rawBody: string, signature: string | null): Promise<Response> => {
        if (!adapter) return notConfigured();
        if (!signature || !(await adapter.verifyWebhookSignature(rawBody, signature))) {
          return json({ code: 143, error: "Invalid webhook signature." }, 400);
        }
        let event: BillingEvent;
        try {
          event = JSON.parse(rawBody);
        } catch {
          return json({ code: 107, error: "The webhook body is not JSON." }, 400);
        }
        if (typeof event?.id !== "string" || typeof event?.type !== "string") {
          return json({ code: 107, error: "The webhook event has no id or type." }, 400);
        }
        if (await db.findOne("_BillingEvent", { eventId: event.id })) {
          return json({ received: true, duplicate: true });
        }
        for (const h of [...(handlers.get(event.type) ?? []), ...(handlers.get("*") ?? [])]) {
          await h(event);
        }
        await db.create("_BillingEvent", {
          eventId: event.id,
          type: event.type,
          livemode: !!event.livemode,
          eventCreated: event.created,
        });
        return json({ received: true });
      },
    };

    const billing_routes = [
      {
        method: "POST" as const,
        path: "/billing/customers",
        _openapi: { summary: "Create a Stripe customer for a user" },
        handler: async (req: Request) => {
          if (!adapter) return notConfigured();
          const body = await req.json().catch(() => ({})) as {
            userId?: string;
            email?: string;
            name?: string;
          };
          if (!body.userId) return json({ code: 142, error: "userId is required." }, 400);
          try {
            return json(await traitApi.createCustomer(body.userId, body.email, body.name), 201);
          } catch (e) {
            return providerError(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/billing/subscriptions",
        _openapi: { summary: "Subscribe a Stripe customer to a price" },
        handler: async (req: Request) => {
          if (!adapter) return notConfigured();
          const body = await req.json().catch(() => ({})) as {
            customerId?: string;
            priceId?: string;
            trialDays?: number;
          };
          if (!body.customerId || !body.priceId) {
            return json({ code: 142, error: "customerId and priceId are required." }, 400);
          }
          try {
            const sub = await traitApi.createSubscription(body.customerId, body.priceId, {
              trialDays: body.trialDays,
            });
            return json(sub, 201);
          } catch (e) {
            return providerError(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/billing/webhook",
        // Stripe calls it without Zenith credentials: the Stripe-Signature header is the authentication.
        access: "public" as const,
        _openapi: { summary: "Receive Stripe webhook events (Stripe-Signature verified)" },
        handler: async (req: Request) =>
          await traitApi.handleWebhook(await req.text(), req.headers.get("stripe-signature")),
      },
    ];

    return {
      "billing-routes": billing_routes,
      "billing": traitApi,
      "billingManager": traitApi,
      "billing-metering": meter,
    };
  },
});
