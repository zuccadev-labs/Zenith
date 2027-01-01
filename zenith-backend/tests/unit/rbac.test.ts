import { assertEquals } from "@std/assert";
import { RbacTrait } from "../../src/traits/rbac/rbac.trait.ts";
import { fakeDb } from "./_fake_db.ts";

Deno.test("rbac: the permissions of a role count however many roles there are", async () => {
  const db = fakeDb();
  for (let i = 0; i < 1100; i++) {
    await db.create("_Role", { name: `r${i}`, permissions: [`p:${i}`] });
  }
  // deno-lint-ignore no-explicit-any
  const { permissions } = (RbacTrait as any).create({ traits: { db } });
  assertEquals(await permissions.of(["r3", "r1099", "gone"]), ["p:3", "p:1099"]);
});
