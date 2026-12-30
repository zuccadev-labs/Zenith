/** The audit trail of the compliance piece, read from the database and not from the memory of one process. */
import { assertEquals, assertRejects } from "@std/assert";
import { hmacSha256Hex } from "../../src/core/crypto.ts";
import { ComplianceTrait } from "../../src/traits/compliance/compliance.trait.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import { anon, master, user } from "./_route_harness.ts";

const KEY = "audit-test-key-0123456789abcdef";

/** The `find` of the db layer over an array, with the options `queryAudit` relies on. */
function auditDb() {
  const rows: any[] = [];
  return {
    rows,
    create: (_c: string, d: any) => (rows.push(structuredClone(d)), Promise.resolve(d)),
    find: (_c: string, where: any, opts: any) => {
      const hit = rows.filter((r) =>
        Object.entries(where).every(([k, v]: any) =>
          typeof v === "object"
            ? (!v.$gte || r[k] >= v.$gte) && (!v.$lte || r[k] <= v.$lte)
            : r[k] === v
        )
      );
      assertEquals(opts.order, "-timestamp");
      hit.sort((a, b) => a.timestamp < b.timestamp ? 1 : -1);
      return Promise.resolve(hit.slice(0, opts.limit));
    },
  };
}

function boot(db: any) {
  Deno.env.set("AUDIT_SIGNING_KEY", KEY);
  const c = (ComplianceTrait as any).create({ traits: { db } });
  const router = new ZenithRouter();
  for (const r of c["compliance-routes"]) {
    router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  }
  const dispatch = router.dispatch();
  return {
    api: c.compliance,
    get: (ctx: any, query = "") => dispatch(new Request(`http://x/compliance/audit${query}`), ctx),
  };
}
const entry = (actor: string, resource = "Invoice") => ({
  actor,
  resource,
  action: "delete",
  resourceId: "r1",
});

Deno.test("audit: entries survive a restart, signed", async () => {
  const db = auditDb();
  await boot(db).api.recordAudit(entry("ana"));
  const [found] = await boot(db).api.queryAudit({ actor: "ana" });
  const { verifyAudit } = boot(db).api;
  assertEquals(await verifyAudit(found), "valid");
  assertEquals(await verifyAudit(Object.fromEntries(Object.entries(found).reverse())), "valid");
  for (
    const change of [{ actor: "eva" }, { timestamp: "2026-01-01T00:00:00.000Z" }, {
      ipAddress: "1.2.3.4",
    }]
  ) {
    assertEquals(await verifyAudit({ ...found, ...change }), "altered");
  }
  // The ones signed before the order was fixed are still good.
  const { signature: _s, ...former } = found;
  const signature = await hmacSha256Hex(KEY, JSON.stringify(former));
  assertEquals(await verifyAudit({ ...former, signature, createdAt: "now" }), "valid");
});

Deno.test("audit: an entry that cannot be stored rejects", async () => {
  const { api } = boot({ create: () => Promise.reject(new Error("db down")) });
  await assertRejects(() => api.recordAudit(entry("ana")), Error, "db down");
});

Deno.test("audit: filters by actor, resource and dates, newest first and capped", async () => {
  const db = auditDb();
  const { api } = boot(db);
  for (let day = 1; day <= 5; day++) {
    db.rows.push({
      ...entry(day % 2 ? "ana" : "luis"),
      timestamp: `2026-01-0${day}T10:00:00.000Z`,
    });
  }
  const days = async (f: any) =>
    (await api.queryAudit(f)).map((e: any) => Number(e.timestamp.slice(9, 10)));
  assertEquals(await days({ actor: "ana" }), [5, 3, 1]);
  assertEquals(await days({ resource: "Order" }), []);
  assertEquals(await days({ from: "2026-01-02", to: "2026-01-04T12:00:00+01:00" }), [4, 3, 2]);
  assertEquals(await days({ limit: 2 }), [5, 4]);
  for (let i = 0; i < 1100; i++) db.rows.push({ ...entry("bot"), timestamp: "2026-02-01" });
  assertEquals((await api.queryAudit({ limit: 5000 })).length, 1000);
  assertEquals((await api.queryAudit({ limit: -1 })).length, 100);
});

Deno.test("audit: the route is the master key's only, and a bad date answers 400", async () => {
  const db = auditDb();
  const { api, get } = boot(db);
  await api.recordAudit(entry("ana"));
  assertEquals((await get(anon)).status, 401);
  assertEquals((await get(user("u1"))).status, 403);
  const ok = await get(master, "?actor=ana&limit=1");
  assertEquals((await ok.json()).entries.length, 1);
  assertEquals((await get(master, "?from=ayer")).status, 400);
});

Deno.test("compliance: encryptPII never returns in clear what must be encrypted", async () => {
  const boot = (traits: any) => {
    const { compliance } = (ComplianceTrait as any).create({ traits });
    compliance.registerPII("Patient", "ssn", {
      classification: "restricted",
      encryptionRequired: true,
    });
    return compliance;
  };
  const bare = boot({ db: auditDb() });
  await assertRejects(
    () => bare.encryptPII("Patient", { ssn: "123" }),
    Error,
    "Patient.ssn requires encryption",
  );
  await assertRejects(() => bare.encryptPII("Patient", { ssn: 0 }), Error, "requires encryption");
  assertEquals(await bare.encryptPII("Patient", { name: "Ana" }), { name: "Ana" });

  const vault = { transitEncrypt: (_k: string, v: string) => Promise.resolve(`sealed(${v})`) };
  assertEquals(await boot({ db: auditDb(), vault }).encryptPII("Patient", { ssn: 0 }), {
    ssn__encrypted: "sealed(0)",
  });
});
