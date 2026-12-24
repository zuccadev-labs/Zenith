/** The cms piece: types, drafts, publishing, versions, schedules, languages, permissions, customers and events. */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ANON,
  as,
  AUTHOR_TYPE,
  BOSS,
  cmsDb,
  inTenant,
  NOBODY,
  POST_TYPE,
  rig,
  withTypes,
  WRITER,
} from "./_cms_rig.ts";
import { keyOnly, master } from "./_route_harness.ts";
import { slugify } from "../../src/traits/cms/content-model.ts";
import { Zen, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { zenithContext } from "../../src/core/context.ts";

const setup = async (config = {}) => await withTypes(await rig(cmsDb(), config));
const soon = (ms = 60_000) => new Date(Date.now() + ms).toISOString();
const past = () => new Date(Date.now() - 1000).toISOString();

Deno.test("cms: a published entry stays as it is while its draft changes, until it is published again", async () => {
  const { call, make } = await setup();
  const id = await make("post", { title: { es: "Hola Canción" }, views: 1 });
  const read = () => call(ANON, "GET", "/zen/cms/content/post/hola-cancion");
  assertEquals((await read()).body.fields, { title: "Hola Canción", views: 1 });

  const put = await call(WRITER, "PUT", `/zen/cms/entries/${id}`, {
    fields: { title: { es: "Cambiado" }, views: 2 },
  });
  assertEquals([put.status, put.body.status], [200, "modified"]);
  const still = await read();
  assertEquals(still.body.fields, { title: "Hola Canción", views: 1 });
  assert(!still.text.includes("updatedAt"), "the date of a draft edit is not public");

  await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`);
  assertEquals((await read()).body.fields, { title: "Cambiado", views: 2 }, "the slug stays");
  await call(BOSS, "POST", `/zen/cms/entries/${id}/unpublish`);
  assertEquals((await read()).status, 404);
  assertEquals((await call(WRITER, "GET", `/zen/cms/entries/${id}`)).body.status, "draft");
});

Deno.test("cms: values are checked, and an unfinished draft is kept but not published", async () => {
  const { call } = await setup();
  const create = (fields: unknown, slug?: unknown) =>
    call(BOSS, "POST", "/zen/cms/entries", { type: "post", fields, slug });
  for (
    const f of [
      { ghost: 1 },
      { views: "1" },
      { title: "not by language" },
      { title: { fr: "x" } },
      { tags: [1] },
      { tags: Array(101).fill("a") },
      { cover: { __type: "File", name: "ghost.png" } },
      { author: "nobody" },
      { title: { es: "x".repeat(1001) } },
      { body: { es: "x".repeat(300_000) } },
    ]
  ) assertEquals((await create(f)).status, 400, JSON.stringify(f).slice(0, 60));
  for (const s of ["Con Espacio", "a|b", "-a", "a".repeat(129), 5]) {
    assertEquals((await create({}, s)).status, 400, String(s));
  }
  const draft = await create({ views: 1 });
  assertEquals(draft.status, 201);
  const p = await call(BOSS, "POST", `/zen/cms/entries/${draft.body.objectId}/publish`);
  assertEquals([p.status, p.body.code], [400, 142]);
  assertStringIncludes(p.body.error, "title");
  assertEquals(slugify("  ¡Hola,   Ñandú! "), "hola-nandu");
});

Deno.test("cms: rich text comes back as it was sent, whatever it holds", async () => {
  const { call, make } = await setup();
  const body = {
    type: "doc",
    $evil: { "a.b": "<script>alert(1)</script>" },
    at: { __type: "Date", iso: "2026-01-01T00:00:00.000Z" },
  };
  await make("post", { title: { es: "Rico" }, body: { es: body } });
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post/rico")).body.fields.body, body);
});

Deno.test("cms: slugs are unique per type, also against a draft and a published version", async () => {
  const { call, make } = await setup();
  const id = await make("post", { title: { es: "Uno" } });
  const again = await call(BOSS, "POST", "/zen/cms/entries", {
    type: "post",
    fields: {},
    slug: "uno",
  });
  assertEquals([again.status, again.body.code], [409, 137]);
  await call(BOSS, "PUT", `/zen/cms/entries/${id}`, { slug: "dos" });
  for (const slug of ["uno", "dos"]) {
    const r = await call(BOSS, "POST", "/zen/cms/entries", { type: "post", fields: {}, slug });
    assertEquals(r.status, 409, `${slug} is live or about to be`);
  }
  await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`);
  const free = await call(BOSS, "POST", "/zen/cms/entries", {
    type: "post",
    fields: {},
    slug: "uno",
  });
  assertEquals(free.status, 201, "nobody uses it any more");
});

Deno.test("cms: languages fall back to the default one, in fields, slugs and filters", async () => {
  const { call } = await setup();
  const c = await call(BOSS, "POST", "/zen/cms/entries", {
    type: "post",
    fields: { title: { es: "Hola", en: "Hello" }, body: { es: "solo" } },
  });
  await call(BOSS, "POST", `/zen/cms/entries/${c.body.objectId}/publish`);
  const en = await call(ANON, "GET", "/zen/cms/content/post/hello?locale=en-GB");
  assertEquals([en.body.locale, en.body.slug, en.body.fields], ["en", "hello", {
    title: "Hello",
    body: "solo",
  }]);
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post/hello")).status, 404);
  const es = await call(ANON, "GET", "/zen/cms/content/post?locale=xx");
  assertEquals(es.body.results[0].fields.title, "Hola");
  const q = (l: string, t: string) =>
    call(
      ANON,
      "GET",
      `/zen/cms/content/post?locale=${l}&where=${encodeURIComponent(JSON.stringify({ title: t }))}`,
    );
  assertEquals((await q("en", "Hello")).body.results.length, 1);
  assertEquals((await q("en", "Hola")).body.results.length, 0);
});

Deno.test("cms: list with filters, order, pages and count", async () => {
  const { call, make } = await setup();
  for (const n of [1, 2, 3]) {
    await make("post", { title: { es: `P${n}` }, views: n, tags: n > 1 ? ["x"] : [] });
  }
  const list = async (q: string) => {
    const r = await call(ANON, "GET", `/zen/cms/content/post?${q}`);
    return r.status === 200 ? r.body.results.map((x: any) => x.fields.views) : r.body.code;
  };
  const w = (o: unknown) => `where=${encodeURIComponent(JSON.stringify(o))}`;
  assertEquals(await list("order=-views"), [3, 2, 1]);
  assertEquals(await list("order=views&limit=1&skip=1"), [2]);
  assertEquals(await list(`order=views&${w({ views: { $gte: 2 } })}`), [2, 3]);
  assertEquals(await list(`order=views&${w({ tags: "x", views: { $ne: 3 } })}`), [2]);
  assertEquals(await list(`order=views&${w({ $or: [{ views: 1 }, { views: 3 }] })}`), [1, 3]);
  const c = await call(ANON, "GET", "/zen/cms/content/post?limit=1&count=1");
  assertEquals([c.body.results.length, c.body.count], [1, 3]);
  for (const bad of ["limit=101", "limit=0", "skip=10001", "limit=x", "where=[]", "where={"]) {
    assertEquals(await list(bad), 102, bad);
  }
});

Deno.test("cms: versions are kept up to the limit, and restoring one only changes the draft", async () => {
  const { call, make, db } = await setup({ maxVersions: 2 });
  const id = await make("post", { title: { es: "Hola" }, views: 1 });
  for (const views of [2, 3]) {
    await call(BOSS, "PUT", `/zen/cms/entries/${id}`, { fields: { views } });
    await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`);
  }
  await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`); // nothing new: no version
  const v = await call(WRITER, "GET", `/zen/cms/entries/${id}/versions`);
  assertEquals(v.body.results.map((x: any) => [x.version, x.live]), [[3, true], [2, false]]);
  assertEquals((await call(WRITER, "GET", `/zen/cms/entries/${id}/versions/1`)).status, 404);
  const old = await call(WRITER, "GET", `/zen/cms/entries/${id}/versions/2`);
  assertEquals(old.body.fields.views, 2);
  const back = await call(WRITER, "POST", `/zen/cms/entries/${id}/versions/2/restore`);
  assertEquals([back.body.status, back.body.fields.views], ["modified", 2]);
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post/hola")).body.fields.views, 3);
  await call(BOSS, "DELETE", `/zen/cms/entries/${id}`);
  assertEquals([db.rows._CmsVersion.length, db.rows._CmsEntry.length], [0, 0]);
});

Deno.test("cms: a schedule publishes what was scheduled, not what was written afterwards", async () => {
  const { call, make, db, cms } = await setup();
  const id = await make("post", { title: { es: "Hola" }, views: 1 }, false);
  const plan = (body: unknown, who: any = BOSS) =>
    call(who, "POST", `/zen/cms/entries/${id}/schedule`, body);
  for (
    const bad of [{}, { publishAt: past() }, { publishAt: "tomorrow" }, { unpublishAt: soon() }]
  ) {
    assertEquals((await plan(bad)).status, 400, JSON.stringify(bad));
  }
  assertEquals(
    (await plan({ publishAt: soon(9000), unpublishAt: soon(5000) })).status,
    400,
    "taken down before it is published",
  );
  assertEquals((await plan({ publishAt: soon() }, WRITER)).status, 403);
  const p = await plan({ publishAt: soon(), unpublishAt: soon(120_000) });
  assertEquals(p.status, 200, p.text);
  await call(WRITER, "PUT", `/zen/cms/entries/${id}`, { fields: { views: 666 } });
  await cms.runDue();
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post/hola")).status, 404, "not yet");

  db.rows._CmsEntry[0].publishAt = past();
  await cms.runDue();
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post/hola")).body.fields.views, 1);
  const e = (await call(BOSS, "GET", `/zen/cms/entries/${id}`)).body;
  assertEquals([e.status, e.publishAt, e.fields.views], ["modified", null, 666]);

  db.rows._CmsEntry[0].unpublishAt = past();
  await cms.runDue();
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post/hola")).status, 404);
});

Deno.test("cms: a schedule that cannot be published says why and is not tried again", async () => {
  const { call, make, db, cms } = await setup();
  const id = await make("post", { title: { es: "Hola" } }, false);
  await call(BOSS, "POST", `/zen/cms/entries/${id}/schedule`, { publishAt: soon() });
  const fields = [...POST_TYPE.fields, { name: "extra", type: "String", required: true }];
  await call(BOSS, "PUT", "/zen/cms/types/post", { ...POST_TYPE, fields });
  db.rows._CmsEntry[0].publishAt = past();
  await cms.runDue();
  const e = (await call(BOSS, "GET", `/zen/cms/entries/${id}`)).body;
  assertEquals([e.status, e.publishAt], ["draft", null]);
  assertStringIncludes(e.scheduleError, "extra");
});

Deno.test("cms: an editor who read an older entry gets 409", async () => {
  const { call, make } = await setup();
  const id = await make("post", { title: { es: "Hola" } }, false);
  const rev = (await call(BOSS, "GET", `/zen/cms/entries/${id}`)).body.rev;
  const put = () => call(WRITER, "PUT", `/zen/cms/entries/${id}`, { fields: { views: 1 }, rev });
  assertEquals((await put()).status, 200);
  assertEquals((await put()).status, 409);
  assertEquals((await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`, { rev })).status, 409);
});

Deno.test("cms: each permission opens its routes and no other", async () => {
  const { call, make } = await setup();
  const id = await make("post", { title: { es: "Hola" } });
  const e = `/zen/cms/entries/${id}`;
  const routes: Array<[string, string, unknown, string]> = [
    ["GET", "/zen/cms/types", undefined, "read"],
    ["GET", "/zen/cms/types/post", undefined, "read"],
    ["GET", "/zen/cms/entries", undefined, "read"],
    ["GET", e, undefined, "read"],
    ["GET", `${e}/preview`, undefined, "read"],
    ["GET", `${e}/versions`, undefined, "read"],
    ["GET", `${e}/versions/1`, undefined, "read"],
    ["POST", "/zen/cms/entries", { type: "post" }, "edit"],
    ["PUT", e, { fields: {} }, "edit"],
    ["POST", `${e}/versions/1/restore`, undefined, "edit"],
    ["POST", `${e}/publish`, undefined, "publish"],
    ["POST", `${e}/unpublish`, undefined, "publish"],
    ["POST", `${e}/schedule`, { publishAt: null }, "publish"],
    ["POST", "/zen/cms/types", AUTHOR_TYPE, "types"],
    ["PUT", "/zen/cms/types/post", POST_TYPE, "types"],
    ["DELETE", "/zen/cms/types/author", undefined, "types"],
  ];
  const reader = as("rea", "reader");
  for (const [m, p, b, need] of routes) {
    const status = async (who: any) => (await call(who, m, p, b)).status;
    assert([401, 403].includes(await status(ANON)), `anonymous ${m} ${p}`);
    assertEquals(await status(NOBODY), 403, `no role ${m} ${p}`);
    assertEquals(await status(keyOnly), 403, `API key ${m} ${p}`);
    if (need !== "read") assertEquals(await status(reader), 403, `reader ${m} ${p}`);
    else assertEquals(await status(reader), 200, `reader ${m} ${p}`);
    if (need === "publish" || need === "types") {
      assertEquals(await status(WRITER), 403, `writer ${m} ${p}`);
    }
  }
  assertEquals((await call(WRITER, "DELETE", e)).status, 403, "deleting what is live publishes");
  assertEquals((await call(master, "GET", e)).status, 200);
});

Deno.test("cms: one customer's content does not exist for another, nor for the project", async () => {
  const r = await setup();
  const { call, make, traits } = r;
  for (const t of ["acme", "globex"]) await traits.tenant.createTenant({ tenantId: t, name: t });
  await traits.tenant.addMember("acme", "eva", "editor");
  await traits.tenant.addMember("acme", "max", "member");
  await traits.tenant.addMember("globex", "ana", "member");
  await traits.tenant.addMember("acme", "ana", "member");
  const EVA = as("eva");
  const acme = inTenant("acme");
  const id = await make("post", { title: { es: "Hola" } }, true, acme);
  const other = await make("post", { title: { es: "Hola" } }, true, inTenant("globex"));
  await make("author", { name: "Del proyecto" });

  // The role in the customer opens only what cms.tenantRoles says, only there.
  assertEquals((await call(EVA, "GET", `/zen/cms/entries/${id}`, undefined, acme)).status, 200);
  assertEquals((await call(EVA, "GET", `/zen/cms/entries/${id}`)).status, 403, "outside it, none");
  assertEquals((await call(as("max"), "GET", "/zen/cms/entries", undefined, acme)).status, 403);
  assertEquals(
    (await call(EVA, "POST", `/zen/cms/entries/${id}/publish`, undefined, acme)).status,
    403,
  );
  assertEquals((await call(EVA, "POST", "/zen/cms/types", AUTHOR_TYPE, acme)).status, 403);
  assertEquals(
    (await call(EVA, "GET", "/zen/cms/entries", undefined, inTenant("globex"))).status,
    403,
    "not a member",
  );
  for (
    const [m, p] of [
      ["GET", ""],
      ["PUT", ""],
      ["DELETE", ""],
      ["GET", "/preview"],
      [
        "GET",
        "/versions",
      ],
      ["POST", "/publish"],
      ["POST", "/versions/1/restore"],
    ]
  ) {
    const res = await call(
      BOSS,
      m,
      `/zen/cms/entries/${other}${p}`,
      m === "PUT" ? {} : undefined,
      acme,
    );
    assertEquals(res.status, 404, `${m} ${p}`);
  }
  const mine = await call(EVA, "GET", "/zen/cms/entries", undefined, acme);
  assertEquals(mine.body.results.map((x: any) => x.objectId), [id]);
  const ref = await call(
    EVA,
    "PUT",
    `/zen/cms/entries/${id}`,
    { fields: { related: [other] } },
    acme,
  );
  assertEquals(ref.status, 400, "a reference cannot tell that the other exists");

  // Public reads.
  const pub = await call(ANON, "GET", "/t/acme/cms/content/post");
  assertEquals(pub.body.results.map((x: any) => x.objectId), [id]);
  assertEquals((await call(ANON, "GET", `/t/acme/cms/content/post/${other}`)).status, 404);
  assertEquals((await call(ANON, "GET", "/t/ghost/cms/content/post")).status, 404);
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post")).body.results, []);
  assertEquals((await call(ANON, "GET", `/zen/cms/content/post/${id}`)).status, 404);
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post", undefined, acme)).status, 403);
  await traits.tenant.updateTenant("acme", { status: "suspended" });
  assert([403, 404].includes((await call(ANON, "GET", "/t/acme/cms/content/post")).status));
});

Deno.test("cms: publishing and taking down reach the event bus, once each, without content", async () => {
  const { call, make, heard, cms, db } = await setup();
  const id = await make("post", { title: { es: "Hola" }, notes: "secreto" });
  await cms.settle();
  await call(BOSS, "PUT", `/zen/cms/entries/${id}`, { slug: "adios" });
  await call(BOSS, "POST", `/zen/cms/entries/${id}/publish`);
  await cms.settle();
  await call(BOSS, "POST", `/zen/cms/entries/${id}/unpublish`);
  await cms.settle();
  const mine = heard.filter((e) => e.event.startsWith("CmsEntry."));
  assertEquals(mine.map((e) => [e.event, e.payload.slugs, e.payload.previousSlugs]), [
    ["CmsEntry.published", { es: "hola", en: "hola" }, {}],
    ["CmsEntry.published", { es: "adios", en: "adios" }, { es: "hola", en: "hola" }],
    ["CmsEntry.unpublished", {}, { es: "adios", en: "adios" }],
  ]);
  const { eventId, at, ...p } = mine[0].payload;
  assert(eventId && at);
  assertEquals(p, {
    entryId: id,
    type: "post",
    tenantId: null,
    version: 1,
    public: true,
    slugs: { es: "hola", en: "hola" },
    previousSlugs: {},
  });
  assert(!JSON.stringify(heard).includes("secreto"));

  // A process that died before sending it: the scheduler does, with the same eventId.
  heard.length = 0;
  Object.assign(db.rows._CmsEntry[0], {
    pending: [{ event: "CmsEntry.unpublished", payload: { eventId: "e1" } }],
    pendingKey: "k",
    pendingAt: past(),
  });
  await cms.runDue();
  await cms.runDue();
  assertEquals(heard.map((e) => e.payload.eventId), ["e1"]);
});

Deno.test("cms: a type with entries keeps what its values depend on; a singleton has one entry", async () => {
  const { call, make } = await setup();
  await make("post", { title: { es: "Hola" }, views: 1 });
  const put = (over: any) => call(BOSS, "PUT", "/zen/cms/types/post", { ...POST_TYPE, ...over });
  const fields = (name: string, over: any) =>
    POST_TYPE.fields.map((f) => f.name === name ? { ...f, ...over } : f);
  assertEquals((await put({ fields: fields("views", { type: "String" }) })).status, 400);
  assertEquals((await put({ fields: fields("title", { localized: false }) })).status, 400);
  assertEquals((await put({ defaultLocale: "en" })).status, 400);
  assertEquals((await put({ locales: ["en"], defaultLocale: "en" })).status, 400);
  assertEquals((await call(BOSS, "DELETE", "/zen/cms/types/post")).status, 400);
  // A new language: what is published is found in it without publishing again.
  assertEquals((await put({ locales: ["es", "en", "fr"] })).status, 200);
  assertEquals((await call(ANON, "GET", "/zen/cms/content/post/hola?locale=fr")).status, 200);
  const slugFrom = await call(BOSS, "POST", "/zen/cms/types", {
    ...AUTHOR_TYPE,
    name: "x",
    slugFrom: "phone",
  });
  assertEquals(slugFrom.status, 400, "a slug made from a private field would publish it");

  const home = { name: "home", singleton: true, fields: [{ name: "t", type: "String" }] };
  assertEquals((await call(BOSS, "POST", "/zen/cms/types", home)).status, 201);
  await make("home", { t: "a" }, false);
  assertEquals((await call(BOSS, "POST", "/zen/cms/entries", { type: "home" })).status, 409);
});

Deno.test("Zen.Cms: publishes and reads in the request's customer, and names no other from a request", async () => {
  const { traits, cms } = await setup();
  for (const t of ["acme", "globex"]) await traits.tenant.createTenant({ tenantId: t, name: t });
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = traits as never;
  const code = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return null;
    } catch (e) {
      return (e as { code?: number }).code;
    }
  };
  try {
    await zenithContext.run({ appId: "a", tenantId: "acme" } as never, async () => {
      const e = await Zen.Cms.create("post", { fields: { title: { es: "Hola" } } });
      assertEquals(await Zen.Cms.get("post", e.objectId), null, "a draft");
      await Zen.Cms.publish(e.objectId);
      assertEquals((await Zen.Cms.get("post", "hola"))?.fields.title, "Hola");
      assertEquals(await code(() => Zen.Cms.list("post", { tenantId: "globex" })), 119);
    });
    await zenithContext.run({ appId: "a" } as never, async () => {
      assertEquals(await code(() => Zen.Cms.list("post", { tenantId: "acme" })), 119);
      assertEquals((await Zen.Cms.list("post")).results, []);
    });
    // Outside a request (a job, a script): it may.
    assertEquals((await Zen.Cms.list("post", { tenantId: "acme" })).results.length, 1);
    assertEquals((await Zen.Cms.list("post", { tenantId: "globex" })).results, []);
    assertEquals(await code(() => Zen.Cms.list("post", { tenantId: "ghost" })), 101);
  } finally {
    ZENITH_ENGINE.current = before;
    await cms.settle();
  }
});

Deno.test("cms: configuration is checked, and a database without unique indexes is refused", async () => {
  const { cms } = await rig();
  for (const c of [{ tenantRoles: { a: ["cms:types"] } }, { maxVersions: 0 }]) {
    let threw = false;
    try {
      cms.configure(c);
    } catch (_e) {
      threw = true;
    }
    assert(threw, JSON.stringify(c));
  }
  const r = await rig({ ...cmsDb(), supports: () => false });
  assertEquals((await r.call(BOSS, "POST", "/zen/cms/types", AUTHOR_TYPE)).status, 501);
});
