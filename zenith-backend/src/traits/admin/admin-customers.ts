/**
 * @module @zenith/traits/admin/admin-customers
 *
 * What the operator's team does with its customers besides the republished routes (admin.trait.ts):
 *
 * - **Erasing one** (`POST /admin/tenants/:tenantId/erase`, `tenants:manage`), with its objects, files and content. It
 *   is not the same step as suspending it: only one that is already suspended is erased, and only by who writes its
 *   name. Both are checked here, in the database, whatever a panel asks before.
 * - **Subscriptions** of the billing piece (`/admin/billing/…`), with the permissions of the licenses: what each person
 *   pays for. No amount or price comes from the request, only which of the provider's prices.
 */
import { describeAnswers, describeBodies, listOf, mapOf, object } from "../../core/openapi-body.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { StripeError } from "../../adapters/billing/stripe.adapter.ts";
import { TENANT_CLASS } from "../tenant/tenant.trait.ts";
import { textSearch } from "../rest/crud.guard.ts";
import type { BusinessDeps } from "./admin-business.ts";

const invalid = (msg: string) => new ZenithError(ZenithErrorCode.VALIDATION_ERROR, msg, 400);
const MAX_TRIAL_DAYS = 730;
/** People one search answers. */
const PEOPLE = 20;

export function customerRoutes(
  { traits, piece, guarded }: Pick<BusinessDeps, "traits" | "piece" | "guarded">,
) {
  const bodyOf = async (req: Request): Promise<Record<string, unknown>> => {
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw invalid("A JSON object body.");
    return b;
  };
  const billing = () => {
    piece("billing-routes", "billing");
    return traits()["billing"].team;
  };
  /** Runs an operation of the payments provider: its refusal (a card, a price) reaches the person as it is. */
  const provider = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof StripeError) throw new ZenithError(143, e.message, e.httpStatus);
      throw e;
    }
  };

  const routes = [
    guarded(
      "POST",
      "/admin/tenants/:tenantId/erase",
      "Borra un cliente suspendido y todos sus datos",
      "tenants:manage",
      async (req, ctx) => {
        piece("tenant-routes", "multiTenant");
        const { name } = await bodyOf(req);
        const tenantId = String(ctx.params.tenantId);
        // Not the piece's cache: another replica may have changed it a moment ago.
        const tenant = await traits()["db"].findOne(TENANT_CLASS, { tenantId });
        if (!tenant) {
          throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "Tenant not found.", 404);
        }
        if (tenant.status !== "suspended") {
          throw new ZenithError(
            ZenithErrorCode.OPERATION_FORBIDDEN,
            "Suspend the customer before erasing it.",
            409,
          );
        }
        if (typeof name !== "string" || name.trim() !== String(tenant.name).trim()) {
          throw invalid("name: the customer's name, as it is written.");
        }
        return await traits()["tenantManager"].deleteTenant(ctx.appId, tenantId, {
          eraseData: true,
          actor: `user:${ctx.auth.userId}`,
          ...(typeof ctx.clientIp === "string" ? { clientIp: ctx.clientIp } : {}),
        });
      },
      200,
      "Irreversible: solo uno ya suspendido, y con su nombre en el cuerpo. Sus licencias quedan revocadas y su consumo se conserva.",
    ),
    guarded(
      "GET",
      "/admin/billing/subscriptions",
      "Lista las suscripciones, con el nombre de cada persona",
      "licenses:read",
      (req) => billing().subscriptions(Object.fromEntries(new URL(req.url).searchParams)),
      200,
      "status, userId, limit, skip y count=1. configured: false si falta la clave de Stripe.",
    ),
    guarded(
      "GET",
      "/admin/billing/prices",
      "Lista los precios a los que se puede suscribir a alguien",
      "licenses:read",
      async () => ({ results: await provider(() => billing().prices()) }),
      200,
      "Los recurrentes y activos de Stripe, 100 como mucho.",
    ),
    guarded(
      "GET",
      "/admin/billing/people",
      "Busca a quién suscribir, por su nombre o su email",
      "licenses:manage",
      async (req) => {
        billing();
        const where = textSearch(new URL(req.url).searchParams.get("q"), ["username", "email"]);
        const found: Record<string, unknown>[] = await traits()["db"].find("_User", where, {
          limit: PEOPLE,
          order: "username",
        });
        return {
          results: found.map((u) => ({
            objectId: u.objectId,
            username: u.username ?? null,
            email: u.email ?? null,
          })),
        };
      },
      200,
      `Los ${PEOPLE} primeros: solo su identificador, su nombre y su email.`,
    ),
    guarded(
      "POST",
      "/admin/billing/subscriptions",
      "Suscribe a una persona a un precio",
      "licenses:manage",
      async (req) => {
        const { userId, priceId, trialDays } = await bodyOf(req);
        if (typeof userId !== "string" || !userId || typeof priceId !== "string" || !priceId) {
          throw invalid("userId and priceId are required.");
        }
        if (
          trialDays !== undefined &&
          (!Number.isInteger(trialDays) || Number(trialDays) < 1 ||
            Number(trialDays) > MAX_TRIAL_DAYS)
        ) {
          throw invalid(`trialDays: a whole number from 1 to ${MAX_TRIAL_DAYS}.`);
        }
        return await provider(() => billing().subscribe(userId, priceId, trialDays));
      },
      201,
      "La da de alta en Stripe la primera vez. 409 si ya tiene una suscripción a ese precio.",
    ),
    guarded(
      "POST",
      "/admin/billing/subscriptions/:subscriptionId/cancel",
      "Cancela una suscripción al acabar el periodo pagado",
      "licenses:manage",
      (_req, ctx) => provider(() => billing().cancel(String(ctx.params.subscriptionId))),
      200,
      "No devuelve dinero: se cobra hasta el final del periodo en curso y no se renueva.",
    ),
    guarded(
      "POST",
      "/admin/billing/subscriptions/:subscriptionId/price",
      "Pasa una suscripción a otro precio",
      "licenses:manage",
      async (req, ctx) => {
        const { priceId } = await bodyOf(req);
        if (typeof priceId !== "string" || !priceId) throw invalid("priceId is required.");
        return await provider(() =>
          billing().changePrice(String(ctx.params.subscriptionId), priceId)
        );
      },
      200,
      "La diferencia por los días que quedan se cobra al momento o, si el precio nuevo es menor, queda a favor para las siguientes facturas. Si la tarjeta falla, 402 y no cambia nada. 409 si ya paga ese precio o la suscripción terminó.",
    ),
    guarded(
      "POST",
      "/admin/billing/subscriptions/:subscriptionId/invoices/:invoiceId/refund",
      "Devuelve dinero de una factura pagada",
      "payments:refund",
      async (req, ctx) => {
        const { amount, refunded } = await bodyOf(req);
        if (!Number.isInteger(amount) || Number(amount) < 1) {
          throw invalid("amount: a whole number, in the minor unit of the currency.");
        }
        if (!Number.isInteger(refunded) || Number(refunded) < 0) {
          throw invalid("refunded: what the invoice says was given back already (amountRefunded).");
        }
        return await provider(() =>
          billing().refund(
            String(ctx.params.subscriptionId),
            String(ctx.params.invoiceId),
            Number(amount),
            Number(refunded),
          )
        );
      },
      200,
      "A la tarjeta con la que se pagó, con una nota de crédito. No cancela la suscripción. 409 si refunded ya no es lo que dice la factura: así un segundo envío no devuelve dos veces.",
    ),
    guarded(
      "GET",
      "/admin/billing/subscriptions/:subscriptionId/invoices",
      "Las últimas facturas de quien tiene una suscripción",
      "licenses:read",
      async (_req, ctx) => ({
        results: await provider(() => billing().invoices(String(ctx.params.subscriptionId))),
      }),
      200,
      "Las 24 últimas, tal como están en Stripe.",
    ),
  ];

  describeBodies(routes, {
    "POST /admin/tenants/:tenantId/erase": object({
      name: "string! El nombre del cliente, tal como está escrito",
    }),
    "POST /admin/billing/subscriptions": object({
      userId: "string!",
      priceId: "string!",
      trialDays: "integer Días de prueba antes del primer cobro",
    }),
    "POST /admin/billing/subscriptions/:subscriptionId/cancel": null,
    "POST /admin/billing/subscriptions/:subscriptionId/price": object({ priceId: "string!" }),
    "POST /admin/billing/subscriptions/:subscriptionId/invoices/:invoiceId/refund": object({
      amount: "integer! En la unidad menor de la moneda",
      refunded: "integer! Lo devuelto hasta ahora, como lo dice amountRefunded",
    }),
  });
  const list = (item: ReturnType<typeof object>) =>
    object({ results: listOf(item) }, { required: ["results"] });
  describeAnswers(routes, {
    "POST /admin/tenants/:tenantId/erase": object({
      tenantId: "string!",
      deleted: "boolean!",
      keysRevoked: "integer!",
      members: "integer!",
      shred: { type: ["object", "null"], description: "Lo que borró el cifrado de campos" },
      erased: "object Objetos borrados de cada clase",
      remaining: "object Vacío: no queda ninguno",
    }),
    "GET /admin/billing/subscriptions": object({
      results: listOf(object({
        subscriptionId: "string!",
        userId: "string?!",
        status: "string! El de Stripe: active, trialing, past_due…",
        priceIds: "string[]!",
        currentPeriodEnd: "date?!",
        cancelAtPeriodEnd: "boolean!",
      })),
      names: mapOf({ type: "string" }, "El nombre de cada persona"),
      configured: "boolean! Si hay con qué hablar con Stripe",
      count: "integer Con count=1",
    }, { required: ["results", "names"] }),
    "GET /admin/billing/prices": list(object({
      id: "string!",
      name: "string!",
      amount: "integer?! En la unidad menor de la moneda; null si va por tramos",
      currency: "string!",
      interval: "string! day, week, month o year",
      intervalCount: "integer!",
      metered: "boolean! Se cobra por lo que se usa",
    })),
    "GET /admin/billing/people": list(
      object({ objectId: "string!", username: "string?!", email: "string?!" }),
    ),
    "POST /admin/billing/subscriptions": {
      201: object({
        subscriptionId: "string!",
        status: "string!",
        currentPeriodEnd: "date?!",
      }),
    },
    "POST /admin/billing/subscriptions/:subscriptionId/cancel": object({
      subscriptionId: "string!",
      status: "string!",
      currentPeriodEnd: "date?!",
    }),
    "POST /admin/billing/subscriptions/:subscriptionId/price": object({
      subscriptionId: "string!",
      status: "string!",
      currentPeriodEnd: "date?!",
    }),
    "POST /admin/billing/subscriptions/:subscriptionId/invoices/:invoiceId/refund": object({
      invoiceId: "string!",
      refundId: "string! La nota de crédito en Stripe",
      amount: "integer!",
      amountRefunded: "integer! Todo lo devuelto de esa factura",
    }),
    "GET /admin/billing/subscriptions/:subscriptionId/invoices": list(object({
      id: "string!",
      status: "string?!",
      currency: "string!",
      amountDue: "integer!",
      amountPaid: "integer!",
      amountRefunded: "integer Lo devuelto con notas de crédito",
      created: "integer! Segundos desde 1970",
      hostedInvoiceUrl: "string?! La factura en la web de Stripe",
    })),
  });
  return routes;
}
