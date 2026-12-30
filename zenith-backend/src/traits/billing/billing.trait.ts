/**
 * SaaS billing over a payments adapter (Stripe): customers, subscriptions, metered usage, invoices and the provider's webhook.
 *
 * Subscriptions are mirrored in `_BillingSubscription` (one document per provider subscription: `userId`,
 * `customerId`, `status`, `priceIds`, `currentPeriodEnd`), written when `createSubscription` succeeds and on every
 * verified `customer.subscription.*` webhook event, so other pieces ask `hasActiveSubscription(userId)` without
 * calling the provider. The user comes from `_BillingCustomer` (the customer created by `createCustomer`) or from
 * the subscription's `metadata.userId`.
 */
import { describeAnswers, describeBodies, free, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { BillingAdapter } from "../../adapters/billing/types.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { clientPaging } from "../rest/crud.guard.ts";
import { createStripeAdapter, StripeError } from "../../adapters/billing/stripe.adapter.ts";
import { claimDelivery, whileClaimed } from "../../security/inbound-replay.ts";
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

const SUBSCRIPTIONS = "_BillingSubscription";
/** Provider statuses that entitle the user (Stripe: `active` and `trialing`). */
export const ENTITLING_STATUSES = ["active", "trialing"];
/** Provider statuses a subscription never leaves. */
/** The statuses a subscription does not come back from. */
export const FINAL_STATUSES = ["canceled", "incomplete_expired"];
/** How long a person's turn to be subscribed lasts if its process dies: over what the three calls may take, retries included. */
const SUBSCRIBE_TURN_SECONDS = 300;

/** How long an event stays taken if the process that handles it dies; renewed while the handlers run. */
const EVENT_TURN_SECONDS = 60;

/** A provider subscription object (Stripe's shape), reduced to what `_BillingSubscription` keeps. */
export function subscriptionRecord(sub: Record<string, any>): {
  subscriptionId: string;
  customerId: string;
  status: string;
  priceIds: string[];
  /** Until then it was paid, when the period that follows is not. */
  currentPeriodStart?: string | null;
  currentPeriodEnd: string | null;
  /** When it was over, if it is. */
  endedAt?: string | null;
  /** It ends with the period already paid, and is not charged again. */
  cancelAtPeriodEnd: boolean;
  metadataUserId: string | null;
} | null {
  if (typeof sub?.id !== "string") return null;
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
  if (typeof customer !== "string") return null;
  const items: any[] = Array.isArray(sub.items?.data) ? sub.items.data : [];
  // Since 2025-03-31 the billing period lives on each item, not on the subscription.
  const end = items[0]?.current_period_end ?? sub.current_period_end;
  const start = items[0]?.current_period_start ?? sub.current_period_start;
  const date = (s: unknown) => typeof s === "number" ? new Date(s * 1000).toISOString() : null;
  return {
    subscriptionId: sub.id,
    customerId: customer,
    status: String(sub.status ?? "unknown"),
    priceIds: items.map((i) => i?.price?.id).filter((x) => typeof x === "string"),
    currentPeriodStart: date(start),
    currentPeriodEnd: date(end),
    endedAt: date(sub.ended_at),
    // A cancellation asked for in Stripe's portal may come as a date (`cancel_at`) instead.
    cancelAtPeriodEnd: sub.cancel_at_period_end === true || typeof sub.cancel_at === "number",
    metadataUserId: typeof sub.metadata?.userId === "string" ? sub.metadata.userId : null,
  };
}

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

    /** The adapter, or the refusal a person can read. */
    const ready = (): BillingAdapter => {
      if (!adapter) {
        throw new ZenithError(109, "Billing is not configured (STRIPE_API_KEY).", 503);
      }
      return adapter;
    };
    /** The mirror of a subscription of this app. */
    const known = async (subscriptionId: string) => {
      const seen = await db.findOne(SUBSCRIPTIONS, { subscriptionId });
      if (seen) return seen;
      throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "Subscription not found.", 404);
    };
    const unsupported = () =>
      new ZenithError(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "This payments provider does not do it from here.",
        501,
      );
    const conflict = (msg: string) => new ZenithError(ZenithErrorCode.DUPLICATE_VALUE, msg, 409);
    /** Runs what moves money one at a time for `key`, on any replica. */
    const inTurn = async <T>(kind: string, key: string, busy: string, run: () => Promise<T>) => {
      const turn = await claimDelivery(db, kind, key, { ttlSeconds: SUBSCRIBE_TURN_SECONDS });
      if (!turn) throw conflict(busy);
      try {
        return await run();
      } finally {
        // Not released, it lapses by itself: what was done, or why not, matters more.
        await turn.release().catch((e) =>
          console.warn(`[billing] a turn was not released: ${(e as Error).message}`)
        );
      }
    };
    const need = (): BillingAdapter => {
      if (!adapter) throw new Error("billing not initialized");
      return adapter;
    };

    /**
     * Stores (or updates) the mirror of one provider subscription. `at` is when the provider says it was like that (the
     * event's `created`; 0 for our own creation). Stripe does not promise the order of its events: an older one does not
     * overwrite a newer one, and a finished subscription stays finished, since Stripe never reopens it.
     */
    /** Told the id of each subscription whose mirror changed. One that throws makes the provider send the event again. */
    const followers: Array<(subscriptionId: string) => Promise<void>> = [];
    const tell = async (subscriptionId: string) => {
      for (const follower of followers) await follower(subscriptionId);
    };
    const saveSubscription = async (
      rec: NonNullable<ReturnType<typeof subscriptionRecord>>,
      at: number,
    ) => {
      const customer = await db.findOne("_BillingCustomer", { stripeCustomerId: rec.customerId });
      const userId = customer?.userId ?? rec.metadataUserId;
      const { metadataUserId: _m, ...fields } = rec;
      const data = {
        ...fields,
        ...(userId ? { userId: String(userId) } : {}),
        eventCreated: at,
        syncedAt: new Date().toISOString(),
      };
      for (let i = 0; i < 5; i++) {
        const seen = await db.findOne(SUBSCRIPTIONS, { subscriptionId: rec.subscriptionId });
        if (!seen) {
          await db.upsert(SUBSCRIPTIONS, { subscriptionId: rec.subscriptionId }, data);
          return await tell(rec.subscriptionId);
        }
        if (at < Number(seen.eventCreated ?? 0)) return;
        if (FINAL_STATUSES.includes(seen.status) && !FINAL_STATUSES.includes(rec.status)) return;
        // Two events at once: the one that finds the mirror changed looks again.
        const won = await db.updateIf(SUBSCRIPTIONS, seen.objectId, {
          status: seen.status,
          eventCreated: seen.eventCreated ?? null,
        }, data);
        if (won) return await tell(rec.subscriptionId);
      }
      throw new Error(
        `The mirror of ${rec.subscriptionId} keeps changing; the provider will retry.`,
      );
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
      /** The mirror of a subscription, or null. */
      subscription: (subscriptionId: string) => db.findOne(SUBSCRIPTIONS, { subscriptionId }),
      /** Runs `fn` with the id of each subscription after its mirror changes (licenses follow theirs). */
      onSubscription: (fn: (subscriptionId: string) => Promise<void>) => void followers.push(fn),
      onEvent: (type: string, handler: BillingEventHandler) => {
        handlers.set(type, [...(handlers.get(type) ?? []), handler]);
      },

      createCustomer: async (userId: string, email?: string, name?: string) => {
        const customerId = await need().createCustomer(userId, { email, name });
        await db.create("_BillingCustomer", { userId, stripeCustomerId: customerId, email });
        return { customerId, userId };
      },

      /** Subscribes at the provider and mirrors the subscription in `_BillingSubscription`. */
      createSubscription: async (
        customerId: string,
        priceId: string,
        options: { trialDays?: number } = {},
      ) => {
        const sub = await need().createSubscription(customerId, priceId, options);
        await saveSubscription({
          subscriptionId: sub.subscriptionId,
          customerId,
          status: sub.status,
          priceIds: [priceId],
          currentPeriodEnd: sub.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
          cancelAtPeriodEnd: false,
          metadataUserId: null,
        }, 0);
        return sub;
      },

      /**
       * Whether `userId` has a subscription in an entitling status (`active`, `trialing`) whose period has not
       * ended, by the mirror in `_BillingSubscription`. `priceIds` narrows it to subscriptions to those prices.
       */
      hasActiveSubscription: async (
        userId: string,
        opts: { priceIds?: string[]; now?: Date } = {},
      ): Promise<boolean> => {
        if (typeof userId !== "string" || !userId) return false;
        const at = (opts.now ?? new Date()).getTime();
        const subs: any[] = await db.find(SUBSCRIPTIONS, { userId });
        return subs.some((s) =>
          ENTITLING_STATUSES.includes(s.status) &&
          (!s.currentPeriodEnd || Date.parse(s.currentPeriodEnd) > at) &&
          (!opts.priceIds?.length ||
            (Array.isArray(s.priceIds) &&
              s.priceIds.some((p: string) => opts.priceIds!.includes(p))))
        );
      },

      /** Usage of a metered price: one Stripe billing meter event (`eventName` is the meter's). */
      recordUsage: (
        customerId: string,
        eventName: string,
        quantity: number,
        options: { timestamp?: number; identifier?: string } = {},
      ) => need().reportUsage(customerId, eventName, quantity, options),

      listInvoices: (customerId: string) => need().listInvoices(customerId),

      /** What the operator's team does in `/admin/billing` (traits/admin/admin-customers.ts). */
      team: {
        configured: () => adapter !== null,
        /** A page of the mirror, what changed last above, with the people's names. */
        subscriptions: async (query: Record<string, string>) => {
          const { limit, skip } = clientPaging(query.limit ?? 100, query.skip);
          const where: Record<string, unknown> = {
            ...(query.status ? { status: query.status } : {}),
            ...(query.userId ? { userId: query.userId } : {}),
          };
          const rows: any[] = limit
            ? await db.find(SUBSCRIPTIONS, where, { limit, skip, order: "-syncedAt" })
            : [];
          const ids = [...new Set(rows.map((r) => r.userId).filter(Boolean))];
          const people: any[] = ids.length
            ? await db.find("_User", { objectId: { $in: ids } }, { limit: ids.length })
            : [];
          return {
            results: rows.map((r) => ({
              subscriptionId: r.subscriptionId,
              userId: r.userId ?? null,
              status: r.status,
              priceIds: r.priceIds ?? [],
              currentPeriodEnd: r.currentPeriodEnd ?? null,
              cancelAtPeriodEnd: r.cancelAtPeriodEnd === true,
            })),
            names: Object.fromEntries(
              people.map((p) => [p.objectId, p.username ?? p.email ?? ""]),
            ),
            configured: adapter !== null,
            ...(query.count === "1" ? { count: await db.count(SUBSCRIPTIONS, where) } : {}),
          };
        },
        prices: async () => {
          const a = ready();
          return a.listPrices ? await a.listPrices() : [];
        },
        /**
         * Subscribes a person, who becomes a customer of the provider the first time. One at a time for each person, on
         * any replica: two at once would both find no subscription, and charge twice.
         */
        subscribe: async (userId: string, priceId: string, trialDays?: number) => {
          ready();
          const user = await db.read("_User", userId).catch(() => null);
          if (!user) {
            throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "User not found.", 404);
          }
          const busy =
            "This person's subscriptions are being changed right now. Look at the list in a moment.";
          return await inTurn("billing.subscribe", userId, busy, async () => {
            const customer = await db.findOne("_BillingCustomer", { userId });
            // One the provider made and we never wrote down: the process died, or its answer was lost.
            if (customer && adapter?.listSubscriptions) {
              for (const sub of await adapter.listSubscriptions(customer.stripeCustomerId)) {
                const rec = subscriptionRecord(sub);
                if (rec) await saveSubscription(rec, 0);
              }
            }
            const now: any[] = await db.find(SUBSCRIPTIONS, { userId }, { limit: 1000 });
            if (
              now.some((s) => !FINAL_STATUSES.includes(s.status) && s.priceIds?.includes(priceId))
            ) {
              throw conflict("This person already has a subscription to that price.");
            }
            const customerId = customer?.stripeCustomerId ??
              (await traitApi.createCustomer(userId, user.email, user.username)).customerId;
            return await traitApi.createSubscription(customerId, priceId, { trialDays });
          });
        },
        /** Moves a subscription of this app to another price, which nobody pays twice. */
        changePrice: async (subscriptionId: string, priceId: string) => {
          const a = ready();
          const seen = await known(subscriptionId);
          if (!a.changePrice) throw unsupported();
          const busy =
            "This person's subscriptions are being changed right now. Look at the list in a moment.";
          return await inTurn(
            "billing.subscribe",
            seen.userId ?? subscriptionId,
            busy,
            async () => {
              const theirs: any[] = seen.userId
                ? await db.find(SUBSCRIPTIONS, { userId: seen.userId }, { limit: 1000 })
                : [await known(subscriptionId)];
              const now = theirs.find((s) => s.subscriptionId === subscriptionId);
              if (!now || FINAL_STATUSES.includes(now.status)) {
                throw conflict("This subscription is over.");
              }
              if (
                theirs.some((s) =>
                  !FINAL_STATUSES.includes(s.status) && s.priceIds?.includes(priceId)
                )
              ) {
                throw conflict("This person already has a subscription to that price.");
              }
              const { status, currentPeriodEnd } = await a.changePrice!(subscriptionId, priceId);
              const end = currentPeriodEnd?.toISOString() ?? null;
              await db.upsert(SUBSCRIPTIONS, { subscriptionId }, {
                priceIds: [priceId],
                status,
                currentPeriodEnd: end,
              });
              return { subscriptionId, status, currentPeriodEnd: end };
            },
          );
        },
        /**
         * Gives back part or all of one of the invoices {@link invoices} lists. `refunded` is what the person saw as
         * given back already: if it is no longer so (a second click, another of the team), nothing is given back.
         */
        refund: async (
          subscriptionId: string,
          invoiceId: string,
          amount: number,
          refunded: number,
        ) => {
          const a = ready();
          const seen = await known(subscriptionId);
          if (!a.refundInvoice) throw unsupported();
          const busy = "This invoice is being refunded right now. Look at it in a moment.";
          return await inTurn("billing.refund", invoiceId, busy, async () => {
            const invoice = (await a.listInvoices(seen.customerId, { limit: 24 }))
              .find((i) => i.id === invoiceId);
            if (!invoice) {
              throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "Invoice not found.", 404);
            }
            const before = invoice.amountRefunded ?? 0;
            if (before !== refunded) {
              throw conflict(
                "Something of this invoice was given back meanwhile. Look at it again.",
              );
            }
            if (amount > invoice.amountPaid - before) {
              throw new ZenithError(
                ZenithErrorCode.VALIDATION_ERROR,
                "amount: more than what is left of what was paid.",
                400,
              );
            }
            const { refundId } = await a.refundInvoice!(invoiceId, amount);
            return { invoiceId, refundId, amount, amountRefunded: before + amount };
          });
        },
        /** Ends a subscription of this app, when the period already paid is over. */
        cancel: async (subscriptionId: string) => {
          const a = ready();
          const seen = await known(subscriptionId);
          if (!a.cancelSubscription) {
            throw unsupported();
          }
          const { status, currentPeriodEnd } = await a.cancelSubscription(subscriptionId);
          await db.update(SUBSCRIPTIONS, seen.objectId, { cancelAtPeriodEnd: true });
          return {
            subscriptionId,
            status,
            currentPeriodEnd: currentPeriodEnd?.toISOString() ?? null,
          };
        },
        /** The last invoices of whoever has the subscription. */
        invoices: async (subscriptionId: string) => {
          const a = ready();
          const seen = await known(subscriptionId);
          return await a.listInvoices(seen.customerId, { limit: 24 });
        },
      },

      /**
       * Handles a webhook delivery. The signature is checked on the raw body before anything else.
       * Each event runs its handlers once: a repeated `id` (Stripe retries) is acknowledged without
       * running them again. One that arrives while another replica handles it gets 409, so Stripe asks again: only
       * then is it known whether the handlers worked. A failing handler answers 500 and Stripe retries later.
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
        const handled = async () => !!await db.findOne("_BillingEvent", { eventId: event.id });
        const repeated = () => json({ received: true, duplicate: true });
        if (await handled()) return repeated();
        const turn = await whileClaimed(
          db,
          "billing.webhook",
          event.id,
          EVENT_TURN_SECONDS,
          async () => {
            // The one before us may have finished between the look and the turn.
            if (await handled()) return repeated();
            // The subscription mirror first, so the handlers already see the new status.
            if (event.type.startsWith("customer.subscription.")) {
              const rec = subscriptionRecord(event.data?.object ?? {});
              if (rec) await saveSubscription(rec, Number(event.created ?? 0));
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
        );
        if (turn.ran) return turn.result;
        return json({
          code: ZenithErrorCode.DUPLICATE_VALUE,
          error: "This event is being handled right now.",
        }, 409);
      },
    };

    const billing_routes = [
      {
        method: "POST" as const,
        path: "/billing/customers",
        _openapi: { summary: "Crea un cliente de Stripe para un usuario" },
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
        _openapi: { summary: "Suscribe un cliente de Stripe a un precio" },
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
        _openapi: {
          summary: "Recibe los eventos del webhook de Stripe",
          description: "Comprueba la cabecera Stripe-Signature.",
        },
        handler: async (req: Request) =>
          await traitApi.handleWebhook(await req.text(), req.headers.get("stripe-signature")),
      },
    ];

    describeBodies(billing_routes, {
      "POST /billing/customers": object({ userId: "string!", email: "string", name: "string" }),
      "POST /billing/subscriptions": object({
        customerId: "string!",
        priceId: "string! El precio de Stripe",
        trialDays: "integer",
      }),
      "POST /billing/webhook": free("El evento, tal como Stripe lo firma"),
    });

    describeAnswers(billing_routes, {
      "POST /billing/customers": { 201: object({ customerId: "string!", userId: "string!" }) },
      "POST /billing/subscriptions": {
        201: object({
          subscriptionId: "string!",
          status: "string! El de Stripe: active, trialing, incomplete…",
          currentPeriodEnd: "date?!",
        }),
      },
      "POST /billing/webhook": object({
        received: "boolean!",
        duplicate: "boolean Un evento que ya se había tratado",
      }),
    });

    return {
      "billing-routes": billing_routes,
      "billing": traitApi,
      "billingManager": traitApi,
      "billing-metering": meter,
    };
  },
});
