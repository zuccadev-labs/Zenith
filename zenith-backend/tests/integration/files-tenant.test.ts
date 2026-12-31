/**
 * Files belong to the customer they were uploaded for: another customer's request does not reach them, whatever the
 * ACL says, and deleting the customer with its data deletes them. Real router, storage and tenant pieces.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { fileAllows, FileStorageTrait } from "../../src/traits/storage/storage.trait.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { fakeDb } from "../unit/_fake_db.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 1, 2, 3]);
const as = (userId: string, tenantId?: string) =>
  ({ appId: "app", auth: { userId }, ...(tenantId ? { tenantId } : {}) }) as any;

async function rig(files: Record<string, unknown> = {}) {
  const dir = await Deno.makeTempDir({ prefix: "zenith-files-tenant-" });
  Deno.env.set("ZENITH_FILES_DIR", dir);
  const db = fakeDb() as any;
  db.count ??= async (cls: string, where: any) => (await db.find(cls, where)).length;
  const traits: any = { db, acl: null, cloud: null };
  Object.assign(traits, (FileStorageTrait as any).create({ traits }));
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  traits.storage.configure(files);
  const router = new ZenithRouter();
  for (const r of traits["storage-routes"]) {
    router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  }
  const dispatch = router.dispatch();
  const call = (method: string, path: string, ctx: any, init: RequestInit = {}) =>
    dispatch(new Request(`http://localhost${path}`, { method, ...init }), ctx);
  const upload = async (ctx: any) => {
    const res = await call("POST", "/files/a.png", ctx, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    assertEquals(res.status, 201);
    return (await res.json()).name as string;
  };
  const stored = () => [...Deno.readDirSync(dir)].length;
  const cleanup = async () => {
    Deno.env.delete("ZENITH_FILES_DIR");
    await Deno.remove(dir, { recursive: true });
  };
  return { db, dir, traits, call, upload, stored, cleanup };
}

Deno.test("files - the customer comes from the request, and only its requests reach the file", async () => {
  const r = await rig();
  try {
    const name = await r.upload(as("ana", "acme"));
    assertEquals(r.db.rows["_File"][0].tenantId, "acme");
    const url = `/zen/files/${name}/url`;
    assertEquals((await r.call("GET", url, as("ana", "acme"))).status, 200);
    // Ana again, but acting for another customer or for none.
    assertEquals((await r.call("GET", url, as("ana", "zeta"))).status, 404);
    assertEquals((await r.call("GET", url, as("ana"))).status, 404);
    assertEquals((await r.call("GET", url, { appId: "app", masterKey: true })).status, 200);
    const body = JSON.stringify({ ACL: { "*": { read: true } } });
    const acl = (ctx: any) => r.call("PUT", `/zen/files/${name}/acl`, ctx, { body });
    assertEquals((await acl(as("ana", "zeta"))).status, 404);
    // Once public, anyone reads it; changing it still takes its customer.
    assertEquals((await acl(as("ana", "acme"))).status, 200);
    assertEquals((await r.call("GET", url, as("bob", "zeta"))).status, 200);
    assertEquals((await acl(as("ana", "zeta"))).status, 403);
  } finally {
    await r.cleanup();
  }
});

Deno.test("files - erasing a person takes their own files, not the ones they uploaded for a customer", async () => {
  const r = await rig();
  try {
    await r.upload(as("ana"));
    await r.upload(as("bob"));
    const company = await r.upload(as("ana", "acme"));
    assertEquals(r.stored(), 3);
    assertEquals(await r.traits.storage.eraseUser("ana"), 1);
    assertEquals(r.stored(), 2, "the content too");
    const kept = await r.traits.storage.filesOfUser("ana");
    assertEquals(kept.map((f: any) => f.name), [company]);
  } finally {
    await r.cleanup();
  }
});

Deno.test("files - an object read for another customer gets no URL; a file without customer works as before", async () => {
  const r = await rig();
  try {
    const own = await r.upload(as("ana", "acme"));
    const plain = await r.upload(as("ana"));
    assertEquals("tenantId" in r.db.rows["_File"][1], false);
    const read = async (requestTenant?: string) => {
      const files = [own, plain].map((name) => ({ __type: "File", name, url: "x" } as any));
      const user = { objectId: "ana", roles: [] };
      await r.traits.storage.signFileFields(files, {
        master: false,
        user,
        ...(requestTenant ? { requestTenant } : {}),
      });
      return files.map((f) => typeof f.url === "string");
    };
    assertEquals(await read("acme"), [true, true]);
    assertEquals(await read("zeta"), [false, true]);
    assertEquals(await read(), [false, true]);
    // A member's entry in the ACL counts only for the file's own customer.
    const shared = { tenantId: "acme", ACL: { "tenant:acme": { r: true } } };
    const member = (t: string) => ({ master: false, user: null, tenantId: t, requestTenant: t });
    assertEquals([
      fileAllows(shared, "r", member("acme")),
      fileAllows(shared, "r", member("zeta")),
    ], [true, false]);
  } finally {
    await r.cleanup();
  }
});

Deno.test("files - whoever uploads a file lists it and deletes it, and nobody else", async () => {
  const r = await rig();
  const master = { appId: "app", masterKey: true };
  const key = { appId: "app", apiKey: { id: "k1", scopes: ["files:read", "files:write"] } };
  const list = async (ctx: any, query = "") => {
    const res = await r.call("GET", `/zen/files${query}`, ctx);
    assertEquals(res.status, 200, await res.clone().text());
    return (await res.json()).results.map((f: any) => f.name);
  };
  const remove = async (name: string, ctx: any) =>
    (await r.call("DELETE", `/zen/files/${name}`, ctx)).status;
  try {
    const plain = await r.upload(as("ana"));
    const acme = await r.upload(as("ana", "acme"));
    const bobs = await r.upload(as("bob"));
    const keys = await r.upload(key);
    r.db.rows["_File"].forEach((f: any, i: number) =>
      f.createdAt = `2026-01-0${i + 1}T00:00:00.000Z`
    );

    assertEquals(await list(as("ana")), [plain]);
    assertEquals(await list(as("ana", "acme")), [acme, plain], "newest first");
    assertEquals(await list(as("ana", "acme"), "?limit=1&skip=1"), [plain]);
    assertEquals(await list(as("ana", "zeta")), [plain]);
    assertEquals(await list(key), [keys]);
    assertEquals((await list(master)).length, 4);
    for (const bad of ["?limit=0", "?limit=1001", "?skip=-1", "?limit=ten"]) {
      await assertRejects(() => r.call("GET", `/zen/files${bad}`, as("ana")), Error, "integer");
    }
    assertEquals((await r.call("GET", "/zen/files", { appId: "app" })).status, 401);
    const [mine] = (await (await r.call("GET", "/zen/files", as("ana"))).json()).results;
    assertEquals([mine.originalName, mine.size, mine.contentType], ["a.png", 15, "image/png"]);
    assertEquals((await r.call("GET", mine.url.replace("http://localhost", ""), {})).status, 200);

    // Another user, the owner acting for another customer, and one who may only read.
    assertEquals(await remove(plain, as("bob")), 404);
    assertEquals(await remove(acme, as("ana", "zeta")), 404);
    r.db.rows["_File"][0].ACL.bob = { r: true };
    assertEquals(await remove(plain, as("bob")), 403);
    assertEquals(await remove("missing.png", as("ana")), 404);
    // A key reaches what it uploaded, and another key does not.
    const otherKey = { appId: "app", apiKey: { ...key.apiKey, id: "k2" } };
    const urlOf = async (ctx: any) => (await r.call("GET", `/zen/files/${keys}/url`, ctx)).status;
    assertEquals([await urlOf(key), await urlOf(otherKey)], [200, 404]);
    assertEquals(await remove(keys, otherKey), 404);
    assertEquals(r.stored(), 4);

    assertEquals(await remove(plain, as("ana")), 200);
    assertEquals(await remove(acme, as("ana", "acme")), 200);
    assertEquals(await remove(bobs, master), 200);
    assertEquals([r.stored(), await list(master)], [1, [keys]]);
  } finally {
    await r.cleanup();
  }
});

Deno.test("files - erasing a customer deletes its files, contents included, and nobody else's", async () => {
  const r = await rig();
  try {
    for (const t of ["acme", "zeta"]) await r.traits.tenant.createTenant({ tenantId: t, name: t });
    for (let i = 0; i < 3; i++) await r.upload(as("ana", "acme"));
    const kept = await r.upload(as("ana", "zeta"));
    // Without eraseData the answer counts them.
    const gone: string[] = [];
    r.traits.storage.usePublicUrls({ url: () => undefined, retire: (f: any) => gone.push(f.name) });
    r.db.rows["_File"][0].ACL = { "*": { r: true } };
    const res = await r.traits.tenant.deleteTenant("app", "acme", { eraseData: true });
    assertEquals(res.erased, { _File: 3 });
    assertEquals(gone.length, 1);
    assertEquals(r.db.rows["_File"].map((f: any) => f.name), [kept]);
    assertEquals(r.stored(), 1);
    assertEquals((await r.traits.tenant.deleteTenant("app", "zeta")).remaining, { _File: 1 });
  } finally {
    await r.cleanup();
  }
});

Deno.test("files - a content that cannot be deleted keeps its record, to repeat the erasure", async () => {
  const r = await rig();
  try {
    await r.upload(as("ana", "acme"));
    const { storageKey } = r.db.rows["_File"][0];
    await Deno.remove(`${r.dir}/${storageKey}`);
    await Deno.mkdir(`${r.dir}/${storageKey}/x`, { recursive: true }); // not empty: remove() fails
    await assertRejects(() => r.traits.storage.eraseTenant("acme"));
    assertEquals(r.db.rows["_File"].length, 1);
    await Deno.remove(`${r.dir}/${storageKey}`, { recursive: true });
    assertEquals(await r.traits.storage.eraseTenant("acme"), 1);
    assert(!r.db.rows["_File"].length);
  } finally {
    await r.cleanup();
  }
});
