/** Deleting a customer with its data: only its own objects go, and a failure leaves it suspended, to repeat. */
import { assertEquals } from "@std/assert";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { rig, withTypes } from "./_cms_rig.ts";

const MASTER = { masterKey: true };

async function twoCustomers() {
  defineSchema("EraseNote", {}, { tenantScoped: true });
  const r = await rig();
  for (const tenantId of ["acme", "zeta"]) {
    const t = await r.call(MASTER, "POST", "/tenants", { tenantId, name: tenantId });
    if (t.status >= 300) throw new Error(t.text);
    for (let i = 0; i < 3; i++) await r.db.create("EraseNote", { tenantId, text: `n${i}` });
  }
  const { make } = await withTypes(r);
  // Content of each customer and of the project; what is live is announced when it goes.
  for (const tenant of ["acme", "zeta", ""]) {
    const headers: Record<string, string> = tenant ? { "Zen-Tenant-Id": tenant } : {};
    await make("author", { name: `Ana ${tenant}` }, true, headers, {
      ...MASTER,
      ...(tenant ? { tenantId: tenant } : {}),
    });
  }
  const left = async (cls: string) =>
    (await r.db.find(cls, {})).map((x: { tenantId?: string }) => x.tenantId ?? "").sort();
  return { ...r, left };
}

Deno.test("customer erasure: eraseData deletes its objects and content, and nobody else's", async () => {
  const r = await twoCustomers();
  const res = await r.call(MASTER, "DELETE", "/tenants/acme?eraseData=true");
  assertEquals(res.status, 200, res.text);
  assertEquals(res.body.erased, { _CmsEntry: 1, EraseNote: 3 });
  assertEquals(res.body.remaining, {});
  assertEquals(await r.left("EraseNote"), ["zeta", "zeta", "zeta"]);
  assertEquals(await r.left("_CmsEntry"), ["", "zeta"]);
  assertEquals((await r.db.find("_Tenant", {})).map((t: { tenantId: string }) => t.tenantId), [
    "zeta",
  ]);
});

Deno.test("customer erasure: without eraseData the objects stay and the answer counts them", async () => {
  const r = await twoCustomers();
  assertEquals((await r.call(MASTER, "DELETE", "/tenants/acme?eraseData=yes")).status, 400);
  const res = await r.call(MASTER, "DELETE", "/tenants/acme");
  assertEquals([res.body.erased, res.body.remaining], [{}, { EraseNote: 3, _CmsEntry: 1 }]);
  assertEquals((await r.left("EraseNote")).length, 6);
});

Deno.test("customer erasure: a failure stops before anything else, suspended, and it can be repeated", async () => {
  const r = await twoCustomers();
  const real = r.db.delete;
  r.db.delete = (cls: string, where: unknown) => {
    if (cls === "EraseNote") throw new Error("database away");
    return real(cls, where);
  };
  assertEquals((await r.call(MASTER, "DELETE", "/tenants/acme?eraseData=true")).status, 500);
  const [acme] = await r.db.find("_Tenant", { tenantId: "acme" });
  assertEquals(acme.status, "suspended");
  r.db.delete = real;
  assertEquals((await r.call(MASTER, "DELETE", "/tenants/acme?eraseData=true")).status, 200);
  assertEquals(await r.left("EraseNote"), ["zeta", "zeta", "zeta"]);
});
