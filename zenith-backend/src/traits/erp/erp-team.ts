/**
 * @module @zenith/traits/erp/erp-team
 *
 * What the operator's own people do in the ERP through `/admin/erp` (the admin piece checks their permission): each
 * write names its fields, and stock, the state of an order and the payment of an invoice change only through their
 * own step, never as a field. Every change leaves an `ERP_Audit` record with who made it.
 */
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { ERP_ORDER_CLASS } from "./erp-migrations.ts";
import { asRead, type erpMoney, sumsOf, withSums } from "./erp-money.ts";
import type { erpNumbers } from "./erp-numbers.ts";

type Doc = Record<string, any>;

const text = (max: number) => ({ type: "string", max, nullable: true }) as const;
const ID = { type: "string", max: 64, nullable: true } as const;
const MONEY = { type: "number", min: 0, max: 1e12 } as const;
const COUNT = { type: "number", min: 0, max: 1e12 } as const;
const DAY = { type: "date", nullable: true } as const;
const CURRENCY = { type: "string", max: 8 } as const;

export const PRODUCT_RULES: FieldRules = {
  sku: { type: "string", max: 100 },
  name: { type: "string", max: 200 },
  description: text(5000),
  salePrice: MONEY,
  costPrice: { ...MONEY, nullable: true },
  minStockQty: { ...COUNT, nullable: true },
  category: { type: "string", max: 100 },
  barcode: text(100),
  unit: { type: "string", max: 40 },
};
export const SUPPLIER_RULES: FieldRules = {
  name: { type: "string", max: 200 },
  contactName: text(200),
  email: text(320),
  phone: text(64),
  address: text(500),
  taxId: text(64),
  notes: text(10_000),
  status: { type: "enum", values: ["active", "inactive"] },
};
export const EMPLOYEE_RULES: FieldRules = {
  name: { type: "string", max: 200 },
  email: { type: "string", max: 320 },
  role: { type: "string", max: 200 },
  department: { type: "string", max: 200 },
  salary: MONEY,
  currency: CURRENCY,
  startDate: { type: "date" },
};
export const EMPLOYEE_STATUS = ["active", "inactive", "terminated"] as const;
/** What an order says besides its items. */
export const ORDER_RULES: FieldRules = {
  customerId: ID,
  accountId: ID,
  vendorId: ID,
  currency: CURRENCY,
  notes: text(10_000),
  expectedAt: DAY,
};
export const ITEM_RULES: FieldRules = {
  productId: { type: "string", max: 64 },
  qty: { type: "number", min: 0.001, max: 1e9 },
  price: MONEY,
  tax: { type: "number", min: 0, max: 100 },
};
/** What an invoice says besides its lines. */
export const INVOICE_RULES: FieldRules = {
  customerId: ID,
  accountId: ID,
  orderId: ID,
  currency: CURRENCY,
  notes: text(10_000),
  dueDate: DAY,
};
export const LINE_RULES: FieldRules = {
  description: { type: "string", max: 500 },
  qty: { type: "number", min: 0.001, max: 1e9 },
  price: MONEY,
  tax: { type: "number", min: 0, max: 100 },
};
const MAX_LINES = 200;

/** The steps an order takes by hand; `fulfilled` has its own, which moves the stock. */
export const ORDER_STEPS: Record<string, string[]> = {
  draft: ["approved", "cancelled"],
  approved: ["draft", "cancelled"],
};
/** The same for an invoice; `paid` comes from its payments. */
export const INVOICE_STEPS: Record<string, string[]> = {
  draft: ["sent", "cancelled"],
  sent: ["overdue", "cancelled"],
  overdue: ["sent", "cancelled"],
};

/** The body field that names another record, the pointer that is kept and its class. */
const LINKS: Record<string, [field: string, className: string]> = {
  customerId: ["customer", "_User"],
  accountId: ["account", "Account"],
  vendorId: ["vendor", "Supplier"],
  orderId: ["order", ERP_ORDER_CLASS],
};

export interface ErpTeamDeps {
  db: any;
  cloud: any;
  events: any;
  numbers: ReturnType<typeof erpNumbers>;
  money: ReturnType<typeof erpMoney>;
  /** Sends a draft with its number, in one write. */
  issue: (invoice: Doc, conditions: Doc, patch: Doc, seriesId?: string) => Promise<any>;
  /** `extra` is a condition of the server, that a client could not send. */
  list: (cls: string, query: Doc, extra?: Doc) => Promise<Doc>;
  create: (cls: string, doc: Doc) => Promise<any>;
  audit: (
    action: string,
    id: string,
    cls: string,
    user: any,
    prev?: unknown,
    next?: unknown,
  ) => void;
  /** The trait's own operations: the hooks, totals and events stay in one place. */
  api: Doc;
}

const conflict = (message: string) =>
  new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, message, 409);
const now = () => new Date().toISOString();

/** As many as the least it should have, or fewer; one without a least is not watched. The database compares them. */
const LOW_STOCK = {
  minStockQty: { $gt: 0 },
  $expr: { $lte: [{ $ifNull: ["$stockQty", 0] }, "$minStockQty"] },
};

export function erpTeam(
  { db, cloud, events, numbers, money, issue, list, create, audit, api }: ErpTeamDeps,
) {
  const read = async (cls: string, id: string): Promise<Doc> => {
    const doc = await db.read(cls, id);
    if (!doc) throw ZenithErrors.notFound(cls, id);
    return doc;
  };

  /** The `…Id` fields as pointers to records that exist. */
  const link = async (data: Doc): Promise<Doc> => {
    const out: Doc = { ...data };
    for (const [name, [field, className]] of Object.entries(LINKS)) {
      if (out[name] === undefined) continue;
      const id = out[name];
      delete out[name];
      if (id) await read(className, id);
      out[field] = id ? { __type: "Pointer", className, objectId: id } : null;
    }
    return out;
  };

  /** Takes `items` or `lines` out of a body, each one checked. */
  const rows = (body: unknown, key: string, rules: FieldRules, needed: string[]) => {
    const { [key]: given, ...rest } = (body ?? {}) as Doc;
    if (given === undefined) return { rest, rows: undefined };
    if (!Array.isArray(given) || !given.length || given.length > MAX_LINES) {
      throw ZenithErrors.validationFailed(`${key} must be a list of 1 to ${MAX_LINES}.`);
    }
    return { rest, rows: given.map((row) => pickFields(row, rules, needed)) };
  };

  /** The items of an order, with the product each one names. Without a price, the product's own. */
  const itemsOf = (rows: Doc[], type: string) =>
    Promise.all(rows.map(async ({ productId, qty, price, tax }) => {
      const product = await read("Product", productId);
      return {
        product: { __type: "Pointer", className: "Product", objectId: productId },
        name: product.name,
        qty,
        price: price ?? (type === "purchase" ? product.costPrice : product.salePrice) ?? 0,
        tax: tax ?? 0,
      };
    }));

  /** Moves a record from the state it was read in to `status`, once: of two people at once, one is told. */
  const step = async (
    cls: string,
    id: string,
    status: unknown,
    steps: Record<string, string[]>,
    ctx: any,
    action: string,
    /** Writes the change, when it is more than the state; nothing if it is no longer as read. */
    write = (doc: Doc, patch: Doc): Promise<unknown> =>
      db.updateIf(cls, id, { status: doc.status }, patch),
  ) => {
    const doc = await read(cls, id);
    const from = String(doc.status);
    if (typeof status !== "string" || !steps[from]?.includes(status)) {
      throw conflict(
        `It is ${from}: it can go to ${steps[from]?.join(" or ") ?? "no other state"}.`,
      );
    }
    if (!(await write(doc, { status, updatedAt: now() }))) {
      throw conflict("Somebody changed it at the same time: read it again.");
    }
    const after = await read(cls, id);
    audit(action, id, cls, ctx.user, { status: from }, {
      status,
      ...(after.number !== doc.number ? { number: after.number } : {}),
    });
    events?.emit?.(`ERP.${cls === "Invoice" ? "invoice" : "order"}Status`, {
      objectId: id,
      status,
    });
    return after;
  };

  const onlyDraft = (doc: Doc) => {
    if (doc.status !== "draft") throw conflict(`It is ${doc.status}: only a draft can be changed.`);
  };

  /** A plain record: its fields, its audit and nothing else. */
  const plain = (cls: string, rules: FieldRules, needed: string[]) => ({
    list: (query: Doc) => list(cls, query),
    get: (id: string) => read(cls, id),
    create: async (body: unknown, ctx: any) => {
      const created = await create(cls, {
        ...pickFields(body, rules, needed),
        ACL: {},
        createdAt: now(),
        updatedAt: now(),
      });
      audit(`${cls.toUpperCase()}_CREATED`, created.objectId, cls, ctx.user, null, {
        name: created.name,
      });
      return created;
    },
    update: async (id: string, body: unknown, ctx: any) => {
      const existing = await read(cls, id);
      const patch = pickFields(body, rules);
      for (const k of needed) {
        if (patch[k] === "") throw ZenithErrors.validationFailed(`${k} is required.`);
      }
      const updated = await db.update(cls, { objectId: id }, { ...patch, updatedAt: now() });
      const fields = Object.keys(patch);
      audit(
        `${cls.toUpperCase()}_UPDATED`,
        id,
        cls,
        ctx.user,
        shown(cls, existing, fields),
        shown(cls, patch, fields),
      );
      return updated;
    },
    delete: async (id: string, ctx: any) => {
      const existing = await read(cls, id);
      await db.delete(cls, { objectId: id });
      audit(`${cls.toUpperCase()}_DELETED`, id, cls, ctx.user, { name: existing.name }, null);
    },
  });

  /** What the audit keeps of a change. That a salary changed, yes; the salary, no. */
  const shown = (cls: string, doc: Doc, fields: string[]): Doc =>
    Object.fromEntries(
      fields.map((k) => [k, cls === "Employee" && k === "salary" ? "(changed)" : doc[k] ?? null]),
    );

  const freeSku = async (sku: string, self?: string) => {
    const other = await db.findOne("Product", { sku });
    if (other && other.objectId !== self) {
      throw new ZenithError(
        ZenithErrorCode.DUPLICATE_VALUE,
        `Another product has the reference ${sku}.`,
        400,
      );
    }
  };

  const suppliers = plain("Supplier", SUPPLIER_RULES, ["name"]);
  const employees = plain("Employee", {
    ...EMPLOYEE_RULES,
    status: { type: "enum", values: EMPLOYEE_STATUS },
  }, ["name", "email", "role", "department"]);

  return {
    products: {
      /** With `low=1`, only those to buy again. */
      list: ({ low, ...query }: Doc) => {
        if (low !== "1") return list("Product", query);
        if (!db.supports?.("aggregate")) {
          throw ZenithErrors.invalidRequest("low needs MongoDB.");
        }
        return list("Product", query, LOW_STOCK);
      },
      get: (id: string) => read("Product", id),
      create: async (body: unknown, ctx: any) => {
        const data = pickFields(body, { ...PRODUCT_RULES, stockQty: COUNT }, [
          "sku",
          "name",
          "salePrice",
        ]);
        await freeSku(data.sku);
        const created = await api.createProduct(data, ctx);
        audit("PRODUCT_CREATED", created.objectId, "Product", ctx.user, null, {
          sku: created.sku,
          stockQty: created.stockQty ?? 0,
        });
        return created;
      },
      update: async (id: string, body: unknown, ctx: any) => {
        const patch = pickFields(body, PRODUCT_RULES);
        const existing = await read("Product", id);
        for (const k of ["sku", "name"]) {
          if (patch[k] === "") throw ZenithErrors.validationFailed(`${k} is required.`);
        }
        if (patch.sku !== undefined) await freeSku(patch.sku, id);
        const updated = await api.updateProduct(id, patch, ctx);
        const fields = Object.keys(patch);
        audit(
          "PRODUCT_UPDATED",
          id,
          "Product",
          ctx.user,
          shown("Product", existing, fields),
          patch,
        );
        return updated;
      },
      delete: async (id: string, ctx: any) => {
        await api.deleteProduct(id, ctx);
      },
      /** Adds or takes units by hand: a count, a loss, a return. It never leaves less than none. */
      moveStock: async (id: string, body: unknown, ctx: any) => {
        const { change, reason } = pickFields(body, {
          change: { type: "number", min: -1e9, max: 1e9 },
          reason: { type: "string", max: 300 },
        }, ["change", "reason"]);
        if (!change) throw ZenithErrors.validationFailed("change must not be 0.");
        for (let attempt = 0; attempt < 20; attempt++) {
          const product = await read("Product", id);
          const before = product.stockQty ?? 0;
          const stockQty = parseFloat((before + change).toFixed(3));
          if (stockQty < 0) throw conflict(`There are ${before}: ${-change} cannot be taken.`);
          if (
            await db.updateIf("Product", id, { stockQty: product.stockQty ?? null }, {
              stockQty,
              updatedAt: now(),
            })
          ) {
            audit("STOCK_MOVED", id, "Product", ctx.user, { stockQty: before }, {
              stockQty,
              reason,
            });
            const min = product.minStockQty ?? 0;
            if (change < 0 && stockQty <= min) {
              events?.emit?.("ERP.lowStock", { productId: id, name: product.name, stockQty });
            }
            return await read("Product", id);
          }
        }
        throw conflict("The stock changes too fast: try again.");
      },
    },

    suppliers,

    employees: {
      list: employees.list,
      get: employees.get,
      create: (body: unknown, ctx: any) =>
        // Hired with the trait's own operation: its hooks, its event and its audit.
        api.createEmployee(
          pickFields(body, EMPLOYEE_RULES, [
            "name",
            "email",
            "role",
            "department",
            "salary",
            "startDate",
          ]),
          ctx,
        ),
      update: employees.update,
    },

    orders: {
      list: (query: Doc) => list(ERP_ORDER_CLASS, query),
      get: (id: string) => read(ERP_ORDER_CLASS, id),
      create: async (body: unknown, ctx: any) => {
        const { rest, rows: items } = rows(body, "items", ITEM_RULES, ["productId", "qty"]);
        const { type, ...data } = pickFields(rest, {
          ...ORDER_RULES,
          type: { type: "enum", values: ["sale", "purchase"] },
        }, ["type"]);
        if (!items) throw ZenithErrors.validationFailed("items is required.");
        return await api.createOrder({
          type,
          ...await link(data),
          items: await itemsOf(items, type),
        }, ctx);
      },
      update: async (id: string, body: unknown, ctx: any) => {
        const { rest, rows: items } = rows(body, "items", ITEM_RULES, ["productId", "qty"]);
        const data = pickFields(rest, ORDER_RULES);
        const existing = await read(ERP_ORDER_CLASS, id);
        onlyDraft(existing);
        return await api.updateOrder(id, {
          ...await link(data),
          ...(items ? { items: await itemsOf(items, existing.type) } : {}),
        }, ctx);
      },
      move: (id: string, body: unknown, ctx: any) =>
        step(ERP_ORDER_CLASS, id, (body as Doc)?.status, ORDER_STEPS, ctx, "ORDER_STATUS"),
      /** Ships a sale or takes in a purchase: the only step that moves the stock of an order. */
      fulfill: async (id: string, ctx: any) => {
        await cloud.run("erp_fulfillOrder", { orderId: id }, { master: true, user: ctx.user });
        return await read(ERP_ORDER_CLASS, id);
      },
    },

    invoices: {
      list: async (query: Doc) => {
        const page = await list("Invoice", query);
        return { ...page, results: page.results.map(withSums) };
      },
      get: async (id: string) => withSums(await read("Invoice", id)),
      create: async (body: unknown, ctx: any) => {
        const { rest, rows: lines } = rows(body, "lines", LINE_RULES, [
          "description",
          "qty",
          "price",
        ]);
        const data = pickFields(rest, INVOICE_RULES);
        if (!lines) throw ZenithErrors.validationFailed("lines is required.");
        if (!data.customerId && !data.accountId) {
          throw ZenithErrors.validationFailed("customerId or accountId is required.");
        }
        const created = await api.createInvoice({ ...await link(data), lines }, ctx);
        audit("INVOICE_CREATED", created.objectId, "Invoice", ctx.user, null, {
          total: created.total,
        });
        return created;
      },
      update: async (id: string, body: unknown, ctx: any) => {
        const { rest, rows: lines } = rows(body, "lines", LINE_RULES, [
          "description",
          "qty",
          "price",
        ]);
        const data = pickFields(rest, INVOICE_RULES);
        const existing = await read("Invoice", id);
        onlyDraft(existing);
        const patch = { ...await link(data), ...(lines ? { lines } : {}) };
        const merged: Doc = { ...existing, ...patch };
        if (!merged.customer && !merged.account) {
          throw ZenithErrors.validationFailed("customerId or accountId is required.");
        }
        return await api.updateInvoice(id, patch, ctx);
      },
      /** Sent, overdue or cancelled. It takes its number when it is sent, from the series in use or `seriesId`. */
      move: async (id: string, body: unknown, ctx: any) => {
        const { status, seriesId } = pickFields(body, {
          status: { type: "string", max: 20 },
          seriesId: { type: "string", max: 64 },
        }, ["status"]);
        return withSums(
          await step("Invoice", id, status, INVOICE_STEPS, ctx, "INVOICE_STATUS", (doc, patch) => {
            // Nobody paid it meanwhile: what was paid is given back before it is cancelled.
            const as = asRead(doc);
            if (status === "cancelled" && sumsOf(doc).held > 0) {
              throw conflict("Something of it is paid: give it back before you cancel it.");
            }
            return doc.status === "draft" && status === "sent"
              ? issue(doc, as, patch, seriesId)
              : db.updateIf("Invoice", id, as, patch);
          }),
        );
      },
      pay: money.pay,
      refund: money.refund,
      payments: async (id: string, query: Doc) => {
        const page = await list(
          "Payment",
          { order: "-createdAt", ...query },
          await money.where(id),
        );
        // Named by the invoice it counts, even if the process died before it said so.
        return {
          ...page,
          results: page.results.map((p: Doc) =>
            p.status === "recording" ? { ...p, status: "completed" } : p
          ),
        };
      },
    },

    series: {
      list: numbers.series.list,
      create: async (body: Doc, ctx: any) => {
        const made = await numbers.series.create(body);
        audit("SERIES_CREATED", made.objectId, "ErpSeries", ctx.user, null, {
          kind: made.kind,
          prefix: made.prefix,
          start: made.start,
        });
        return made;
      },
      update: async (id: string, body: Doc, ctx: any) => {
        const { before, after } = await numbers.series.update(id, body);
        const fields = Object.keys(body);
        audit(
          "SERIES_UPDATED",
          id,
          "ErpSeries",
          ctx.user,
          shown("ErpSeries", before, fields),
          shown("ErpSeries", after, fields),
        );
        return after;
      },
    },
  };
}
