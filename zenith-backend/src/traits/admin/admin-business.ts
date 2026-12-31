/**
 * @module @zenith/traits/admin/admin-business
 *
 * The operator's CRM and ERP under `/admin/crm` and `/admin/erp`: the team works on everybody's records with a
 * permission of the RBAC catalogue instead of the master key. Each route runs the piece's own operation, that names
 * the fields it takes; no route takes a condition or a field the piece does not check. Payroll has its own
 * permissions, that a pattern (`*:read`) does not give.
 */
import {
  describeAnswers,
  describeBodies,
  object,
  oneOf,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { can, registerPermissions } from "../../security/permissions.ts";
import { finderOfDb, usersWithRoles } from "../../security/roles.ts";
import { CRM_REQUIRED, CRM_SCHEMAS, CRM_TEAM_RULES } from "../crm/crm.trait.ts";
import { ERP_SCHEMAS } from "../erp/erp.trait.ts";
import {
  EMPLOYEE_RULES,
  EMPLOYEE_STATUS,
  INVOICE_RULES,
  INVOICE_STEPS,
  ITEM_RULES,
  LINE_RULES,
  ORDER_RULES,
  ORDER_STEPS,
  PRODUCT_RULES,
  SUPPLIER_RULES,
} from "../erp/erp-team.ts";
import { STOCK_ANSWERS, TRANSFER_RULES, WAREHOUSE_RULES } from "../erp/erp-stock.ts";
import { PAYMENT_RULES, REFUND_RULES } from "../erp/erp-money.ts";
import { SERIES_KINDS, SERIES_RULES } from "../erp/erp-numbers.ts";

registerPermissions([
  { name: "crm:read", description: "Ver los contactos, empresas, oportunidades y actividades" },
  { name: "crm:manage", description: "Crear, cambiar y borrar en el CRM, de cualquier dueño" },
  { name: "erp:read", description: "Ver productos, almacenes, proveedores, pedidos y facturas" },
  {
    name: "erp:manage",
    description:
      "Cambiar productos, stock, almacenes, proveedores, pedidos y facturas, y registrar cobros",
  },
  {
    name: "employees:read",
    description: "Ver los empleados y sus salarios. Un patrón como *:read no lo da.",
  },
  {
    name: "employees:manage",
    description: "Dar de alta y cambiar empleados y salarios. Un patrón como *:manage no lo da.",
  },
]);

type Doc = Record<string, any>;
type Method = "GET" | "POST" | "PUT" | "DELETE";
type Run = (req: Request, ctx: any, held: string[]) => Promise<unknown>;

export interface BusinessDeps {
  traits: () => Record<string, any>;
  /** Refuses with a 404 when the piece is off. */
  piece: (capability: string, id: string) => void;
  /** The people who hold a role. */
  guarded: (
    method: Method,
    path: string,
    summary: string,
    wanted: string,
    run: Run,
    status?: number,
    detail?: string,
  ) => any;
}

const CRM_LISTS = {
  contacts: ["Contact", "los contactos", "un contacto"],
  leads: ["Lead", "los leads", "un lead"],
  deals: ["Deal", "las oportunidades", "una oportunidad"],
  accounts: ["Account", "las empresas", "una empresa"],
  activities: ["Activity", "las actividades", "una actividad"],
} as const;

/** What names a record of each class, for the lists that point at it. */
const LABEL: Record<string, string> = {
  _User: "username",
  Contact: "name",
  Account: "name",
  Lead: "source",
  Deal: "title",
  Supplier: "name",
  ErpOrder: "number",
  Warehouse: "name",
  ForumCategory: "name",
};
const MAX_BODY_ROWS = 1000;

/** The names of what a page of records points at: `{ Account: { <id>: "Aceros" } }`. */
export async function namesOf(
  db: any,
  list: Doc[],
): Promise<Record<string, Record<string, string>>> {
  const wanted = new Map<string, Set<string>>();
  for (const doc of list) {
    for (const v of Object.values(doc)) {
      if (v?.__type !== "Pointer" || !LABEL[v.className] || typeof v.objectId !== "string") {
        continue;
      }
      wanted.set(v.className, (wanted.get(v.className) ?? new Set()).add(v.objectId));
    }
  }
  const names: Record<string, Record<string, string>> = {};
  for (const [className, ids] of wanted) {
    const found = await db.find(className, { objectId: { $in: [...ids] } }, {
      limit: MAX_BODY_ROWS,
    });
    names[className] = Object.fromEntries(
      found.map((d: Doc) => [d.objectId, String(d[LABEL[className]] ?? "")]),
    );
  }
  return names;
}

/** The people of the team who hold `permission`, by a role of theirs or one it inherits: their id and their name. */
export async function teamOf(
  db: any,
  permission: string,
): Promise<{ objectId: string; username: string }[]> {
  const roles: Doc[] = await db.find("_Role", {}, { limit: 1000 });
  const names = roles.filter((r) => can(r.permissions ?? [], permission)).map((r) => r.name);
  const ids = await usersWithRoles(finderOfDb(db), names);
  if (!ids.length) return [];
  const people: Doc[] = await db.find("_User", { objectId: { $in: ids } }, { limit: ids.length });
  return people.map((u) => ({ objectId: String(u.objectId), username: String(u.username ?? "") }))
    .sort((a, b) => a.username.localeCompare(b.username));
}

export function businessRoutes({ traits, piece, guarded }: BusinessDeps) {
  /** The caller, with master rights over the records of the piece; the piece still names the fields. */
  const team = (ctx: any) => ({
    ...ctx,
    user: ctx.user ?? {
      objectId: ctx.auth.userId,
      id: ctx.auth.userId,
      roles: (ctx.auth.roles ?? []).map(String),
    },
    master: true,
    masterKey: true,
    adminUserId: ctx.auth.userId,
  });
  const crm = () => {
    piece("crm", "crm");
    return traits()["crm"];
  };
  const erp = () => {
    piece("erp", "erp");
    return traits()["erp"].team;
  };
  const queryOf = (req: Request): Doc => Object.fromEntries(new URL(req.url).searchParams);
  const bodyOf = async (req: Request) => {
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object" || Array.isArray(b)) {
      throw new ZenithError(ZenithErrorCode.VALIDATION_ERROR, "A JSON object body.", 400);
    }
    return b as Doc;
  };

  const namesIn = (list: Doc[]) => namesOf(traits()["db"], list);
  const named = async (page: Doc) => ({ ...page, names: await namesIn(page.results) });
  const one = async (doc: Doc) => ({ ...doc, names: await namesIn([doc]) });

  const crmDetail = "Los registros de todos los dueños; ejecuta la pieza crm.";
  const erpDetail = "Ejecuta la pieza erp y deja un registro en ERP_Audit.";
  const staffDetail = "Un patrón como *:read o *:manage no da este permiso.";

  const crmRoutes = [
    ...Object.entries(CRM_LISTS).flatMap(([plural, [cls, all, single]]) => [
      guarded(
        "GET",
        `/admin/crm/${plural}`,
        `Lista ${all}`,
        "crm:read",
        async (req, ctx) => named(await crm().list(cls, queryOf(req), team(ctx))),
        200,
        crmDetail,
      ),
      guarded(
        "GET",
        `/admin/crm/${plural}/:objectId`,
        `Lee ${single}`,
        "crm:read",
        async (_r, ctx) => one(await crm().get(cls, ctx.params.objectId, team(ctx))),
        200,
        crmDetail,
      ),
      guarded(
        "POST",
        `/admin/crm/${plural}`,
        `Crea ${single}`,
        "crm:manage",
        async (req, ctx) => crm().create(cls, await bodyOf(req), team(ctx)),
        201,
        crmDetail,
      ),
      guarded(
        "PUT",
        `/admin/crm/${plural}/:objectId`,
        `Cambia ${single}`,
        "crm:manage",
        async (req, ctx) => crm().update(cls, ctx.params.objectId, await bodyOf(req), team(ctx)),
        200,
        crmDetail,
      ),
      guarded(
        "DELETE",
        `/admin/crm/${plural}/:objectId`,
        `Borra ${single}`,
        "crm:manage",
        async (_r, ctx) => {
          await crm().delete(cls, ctx.params.objectId, team(ctx));
          return { ok: true };
        },
        200,
        crmDetail,
      ),
    ]),
    guarded(
      "POST",
      "/admin/crm/leads/:objectId/qualify",
      "Puntúa un lead",
      "crm:manage",
      async (_r, ctx) => crm().qualifyLead(ctx.params.objectId, team(ctx)),
      200,
      crmDetail,
    ),
    guarded(
      "POST",
      "/admin/crm/leads/:objectId/convert",
      "Convierte un lead en oportunidad",
      "crm:manage",
      async (req, ctx) => crm().convertLead(ctx.params.objectId, await bodyOf(req), team(ctx)),
      201,
      crmDetail,
    ),
    guarded(
      "GET",
      "/admin/crm/pipeline/summary",
      "Oportunidades por etapa, con un total por moneda",
      "crm:read",
      async (req, ctx) => {
        const q = queryOf(req);
        return await crm().pipelineSummary(q.pipelineId, team(ctx), q.deals === "1");
      },
      200,
      crmDetail,
    ),
    guarded(
      "GET",
      "/admin/crm/people",
      "Quién puede llevar un registro del CRM: las personas del equipo",
      "crm:manage",
      async (_r, ctx) => {
        crm();
        return { results: await teamOf(traits()["db"], "crm:read") };
      },
      200,
      "Solo el identificador y el nombre de usuario de quien tiene un rol con crm:read.",
    ),
  ];

  /** The list, read, create, change and, where there is one, delete of a class of the ERP. */
  const erpCrud = (
    plural: "products" | "suppliers" | "warehouses" | "orders" | "invoices" | "employees",
    all: string,
    single: string,
    area: "erp" | "employees",
    canDelete: boolean,
  ) => {
    const detail = area === "employees" ? staffDetail : erpDetail;
    return [
      guarded(
        "GET",
        `/admin/erp/${plural}`,
        `Lista ${all}`,
        `${area}:read`,
        async (req) => named(await erp()[plural].list(queryOf(req))),
        200,
        plural === "products"
          ? `${detail} Con low=1, solo los que están en su mínimo o por debajo.`
          : detail,
      ),
      guarded(
        "GET",
        `/admin/erp/${plural}/:objectId`,
        `Lee ${single}`,
        `${area}:read`,
        async (_r, ctx) => one(await erp()[plural].get(ctx.params.objectId)),
        200,
        detail,
      ),
      guarded(
        "POST",
        `/admin/erp/${plural}`,
        `Crea ${single}`,
        `${area}:manage`,
        async (req, ctx) => erp()[plural].create(await bodyOf(req), team(ctx)),
        201,
        detail,
      ),
      guarded(
        "PUT",
        `/admin/erp/${plural}/:objectId`,
        `Cambia ${single}`,
        `${area}:manage`,
        async (req, ctx) => erp()[plural].update(ctx.params.objectId, await bodyOf(req), team(ctx)),
        200,
        detail,
      ),
      ...(canDelete
        ? [guarded(
          "DELETE",
          `/admin/erp/${plural}/:objectId`,
          `Borra ${single}`,
          `${area}:manage`,
          async (_r, ctx) => {
            await erp()[plural].delete(ctx.params.objectId, team(ctx));
            return { ok: true };
          },
          200,
          detail,
        )]
        : []),
    ];
  };
  const act = (path: string, summary: string, run: (api: any, ctx: any, body: Doc) => unknown) =>
    guarded(
      "POST",
      path,
      summary,
      "erp:manage",
      async (req, ctx) => run(erp(), team(ctx), path.endsWith("/fulfill") ? {} : await bodyOf(req)),
      200,
      erpDetail,
    );

  const erpRoutes = [
    ...erpCrud("products", "los productos y su stock", "un producto", "erp", true),
    ...erpCrud("suppliers", "los proveedores", "un proveedor", "erp", true),
    ...erpCrud("warehouses", "los almacenes", "un almacén", "erp", false),
    ...erpCrud("orders", "los pedidos", "un pedido", "erp", false),
    ...erpCrud("invoices", "las facturas", "una factura", "erp", false),
    ...erpCrud("employees", "los empleados", "un empleado", "employees", false),
    act(
      "/admin/erp/products/:objectId/stock",
      "Suma o resta unidades de un producto, con su motivo",
      (api, ctx, body) => api.products.moveStock(ctx.params.objectId, body, ctx),
    ),
    act(
      "/admin/erp/products/:objectId/transfer",
      "Pasa unidades de un producto de un almacén a otro",
      (api, ctx, body) => api.products.transfer(ctx.params.objectId, body, ctx),
    ),
    guarded(
      "GET",
      "/admin/erp/products/:objectId/warehouses",
      "Lo que hay de un producto en cada almacén",
      "erp:read",
      async (_r, ctx) => erp().products.warehouses(ctx.params.objectId),
      200,
      erpDetail,
    ),
    guarded(
      "GET",
      "/admin/erp/warehouses/:objectId/stock",
      "Los productos que hay en un almacén",
      "erp:read",
      async (req, ctx) => erp().warehouses.stock(ctx.params.objectId, queryOf(req)),
      200,
      "Acepta where, order, limit, skip y count, sobre los campos del producto.",
    ),
    guarded(
      "GET",
      "/admin/erp/movements",
      "Entradas, salidas, ajustes y traspasos del stock, el más reciente primero",
      "erp:read",
      async (req) => named(await erp().movements(queryOf(req))),
      200,
      "Se filtran con productId, warehouseId, orderId o type, además de where.",
    ),
    act(
      "/admin/erp/orders/:objectId/status",
      "Aprueba, devuelve a borrador o cancela un pedido",
      (api, ctx, body) => api.orders.move(ctx.params.objectId, body, ctx),
    ),
    act(
      "/admin/erp/orders/:objectId/fulfill",
      "Cumple un pedido aprobado: una venta resta stock y una compra lo suma",
      (api, ctx) => api.orders.fulfill(ctx.params.objectId, ctx),
    ),
    act(
      "/admin/erp/invoices/:objectId/status",
      "Marca una factura como enviada (toma su número), vencida o cancelada",
      (api, ctx, body) => api.invoices.move(ctx.params.objectId, body, ctx),
    ),
    act(
      "/admin/erp/invoices/:objectId/payment",
      "Registra un cobro de una factura: lo que se diga, o todo lo pendiente",
      (api, ctx, body) => api.invoices.pay(ctx.params.objectId, body, ctx),
    ),
    act(
      "/admin/erp/invoices/:objectId/refund",
      "Registra una devolución, hasta lo cobrado",
      (api, ctx, body) => api.invoices.refund(ctx.params.objectId, body, ctx),
    ),
    guarded(
      "GET",
      "/admin/erp/invoices/:objectId/payments",
      "Lista los cobros y devoluciones de una factura",
      "erp:read",
      async (req, ctx) => erp().invoices.payments(ctx.params.objectId, queryOf(req)),
      200,
      erpDetail,
    ),
    guarded(
      "GET",
      "/admin/erp/series",
      "Lista las series de números de pedidos y facturas, con su siguiente número",
      "erp:read",
      async () => erp().series.list(),
      200,
      erpDetail,
    ),
    guarded(
      "POST",
      "/admin/erp/series",
      "Crea una serie de números",
      "erp:manage",
      async (req, ctx) => erp().series.create(await bodyOf(req), team(ctx)),
      201,
      erpDetail,
    ),
    guarded(
      "PUT",
      "/admin/erp/series/:objectId",
      "Cambia una serie; su prefijo y su comienzo, solo antes de usarla",
      "erp:manage",
      async (req, ctx) => erp().series.update(ctx.params.objectId, await bodyOf(req), team(ctx)),
      200,
      erpDetail,
    ),
  ];

  // ── What each one takes and answers ───────────────────────────────────────
  const names = object({}, {
    additionalProperties: true,
    description: "El nombre de cada registro al que se apunta, por clase e id",
  });
  const ok = object({ ok: "boolean!" });
  const count = "integer Con count=1";
  const bodies: Record<string, any> = {};
  const answers: Record<string, any> = {};
  const crudDocs = (base: string, fields: any, create: any, update: any, canDelete: boolean) => {
    bodies[`POST ${base}`] = create;
    bodies[`PUT ${base}/:objectId`] = update;
    answers[`GET ${base}`] = results(stored(fields), { count, names });
    answers[`GET ${base}/:objectId`] = stored(fields, { names });
    answers[`POST ${base}`] = { 201: stored(fields) };
    answers[`PUT ${base}/:objectId`] = stored(fields);
    if (canDelete) answers[`DELETE ${base}/:objectId`] = ok;
  };
  for (const [plural, [cls]] of Object.entries(CRM_LISTS)) {
    crudDocs(
      `/admin/crm/${plural}`,
      CRM_SCHEMAS[cls].fields,
      ruled(CRM_TEAM_RULES[cls], CRM_REQUIRED[cls]),
      ruled(CRM_TEAM_RULES[cls]),
      true,
    );
  }
  const list = (rules: any, required: string[]) => ({
    type: "array" as const,
    minItems: 1,
    maxItems: 200,
    items: ruled(rules, required),
  });
  const items = list(ITEM_RULES, ["productId", "qty"]);
  const lines = list(LINE_RULES, ["description", "qty", "price"]);
  const E = ERP_SCHEMAS;
  crudDocs(
    "/admin/erp/products",
    E.Product.fields,
    ruled({ ...PRODUCT_RULES, stockQty: { type: "number", min: 0 } }, ["sku", "name", "salePrice"]),
    ruled(PRODUCT_RULES),
    true,
  );
  crudDocs(
    "/admin/erp/suppliers",
    E.Supplier.fields,
    ruled(SUPPLIER_RULES, ["name"]),
    ruled(SUPPLIER_RULES),
    true,
  );
  crudDocs(
    "/admin/erp/warehouses",
    E.Warehouse.fields,
    ruled(WAREHOUSE_RULES, ["name"]),
    ruled(WAREHOUSE_RULES),
    false,
  );
  crudDocs(
    "/admin/erp/orders",
    E.ErpOrder.fields,
    ruled({ ...ORDER_RULES, type: { type: "enum", values: ["sale", "purchase"] } }, [
      "type",
      "items",
    ], { items }),
    ruled(ORDER_RULES, [], { items }),
    false,
  );
  const pending = { pendingAmount: "number Lo que falta por cobrar" };
  crudDocs(
    "/admin/erp/invoices",
    { ...E.Invoice.fields, pendingAmount: "Number" },
    ruled(INVOICE_RULES, ["lines"], { lines }),
    ruled(INVOICE_RULES, [], { lines }),
    false,
  );
  crudDocs(
    "/admin/erp/employees",
    E.Employee.fields,
    ruled(EMPLOYEE_RULES, ["name", "email", "role", "department", "salary", "startDate"]),
    ruled({ ...EMPLOYEE_RULES, status: { type: "enum", values: EMPLOYEE_STATUS } }),
    false,
  );
  const states = (steps: Record<string, string[]>) =>
    object({ status: oneOf([...new Set(Object.values(steps).flat())]) }, { required: ["status"] });
  const totals = {
    type: "array" as const,
    items: object({ currency: "string!", amount: "number!" }),
  };
  const deal = stored(CRM_SCHEMAS.Deal.fields);
  const series = stored(E.ErpSeries.fields, {
    last: "string El último número que dio",
    next: "string! El que dará",
  });
  const routes = [...crmRoutes, ...erpRoutes];
  describeBodies(routes, {
    ...bodies,
    "POST /admin/crm/leads/:objectId/qualify": null,
    "POST /admin/crm/leads/:objectId/convert": object({
      dealTitle: "string",
      pipeline: "string",
      stage: "string",
      amount: "number",
      closeDate: "date",
    }),
    "POST /admin/erp/products/:objectId/stock": object({
      change: "number! Unidades que entran, o salen si es negativo",
      reason: "string!",
      warehouseId: "string El almacén; sin él, el principal",
    }),
    "POST /admin/erp/products/:objectId/transfer": ruled(
      TRANSFER_RULES,
      Object.keys(TRANSFER_RULES),
    ),
    "POST /admin/erp/orders/:objectId/status": states(ORDER_STEPS),
    "POST /admin/erp/orders/:objectId/fulfill": null,
    "POST /admin/erp/invoices/:objectId/status": object({
      status: oneOf([...new Set(Object.values(INVOICE_STEPS).flat())]),
      seriesId: "string La serie de su número al enviarla; sin ella, la que está en uso",
    }, { required: ["status"] }),
    "POST /admin/erp/invoices/:objectId/payment": ruled(PAYMENT_RULES, ["method"]),
    "POST /admin/erp/invoices/:objectId/refund": ruled(REFUND_RULES, [
      "amount",
      "method",
      "reason",
    ]),
    "POST /admin/erp/series": ruled(
      { ...SERIES_RULES, kind: { type: "enum", values: Object.keys(SERIES_KINDS) } },
      ["kind", "name", "prefix"],
    ),
    "PUT /admin/erp/series/:objectId": ruled(SERIES_RULES),
  });
  describeAnswers(routes, {
    ...answers,
    "POST /admin/crm/leads/:objectId/qualify": object({
      leadId: "string!",
      score: "number!",
      breakdown: object({
        activityScore: "number!",
        valueScore: "number!",
        stageScore: "number!",
      }),
    }),
    "POST /admin/crm/leads/:objectId/convert": {
      201: object({ deal, leadId: "string!", converted: "boolean!" }),
    },
    "GET /admin/crm/pipeline/summary": object({
      stages: {
        type: "array",
        items: object({ stage: "string!", count: "integer!", totalAmount: "number!", totals }),
      },
      totalDeals: "integer!",
      grandTotal: "number!",
      totals,
    }),
    "GET /admin/crm/people": results(object({ objectId: "string!", username: "string!" })),
    "POST /admin/erp/products/:objectId/stock": stored(E.Product.fields),
    "POST /admin/erp/products/:objectId/transfer": object({
      productId: "string!",
      stockQty: "number! El total, que no cambia",
      warehouses: STOCK_ANSWERS.breakdown,
    }),
    "GET /admin/erp/products/:objectId/warehouses": object({
      results: STOCK_ANSWERS.breakdown,
    }, { required: ["results"] }),
    "GET /admin/erp/warehouses/:objectId/stock": results(STOCK_ANSWERS.content, { count }),
    "GET /admin/erp/movements": results(
      STOCK_ANSWERS.movement(E.ErpStockMovement.fields),
      { count, names },
    ),
    "POST /admin/erp/orders/:objectId/status": stored(E.ErpOrder.fields),
    "POST /admin/erp/orders/:objectId/fulfill": stored(E.ErpOrder.fields),
    "POST /admin/erp/invoices/:objectId/status": stored(E.Invoice.fields, pending),
    "POST /admin/erp/invoices/:objectId/payment": stored(E.Invoice.fields, pending),
    "POST /admin/erp/invoices/:objectId/refund": stored(E.Invoice.fields, pending),
    "GET /admin/erp/invoices/:objectId/payments": results(stored(E.Payment.fields), { count }),
    "GET /admin/erp/series": object({
      results: { type: "array", items: series },
      consecutive: "boolean! Si la base de datos da números seguidos (MongoDB)",
    }, { required: ["results"] }),
    "POST /admin/erp/series": { 201: series },
    "PUT /admin/erp/series/:objectId": series,
  });
  return routes;
}
