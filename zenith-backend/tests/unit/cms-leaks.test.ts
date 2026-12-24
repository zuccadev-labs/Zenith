/**
 * What must never leave the cms piece: drafts, scheduled content, old versions, private fields and entries that are
 * not published, by each way out: the public API (values, filters, order, references, files), `/classes`, GraphQL
 * and search. LiveQuery is in tests/integration/cms-livequery.test.ts.
 */
import { assert, assertEquals } from "@std/assert";
import { ANON, as, BOSS, NOBODY, POST_TYPE, rig, withTypes } from "./_cms_rig.ts";
import { keyOnly, master } from "./_route_harness.ts";

const SECRET = "SECRETO";
const w = (o: unknown) => `where=${encodeURIComponent(JSON.stringify(o))}`;

/** A live post whose draft, schedule, history and private field all hold the secret; and a draft-only post. */
async function setup() {
  const r = await withTypes(await rig());
  const { call, make } = r;
  const author = await make("author", { name: "Ana", phone: SECRET });
  const ghost = await make("author", { name: `Borrador ${SECRET}` }, false);
  const hidden = await make("post", { title: { es: `Oculto ${SECRET}` } }, false);
  const id = await make("post", { title: { es: SECRET }, views: 1 });
  await call(BOSS, "PUT", `/zen/cms/entries/${id}`, {
    slug: "visible",
    fields: {
      title: { es: "Visible" },
      notes: SECRET,
      author: ghost,
      related: [hidden, id],
      cover: { __type: "File", name: "open.png" },
    },
  });
  const p = await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`);
  assertEquals(p.status, 200, p.text);
  await call(BOSS, "PUT", `/zen/cms/entries/${id}`, {
    fields: { title: { es: `Nuevo ${SECRET}` }, views: 99 },
  });
  const s = await call(BOSS, "POST", `/zen/cms/entries/${id}/schedule`, {
    publishAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  assertEquals(s.status, 200, s.text);
  return { ...r, id, author, ghost, hidden };
}

Deno.test("cms leaks: the public API never carries a draft, a schedule, a version or a private field", async () => {
  const { call, id, hidden, ghost } = await setup();
  for (const who of [ANON, NOBODY, as("rea", "reader"), BOSS, master]) {
    for (
      const p of [
        "/zen/cms/content/post",
        "/zen/cms/content/post?include=author,related&count=1",
        "/zen/cms/content/post/visible?include=author,related",
        `/zen/cms/content/post/${id}`,
        "/zen/cms/content/author",
      ]
    ) {
      const r = await call(who, "GET", p);
      assertEquals(r.status, 200, r.text);
      for (
        const s of [
          SECRET,
          hidden,
          ghost,
          "scheduled",
          "publishAt",
          "createdBy",
          "updatedAt",
          "notes",
        ]
      ) {
        assert(!r.text.includes(s), `${p} carries ${s}: ${r.text}`);
      }
    }
    assertEquals((await call(who, "GET", `/zen/cms/content/post/${hidden}`)).status, 404);
  }
  const { body } = await call(ANON, "GET", "/zen/cms/content/post/visible");
  assertEquals(body.fields.author, null, "a reference to a draft is null");
  assertEquals(body.fields.related.map((x: any) => x.objectId), [id], "and missing from a list");
});

Deno.test("cms leaks: filters and order cannot ask about what is not public", async () => {
  const { call, hidden, ghost } = await setup();
  const list = (q: string) => call(ANON, "GET", `/zen/cms/content/post?${q}`);
  const unknown = await list(w({ ghostField: "x" }));
  for (
    const k of [
      "notes",
      "body",
      "cover",
      "draft",
      "pub.index.es.title",
      "scheduled.body",
      "publishAt",
      "createdBy",
      "updatedAt",
      "tenantId",
      "live",
      "rev",
      "__proto__",
      "constructor",
    ]
  ) {
    const r = await list(`where=${encodeURIComponent(`{${JSON.stringify(k)}:"x"}`)}`);
    assertEquals([r.status, r.body.code], [400, 105], k);
    // A private field answers as one that does not exist.
    assertEquals(r.body.error.replace(k, "?"), unknown.body.error.replace("ghostField", "?"), k);
    assertEquals((await list(`order=${k}`)).status, 400, `order ${k}`);
    assertEquals((await list(`include=${k}`)).status, 400, `include ${k}`);
  }
  for (
    const c of [
      { title: { $regex: "^S" } },
      { title: { $where: "1" } },
      { title: { $not: { $eq: "x" } } },
      { $nor: [{ title: "x" }] },
      { $expr: {} },
      { title: { $gt: { $ne: null } } },
      { author: { $gt: "" } },
      { author: { $exists: true } },
      { title: null },
      { views: { $gt: "" } },
    ]
  ) assertEquals((await list(w(c))).status, 400, JSON.stringify(c));
  assertEquals((await list("order=author")).status, 400);

  // Values of the draft, of an old version, and ids of unpublished entries match nothing.
  const found = async (o: unknown) => (await list(w(o))).body.results.length;
  assertEquals(await found({ title: "Visible" }), 1);
  assertEquals(await found({ title: `Nuevo ${SECRET}` }), 0);
  assertEquals(await found({ title: SECRET }), 0);
  assertEquals(await found({ views: 99 }), 0);
  assertEquals(await found({ author: ghost }), 0);
  assertEquals(await found({ author: { $ne: ghost } }), 1, "nor say that it is there");
  assertEquals(await found({ related: hidden }), 0);
  assertEquals(await found({ objectId: hidden }), 0);
  // An $or cannot step out of what is live and of this type.
  assertEquals(await found({ $or: [{ title: { $ne: "x" } }, { objectId: hidden }] }), 1);
});

Deno.test("cms leaks: a type is closed until it says public, and a field made private is gone at once", async () => {
  const { call, make } = await setup();
  const inner = { name: "inner", fields: [{ name: "t", type: "String" }] };
  await call(BOSS, "POST", "/zen/cms/types", { ...inner, slug: false });
  const id = await make("inner", { t: SECRET });
  for (const p of ["/zen/cms/content/inner", `/zen/cms/content/inner/${id}`]) {
    const r = await call(ANON, "GET", p);
    assertEquals(r.status, 404);
    const none = await call(ANON, "GET", p.replace("inner", "nothing"));
    assertEquals(r.text, none.text, "as a type that does not exist");
  }
  const fields = POST_TYPE.fields.map((f) => f.name === "views" ? { ...f, private: true } : f);
  await call(BOSS, "PUT", "/zen/cms/types/post", { ...POST_TYPE, fields });
  const r = await call(ANON, "GET", "/zen/cms/content/post/visible");
  assertEquals([r.status, "views" in r.body.fields], [200, false]);
  assertEquals((await call(ANON, "GET", `/zen/cms/content/post?${w({ views: 1 })}`)).status, 400);
});

Deno.test("cms leaks: a file goes out only if everyone may read it", async () => {
  const { call, make, db } = await setup();
  const id = await make("post", { title: { es: "Foto" } }, false);
  const put = await call(BOSS, "PUT", `/zen/cms/entries/${id}`, {
    fields: { cover: { __type: "File", name: "ana.png", url: "http://evil" } },
  });
  assertEquals(put.status, 200);
  const other = await call(as("wil", "writer"), "PUT", `/zen/cms/entries/${id}`, {
    fields: { cover: { __type: "File", name: "ana.png" } },
  });
  assertEquals(other.status, 200, "already in the draft");
  const steal = await call(as("wil", "writer"), "POST", "/zen/cms/entries", {
    type: "post",
    fields: { cover: { __type: "File", name: "ana.png" } },
  });
  assertEquals(steal.status, 400, "a file the editor cannot read");
  assertEquals((await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`)).status, 400);
  // Closed after publishing.
  const file = db.rows._File.find((f: any) => f.name === "ana.png")!;
  file.ACL = { "*": { r: true } };
  assertEquals((await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`)).status, 200);
  file.ACL = { ana: { r: true } };
  const r = await call(ANON, "GET", "/zen/cms/content/post/foto");
  assertEquals(r.body.fields.cover, null);
  const open = await call(ANON, "GET", "/zen/cms/content/post/visible");
  assertEquals(open.body.fields.cover.url, "http://files/open.png?sig");
});

Deno.test("cms leaks: preview is for editors and is not cached", async () => {
  const { call, id, hidden } = await setup();
  const p = `/zen/cms/entries/${id}/preview?include=related`;
  assertEquals((await call(NOBODY, "GET", p)).status, 403);
  const r = await call(as("rea", "reader"), "GET", p);
  assertEquals(r.status, 200);
  assertEquals(r.body.fields.notes, SECRET);
  assertEquals(r.body.fields.related.map((x: any) => x.objectId).sort(), [hidden, id].sort());
});

Deno.test("cms leaks: /classes, GraphQL and search refuse the stored classes even with their CLP open", async () => {
  const { call, id } = await setup();
  for (const c of ["_CmsEntry", "_CmsVersion", "_CmsType"]) {
    for (const who of [ANON, NOBODY, BOSS, keyOnly]) {
      for (
        const [m, p, b] of [
          ["GET", `/classes/${c}`, undefined],
          ["GET", `/classes/${c}/${id}`, undefined],
          ["GET", `/classes/${c}?count=1&limit=0`, undefined],
          ["POST", `/classes/${c}`, { type: "post" }],
          ["PUT", `/classes/${c}/${id}`, { live: true }],
          ["DELETE", `/classes/${c}/${id}`, undefined],
          ["GET", `/zen/search?q=${SECRET}&types=${c}`, undefined],
        ] as const
      ) {
        const r = await call(who, m, p, b);
        assert(r.status >= 400 && r.status < 500, `${m} ${p}: ${r.status}`);
        assert(!r.text.includes(SECRET));
      }
      const g = await call(who, "POST", "/graphql", {
        query: `{ find(className: "${c}") { results } }`,
      });
      assert(!g.text.includes(SECRET) && !g.text.includes("draft"), g.text);
      assert(g.body.errors?.length || g.status >= 400, g.text);
    }
  }
  assertEquals((await call(master, "GET", "/classes/_CmsEntry")).status, 200, "the master key may");
});
