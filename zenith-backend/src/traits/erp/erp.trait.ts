/**
 * Enterprise ERP Trait — CRUD completo para los módulos de negocio ERP.
 *
 * Patrón: idéntico a RestCrudTrait y CRMTrait. Define una `traitApi` interna
 * que encapsula toda la lógica transaccional, y las rutas HTTP son thin wrappers.
 *
 * Smart DB Routing:
 *   - Product, Warehouse, Inventory, ErpOrder, Invoice, Payment, Employee → MongoDB
 *   - ERP_Audit                                                        → ScyllaDB (immutable audit log)
 */
import {
  classFields,
  describeAnswers,
  describeBodies,
  listOf,
  object,
  results,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { applyFields } from "../../core/cloud-schema.ts";
import {
  ERP_ORDER_CLASS,
  erpCustomerAclMigration,
  erpOrderClassMigration,
} from "./erp-migrations.ts";
import { normalizeAcl } from "../rest/crud.guard.ts";
import {
  accessOf,
  isTeam,
  listQuery,
  readOnlyRules,
  readQuery,
  recordFor,
  shownTo,
} from "../rest/owned-records.ts";
import { checkReadOnlyFields } from "../../security/read-only.ts";
import { aclFor, userIdOf } from "../rest/owned-records-migration.ts";

export { ERP_ORDER_CLASS };
import { erpTeam } from "./erp-team.ts";
import { erpNumbers } from "./erp-numbers.ts";
import { erpMoney, withSums } from "./erp-money.ts";
import { defineTraitClasses, errRes, wireJson } from "../../core/trait-utils.ts";

// ─── Schemas ERP (fuente de verdad única) ─────────────────────────────────────

export const ERP_SCHEMAS = {
  // ── Catálogo e Inventario (MongoDB) ────────────────────────────────────────
  Product: {
    fields: {
      sku: { type: "String", required: true },
      name: { type: "String", required: true },
      description: { type: "String" },
      salePrice: { type: "Number", required: true },
      costPrice: { type: "Number", defaultValue: 0 },
      stockQty: { type: "Number", defaultValue: 0 },
      minStockQty: { type: "Number", defaultValue: 0 }, // Umbral de reorden
      category: { type: "String", defaultValue: "general" },
      barcode: { type: "String" },
      unit: { type: "String", defaultValue: "unit" },
    },
    options: {},
  },
  Warehouse: {
    fields: {
      name: { type: "String", required: true },
      code: { type: "String", required: true },
      address: { type: "String" },
      manager: { type: "Pointer", targetClass: "_User" },
      isDefault: { type: "Boolean", defaultValue: false },
    },
    options: {},
  },
  Inventory: {
    fields: {
      product: { type: "Pointer", targetClass: "Product", required: true },
      warehouse: { type: "Pointer", targetClass: "Warehouse", required: true },
      quantity: { type: "Number", required: true, defaultValue: 0 },
    },
    options: {},
  },
  // Who the business buys from. `supplier` of an order is a person with an account; `vendor`, one of these.
  Supplier: {
    fields: {
      name: { type: "String", required: true },
      contactName: { type: "String" },
      email: { type: "String" },
      phone: { type: "String" },
      address: { type: "String" },
      taxId: { type: "String" },
      notes: { type: "String" },
      status: { type: "String", defaultValue: "active" }, // active|inactive
    },
    options: {},
  },
  // ── Compras y Ventas (MongoDB) ─────────────────────────────────────────────
  ErpOrder: {
    fields: {
      type: { type: "String", required: true }, // purchase | sale
      status: { type: "String", defaultValue: "draft" }, // draft|approved|fulfilled|cancelled
      customer: { type: "Pointer", targetClass: "_User" },
      supplier: { type: "Pointer", targetClass: "_User" },
      number: { type: "String" }, // the server gives one when it does not come (erp-numbers.ts)
      series: { type: "String" }, // the ErpSeries that gave it, and its place in it
      seq: { type: "Number" },
      account: { type: "Pointer", targetClass: "Account" }, // the company it is sold to (CRM)
      vendor: { type: "Pointer", targetClass: "Supplier" },
      currency: { type: "String" },
      notes: { type: "String" },
      items: { type: "Array", required: true }, // [{product:{__type,className,objectId}, qty, price}]
      subtotal: { type: "Number", defaultValue: 0 },
      tax: { type: "Number", defaultValue: 0 },
      total: { type: "Number", defaultValue: 0 },
      expectedAt: { type: "Date" },
    },
    options: {},
  },
  Invoice: {
    fields: {
      number: { type: "String", required: false }, // it takes one when it is sent (erp-numbers.ts)
      series: { type: "String" }, // the ErpSeries that gave it, and its place in it
      seq: { type: "Number" },
      customer: { type: "Pointer", targetClass: "_User" }, // this or account is required
      account: { type: "Pointer", targetClass: "Account" },
      order: { type: "Pointer", targetClass: "ErpOrder" },
      currency: { type: "String" },
      notes: { type: "String" },
      lines: { type: "Array", required: true }, // [{description, qty, price, tax}]
      subtotal: { type: "Number", defaultValue: 0 },
      tax: { type: "Number", defaultValue: 0 },
      total: { type: "Number", defaultValue: 0 },
      status: { type: "String", defaultValue: "draft" }, // draft|sent|paid|overdue|cancelled
      dueDate: { type: "Date" },
      paidAt: { type: "Date" },
      paidAmount: { type: "Number" }, // all that was paid, what was given back included (erp-money.ts)
      refundedAmount: { type: "Number" },
      waivedAmount: { type: "Number" }, // the part given back that is no longer owed
      lastPayment: { type: "String" }, // the Payment of the last change of these sums
    },
    options: {},
  },
  // The numbers of orders and invoices: a prefix and where it starts.
  ErpSeries: {
    fields: {
      kind: { type: "String", required: true }, // invoice|sale|purchase
      name: { type: "String", required: true },
      prefix: { type: "String", required: true },
      start: { type: "Number", required: true },
      digits: { type: "Number", required: true },
      isDefault: { type: "Boolean" }, // the one new documents take
      used: { type: "Boolean" }, // it gave a number: prefix, start and digits stay
    },
    options: {},
  },
  Payment: {
    fields: {
      type: { type: "String" }, // payment|refund
      amount: { type: "Number", required: true },
      currency: { type: "String" },
      method: { type: "String", required: true }, // bank_transfer|card|cash|crypto
      invoice: { type: "Pointer", targetClass: "Invoice" },
      status: { type: "String", defaultValue: "pending" }, // pending|recording|completed|failed|refunded
      transactionId: { type: "String" },
      reason: { type: "String" }, // of a refund
      processedAt: { type: "Date" },
    },
    options: {},
  },
  Employee: {
    fields: {
      name: { type: "String", required: true },
      email: { type: "String", required: true },
      role: { type: "String", required: true },
      department: { type: "String", required: true },
      salary: { type: "Number", required: true },
      currency: { type: "String", defaultValue: "USD" },
      startDate: { type: "Date", required: true },
      status: { type: "String", defaultValue: "active" }, // active|inactive|terminated
    },
    options: {},
  },
  // ── Audit Log Inmutable → ScyllaDB (Time-Series) ──────────────────────────
  ERP_Audit: {
    fields: {
      action: { type: "String", required: true }, // ORDER_FULFILLED, INVOICE_PAID, STOCK_MOVED
      user: { type: "Pointer", targetClass: "_User" },
      timestamp: { type: "Date", required: true },
      previous_state: { type: "Object" },
      new_state: { type: "Object" },
      referenceId: { type: "String" }, // objectId del documento afectado
      referenceClass: { type: "String" }, // className del documento afectado
    },
    options: { "x-database": "scylla" }, // Smart Routing → ScyllaDB
  },
} as const;

// ─── Helpers (mismos que CRMTrait, copiados para evitar dependencias circulares) ───

function parseQueryParams(url: URL): Record<string, any> {
  const query: Record<string, any> = {};
  url.searchParams.forEach((v, k) => {
    try {
      query[k] = k === "where" ? JSON.parse(v) : v;
    } catch {
      query[k] = v;
    }
  });
  return query;
}

function matchPath(pattern: string, url: string): Record<string, string> | null {
  const result = new URLPattern({ pathname: pattern }).exec(url);
  return result ? (result.pathname.groups as Record<string, string>) : null;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(wireJson(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A ZenithError as its Parse error; anything else a generic 500, logged (core/trait-utils.ts). */
const errorResponse = errRes;

/** Creates with the class definition of ERP_SCHEMAS: its defaults, and its required fields (142). */
function createWith(
  db: any,
  className: keyof typeof ERP_SCHEMAS,
  doc: Record<string, any>,
): Promise<any> {
  return Promise.resolve().then(() =>
    db.create(className, applyFields(className, ERP_SCHEMAS[className].fields as any, doc))
  );
}

/** Escribe una entrada de auditoría inmutable en ScyllaDB (fire-and-forget) */
function auditLog(
  db: any,
  obs: any,
  action: string,
  referenceId: string,
  referenceClass: string,
  user: any,
  prev?: unknown,
  next?: unknown,
): void {
  createWith(db, "ERP_Audit", {
    action,
    user: user ? { __type: "Pointer", className: "_User", objectId: user.objectId } : null,
    timestamp: new Date().toISOString(),
    referenceId,
    referenceClass,
    previous_state: prev ?? null,
    new_state: next ?? null,
  }).catch((e: Error) => obs?.warn?.(`[ERPTrait] Audit log failed: ${e.message}`));
}

/**
 * The ACL of an order or invoice: the customer (and the supplier of an order) read it; nobody else but the master
 * key. Without a customer or supplier it is the master key's only (an empty ACL).
 */
function partyAcl(doc: Record<string, any>) {
  return aclFor([], [userIdOf(doc, "customer"), userIdOf(doc, "supplier")]) ?? {};
}

/** The ACL of a write: the master key's own (normalised), else the one of its parties. */
function aclOfWrite(data: Record<string, any>, merged: Record<string, any>) {
  return data.ACL !== undefined && data.ACL !== null ? normalizeAcl(data.ACL) : partyAcl(merged);
}

/** Recalcula totales de un Order o Invoice a partir de sus líneas */
function recalculateTotals(
  lines: Array<{ price: number; qty: number; tax?: number }>,
): { subtotal: number; tax: number; total: number } {
  let subtotal = 0;
  let tax = 0;
  for (const line of lines) {
    const lineTotal = (line.price ?? 0) * (line.qty ?? 1);
    subtotal += lineTotal;
    tax += lineTotal * ((line.tax ?? 0) / 100);
  }
  return {
    subtotal: parseFloat(subtotal.toFixed(2)),
    tax: parseFloat(tax.toFixed(2)),
    total: parseFloat((subtotal + tax).toFixed(2)),
  };
}

// ─── Trait Principal ──────────────────────────────────────────────────────────

/**
 * ERP trait: products, warehouses, inventory, orders, invoices, payments and employees under
 * `/zen/erp/*`, with stock adjustments, order fulfilment and an immutable audit log.
 *
 * @barrits-trait ZenithERPTrait
 * @barrits-summary ZenithERPTrait
 * @barrits-provides erp_routes, erp
 * @barrits-consumes acl, cloud, db, telemetry
 * @barrits-tags uses:events, uses:schema, uses:migrations
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const ERPTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithERPTrait",
  provides: ["erp_routes", "erp"],
  consumes: ["acl", "cloud", "db", "telemetry"],
  tags: ["uses:events", "uses:schema", "uses:migrations"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Enterprise ERP: CRUD completo (Product, ErpOrder, Invoice, Payment, Employee, Warehouse, Inventory), auditorías inmutables en ScyllaDB, lógica transaccional de inventario.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const acl = deps.traits["acl"];
    const cloud = deps.traits["cloud"];
    const rulesFor = (cls: string, ctx: any) => readOnlyRules(deps.traits["schema"], cls, ctx);
    const events = deps.traits["events"];
    const obs = deps.traits["telemetry"];

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithERPTrait", ERP_SCHEMAS, {
      Inventory: ["product.objectId"],
      Payment: ["invoice.objectId,-createdAt"],
    });
    const createAny = (cls: string, doc: Record<string, any>) =>
      createWith(db, cls as keyof typeof ERP_SCHEMAS, doc);
    const numbers = erpNumbers(db, createAny);
    /** Moves a draft to `status` with its number, in one write; nothing when it is no longer that draft. */
    const issue = async (
      invoice: Record<string, any>,
      conditions: Record<string, unknown>,
      patch: Record<string, unknown>,
      seriesId?: string,
    ): Promise<any> => {
      const write = (more: Record<string, unknown>) =>
        db.updateIf("Invoice", invoice.objectId, conditions, { ...patch, ...more });
      // A draft of before, or one the master key named, keeps its number.
      if (invoice.number) return await write({});
      return await numbers.take("invoice", (n) => {
        // Of two that send it at once only one finds it without a number.
        conditions = { ...conditions, number: null };
        return write({ ...n });
      }, seriesId);
    };
    const money = erpMoney({
      db,
      events,
      create: createAny,
      audit: (...args) => auditLog(db, obs, ...args),
      send: (invoice) => issue(invoice, { status: "draft" }, { status: "sent" }),
    });
    // Orders used to live in `Order`, shared with the e-commerce plugin: the migration moves them to ErpOrder.
    deps.traits["migrations"]?.register?.(erpOrderClassMigration);
    // Orders and invoices written before customers could read them get an ACL from their customer.
    deps.traits["migrations"]?.register?.(erpCustomerAclMigration);

    // ── Who may do what ───────────────────────────────────────────────────────
    // Every write stays with the master key: catalog, stock, fulfilment, invoicing and payroll act with the
    // company's authority. The customer of an order or invoice (and the supplier of an order) reads it: the
    // server writes their ACL from those pointers. A user reads nothing else; another's order is a 404.

    /** How many there are in all, for a list that asks with `count=1`. */
    const counted = async (query: Record<string, any>, cls: string, where: Record<string, any>) =>
      query.count === "1" || query.count === 1 ? { count: await db.count(cls, where) } : {};

    /** Saves a change. One of the team's only applies to the state it was read in: not once it was approved or sent. */
    const saveAsRead = async (cls: string, existing: any, ctx: any, patch: any) => {
      const { objectId, status } = existing;
      if (!isTeam(ctx)) return await db.update(cls, { objectId }, patch);
      const updated = await db.updateIf(cls, objectId, { status }, patch);
      if (!updated) {
        throw new ZenithError(
          ZenithErrorCode.OPERATION_FORBIDDEN,
          "Somebody changed it at the same time: read it again.",
          409,
        );
      }
      return await db.read(cls, objectId);
    };

    // 2. Cloud Triggers
    if (cloud?.beforeSave) {
      // beforeSave Invoice: validar customer, recalcular totales
      cloud.beforeSave("Invoice", async (request: any) => {
        const invoice = request.object;
        if (!invoice.customer && !invoice.account) {
          throw ZenithErrors.validationFailed("Toda factura debe tener un cliente asignado.");
        }
        if (invoice.lines && Array.isArray(invoice.lines) && invoice.lines.length > 0) {
          const totals = recalculateTotals(invoice.lines);
          invoice.subtotal = totals.subtotal;
          invoice.tax = totals.tax;
          invoice.total = totals.total;
        }
      });

      // afterSave Payment: one written by hand with the master key counts in its invoice, once.
      cloud.afterSave("Payment", async (request: any) => {
        try {
          await money.recorded(request.object?.objectId, request.user);
        } catch (e) {
          obs?.warn?.(`[ERPTrait] Payment afterSave error: ${(e as Error).message}`);
        }
      });
    }

    /** Takes `qty` of a product in one step from the stock it read; what is left, or why it could not. */
    const takeStock = async (
      id: string,
      qty: number,
    ): Promise<string | { stockQty: number; min: number; name: string }> => {
      for (let attempt = 0; attempt < 20; attempt++) {
        const product = await db.read("Product", id);
        if (!product) return `Producto ${id} no encontrado.`;
        const stock = product.stockQty ?? 0;
        if (stock < qty) {
          return `Stock insuficiente para '${product.name}': disponible ${stock}, requerido ${qty}.`;
        }
        const stockQty = stock - qty;
        if (
          await db.updateIf("Product", id, { stockQty: product.stockQty ?? null }, { stockQty })
        ) {
          return { stockQty, min: product.minStockQty ?? 0, name: product.name };
        }
      }
      return `El stock del producto ${id} cambia demasiado deprisa; inténtalo de nuevo.`;
    };

    // 3. Cloud Functions
    if (cloud?.define) {
      /**
       * Fulfill Order: reduce el inventario verificando stock previamente.
       * Transaccional: si no hay stock suficiente para UN item, aborta todo.
       */
      cloud.define("erp_fulfillOrder", async (request: any) => {
        const { orderId } = request.params;
        const order = await db.read(ERP_ORDER_CLASS, orderId);
        if (!order) throw ZenithErrors.notFound(ERP_ORDER_CLASS, orderId);
        if (order.status !== "approved") {
          throw ZenithErrors.invalidRequest(
            `La orden ${orderId} no está en estado 'approved'. Estado actual: '${order.status}'.`,
          );
        }

        // One line per product: two lines of the same product need the sum of both.
        const wanted = new Map<string, number>();
        for (const item of order.items ?? []) {
          const id = item.product?.objectId;
          if (id) wanted.set(id, (wanted.get(id) ?? 0) + (Number(item.qty) || 0));
        }

        // The order is taken first and in one step: of two requests at once, only one ships it.
        const taken = await db.updateIf(ERP_ORDER_CLASS, orderId, { status: "approved" }, {
          status: "fulfilled",
          updatedAt: new Date().toISOString(),
        });
        if (!taken) {
          throw ZenithErrors.invalidRequest(`La orden ${orderId} ya se está cumpliendo.`);
        }

        // Each product goes down only from the stock that was read; if one is short or fails, all of it is undone.
        const done: Array<[string, number]> = [];
        const low: Array<{ productId: string; name: string; stockQty: number }> = [];
        try {
          const short: string[] = [];
          for (const [id, qty] of wanted) {
            if (order.type === "purchase") {
              // It comes in: what was bought is added to the stock.
              await db.update("Product", { objectId: id }, {
                stockQty: { __op: "Increment", amount: qty },
              });
              done.push([id, -qty]);
              continue;
            }
            const left = await takeStock(id, qty);
            if (typeof left === "string") short.push(left);
            else {
              done.push([id, qty]);
              if (left.stockQty <= left.min) {
                low.push({ productId: id, name: left.name, stockQty: left.stockQty });
              }
            }
          }
          if (short.length) {
            throw ZenithErrors.invalidRequest(
              `Fulfillment bloqueado por stock:\n${short.join("\n")}`,
            );
          }
        } catch (e) {
          for (const [id, qty] of done) {
            await db.update("Product", { objectId: id }, {
              stockQty: { __op: "Increment", amount: qty },
            });
          }
          await db.update(ERP_ORDER_CLASS, { objectId: orderId }, { status: "approved" });
          throw e;
        }
        for (const p of low) {
          obs?.warn?.(
            `[ERPTrait] ⚠️ Stock bajo para '${p.name}': ${p.stockQty} unidades restantes.`,
          );
          events?.emit?.("ERP.lowStock", p);
        }

        const prev = { status: order.status };
        auditLog(db, obs, "ORDER_FULFILLED", orderId, ERP_ORDER_CLASS, request.user, prev, {
          status: "fulfilled",
        });
        if (events) events.emit("ERP.orderFulfilled", { orderId });

        return { success: true, message: `Orden ${orderId} cumplida e inventario actualizado.` };
      });
    }

    // ─── 4. traitApi interno ──────────────────────────────────────────────────

    const traitApi = {
      // ── Product ──────────────────────────────────────────────────────────────

      listProducts: async (query: Record<string, any>, ctx: any) => {
        const caller = {
          user: ctx.user,
          master: ctx.master,
          ...(ctx.readOnly ? { readOnly: true } : {}),
        };
        await cloud?.runBeforeFind?.("Product", { query, ...caller });
        const rules = await rulesFor("Product", ctx);
        const { where, order, limit, skip } = listQuery(query, rules);
        const results = limit > 0 ? await db.find("Product", where, { limit, skip, order }) : [];
        await cloud?.runAfterFind?.("Product", { results, ...caller });
        return { results: shownTo(rules, results), ...(await counted(query, "Product", where)) };
      },

      getProduct: async (objectId: string, ctx: any) => {
        const obj = await db.read("Product", objectId);
        if (!obj) throw ZenithErrors.notFound("Product", objectId);
        return shownTo(await rulesFor("Product", ctx), obj);
      },

      createProduct: async (data: Record<string, any>, ctx: any) => {
        if (!data.sku || !data.name || data.salePrice === undefined) {
          throw ZenithErrors.validationFailed("sku, name y salePrice son obligatorios.");
        }
        await cloud?.runBeforeSave?.("Product", {
          object: data,
          user: ctx.user,
          master: ctx.master,
        });
        const created = await createWith(db, "Product", {
          ...data,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        await cloud?.runAfterSave?.("Product", {
          object: created,
          user: ctx.user,
          master: ctx.master,
        });
        if (events) events.emit("ERP.productCreated", created);
        return created;
      },

      updateProduct: async (objectId: string, data: Record<string, any>, ctx: any) => {
        const existing = await db.read("Product", objectId);
        if (!existing) throw ZenithErrors.notFound("Product", objectId);
        if (!ctx.master && !acl?.checkWrite(existing.ACL, ctx.user)) throw ZenithErrors.forbidden();
        const updated = await db.update("Product", { objectId }, {
          ...data,
          updatedAt: new Date().toISOString(),
        });
        if (events) events.emit("ERP.productUpdated", { objectId, changes: data });
        return updated;
      },

      deleteProduct: async (objectId: string, ctx: any) => {
        const existing = await db.read("Product", objectId);
        if (!existing) throw ZenithErrors.notFound("Product", objectId);
        if (!ctx.master && !acl?.checkWrite(existing.ACL, ctx.user)) throw ZenithErrors.forbidden();
        await db.delete("Product", { objectId });
        auditLog(db, obs, "PRODUCT_DELETED", objectId, "Product", ctx.user, existing, null);
        if (events) events.emit("ERP.productDeleted", { objectId });
        return { success: true };
      },

      // ── Inventory ─────────────────────────────────────────────────────────────

      getInventoryStock: async (productId: string, ctx: any) => {
        const product = await db.read("Product", productId);
        if (!product) throw ZenithErrors.notFound("Product", productId);
        const rules = await rulesFor("Product", ctx);
        if (rules) {
          checkReadOnlyFields("Product", ["name", "stockQty", "minStockQty"], rules.fields);
        }
        const warehouseBreakdown = shownTo(
          await rulesFor("Inventory", ctx),
          await db.find("Inventory", { "product.objectId": productId }),
        );
        return {
          productId,
          productName: product.name,
          globalStock: product.stockQty ?? 0,
          minStockQty: product.minStockQty ?? 0,
          isLowStock: (product.stockQty ?? 0) <= (product.minStockQty ?? 0),
          warehouseBreakdown,
        };
      },

      // ── Order ─────────────────────────────────────────────────────────────────

      listOrders: async (query: Record<string, any>, ctx: any) => {
        const a = await accessOf(db, ctx);
        const rules = await rulesFor(ERP_ORDER_CLASS, ctx);
        const { where, order, limit, skip } = listQuery(query, rules);
        const seen = readQuery(where, a);
        const results = limit > 0
          ? await db.find(ERP_ORDER_CLASS, seen, { limit, skip, order })
          : [];
        return {
          results: shownTo(rules, results),
          ...(await counted(query, ERP_ORDER_CLASS, seen)),
        };
      },

      getOrder: async (objectId: string, ctx: any) =>
        shownTo(
          await rulesFor(ERP_ORDER_CLASS, ctx),
          await recordFor(db, ERP_ORDER_CLASS, objectId, await accessOf(db, ctx)),
        ),

      createOrder: async (data: Record<string, any>, ctx: any) => {
        if (!data.type || !data.items?.length) {
          throw ZenithErrors.validationFailed(
            "type e items son obligatorios para crear una Orden.",
          );
        }
        const totals = recalculateTotals(data.items);
        await cloud?.runBeforeSave?.(ERP_ORDER_CLASS, {
          object: data,
          user: ctx.user,
          master: ctx.master,
        });
        const write = (number: Record<string, unknown>) =>
          createWith(db, ERP_ORDER_CLASS, {
            ...data,
            ACL: aclOfWrite(data, data),
            ...totals,
            ...number,
            status: "draft",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        // An order is never deleted: it takes its number when it is created and keeps it if it is cancelled.
        const created = data.number
          ? await write({})
          : await numbers.take(data.type === "purchase" ? "purchase" : "sale", (n) =>
            write({ ...n }));
        await cloud?.runAfterSave?.(ERP_ORDER_CLASS, {
          object: created,
          user: ctx.user,
          master: ctx.master,
        });
        auditLog(db, obs, "ORDER_CREATED", created.objectId, ERP_ORDER_CLASS, ctx.user, null, {
          status: "draft",
        });
        if (events) events.emit("ERP.orderCreated", created);
        return created;
      },

      updateOrder: async (objectId: string, data: Record<string, any>, ctx: any) => {
        const existing = await db.read(ERP_ORDER_CLASS, objectId);
        if (!existing) throw ZenithErrors.notFound(ERP_ORDER_CLASS, objectId);
        if (existing.status === "fulfilled" || existing.status === "cancelled") {
          throw ZenithErrors.invalidRequest(
            `No se puede modificar una orden en estado '${existing.status}'.`,
          );
        }
        if (!ctx.master && !acl?.checkWrite(existing.ACL, ctx.user)) throw ZenithErrors.forbidden();
        // Recalcular totales si se modifican items
        const patch = { ...data };
        if (data.items) {
          Object.assign(patch, recalculateTotals(data.items));
        }
        if (data.ACL !== undefined || data.customer !== undefined || data.supplier !== undefined) {
          patch.ACL = aclOfWrite(data, { ...existing, ...data });
        }
        const updated = await saveAsRead(ERP_ORDER_CLASS, existing, ctx, {
          ...patch,
          updatedAt: new Date().toISOString(),
        });
        auditLog(db, obs, "ORDER_UPDATED", objectId, ERP_ORDER_CLASS, ctx.user, existing, patch);
        return updated;
      },

      // ── Invoice ───────────────────────────────────────────────────────────────

      listInvoices: async (query: Record<string, any>, ctx: any) => {
        const a = await accessOf(db, ctx);
        const rules = await rulesFor("Invoice", ctx);
        const { where, order, limit, skip } = listQuery(query, rules);
        const seen = readQuery(where, a);
        const results = limit > 0 ? await db.find("Invoice", seen, { limit, skip, order }) : [];
        return {
          results: shownTo(rules, results.map(withSums)),
          ...(await counted(query, "Invoice", seen)),
        };
      },

      getInvoice: async (objectId: string, ctx: any) =>
        shownTo(
          await rulesFor("Invoice", ctx),
          withSums(await recordFor(db, "Invoice", objectId, await accessOf(db, ctx))),
        ),

      createInvoice: async (data: Record<string, any>, ctx: any) => {
        if (!(data.customer || data.account) || !data.lines?.length) {
          throw ZenithErrors.validationFailed("customer (o account) y lines son obligatorios.");
        }
        // beforeSave trigger calculará totales; el número lo toma al enviarse
        await cloud?.runBeforeSave?.("Invoice", {
          object: data,
          user: ctx.user,
          master: ctx.master,
        });
        const created = await createWith(db, "Invoice", {
          ...data,
          ACL: aclOfWrite(data, data),
          status: "draft",
          createdAt: new Date().toISOString(),
        });
        await cloud?.runAfterSave?.("Invoice", {
          object: created,
          user: ctx.user,
          master: ctx.master,
        });
        if (events) events.emit("ERP.invoiceCreated", created);
        return withSums(created);
      },

      updateInvoice: async (objectId: string, data: Record<string, any>, ctx: any) => {
        const existing = await db.read("Invoice", objectId);
        if (!existing) throw ZenithErrors.notFound("Invoice", objectId);
        if (existing.status === "paid") {
          throw ZenithErrors.invalidRequest("No se puede modificar una factura pagada.");
        }
        if (!ctx.master && !acl?.checkWrite(existing.ACL, ctx.user)) throw ZenithErrors.forbidden();
        const patch = { ...data };
        if (data.lines) Object.assign(patch, recalculateTotals(data.lines));
        if (data.ACL !== undefined || data.customer !== undefined) {
          patch.ACL = aclOfWrite(data, { ...existing, ...data });
        }
        const status = patch.status ?? existing.status;
        if (!existing.number && !patch.number && status !== "draft" && status !== "cancelled") {
          // The master key sends it by changing its state: it takes its number in the same write.
          if (!(await issue(existing, { status: existing.status }, patch))) {
            throw new ZenithError(
              ZenithErrorCode.OPERATION_FORBIDDEN,
              "Somebody changed it at the same time: read it again.",
              409,
            );
          }
        } else {
          await saveAsRead("Invoice", existing, ctx, {
            ...patch,
            updatedAt: new Date().toISOString(),
          });
        }
        auditLog(db, obs, "INVOICE_UPDATED", objectId, "Invoice", ctx.user, existing, patch);
        return withSums(await db.read("Invoice", objectId));
      },

      // ── Employee ──────────────────────────────────────────────────────────────

      listEmployees: async (query: Record<string, any>, ctx: any) => {
        const rules = await rulesFor("Employee", ctx);
        const { where, order, limit, skip } = listQuery(query, rules);
        const results = limit > 0 ? await db.find("Employee", where, { limit, skip, order }) : [];
        return { results: shownTo(rules, results), ...(await counted(query, "Employee", where)) };
      },

      createEmployee: async (data: Record<string, any>, ctx: any) => {
        if (
          !data.name || !data.email || !data.role || !data.department ||
          data.salary === undefined || !data.startDate
        ) {
          throw ZenithErrors.validationFailed(
            "name, email, role, department, salary y startDate son obligatorios.",
          );
        }
        await cloud?.runBeforeSave?.("Employee", {
          object: data,
          user: ctx.user,
          master: ctx.master,
        });
        const created = await createWith(db, "Employee", {
          ...data,
          status: "active",
          createdAt: new Date().toISOString(),
        });
        await cloud?.runAfterSave?.("Employee", {
          object: created,
          user: ctx.user,
          master: ctx.master,
        });
        auditLog(db, obs, "EMPLOYEE_HIRED", created.objectId, "Employee", ctx.user, null, {
          name: created.name,
        });
        if (events) events.emit("ERP.employeeHired", created);
        return created;
      },
    };

    // ─── 5. Rutas HTTP ────────────────────────────────────────────────────────

    const erp_routes = [
      // ── Products ─────────────────────────────────────────────────────────────

      {
        method: "GET" as const,
        path: "/zen/erp/products",
        readOnly: true,
        _openapi: { summary: "Lista los productos", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonResponse(
              await traitApi.listProducts(parseQueryParams(new URL(req.url)), ctx),
            );
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "GET" as const,
        path: "/zen/erp/products/:objectId",
        readOnly: true,
        _openapi: { summary: "Lee un producto", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/products/:objectId", req.url);
            return jsonResponse(await traitApi.getProduct(p!.objectId, ctx));
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "POST" as const,
        path: "/zen/erp/products",
        _openapi: {
          summary: "Crea un producto",
          tags: ["ERP"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["sku", "name", "salePrice"],
                  properties: {
                    sku: { type: "string" },
                    name: { type: "string" },
                    salePrice: { type: "number" },
                    description: { type: "string" },
                  },
                },
              },
            },
          },
        },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonResponse(await traitApi.createProduct(await req.json(), ctx), 201);
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "PUT" as const,
        path: "/zen/erp/products/:objectId",
        _openapi: { summary: "Actualiza un producto", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/products/:objectId", req.url);
            return jsonResponse(await traitApi.updateProduct(p!.objectId, await req.json(), ctx));
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "DELETE" as const,
        path: "/zen/erp/products/:objectId",
        _openapi: { summary: "Borra un producto", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/products/:objectId", req.url);
            await traitApi.deleteProduct(p!.objectId, ctx);
            return new Response(null, { status: 204 });
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      // ── Inventory ─────────────────────────────────────────────────────────────

      {
        method: "GET" as const,
        path: "/zen/erp/inventory/:productId/stock",
        readOnly: true,
        _openapi: {
          summary: "Stock de un producto",
          description:
            "Retorna stock global y desglose por almacén, incluyendo alerta de stock bajo.",
          tags: ["ERP", "Inventory"],
          parameters: [{
            name: "productId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/inventory/:productId/stock", req.url);
            return jsonResponse(await traitApi.getInventoryStock(p!.productId, ctx));
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      // ── Orders ────────────────────────────────────────────────────────────────

      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/erp/orders",
        readOnly: true,
        _openapi: { summary: "Lista los pedidos", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonResponse(await traitApi.listOrders(parseQueryParams(new URL(req.url)), ctx));
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/erp/orders/:objectId",
        readOnly: true,
        _openapi: { summary: "Lee un pedido", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/orders/:objectId", req.url);
            return jsonResponse(await traitApi.getOrder(p!.objectId, ctx));
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "POST" as const,
        path: "/zen/erp/orders",
        _openapi: {
          summary: "Crea un pedido",
          tags: ["ERP"],
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["type", "items"],
                  properties: {
                    type: { type: "string", enum: ["purchase", "sale"] },
                    items: { type: "array" },
                  },
                },
              },
            },
          },
        },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonResponse(await traitApi.createOrder(await req.json(), ctx), 201);
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "PUT" as const,
        path: "/zen/erp/orders/:objectId",
        _openapi: { summary: "Actualiza un pedido", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/orders/:objectId", req.url);
            return jsonResponse(await traitApi.updateOrder(p!.objectId, await req.json(), ctx));
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "POST" as const,
        path: "/zen/erp/orders/:orderId/fulfill",
        _openapi: {
          summary: "Completa un pedido",
          description:
            "Una venta deduce inventario; una compra lo suma. Valida stock suficiente ANTES de modificar (integridad transaccional). Requiere estado 'approved'.",
          tags: ["ERP"],
          parameters: [{ name: "orderId", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/orders/:orderId/fulfill", req.url);
            const result = await cloud?.run?.("erp_fulfillOrder", { orderId: p!.orderId }, {
              master: true,
              user: ctx.user,
            });
            return jsonResponse(result);
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      // ── Invoices ──────────────────────────────────────────────────────────────

      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/erp/invoices",
        readOnly: true,
        _openapi: { summary: "Lista las facturas", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonResponse(
              await traitApi.listInvoices(parseQueryParams(new URL(req.url)), ctx),
            );
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/erp/invoices/:objectId",
        readOnly: true,
        _openapi: { summary: "Lee una factura", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/invoices/:objectId", req.url);
            return jsonResponse(await traitApi.getInvoice(p!.objectId, ctx));
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "POST" as const,
        path: "/zen/erp/invoices",
        _openapi: {
          summary: "Crea una factura",
          description:
            "Nace como borrador, sin número: toma el siguiente de su serie al pasar a sent. Los totales se calculan automáticamente.",
          tags: ["ERP"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonResponse(await traitApi.createInvoice(await req.json(), ctx), 201);
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "PUT" as const,
        path: "/zen/erp/invoices/:objectId",
        _openapi: { summary: "Actualiza una factura", tags: ["ERP"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = matchPath("/zen/erp/invoices/:objectId", req.url);
            return jsonResponse(await traitApi.updateInvoice(p!.objectId, await req.json(), ctx));
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      // ── Employees ─────────────────────────────────────────────────────────────

      {
        method: "GET" as const,
        path: "/zen/erp/employees",
        readOnly: true,
        _openapi: { summary: "Lista los empleados", tags: ["ERP", "HR"] },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonResponse(
              await traitApi.listEmployees(parseQueryParams(new URL(req.url)), ctx),
            );
          } catch (e) {
            return errorResponse(e);
          }
        },
      },

      {
        method: "POST" as const,
        path: "/zen/erp/employees",
        _openapi: {
          summary: "Registra un empleado",
          tags: ["ERP", "HR"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonResponse(await traitApi.createEmployee(await req.json(), ctx), 201);
          } catch (e) {
            return errorResponse(e);
          }
        },
      },
    ];

    describeBodies(erp_routes, {
      "PUT /zen/erp/products/:objectId": object(classFields(ERP_SCHEMAS.Product.fields, false)),
      "PUT /zen/erp/orders/:objectId": object(classFields(ERP_SCHEMAS.ErpOrder.fields, false)),
      "POST /zen/erp/orders/:orderId/fulfill": null,
      "POST /zen/erp/invoices": object(classFields(ERP_SCHEMAS.Invoice.fields)),
      "PUT /zen/erp/invoices/:objectId": object(classFields(ERP_SCHEMAS.Invoice.fields, false)),
      "POST /zen/erp/employees": object(classFields(ERP_SCHEMAS.Employee.fields)),
    });

    const product = stored(ERP_SCHEMAS.Product.fields);
    const order = stored(ERP_SCHEMAS.ErpOrder.fields);
    const invoice = stored(ERP_SCHEMAS.Invoice.fields, {
      pendingAmount: "number Lo que falta por cobrar",
    });
    const employee = stored(ERP_SCHEMAS.Employee.fields);
    describeAnswers(erp_routes, {
      "GET /zen/erp/products": results(product, { count: "integer Con count=1" }),
      "GET /zen/erp/products/:objectId": product,
      "POST /zen/erp/products": { 201: product },
      "PUT /zen/erp/products/:objectId": product,
      "DELETE /zen/erp/products/:objectId": null,
      "GET /zen/erp/orders": results(order, { count: "integer Con count=1" }),
      "GET /zen/erp/orders/:objectId": order,
      "POST /zen/erp/orders": { 201: order },
      "PUT /zen/erp/orders/:objectId": order,
      "GET /zen/erp/invoices": results(invoice, { count: "integer Con count=1" }),
      "GET /zen/erp/invoices/:objectId": invoice,
      "POST /zen/erp/invoices": { 201: invoice },
      "PUT /zen/erp/invoices/:objectId": invoice,
      "GET /zen/erp/employees": results(employee, { count: "integer Con count=1" }),
      "POST /zen/erp/employees": { 201: employee },
      "GET /zen/erp/inventory/:productId/stock": object({
        productId: "string!",
        productName: "string",
        globalStock: "number!",
        minStockQty: "number!",
        isLowStock: "boolean!",
        warehouseBreakdown: listOf(
          stored(ERP_SCHEMAS.Inventory.fields),
          "Lo que hay en cada almacén",
        ),
      }),
      "POST /zen/erp/orders/:orderId/fulfill": object({ success: "boolean!", message: "string" }),
    });

    return {
      "erp_routes": erp_routes,
      "erp": {
        ...traitApi,
        team: erpTeam({
          db,
          cloud,
          events,
          numbers,
          money,
          issue,
          list: async (
            cls: string,
            query: Record<string, any>,
            extra: Record<string, unknown> = {},
          ) => {
            const { where: asked, order, limit, skip } = listQuery(query);
            const where = Object.keys(extra).length ? { $and: [asked, extra] } : asked;
            return {
              results: limit > 0 ? await db.find(cls, where, { limit, skip, order }) : [],
              ...(await counted(query, cls, where)),
            };
          },
          create: createAny,
          audit: (action, id, cls, user, prev, next) =>
            auditLog(db, obs, action, id, cls, user, prev, next),
          api: traitApi,
        }),
      },
    };
  },
});
