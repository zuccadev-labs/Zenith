/** Text search of the CMS and preview links: what they find, what they show, and what they must never give away. */
import { assert, assertEquals } from "@std/assert";
import { draftWords, publicWords, wordsIn } from "../../src/traits/cms/content-search.ts";
import { ANON, BOSS, inTenant, NOBODY, rig, withTypes, WRITER } from "./_cms_rig.ts";

const MASTER = { masterKey: true };
const rich = (...lines: string[]) => ({
  type: "doc",
  content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

Deno.test("cms search - words lose accents and capitals, and rich text gives only what is read", () => {
  assertEquals(wordsIn("¡Canción, CANCION! El Niño: 3,5 km", "es"), [
    "cancion",
    "el",
    "nino",
    "3",
    "5",
    "km",
  ]);
  assert(wordsIn("東京都に行く", "ja").length > 1, "a language without spaces is split too");
  const type = {
    name: "t",
    locales: ["es"],
    defaultLocale: "es",
    fields: [{ name: "body", type: "RichText" }, { name: "n", type: "String", private: true }],
  } as never;
  const content = { fields: { body: rich("Hola mundo"), n: "secreto" }, slugs: {} };
  assertEquals(publicWords(type, content), ["es:hola", "es:mundo"]);
  assertEquals(draftWords(type, content), ["hola", "mundo", "secreto"]);
  const blocks = { blocks: [{ type: "paragraph", data: { text: "Uno <b>dos</b>" } }] };
  assertEquals(draftWords(type, { fields: { body: blocks }, slugs: {} }), ["uno", "dos"]);
});

Deno.test("cms search - the public finds published words, in its language, and no private or draft one", async () => {
  const r = await rig();
  const { make } = await withTypes(r);
  const id = await make("post", {
    title: { es: "Canción de otoño", en: "Autumn song" },
    body: { es: rich("Hojas secas en la acera") },
    notes: "margarita",
  });
  await make("post", { title: { es: "Receta de otoño" } });
  await make("post", { title: { es: "Canción guardada" } }, false);
  const find = async (q: string, extra = "") => {
    const res = await r.call(
      ANON,
      "GET",
      `/zen/cms/content/post?q=${encodeURIComponent(q)}${extra}`,
    );
    assertEquals(res.status, 200, res.text);
    return res.body.results.map((e: any) => e.fields.title).sort();
  };
  assertEquals(await find("cancion"), ["Canción de otoño"]);
  assertEquals(await find("OTOÑO"), ["Canción de otoño", "Receta de otoño"]);
  assertEquals(await find("acer canc"), ["Canción de otoño"], "beginnings, in any order");
  assertEquals(await find("eceta"), [], "not the middle of a word");
  assertEquals(await find("autumn"), []);
  assertEquals(await find("autumn", "&locale=en"), ["Autumn song"]);
  assertEquals(
    await find("hojas", "&locale=en"),
    ["Autumn song"],
    "a missing translation falls back",
  );
  assertEquals(await find("margarita"), [], "a private field is not searched");
  assertEquals(await find("otono", `&where={"views":1}`), []);
  for (const q of ["...", "a b c d e f g h i", "x".repeat(201)]) {
    const res = await r.call(ANON, "GET", `/zen/cms/content/post?q=${encodeURIComponent(q)}`);
    assertEquals(res.status, 400, q);
  }
  assertEquals(await find("canc.on"), [], "nothing of the reader's is a pattern");

  // A draft over something published: editors find it, the public does not until it goes out.
  const put = await r.call(BOSS, "PUT", `/zen/cms/entries/${id}`, {
    fields: { title: { es: "Balada de invierno" } },
  });
  assertEquals(put.status, 200);
  assertEquals(await find("balada"), []);
  const edits = async (q: string) =>
    (await r.call(WRITER, "GET", `/zen/cms/entries?q=${q}`)).body.results.length;
  assertEquals([await edits("balada"), await edits("margarita"), await edits("cancion")], [
    1,
    1,
    1,
  ]);
  await r.call(BOSS, "POST", `/zen/cms/entries/${id}/publish`);
  assertEquals([await find("balada"), await find("cancion")], [["Balada de invierno"], []]);

  // Making a field private takes its words out at once.
  const { body: type } = await r.call(BOSS, "GET", "/zen/cms/types/post");
  type.fields.find((f: any) => f.name === "body").private = true;
  const { createdAt: _c, updatedAt: _u, ...def } = type;
  assertEquals((await r.call(BOSS, "PUT", "/zen/cms/types/post", def)).status, 200);
  assertEquals(await find("hojas"), []);
});

Deno.test("cms search - entries from before the search get their words", async () => {
  const r = await rig();
  const { make } = await withTypes(r);
  await make("post", { title: { es: "Antigua" } });
  const [row] = await r.db.find("_CmsEntry", {});
  const { words: _w, ...pub } = row.pub;
  await r.db.delete("_CmsEntry", row.objectId);
  const { words: _d, ...old } = row;
  await r.db.create("_CmsEntry", { ...old, pub });
  const n = async () =>
    (await r.call(ANON, "GET", "/zen/cms/content/post?q=antigua")).body.results.length;
  assertEquals(await n(), 0);
  await r.cms.addMissingWords();
  assertEquals(await n(), 1);
});

Deno.test("cms preview link - opens the draft without an account, and only that", async () => {
  const r = await rig();
  const { make } = await withTypes(r);
  const hidden = await make("author", { name: "Sin publicar", phone: "600" }, false);
  const seen = await make("author", { name: "Ana", phone: "601" });
  const id = await make(
    "post",
    {
      title: { es: "Borrador", en: "Draft" },
      notes: "interno",
      author: seen,
      cover: { __type: "File", name: "ana.png" },
    },
    false,
    {},
    { ...BOSS },
  );
  const E = `/zen/cms/entries/${id}`;
  const before = (await r.call(BOSS, "GET", E)).body;
  assertEquals((await r.call(NOBODY, "POST", `${E}/preview-link`)).status, 403);
  assertEquals((await r.call(BOSS, "POST", `${E}/preview-link`, { expiresIn: 59 })).status, 400);
  const link = await r.call(WRITER, "POST", `${E}/preview-link`, { expiresIn: 3600 });
  assertEquals(link.status, 201, link.text);
  assert(link.body.url.startsWith(`http://files/zen/cms/preview/${link.body.token}?appId=a`));
  assert(Math.abs(Date.parse(link.body.expiresAt) - Date.now() - 3_600_000) < 5_000);
  assertEquals((await r.call(BOSS, "GET", E)).body.rev, before.rev, "a link is not an edit");
  assert(!JSON.stringify((await r.call(BOSS, "GET", E)).body).includes("previewKey"));

  const open = (t: string, q = "") => r.call(ANON, "GET", `/zen/cms/preview/${t}${q}`);
  const shown = await open(link.body.token, "?locale=en&include=author");
  assertEquals(shown.status, 200, shown.text);
  assertEquals(shown.body.fields.title, "Draft");
  assertEquals("notes" in shown.body.fields, false);
  assertEquals(shown.body.fields.cover.url, "http://files/ana.png?sig");
  assertEquals(shown.body.fields.author.fields, { name: "Ana" });
  assertEquals((await open(link.body.token, "?include=notes")).status, 400);

  // It follows the draft, and never opens the drafts it points to.
  await r.call(BOSS, "PUT", E, { fields: { author: hidden, title: { es: "Otra" } } });
  const later = (await open(link.body.token)).body.fields;
  assertEquals([later.title, later.author], ["Otra", null]);

  const [, exp, sig] = link.body.token.split(".");
  for (
    const t of [
      `${seen}.${exp}.${sig}`,
      `${id}.${Number(exp) + 999}.${sig}`,
      `${id}.${exp}.${"A".repeat(43)}`,
      `${id}.1000000000.${sig}`,
      "x",
    ]
  ) assertEquals((await open(t)).status, 404, t);
  assertEquals((await r.call(BOSS, "DELETE", `${E}/preview-link`)).status, 204);
  assertEquals((await open(link.body.token)).status, 404, "cancelled");
  const again = await r.call(BOSS, "POST", `${E}/preview-link`);
  assertEquals((await open(again.body.token)).status, 200);
  assertEquals((await open(link.body.token)).status, 404, "a new link does not bring back the old");
});

Deno.test("cms preview link - of a customer: its editors make it, and it stops with the customer", async () => {
  const r = await rig(undefined, { previewUrl: "https://web.example.com/ver?t={token}" });
  const { make } = await withTypes(r);
  await r.call(MASTER, "POST", "/tenants", { tenantId: "acme", name: "Acme" });
  const who = { ...MASTER, tenantId: "acme" };
  const id = await make("post", { title: { es: "De acme" } }, false, inTenant("acme"), who);
  const E = `/zen/cms/entries/${id}/preview-link`;
  assertEquals((await r.call(BOSS, "POST", E)).status, 404, "the project's editors do not see it");
  const link = await r.call(who, "POST", E, undefined, inTenant("acme"));
  assertEquals(link.body.url, `https://web.example.com/ver?t=${link.body.token}`);
  const open = () => r.call(ANON, "GET", `/zen/cms/preview/${link.body.token}`);
  assertEquals((await open()).status, 200);
  await r.call(MASTER, "PUT", "/tenants/acme", { status: "suspended" });
  await r.db.update("_Tenant", { tenantId: "acme" }, { status: "suspended" });
  assertEquals((await open()).status, 404);
});
