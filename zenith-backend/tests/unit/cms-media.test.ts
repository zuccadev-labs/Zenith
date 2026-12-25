/** The media library: who shares a file, who sees it, and what stops it from being deleted. */
import { assertEquals, assertMatch } from "@std/assert";
import { ANON, as, BOSS, cmsDb, inTenant, NOBODY, rig, withTypes, WRITER } from "./_cms_rig.ts";

const READER = as("rea", "reader");
type Doc = Record<string, any>;
const upload = (db: Doc, name: string, owner: string, more: Doc = {}) =>
  db.create("_File", {
    name,
    ACL: { [owner]: { r: true, w: true } },
    contentType: "image/png",
    size: 10,
    metadata: { owner, originalName: `Otoño ${name}` },
    ...more,
  });

Deno.test("cms media - a file is shared by who can write it, and then every editor uses it", async () => {
  const r = await withTypes(await rig());
  await upload(r.db, "wil.png", "wil");
  const post = { type: "post", fields: { title: { es: "Hola" }, cover: file("wil.png") } };
  // Before: only wil can use it. ana, a boss, cannot even share it: it is not hers.
  assertEquals((await r.call(BOSS, "POST", "/zen/cms/entries", post)).status, 400);
  assertEquals((await r.call(BOSS, "POST", "/zen/cms/media", { name: "wil.png" })).status, 404);
  assertEquals((await r.call(BOSS, "GET", "/zen/cms/media")).body.results, []);

  const added = await r.call(WRITER, "POST", "/zen/cms/media", { name: "wil.png" });
  assertEquals([added.status, added.body.title, added.body.public], [
    201,
    "Otoño wil.png",
    false,
  ]);
  const seen = await r.call(READER, "GET", "/zen/cms/media?q=otono&kind=image&count=1");
  assertEquals([seen.body.count, seen.body.results[0].name], [1, "wil.png"]);
  assertMatch(seen.body.results[0].url, /sig/);
  assertEquals((await r.call(READER, "GET", "/zen/cms/media?kind=video")).body.results, []);
  assertEquals((await r.call(READER, "GET", "/zen/cms/media?names=otro.png")).body.results, []);

  // Shared is not public: a public type does not go out with it until somebody opens it.
  const made = await r.call(BOSS, "POST", "/zen/cms/entries", post);
  assertEquals(made.status, 201);
  const out = `/zen/cms/entries/${made.body.objectId}/publish`;
  assertMatch((await r.call(BOSS, "POST", out)).text, /not public/);
  const opened = await r.call(WRITER, "PUT", "/zen/cms/media/wil.png", {
    public: true,
    title: "Portada",
  });
  assertEquals([opened.body.public, opened.body.title], [true, "Portada"]);
  assertEquals((await r.call(BOSS, "POST", out)).status, 200);
  assertEquals(
    (await r.call(WRITER, "PUT", "/zen/cms/media/wil.png", { public: false })).status,
    400,
  );
  // wil keeps it as before.
  assertEquals((await r.db.find("_File", { name: "wil.png" }))[0].ACL, {
    wil: { r: true, w: true },
    "*": { r: true },
  });
});

Deno.test("cms media - a file in use stays: in the draft, in what is published or in what waits", async () => {
  const r = await withTypes(await rig());
  await upload(r.db, "a.png", "ana", { ACL: { ana: { r: true, w: true }, "*": { r: true } } });
  await r.call(BOSS, "POST", "/zen/cms/media", { name: "a.png" });
  const made = await r.call(BOSS, "POST", "/zen/cms/entries", {
    type: "post",
    fields: { title: { es: "Hola" }, cover: file("a.png") },
  });
  const at = `/zen/cms/entries/${made.body.objectId}`;
  const remove = async () => (await r.call(WRITER, "DELETE", "/zen/cms/media/a.png")).status;
  assertEquals(await remove(), 409);
  await r.call(BOSS, "POST", `${at}/publish`);
  await r.call(BOSS, "PUT", at, { fields: { cover: null } });
  assertEquals(await remove(), 409); // still on the site
  await r.call(BOSS, "PUT", at, { fields: { cover: file("a.png") } });
  await r.call(BOSS, "POST", `${at}/schedule`, {
    publishAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  await r.call(BOSS, "POST", `${at}/unpublish`);
  await r.call(BOSS, "PUT", at, { fields: { cover: null } });
  assertEquals(await remove(), 409); // it goes out tomorrow
  await r.call(BOSS, "POST", `${at}/schedule`, { publishAt: null });
  assertEquals(await remove(), 204);
  assertEquals(await r.db.find("_File", { name: "a.png" }), []);
});

Deno.test("cms media - each customer has its own, and nobody without the permission has any", async () => {
  const r = await rig(cmsDb());
  for (const id of ["acme", "globex"]) {
    await r.traits.tenant.createTenant?.({ tenantId: id, name: id }).catch(() => {});
  }
  await upload(r.db, "p.png", "wil");
  await upload(r.db, "acme.png", "wil", { tenantId: "acme" });
  await r.call(WRITER, "POST", "/zen/cms/media", { name: "p.png" });
  // From the project, a customer's file does not exist.
  assertEquals(
    (await r.call(WRITER, "POST", "/zen/cms/media", { name: "acme.png" })).status,
    404,
  );
  await r.db.update("_File", { name: "acme.png" }, { cmsLibrary: new Date().toISOString() });
  const names = (await r.call(BOSS, "GET", "/zen/cms/media")).body.results.map((f: Doc) => f.name);
  assertEquals(names, ["p.png"]);
  for (const [method, path] of [["PUT", "acme.png"], ["DELETE", "acme.png"]]) {
    const res = await r.call(BOSS, method, `/zen/cms/media/${path}`, { title: "x" });
    assertEquals(res.status, 404);
  }
  // Another customer, by the header: no membership, no library.
  assertEquals(
    (await r.call(WRITER, "GET", "/zen/cms/media", undefined, inTenant("globex"))).status,
    403,
  );
  for (const who of [NOBODY, ANON]) {
    const res = await r.call(who, "GET", "/zen/cms/media");
    assertEquals([401, 403].includes(res.status), true);
  }
  for (const [method, path] of [["POST", ""], ["PUT", "/p.png"], ["DELETE", "/p.png"]]) {
    const res = await r.call(READER, method, `/zen/cms/media${path}`, { name: "p.png" });
    assertEquals(res.status, 403);
  }
});

Deno.test("cms - the project's editors read who wrote and who published by their name", async () => {
  const r = await withTypes(await rig());
  const { objectId } = await r.db.create("_User", { username: "Ana" });
  const id = await r.make("author", { name: "Lope" }, true, {}, {
    ...as(objectId, "boss"),
    principal: { kind: "user", userId: objectId, roles: ["boss"] },
    actor: objectId,
  });
  for (const path of ["", `/${id}`, `/${id}/versions`]) {
    const { names } = (await r.call(READER, "GET", `/zen/cms/entries${path}`)).body;
    assertEquals(names, { [`user:${objectId}`]: "Ana" });
  }
});

function file(name: string) {
  return { __type: "File", name };
}
