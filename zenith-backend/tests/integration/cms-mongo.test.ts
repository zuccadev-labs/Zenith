/**
 * The cms piece against a real MongoDB, with two instances of it (two connections, two event buses) over one database:
 * content back as it was sent, filters and order on dates and numbers, slugs taken by many at once, the same draft
 * published by both, schedules that are due on both, and a process that dies between publishing and announcing it.
 *
 * Runs only with ZENITH_TEST_MONGO_URI (for example mongodb://127.0.0.1:27017).
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { ANON, BOSS, POST_TYPE, rig, withTypes, WRITER } from "../unit/_cms_rig.ts";

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");
type Rig = Awaited<ReturnType<typeof withTypes>>;

/** Two instances on one database; the types are defined through the first. */
async function withPair(run: (a: Rig, b: Omit<Rig, "make">, mdb: any) => Promise<void>) {
  const name = `zenith_test_${crypto.randomUUID().slice(0, 8)}`;
  const clients = [new MongoClient(mongoUri!), new MongoClient(mongoUri!)];
  await Promise.all(clients.map((c) => c.connect()));
  const [da, dbb] = clients.map((c) => {
    const adapter = createMongoAdapter(c.db(name) as any);
    return createDb(() => adapter as any);
  });
  try {
    const a = await withTypes(await rig(da));
    const b = await rig(dbb);
    await run(a, b, clients[0].db(name));
    await Promise.all([a.cms.settle(), b.cms.settle()]);
  } finally {
    await clients[0].db(name).dropDatabase();
    await Promise.all(clients.map((c) => c.close()));
  }
}
const test = (name: string, run: Parameters<typeof withPair>[0]) =>
  Deno.test({
    name: `mongo - cms: ${name}`,
    ignore: !mongoUri,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: () => withPair(run),
  });

const past = () => new Date(Date.now() - 1000).toISOString();
const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const w = (o: unknown) => `where=${encodeURIComponent(JSON.stringify(o))}`;
const statuses = (rs: Array<{ status: number }>) => rs.map((r) => r.status).sort();
const cmsEvents = (r: Omit<Rig, "make">) => r.heard.filter((e) => e.event.startsWith("CmsEntry."));

test(
  "a draft stays private, content comes back as sent, and filters and order work",
  async (a, b) => {
    const dated = {
      ...POST_TYPE,
      name: "note",
      fields: [...POST_TYPE.fields, { name: "day", type: "Date" }, {
        name: "at",
        type: "DateTime",
      }],
    };
    assertEquals((await a.call(BOSS, "POST", "/zen/cms/types", dated)).status, 201);
    const body = {
      at: { __type: "Date", iso: "2026-01-01T00:00:00.000Z" },
      geo: { type: "Point", coordinates: [1, 2] },
      $k: { "a.b": 1 },
    };
    const start = past();
    for (const n of [1, 2, 3]) {
      await a.make("note", {
        title: { es: `Nota ${n}` },
        body: { es: body },
        views: n,
        tags: n === 2 ? ["x", "y"] : [],
        day: `2026-01-0${n}`,
        at: `2026-01-0${n}T10:00:00+02:00`,
      });
    }
    const list = async (q: string) => {
      const r = await b.call(ANON, "GET", `/zen/cms/content/note?${q}`);
      assertEquals(r.status, 200, r.text);
      return r.body.results.map((x: any) => x.fields.views);
    };
    assertEquals(await list("order=-at"), [3, 2, 1]);
    assertEquals(await list(""), [3, 2, 1], "newest first");
    assertEquals(await list(`order=day&${w({ day: { $gte: "2026-01-02" } })}`), [2, 3]);
    assertEquals(await list(`order=day&${w({ at: { $lt: "2026-01-02T08:00:00Z" } })}`), [1]);
    assertEquals(await list(w({ tags: "x" })), [2]);
    assertEquals(
      await list(`order=views&${w({ publishedAt: { $gt: start } })}`).then((x) => x.length),
      3,
    );
    const one = await b.call(ANON, "GET", "/zen/cms/content/note/nota-1");
    assertEquals(one.body.fields.body, body);
    assertEquals(one.body.fields.at, "2026-01-01T08:00:00.000Z");
    assertEquals(typeof one.body.publishedAt, "string");

    assertEquals(await list("q=NOT%C3%81%203"), [3], "by words, without accents");
    assertEquals(await list("q=nota%20nota"), [3, 2, 1]);
    assertEquals(await list("q=nota%20zzz"), []);
    const edited = await b.call(WRITER, "GET", "/zen/cms/entries?q=nota%202");
    assertEquals(edited.body.results.map((e: any) => e.fields.views), [2]);
    assertEquals(await list(`q=nota&order=views&${w({ views: { $gt: 1 } })}`), [2, 3]);
    await a.call(WRITER, "PUT", `/zen/cms/entries/${one.body.objectId}`, { fields: { views: 77 } });
    assertEquals(await list("order=views"), [1, 2, 3]);
    assertEquals(await list(w({ views: 77 })), []);
  },
);

test("one of many takes a slug, or the entry of a singleton", async (a, b) => {
  const home = { name: "home", singleton: true, fields: [{ name: "t", type: "String" }] };
  await a.call(BOSS, "POST", "/zen/cms/types", home);
  const both = (body: unknown) =>
    Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        (i % 2 ? a : b).call(BOSS, "POST", "/zen/cms/entries", body)),
    );
  const slugs = await both({ type: "post", fields: {}, slug: "uno" });
  assertEquals(statuses(slugs), [201, ...Array(11).fill(409)]);
  assertEquals(statuses(await both({ type: "home" })), [201, ...Array(11).fill(409)]);
  // Without a slug nothing collides.
  assertEquals(statuses(await both({ type: "post", fields: {} })), Array(12).fill(201));
});

test(
  "the same draft published by both instances is one version and one event",
  async (a, b, mdb) => {
    for (let round = 0; round < 5; round++) {
      const id = await a.make("post", { title: { es: `Carrera ${round}` } }, false);
      a.heard.length = b.heard.length = 0;
      const rs = await Promise.all(
        Array.from(
          { length: 8 },
          (_, i) => (i % 2 ? a : b).call(BOSS, "POST", `/zen/cms/entries/${id}/publish`),
        ),
      );
      assert(rs.some((r) => r.status === 200));
      assert(rs.every((r) => r.status === 200 || r.status === 409), JSON.stringify(statuses(rs)));
      await Promise.all([a.cms.settle(), b.cms.settle()]);
      const ids = new Set([...cmsEvents(a), ...cmsEvents(b)].map((e) => e.payload.eventId));
      assertEquals(ids.size, 1);
      assertEquals(await mdb.collection("_CmsVersion").countDocuments({ entryId: id }), 1);
    }
  },
);

test("edits against publications: nothing published is lost or mixed", async (a, b) => {
  const id = await a.make("post", { title: { es: "Mezcla" }, views: 0, tags: ["v0"] });
  await Promise.all([
    (async () => {
      for (let n = 1; n <= 15; n++) {
        await a.call(WRITER, "PUT", `/zen/cms/entries/${id}`, {
          fields: { views: n, tags: [`v${n}`] },
        });
      }
    })(),
    (async () => {
      for (let n = 0; n < 15; n++) {
        await b.call(BOSS, "POST", `/zen/cms/entries/${id}/publish`);
        const r = await b.call(ANON, "GET", "/zen/cms/content/post/mezcla");
        assertEquals(r.body.fields.tags, [`v${r.body.fields.views}`]);
      }
    })(),
  ]);
});

test("what is due on both instances goes out once, and after a restart", async (a, b, mdb) => {
  const ids: string[] = [];
  for (let n = 0; n < 12; n++) {
    const id = await a.make("post", { title: { es: `Prog ${n}` }, views: n }, false);
    const s = await a.call(BOSS, "POST", `/zen/cms/entries/${id}/schedule`, {
      publishAt: soon(),
      unpublishAt: new Date(Date.now() + 7_200_000).toISOString(),
    });
    assertEquals(s.status, 200, s.text);
    ids.push(id);
  }
  const entries = mdb.collection("_CmsEntry");
  const due = (f: string) => entries.updateMany({ type: "post" }, { $set: { [f]: past() } });
  a.heard.length = b.heard.length = 0;
  await Promise.all([a.cms.runDue(), b.cms.runDue()]);
  assertEquals(await entries.countDocuments({ type: "post", live: true }), 0, "not yet");

  assertEquals((await due("publishAt")).modifiedCount, 12);
  await Promise.all([a.cms.runDue(), b.cms.runDue(), a.cms.runDue()]);
  await Promise.all([a.cms.settle(), b.cms.settle()]);
  const rows = await entries.find({ type: "post" }).toArray();
  assertEquals(
    rows.map((r: any) => [r.live, r.lastVersion, r.scheduleError]),
    Array(12).fill([true, 1, null]),
  );
  assertEquals(await mdb.collection("_CmsVersion").countDocuments({ entryId: { $in: ids } }), 12);
  const seen = () => [...cmsEvents(a), ...cmsEvents(b)].map((e) => e.payload.eventId);
  assertEquals([seen().length, new Set(seen()).size], [12, 12]);

  // The timer's turn, on both: the record in _JobSchedule lets one run it.
  assertEquals(await a.cms.tick(), false, "its first turn comes in a minute");
  await due("unpublishAt");
  await mdb.collection("_JobSchedule").updateMany({ name: "zenith.cms" }, {
    $set: { nextAttemptAt: past() },
  });
  const ran = await Promise.all([a.cms.tick(), b.cms.tick()]);
  assertEquals(ran.filter(Boolean).length, 1);
  assertEquals(await entries.countDocuments({ type: "post", live: true }), 0);

  // A process that died after publishing and before the event: another one sends it.
  await Promise.all([a.cms.settle(), b.cms.settle()]);
  a.heard.length = b.heard.length = 0;
  await entries.updateOne({ type: "post" }, {
    $set: {
      pending: [{ event: "CmsEntry.published", payload: { eventId: "lost" } }],
      pendingKey: "k",
      pendingAt: past(),
    },
  });
  await b.cms.runDue();
  assertEquals(seen(), ["lost"]);
});
