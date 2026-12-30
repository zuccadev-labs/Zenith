/**
 * The e-commerce ownerId migration (plugins/ecommerce-migrations.ts): fills ownerId from the user
 * pointer in Cart and Order, is idempotent, and its rollback removes only what it filled. Runs it
 * through the migration trait, as `zen migrate run` and `rollback` do.
 */
import { assertEquals } from "@std/assert";
import {
  backfillOwnerId,
  ecommerceOwnerIdMigration,
  ownerOf,
} from "../../src/plugins/ecommerce-migrations.ts";
import { MigrationTrait } from "../../src/traits/migration/migration.trait.ts";

/** The `db` calls the migration and the runner make, with paging and the Delete op. */
function memoryDb(seed: Record<string, Record<string, any>[]>) {
  const rows: Record<string, Record<string, any>[]> = structuredClone(seed);
  let seq = 0;
  const table = (c: string) => (rows[c] ??= []);
  const match = (r: Record<string, any>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => (r[k] ?? null) === (v ?? null));
  const apply = (r: Record<string, any>, data: Record<string, any>) => {
    for (const [k, v] of Object.entries(data)) {
      if (v?.__op === "Delete") delete r[k];
      else r[k] = structuredClone(v);
    }
  };
  const db = {
    rows,
    pages: 0,
    find: async (c: string, where: Record<string, unknown> = {}, opts: any = {}) => {
      db.pages++;
      const all = table(c).filter((r) => match(r, where));
      const skip = opts.skip ?? 0;
      return structuredClone(all.slice(skip, opts.limit ? skip + opts.limit : undefined));
    },
    read: async (c: string, id: string) =>
      structuredClone(table(c).find((r) => r.objectId === id) ?? null),
    create: async (c: string, data: Record<string, any>) => {
      const row = { objectId: `m${++seq}`, ...structuredClone(data) };
      table(c).push(row);
      return row;
    },
    update: async (c: string, filter: string | Record<string, unknown>, data: any) => {
      const where = typeof filter === "string" ? { objectId: filter } : filter;
      const r = table(c).find((x) => match(x, where));
      if (r) apply(r, data);
      return r;
    },
    updateIf: async (c: string, id: string, cond: Record<string, unknown>, data: any) => {
      const r = table(c).find((x) => x.objectId === id);
      if (!r || !match(r, cond)) return null;
      apply(r, data);
      return r;
    },
    delete: async (c: string, filter: Record<string, unknown>) => {
      rows[c] = table(c).filter((r) => !match(r, filter));
    },
  };
  return db;
}

const ptr = (id: string) => ({ __type: "Pointer", className: "_User", objectId: id });

const SEED = {
  Cart: [
    { objectId: "c1", user: ptr("u1"), status: "active" }, // old: no ownerId
    { objectId: "c2", user: ptr("u2"), ownerId: "u2" }, // already migrated by the plugin
    { objectId: "c3", sessionId: "guest-session-0123456789" }, // guest: stays without owner
    { objectId: "c4", _p_user: "_User$u4" }, // imported from Parse Server
  ],
  Order: [
    { objectId: "o1", user: ptr("u1"), status: "paid" },
    { objectId: "o2", user: ptr("u9"), ownerId: "u9" },
  ],
};

Deno.test("ownerOf: pointer, Parse's _p_user, or nothing", () => {
  assertEquals(ownerOf({ user: ptr("a") }), "a");
  assertEquals(ownerOf({ _p_user: "_User$b" }), "b");
  assertEquals(ownerOf({ _p_user: "_Role$x" }), undefined);
  assertEquals(ownerOf({ sessionId: "x" }), undefined);
});

Deno.test("ownerId migration: fills, is idempotent, and rolls back only what it filled", async () => {
  const db = memoryDb(SEED);
  const out = MigrationTrait.create({ traits: { db, schema: {} } } as never) as any;
  const runner = out.migrations;
  const log = console.log;
  console.log = () => {};
  try {
    runner.register(ecommerceOwnerIdMigration);
    assertEquals((await runner.migrate()).applied, 1);

    const byId = (c: string, id: string) => db.rows[c].find((r) => r.objectId === id)!;
    assertEquals(byId("Cart", "c1").ownerId, "u1");
    assertEquals(byId("Cart", "c4").ownerId, "u4");
    assertEquals(byId("Cart", "c3").ownerId, undefined);
    assertEquals(byId("Order", "o1").ownerId, "u1");
    assertEquals(byId("Cart", "c2")._ownerIdMigrated, undefined); // untouched

    // A second run (the runner skips it; the function itself also changes nothing).
    assertEquals((await runner.migrate()).applied, 0);
    assertEquals(await backfillOwnerId(db), { Cart: 0, Order: 0 });

    await runner.rollback(1);
    assertEquals(byId("Cart", "c1").ownerId, undefined);
    assertEquals(byId("Cart", "c1")._ownerIdMigrated, undefined);
    assertEquals(byId("Order", "o1").ownerId, undefined);
    // What the plugin wrote itself survives the rollback.
    assertEquals(byId("Cart", "c2").ownerId, "u2");
    assertEquals(byId("Order", "o2").ownerId, "u9");
  } finally {
    console.log = log;
  }
});

Deno.test("ownerId migration: reads every page before writing", async () => {
  const many = Array.from({ length: 1203 }, (_, i) => ({ objectId: `c${i}`, user: ptr(`u${i}`) }));
  const db = memoryDb({ Cart: many, Order: [] });
  assertEquals(await backfillOwnerId(db), { Cart: 1203, Order: 0 });
  assertEquals(db.rows.Cart.every((c) => c.ownerId === c.user.objectId), true);
});

Deno.test("ownerId migration: a cart that got an owner meanwhile is not overwritten", async () => {
  const db = memoryDb({ Cart: [{ objectId: "c1", user: ptr("u1") }], Order: [] });
  const find = db.find;
  // Between the read and the write, the plugin sets an owner.
  db.find = async (...args: Parameters<typeof find>) => {
    const page = await find(...args);
    if (args[0] === "Cart") db.rows.Cart[0].ownerId = "someone-else";
    return page;
  };
  assertEquals(await backfillOwnerId(db), { Cart: 0, Order: 0 });
  assertEquals(db.rows.Cart[0].ownerId, "someone-else");
});
