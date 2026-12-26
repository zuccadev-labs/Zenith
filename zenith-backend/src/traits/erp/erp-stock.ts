/**
 * @module @zenith/traits/erp/erp-stock
 *
 * The stock of each product, in how many warehouses it is, and every change of it. All of a product's stock lives in
 * the product itself: `stockQty` is the total, and `stockElsewhere` what each warehouse other than the main one has.
 * The main one has the rest. So:
 *
 * - A transfer is one conditional write of one document: two at once never take the same units, and a process that
 *   dies has either moved them or not.
 * - The stock from before there were warehouses is in the main one without moving anything, and whoever writes only
 *   `stockQty` (another piece, the master key) changes the main one.
 *
 * Each change leaves its `ErpStockMovement`, as a payment does (erp-money.ts): it is written first, as `recording`, the
 * product names it in the write that moves the units (`lastMovement`) and only then is it `completed`. One left in
 * `recording` counts only if its product names it.
 *
 * An order moves several products, so its fulfilment is a run that anybody can finish: the order is `fulfilling` while it
 * lasts, and each movement has the id of the run and its product, so doing it again moves nothing twice. Whoever finds a
 * run that nobody holds any more (`resume`, on any replica) takes it to its end, forwards or back.
 */
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { listOf, object, stored } from "../../core/openapi-body.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { ERP_ORDER_CLASS } from "./erp-migrations.ts";

type Doc = Record<string, any>;

/** The `objectId` of the main warehouse: it is made with the first one a project adds, and always is the main one. */
export const MAIN_WAREHOUSE = "main";
export const MOVEMENT_CLASS = "ErpStockMovement";
export const MOVEMENT_TYPES = [
  "initial",
  "adjustment",
  "transfer",
  "sale",
  "purchase",
  "undo",
] as const;
type MovementType = typeof MOVEMENT_TYPES[number];

export const WAREHOUSE_RULES: FieldRules = {
  name: { type: "string", max: 200 },
  code: { type: "string", max: 40, nullable: true },
  address: { type: "string", max: 500, nullable: true },
  status: { type: "enum", values: ["active", "inactive"] },
};
const REASON = { type: "string", max: 300 } as const;
const WAREHOUSE_ID = { type: "string", max: 64 } as const;
export const ADJUST_RULES: FieldRules = {
  change: { type: "number", min: -1e9, max: 1e9 },
  reason: REASON,
  warehouseId: WAREHOUSE_ID,
};
export const TRANSFER_RULES: FieldRules = {
  fromWarehouseId: WAREHOUSE_ID,
  toWarehouseId: WAREHOUSE_ID,
  qty: { type: "number", min: 0.001, max: 1e9 },
  reason: REASON,
};
/** The state of an order while its products move, and how long a run is let alone without news of who started it. */
export const FULFILLING = "fulfilling";
const LEASE_MS = 60_000;
/** The fields of an order that only its run writes. */
export const RUN_FIELDS = ["stockRun", "stockRunAt", "stockUndo", "stockBy"] as const;
/** How long a change waits for its turn when many move the same product at once. */
const PATIENCE_MS = 15_000;

/**
 * Why the ERP refuses, sent as `reason` next to `code` and `error`: a screen says it in the person's language with it,
 * and with the data that comes along, without reading the message.
 */
export type ErpReason =
  | "not_enough_stock"
  | "order_busy"
  | "wrong_state"
  | "changed_meanwhile"
  | "warehouse_inactive"
  | "main_warehouse"
  | "over_pending"
  | "over_held"
  | "partly_paid"
  | "number_taken"
  | "series_used"
  | "prefix_taken"
  | "sku_taken";
/** A product there is not enough of. `there` is null when the product no longer exists. */
interface ShortOf {
  productId: string;
  name: string | null;
  there: number | null;
  asked: number;
}

/** A refusal: 409 and 119, unless told otherwise. */
export const conflict = (message: string, reason: ErpReason, data: Doc = {}) =>
  new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, message, 409, { reason, ...data });
/** The same as 400 and 102, for what already answered so. */
const refused = (message: string, reason: ErpReason, data: Doc = {}) =>
  new ZenithError(ZenithErrorCode.INVALID_QUERY, message, 400, { reason, ...data });
const pointer = (className: string, objectId: string) => ({
  __type: "Pointer",
  className,
  objectId,
});
/** Without the noise of adding decimals: 0.1 + 0.2 is 0.3. */
const units = (n: number) => parseFloat(n.toFixed(6));

/** What the warehouse routes answer, for the OpenAPI document. */
export const STOCK_ANSWERS = {
  breakdown: listOf(
    object({
      product: "object! Un puntero a Product",
      warehouse: "object! Un puntero a Warehouse",
      warehouseName: "string?",
      status: "string",
      isDefault: "boolean",
      quantity: "number!",
    }),
    "Lo que hay en cada almacén, el principal primero; vacía sin almacenes",
  ),
  content: object({
    productId: "string!",
    sku: "string",
    name: "string",
    unit: "string",
    quantity: "number! En este almacén",
    total: "number! En todos",
  }),
  movement: (fields: Parameters<typeof stored>[0]) => {
    const { status: _status, ...shown } = fields;
    return stored(shown);
  },
};

/** What each warehouse has of a product. The main one, what the others do not. */
function placesOf(product: Doc): Record<string, number> {
  const elsewhere: Record<string, number> = product.stockElsewhere ?? {};
  const away = Object.values(elsewhere).reduce((a, b) => a + b, 0);
  return { [MAIN_WAREHOUSE]: units((product.stockQty ?? 0) - away), ...elsewhere };
}

/** There are fewer units than asked for. */
class Short extends Error {
  constructor(override readonly name: string, readonly there: number) {
    super(`There are ${there}.`);
  }
}

/** Somebody else ended the run of an order, or turned it back. */
class Ended extends Error {}

interface Change {
  type: MovementType;
  /** The units that come in, or go out when negative; or what they are for the product as it is. */
  change: number | ((product: Doc) => number | Promise<number>);
  /** The id of its movement, when it is a step of a run: with one, it moves once however many times it is asked. */
  id?: string;
  /** Asked after reading the product: whether the step is still wanted. */
  wanted?: () => Promise<boolean>;
  /** Where; the main one by default. */
  warehouse?: string;
  /** For a transfer: where the units that go out come in. */
  to?: string;
  /** Even if less than none is left. */
  force?: boolean;
  reason?: string;
  orderId?: string;
  user?: any;
}

export interface ErpStockDeps {
  db: any;
  events: any;
  obs: any;
  create: (cls: string, doc: Doc) => Promise<Doc>;
  /** `extra` is a condition of the server, that a client could not send. */
  list: (cls: string, query: Doc, extra?: Doc, rules?: any) => Promise<Doc>;
  audit: (
    action: string,
    id: string,
    cls: string,
    user: any,
    prev?: unknown,
    next?: unknown,
  ) => void;
}

export function erpStock({ db, events, obs, create, list, audit }: ErpStockDeps) {
  const read = async (cls: string, id: string): Promise<Doc> => {
    const doc = await db.read(cls, id);
    if (!doc) throw ZenithErrors.notFound(cls, id);
    return doc;
  };

  const needsMongo = (what: string) => {
    if (!db.supports?.("aggregate")) throw ZenithErrors.invalidRequest(`${what} needs MongoDB.`);
  };

  const complete = (movement: string) =>
    db.updateIf(MOVEMENT_CLASS, movement, { status: "recording" }, { status: "completed" });
  /** Whether the units of a movement moved: it was completed, or its product still names it. */
  const counted = async (movement: string, productId: string): Promise<boolean> =>
    await countedIn(await db.read("Product", productId), movement);
  /** The same for a product already read: a movement is completed before its product names another. */
  const countedIn = async (product: Doc | null, movement: string): Promise<boolean> =>
    product?.lastMovement === movement ||
    (await db.read(MOVEMENT_CLASS, movement))?.status === "completed";

  /** The only place that changes the stock of a product: all of it in one write, from the stock it read. */
  const move = async (id: string, ask: Change): Promise<{ before: number; after: Doc }> => {
    const at = ask.warehouse ?? MAIN_WAREHOUSE;
    let movement: string | undefined;
    const forget = async () => {
      // The one of a run may be somebody else's too: `turnBack` takes it away.
      if (movement && !ask.id && !await counted(movement, id)) {
        await db.delete(MOVEMENT_CLASS, { objectId: movement });
      }
      movement = undefined;
    };
    try {
      for (const until = Date.now() + PATIENCE_MS; Date.now() < until;) {
        const product = await read("Product", id);
        const before = product.stockQty ?? 0;
        if (ask.id && await countedIn(product, ask.id)) {
          await complete(ask.id);
          return { before, after: product };
        }
        // Asked after the read: if the run turns back from here on, the product changes and the write below fails.
        if (ask.wanted && !await ask.wanted()) throw new Ended();
        const places = placesOf(product);
        const change = units(
          typeof ask.change === "function" ? await ask.change(product) : ask.change,
        );
        // A step of a run that moves nothing still marks the product, so that nobody is half way through the other.
        if (!change && !ask.id) return { before, after: product };
        const left = units((places[at] ?? 0) + change);
        if (change < 0 && left < 0 && !ask.force) throw new Short(product.name, places[at] ?? 0);

        places[at] = left;
        if (ask.to) places[ask.to] = units((places[ask.to] ?? 0) - change);
        const elsewhere = Object.fromEntries(
          Object.entries(places).filter(([place, qty]) => place !== MAIN_WAREHOUSE && qty !== 0),
        );
        const [from, to] = change < 0 ? [at, ask.to] : [undefined, at];
        const record = () => ({
          ...(ask.id ? { objectId: ask.id } : {}),
          type: ask.type,
          product: pointer("Product", id),
          productName: product.name,
          qty: Math.abs(change),
          change: ask.to ? 0 : change,
          ...(from ? { from: pointer("Warehouse", from) } : {}),
          ...(to ? { to: pointer("Warehouse", to) } : {}),
          ...(ask.orderId ? { order: pointer(ERP_ORDER_CLASS, ask.orderId) } : {}),
          ...(ask.reason ? { reason: ask.reason } : {}),
          ...(ask.user?.objectId ? { user: pointer("_User", ask.user.objectId) } : {}),
          status: "recording",
          ACL: {},
        });
        if (ask.id) {
          movement = ask.id;
          if (change && !await db.read(MOVEMENT_CLASS, movement)) {
            await create(MOVEMENT_CLASS, record()).catch(async (e) => {
              if (!await db.read(MOVEMENT_CLASS, ask.id)) throw e; // another replica made it
            });
          }
        }
        const mine: string = movement ??= (await create(MOVEMENT_CLASS, record())).objectId;
        // The one before is complete before the product stops naming it.
        if (product.lastMovement) await complete(product.lastMovement);
        const stockQty = ask.to ? before : units(before + change);
        const patch = {
          stockQty,
          ...(product.stockElsewhere || Object.keys(elsewhere).length
            ? { stockElsewhere: elsewhere }
            : {}),
          lastMovement: mine,
          updatedAt: new Date().toISOString(),
        };
        const done = await db.updateIf("Product", id, {
          stockQty: product.stockQty ?? null,
          lastMovement: product.lastMovement ?? null,
        }, patch).catch(async (e: unknown) => {
          if (await counted(mine, id)) return true; // the answer was lost, not the write
          throw e;
        });
        if (done) {
          movement = undefined;
          // Not a failure of the change: the next one completes it.
          await complete(mine).catch(() => {});
          return { before, after: { ...product, ...patch } };
        }
        if (typeof ask.change === "function") await forget(); // its units were for the stock it read
        // Somebody else moved it: read again, after a moment so that not all of them ask at once.
        await new Promise((r) => setTimeout(r, Math.random() * 20));
      }
      throw conflict("The stock changes too fast: try again.", "changed_meanwhile");
    } catch (e) {
      await forget().catch(() => {});
      throw e;
    }
  };

  const low = ({ after: p }: { after: Doc }) => (p.stockQty ?? 0) <= (p.minStockQty ?? 0);
  const warnLow = (p: Doc) => {
    obs?.warn?.(`[ERPTrait] Low stock of '${p.name}': ${p.stockQty} left.`);
    events?.emit?.("ERP.lowStock", { productId: p.objectId, name: p.name, stockQty: p.stockQty });
  };

  // ── Warehouses ──────────────────────────────────────────────────────────────

  const shown = (w: Doc): Doc => ({
    ...w,
    status: w.status ?? "active",
    isDefault: w.objectId === MAIN_WAREHOUSE,
  });
  /** Whether the project uses warehouses. */
  const used = async (): Promise<boolean> => !!await db.read("Warehouse", MAIN_WAREHOUSE);
  /** A warehouse units may come into or be sold from. */
  const open = async (id: string): Promise<Doc> => {
    const w = shown(await read("Warehouse", id));
    if (w.status !== "active") {
      throw refused(`The warehouse '${w.name}' is not active.`, "warehouse_inactive", {
        name: w.name,
      });
    }
    return w;
  };
  const named = (data: Doc) => {
    if (data.name !== undefined && !data.name.trim()) {
      throw ZenithErrors.validationFailed("name is required.");
    }
    return data;
  };

  const warehouses = {
    list: async (query: Doc, rules?: any): Promise<Doc> => {
      const page = await list("Warehouse", { order: "createdAt", ...query }, {}, rules);
      return { ...page, results: page.results.map(shown) };
    },
    get: async (id: string) => shown(await read("Warehouse", id)),
    /** The first one brings the main one, which has all the stock there was. */
    create: async (body: unknown, ctx: any): Promise<Doc> => {
      const data = named(pickFields(body, WAREHOUSE_RULES, ["name"]));
      if (!await used()) {
        await create("Warehouse", {
          objectId: MAIN_WAREHOUSE,
          name: "General",
          isDefault: true,
          ACL: {},
        }).catch(async (e) => {
          if (!await used()) throw e; // another replica made it
        });
      }
      const made = await create("Warehouse", { ...data, ACL: {} });
      audit("WAREHOUSE_CREATED", made.objectId, "Warehouse", ctx.user, null, { name: made.name });
      return shown(made);
    },
    update: async (id: string, body: unknown, ctx: any): Promise<Doc> => {
      const data = named(pickFields(body, WAREHOUSE_RULES));
      const before = await read("Warehouse", id);
      if (id === MAIN_WAREHOUSE && data.status === "inactive") {
        throw conflict("The main warehouse is always active.", "main_warehouse");
      }
      const after = await db.update("Warehouse", { objectId: id }, data);
      const fields = Object.keys(data);
      audit(
        "WAREHOUSE_UPDATED",
        id,
        "Warehouse",
        ctx.user,
        Object.fromEntries(fields.map((k) => [k, before[k] ?? null])),
        data,
      );
      return shown(after);
    },
    /** The products a warehouse has, with how many. */
    stock: async (id: string, query: Doc, rules?: any): Promise<Doc> => {
      await read("Warehouse", id);
      needsMongo("The stock of a warehouse");
      const away = {
        $sum: {
          $map: {
            input: { $objectToArray: { $ifNull: ["$stockElsewhere", {}] } },
            in: "$$this.v",
          },
        },
      };
      const has = id === MAIN_WAREHOUSE
        ? {
          $expr: {
            $gt: [{ $abs: { $subtract: [{ $ifNull: ["$stockQty", 0] }, away] } }, 0.0000005],
          },
        }
        : { [`stockElsewhere.${id}`]: { $exists: true } };
      const page = await list("Product", { order: "name", ...query }, has, rules);
      return {
        ...page,
        results: page.results.map((p: Doc) => ({
          productId: p.objectId,
          sku: p.sku,
          name: p.name,
          unit: p.unit,
          quantity: placesOf(p)[id] ?? 0,
          total: p.stockQty ?? 0,
        })),
      };
    },
  };

  /** What each warehouse has of a product, the main one first; undefined in a project without warehouses. */
  const breakdown = async (product: Doc): Promise<Doc[] | undefined> => {
    if (!await used()) return undefined;
    const all = (await db.find("Warehouse", {}, { order: "createdAt", limit: 1000 })).map(shown);
    const places = placesOf(product);
    // One deleted by hand may still have units.
    const gone = Object.keys(places).filter((id) => !all.some((w: Doc) => w.objectId === id));
    return [...all, ...gone.map((objectId) => ({ objectId, name: null, status: "inactive" }))]
      .sort((a, b) => Number(b.isDefault ?? false) - Number(a.isDefault ?? false))
      .map((w) => ({
        product: pointer("Product", product.objectId),
        warehouse: pointer("Warehouse", w.objectId),
        warehouseName: w.name,
        status: w.status,
        isDefault: w.isDefault ?? false,
        quantity: places[w.objectId] ?? 0,
      }));
  };

  const reasonOf = (reason: string) => {
    if (!reason.trim()) throw ZenithErrors.validationFailed("reason is required.");
    return reason;
  };

  // ── The run of an order ─────────────────────────────────────────────────────

  /** The units of each product of an order: two lines of the same product need the sum of both. */
  const unitsOf = (order: Doc): Map<string, number> => {
    const wanted = new Map<string, number>();
    for (const item of order.items ?? []) {
      const id = item.product?.objectId;
      if (id) wanted.set(id, (wanted.get(id) ?? 0) + (Number(item.qty) || 0));
    }
    return wanted;
  };
  const blocked = (short: ShortOf[]) => {
    const lines = short.map((p) =>
      p.there === null
        ? `Product ${p.productId} not found.`
        : `'${p.name}': there are ${p.there}, ${p.asked} are needed.`
    );
    return refused(`Not enough stock:\n${lines.join("\n")}`, "not_enough_stock", {
      products: short,
    });
  };
  const gone = (productId: string, asked: number): ShortOf => ({
    productId,
    name: null,
    there: null,
    asked,
  });
  const isMissing = (e: unknown) =>
    e instanceof ZenithError && e.code === ZenithErrorCode.OBJECT_NOT_FOUND;
  const busy = (id: string) => refused(`The order ${id} is already being fulfilled.`, "order_busy");

  const release = Object.fromEntries(RUN_FIELDS.map((f) => [f, { __op: "Delete" }]));
  const inRun = (order: Doc) => ({ status: FULFILLING, stockRun: order.stockRun });
  const change = (order: Doc, conditions: Doc, patch: Doc) =>
    db.updateIf(ERP_ORDER_CLASS, order.objectId, { ...inRun(order), ...conditions }, {
      ...patch,
      updatedAt: new Date().toISOString(),
    });
  /** Leaves the run to nobody else for a while. */
  const hold = (order: Doc, conditions: Doc = {}) =>
    change(order, conditions, { stockRunAt: Date.now() + LEASE_MS });

  /** What a run has moved goes back. The order is approved again. */
  const turnBack = async (order: Doc): Promise<void> => {
    const sale = order.type !== "purchase";
    for (const [id, qty] of unitsOf(order)) {
      await hold(order);
      const out = `${order.stockRun}-${id}`;
      let moved = false;
      await move(id, {
        id: `${out}-undo`,
        type: "undo",
        warehouse: order.warehouse?.objectId,
        orderId: order.objectId,
        user: order.stockBy ? { objectId: order.stockBy } : undefined,
        force: true,
        change: async (product) => {
          moved = await countedIn(product, out);
          return moved ? (sale ? qty : -qty) : 0;
        },
      }).catch((e) => {
        if (!isMissing(e)) throw e; // deleted since: there is no stock to give back to
      });
      // Nobody can move it any more: the product changed after the run turned back.
      if (!moved && (await db.read(MOVEMENT_CLASS, out))?.status === "recording") {
        await db.delete(MOVEMENT_CLASS, { objectId: out });
      }
    }
    if (await change(order, { stockUndo: true }, { ...release, status: "approved" })) {
      audit(
        "ORDER_STOCK_RETURNED",
        order.objectId,
        ERP_ORDER_CLASS,
        order.stockBy ? { objectId: order.stockBy } : undefined,
        { status: FULFILLING },
        { status: "approved" },
      );
    }
  };

  /**
   * Moves what is left of a run and closes the order. When it cannot, it turns back and throws why. A run that is
   * `resumed` turns back only when there is no stock: any other failure is for the next try.
   */
  const carryOn = async (order: Doc, resumed: boolean): Promise<void> => {
    if (order.stockUndo) return await turnBack(order);
    const sale = order.type !== "purchase";
    const user = order.stockBy ? { objectId: order.stockBy } : undefined;
    const few: Doc[] = [];
    let short = false;
    const stop = (why: ShortOf) => {
      short = true;
      return blocked([why]);
    };
    try {
      for (const [id, qty] of unitsOf(order)) {
        await hold(order);
        const moved = await move(id, {
          id: `${order.stockRun}-${id}`,
          wanted: async () => {
            const now = await db.read(ERP_ORDER_CLASS, order.objectId);
            return now?.stockRun === order.stockRun && !now?.stockUndo;
          },
          type: sale ? "sale" : "purchase",
          change: sale ? -qty : qty,
          warehouse: order.warehouse?.objectId,
          orderId: order.objectId,
          user,
        }).catch(async (e) => {
          if (e instanceof Short) {
            throw stop({ productId: id, name: e.name, there: e.there, asked: qty });
          }
          if (!isMissing(e)) throw e;
          // Deleted once it was taken, it was taken; and in a purchase there is no stock to add to.
          if (sale && !await db.read(MOVEMENT_CLASS, `${order.stockRun}-${id}`)) {
            throw stop(gone(id, qty));
          }
        });
        if (sale && moved && low(moved)) few.push(moved.after);
      }
    } catch (e) {
      if (e instanceof Ended) return await ended(order);
      if (resumed && !short) throw e;
      if (await change(order, { stockUndo: null }, { stockUndo: true })) {
        // If it cannot finish, the run stays and somebody else ends it.
        await turnBack({ ...order, stockUndo: true }).catch((undo: Error) =>
          obs?.warn?.(`[ERPTrait] Order ${order.objectId} is still going back: ${undo.message}`)
        );
        throw e;
      }
      return await ended(order);
    }
    if (!await change(order, { stockUndo: null }, { ...release, status: "fulfilled" })) {
      return await ended(order);
    }
    audit("ORDER_FULFILLED", order.objectId, ERP_ORDER_CLASS, user, { status: "approved" }, {
      status: "fulfilled",
    });
    few.forEach(warnLow);
    events?.emit?.("ERP.orderFulfilled", { orderId: order.objectId });
  };
  /** Somebody else ended this run: well, or it cannot be said that it was. */
  const ended = async (order: Doc): Promise<void> => {
    const now = await db.read(ERP_ORDER_CLASS, order.objectId);
    if (now?.stockRun !== order.stockRun) {
      // Nobody can move anything of it any more: what this one was about to write goes away.
      for (const id of unitsOf(order).keys()) {
        const out = `${order.stockRun}-${id}`;
        if (!await counted(out, id)) await db.delete(MOVEMENT_CLASS, { objectId: out });
      }
    }
    if (now?.status !== "fulfilled") throw busy(order.objectId);
  };

  /** Ships a sale, or takes in a purchase: all of it or nothing. */
  const fulfill = async (orderId: string, user: any): Promise<void> => {
    let order = await read(ERP_ORDER_CLASS, orderId);
    if (order.status === FULFILLING) {
      // One that was cut: this request ends it instead of waiting for `resume`.
      if (!order.stockRun || order.stockRunAt > Date.now()) throw busy(orderId);
      if (!await hold(order, { stockRunAt: order.stockRunAt })) throw busy(orderId);
      await carryOn(order, true);
      order = await read(ERP_ORDER_CLASS, orderId);
      if (order.status === "fulfilled") return;
    }
    if (order.status !== "approved") {
      throw refused(
        `The order ${orderId} is ${order.status}: only an approved one can be fulfilled.`,
        "wrong_state",
        { status: order.status },
      );
    }
    const warehouse: string | undefined = order.warehouse?.objectId;
    if (warehouse) await open(warehouse);
    if (order.type !== "purchase") {
      // Enough of everything before anything is touched.
      const short: ShortOf[] = [];
      for (const [id, qty] of unitsOf(order)) {
        const product = await db.read("Product", id);
        if (!product) short.push(gone(id, qty));
        else {
          const there = placesOf(product)[warehouse ?? MAIN_WAREHOUSE] ?? 0;
          if (there < qty) short.push({ productId: id, name: product.name, there, asked: qty });
        }
      }
      if (short.length) throw blocked(short);
    }
    // The order is taken in one step: of two requests at once, only one ships it.
    const run = crypto.randomUUID();
    const taken = await db.updateIf(ERP_ORDER_CLASS, orderId, { status: "approved" }, {
      status: FULFILLING,
      stockRun: run,
      stockRunAt: Date.now() + LEASE_MS,
      ...(user?.objectId ? { stockBy: user.objectId } : {}),
      updatedAt: new Date().toISOString(),
    });
    if (!taken) throw busy(orderId);
    // As it is now that nobody can change it.
    order = await read(ERP_ORDER_CLASS, orderId);
    if (order.stockRun === run) await carryOn(order, false);
    else await ended({ ...order, stockRun: run });
  };

  /** Ends the runs whose process died. It may be called on every replica at once. */
  const resume = async (): Promise<number> => {
    let done = 0;
    const cut = await db.find(ERP_ORDER_CLASS, {
      status: FULFILLING,
      stockRunAt: { $lt: Date.now() },
    }, { order: "stockRunAt", limit: 100 });
    for (const order of cut) {
      if (!order.stockRun || !await hold(order, { stockRunAt: order.stockRunAt })) continue;
      try {
        await carryOn(order, true);
        done++;
      } catch (e) {
        obs?.warn?.(`[ERPTrait] Order ${order.objectId} was cut: ${(e as Error).message}`);
      }
    }
    return done;
  };

  return {
    warehouses,
    breakdown,

    /** Adds or takes units by hand: a count, a loss, a return. It never leaves less than none. */
    adjust: async (id: string, body: unknown, ctx: any): Promise<Doc> => {
      const { change, reason, warehouseId } = pickFields(body, ADJUST_RULES, ["change", "reason"]);
      if (!units(change)) throw ZenithErrors.validationFailed("change must not be 0.");
      reasonOf(reason);
      if (warehouseId) await read("Warehouse", warehouseId);
      const moved = await move(id, {
        type: "adjustment",
        change,
        warehouse: warehouseId,
        reason,
        user: ctx.user,
      }).catch((e) => {
        if (!(e instanceof Short)) throw e;
        throw conflict(`There are ${e.there}: ${-change} cannot be taken.`, "not_enough_stock", {
          products: [{ productId: id, name: e.name, there: e.there, asked: -change }],
        });
      });
      audit("STOCK_MOVED", id, "Product", ctx.user, { stockQty: moved.before }, {
        stockQty: moved.after.stockQty,
        reason,
        ...(warehouseId ? { warehouseId } : {}),
      });
      if (change < 0 && low(moved)) warnLow(moved.after);
      return await read("Product", id);
    },

    /** Takes units from one warehouse to another; the total does not change. */
    transfer: async (id: string, body: unknown, ctx: any): Promise<Doc> => {
      const { fromWarehouseId: from, toWarehouseId: to, qty, reason } = pickFields(
        body,
        TRANSFER_RULES,
        ["fromWarehouseId", "toWarehouseId", "qty", "reason"],
      );
      reasonOf(reason);
      if (from === to) throw ZenithErrors.validationFailed("The two warehouses are the same.");
      // An inactive one, or one that is gone, can be emptied.
      await open(to);
      await move(id, {
        type: "transfer",
        change: -qty,
        warehouse: from,
        to,
        reason,
        user: ctx.user,
      }).catch((e) => {
        if (!(e instanceof Short)) throw e;
        throw conflict(`There are ${e.there} in it: ${qty} cannot be taken.`, "not_enough_stock", {
          products: [{ productId: id, name: e.name, there: e.there, asked: qty }],
        });
      });
      audit("STOCK_TRANSFERRED", id, "Product", ctx.user, null, { from, to, qty, reason });
      const product = await read("Product", id);
      return {
        productId: id,
        stockQty: product.stockQty ?? 0,
        warehouses: await breakdown(product) ?? [],
      };
    },

    /** The stock a product is created with, already in it. */
    created: async (product: Doc, user: any): Promise<void> => {
      const qty = Number(product.stockQty);
      if (!qty) return;
      await create(MOVEMENT_CLASS, {
        type: "initial",
        product: pointer("Product", product.objectId),
        productName: product.name,
        qty: Math.abs(qty),
        change: qty,
        to: pointer("Warehouse", MAIN_WAREHOUSE),
        ...(user?.objectId ? { user: pointer("_User", user.objectId) } : {}),
        status: "completed",
        ACL: {},
      }).catch((e: Error) => obs?.warn?.(`[ERPTrait] Movement not recorded: ${e.message}`));
    },

    /** `stockQty` as the master key writes it in a product: a number or an increment, whatever is left. */
    written: async (id: string, stockQty: unknown, user: any): Promise<boolean> => {
      const by = (stockQty as Doc)?.__op === "Increment" ? Number((stockQty as Doc).amount) : NaN;
      if (typeof stockQty !== "number" && Number.isNaN(by)) return false;
      await move(id, {
        type: "adjustment",
        change: typeof stockQty === "number" ? (now) => stockQty - (now.stockQty ?? 0) : by,
        force: true,
        user,
      });
      return true;
    },

    /** The pointer an order names its warehouse with, once checked. */
    ofOrder: async (warehouse: unknown): Promise<Doc | null> => {
      if (warehouse === null) return null;
      const id = (warehouse as Doc)?.objectId;
      if (typeof id !== "string" || !id) {
        throw ZenithErrors.validationFailed("warehouse must be a pointer to a Warehouse.");
      }
      await open(id);
      return pointer("Warehouse", id);
    },

    fulfill,
    resume,

    /** What came in and went out, the newest first: `productId`, `warehouseId`, `orderId` and `type` narrow it. */
    movements: async (
      { productId, warehouseId, orderId, type, ...query }: Doc,
      rules?: any,
    ): Promise<Doc> => {
      needsMongo("The list of movements");
      // Those whose process died before completing them, but after moving the units.
      const cut = [];
      for (
        const m of await db.find(MOVEMENT_CLASS, { status: "recording" }, {
          order: "-createdAt",
          limit: 100,
        })
      ) {
        if (m.product?.objectId && await counted(m.objectId, m.product.objectId)) {
          cut.push(m.objectId);
        }
      }
      const and: Doc[] = [
        cut.length
          ? { $or: [{ status: "completed" }, { objectId: { $in: cut } }] }
          : { status: "completed" },
      ];
      if (productId) and.push({ "product.objectId": String(productId) });
      if (orderId) and.push({ "order.objectId": String(orderId) });
      if (type) and.push({ type: String(type) });
      if (warehouseId) {
        const id = String(warehouseId);
        and.push({ $or: [{ "from.objectId": id }, { "to.objectId": id }] });
      }
      const page = await list(
        MOVEMENT_CLASS,
        { order: "-createdAt", ...query },
        { $and: and },
        rules,
      );
      return { ...page, results: page.results.map(({ status: _status, ...m }: Doc) => m) };
    },
  };
}
