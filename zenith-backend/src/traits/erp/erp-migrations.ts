/**
 * Data migrations of the ERP. The first one (`erp_001_order_class`): its orders move from `Order` to `ErpOrder`
 * (ERP_ORDER_CLASS).
 * The second one (`erp_002_customer_acl`, at the end) gives old orders and invoices the ACL of their customer.
 *
 * `Order` was defined twice with incompatible models: the ERP's (`type: purchase | sale`, `items`) and the
 * e-commerce plugin's (required `paymentMethod` and `shippingAddress`). The ERP moved to its own class because
 * its orders are reached only through `/zen/erp/orders`, where the class name never shows, while `Order` is what
 * the store's clients, its triggers and its `ownerId` migration name.
 *
 * - Which ones: documents of `Order` with `type` `purchase` or `sale` and neither `paymentMethod` nor
 *   `shippingAddress`. A store order is never touched.
 * - Same `objectId`: links, audit entries (`ERP_Audit.referenceId`) and events keep pointing at the order.
 * - Idempotent: each order is copied only if `ErpOrder` does not have it yet, then removed from `Order`; a run cut
 *   in the middle finishes on the next one, and a second run finds nothing to move.
 * - Reversible: `down` moves every `ErpOrder` document back to `Order` (also the ones created after `up`, so the
 *   previous version of the engine sees all its orders), with the same checks.
 */
import type { ZenithMigration } from "../migration/migration.trait.ts";
import { aclBackfillMigration, aclFor, userIdOf } from "../rest/owned-records-migration.ts";

/**
 * The class of ERP purchase and sale orders. It was `Order`, which the e-commerce plugin also defines with
 * another model (required `paymentMethod` and `shippingAddress`, an `afterSave` trigger that moves stock): two
 * owners, and the store's trigger ran on the ERP's orders.
 */
export const ERP_ORDER_CLASS = "ErpOrder";

const LEGACY_CLASS = "Order";
const PAGE = 500;

/** The subset of the `db` layer the migration uses. */
export interface ErpMigrationDb {
  find(
    cls: string,
    where?: Record<string, unknown>,
    opts?: { limit?: number; skip?: number },
  ): Promise<Record<string, any>[]>;
  read(cls: string, objectId: string): Promise<Record<string, any> | null>;
  insert(cls: string, data: Record<string, any>): Promise<unknown>;
  delete(cls: string, filter: Record<string, unknown>): Promise<unknown>;
}

/** Whether a document of `Order` is an ERP order (and not a store order). */
export function isErpOrder(doc: Record<string, any>): boolean {
  return (doc.type === "purchase" || doc.type === "sale") &&
    doc.paymentMethod === undefined && doc.shippingAddress === undefined;
}

/** Every document of `cls`, read in pages before anything is written (the pages do not shift). */
async function readAll(db: ErpMigrationDb, cls: string): Promise<Record<string, any>[]> {
  const all: Record<string, any>[] = [];
  for (let skip = 0;; skip += PAGE) {
    const page = await db.find(cls, {}, { limit: PAGE, skip });
    all.push(...page);
    if (page.length < PAGE) return all;
  }
}

/**
 * Moves `docs` from `from` to `to`, keeping each `objectId`. A document already in `to` is only removed from
 * `from` when `same` says the copy is that document (a run cut in the middle); otherwise it is left where it is and
 * counted as a conflict.
 */
async function move(
  db: ErpMigrationDb,
  docs: Record<string, any>[],
  from: string,
  to: string,
  same: (copy: Record<string, any>) => boolean,
): Promise<{ moved: number; conflicts: number }> {
  let moved = 0;
  let conflicts = 0;
  for (const doc of docs) {
    const existing = await db.read(to, doc.objectId);
    if (existing && !same(existing)) {
      conflicts++;
      continue;
    }
    if (!existing) await db.insert(to, doc);
    await db.delete(from, { objectId: doc.objectId });
    moved++;
  }
  return { moved, conflicts };
}

/** Moves the ERP orders of `Order` to `ErpOrder`. */
export async function moveErpOrders(db: ErpMigrationDb) {
  const docs = (await readAll(db, LEGACY_CLASS)).filter(isErpOrder);
  return await move(db, docs, LEGACY_CLASS, ERP_ORDER_CLASS, isErpOrder);
}

/** Moves every `ErpOrder` document back to `Order`. */
export async function restoreErpOrders(db: ErpMigrationDb) {
  const docs = await readAll(db, ERP_ORDER_CLASS);
  return await move(db, docs, ERP_ORDER_CLASS, LEGACY_CLASS, isErpOrder);
}

/**
 * Registered by the ERP trait when the migration trait is composed: the server applies it at boot with the
 * engine's own migrations, and `zen migrate run|status|rollback` see it in a project.
 */
export const erpOrderClassMigration: ZenithMigration = {
  name: "erp_001_order_class",
  up: async (db) => {
    const r = await moveErpOrders(db);
    console.log(`[ERP migration] orders moved to ${ERP_ORDER_CLASS}: ${JSON.stringify(r)}`);
    if (r.conflicts) {
      throw new Error(
        `${r.conflicts} ERP order(s) of ${LEGACY_CLASS} have an objectId already used in ${ERP_ORDER_CLASS} ` +
          `by another document; they were left in ${LEGACY_CLASS}`,
      );
    }
  },
  down: async (db) => {
    const r = await restoreErpOrders(db);
    console.log(`[ERP migration] orders moved back to ${LEGACY_CLASS}: ${JSON.stringify(r)}`);
    if (r.conflicts) {
      throw new Error(
        `${r.conflicts} ${ERP_ORDER_CLASS} document(s) have an objectId already used in ${LEGACY_CLASS} ` +
          `by another document; they were left in ${ERP_ORDER_CLASS}`,
      );
    }
  },
};

/**
 * Orders and invoices written before their customers could read them (`GET /zen/erp/orders` and
 * `/zen/erp/invoices` open to users) get an ACL that lets their customer (and the supplier of an order) read them.
 * One without a customer or supplier stays the master key's. Idempotent and reversible (`owned-records-migration`).
 */
export const erpCustomerAclMigration: ZenithMigration = aclBackfillMigration(
  "erp_002_customer_acl",
  "ERP",
  () => [
    {
      className: ERP_ORDER_CLASS,
      aclOf: (doc) => aclFor([], [userIdOf(doc, "customer"), userIdOf(doc, "supplier")]),
    },
    { className: "Invoice", aclOf: (doc) => aclFor([], [userIdOf(doc, "customer")]) },
  ],
);
