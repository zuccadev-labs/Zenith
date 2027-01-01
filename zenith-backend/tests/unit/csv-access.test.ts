/**
 * `/zen/csv/export` gives what the caller reads through `/classes`: CLP `find`, read ACL in the query, a column
 * allowlist without `ACL`, formula-safe cells, a row cap. Import stays master.
 */
import { assert, assertEquals } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { csvCell, CSVTrait, MAX_EXPORT_ROWS } from "../../src/traits/csv/csv.trait.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";
import { anon, keyOnly, master, user } from "./_route_harness.ts";
import { CLOSED, cloudStub, queryDb, schemaOf } from "./_query_db.ts";

function setup(seed: Record<string, any[]> = {}) {
  const db = queryDb({
    Note: [
      { objectId: "n1", title: "public", secret: "s1" },
      { objectId: "n2", title: "mine", ACL: { u1: { r: true } } },
      { objectId: "n3", title: '=HYPERLINK("x")' },
    ],
    Contact: [{ objectId: "c1", name: "closed" }],
    ...seed,
  });
  const schema = schemaOf({
    Note: { fields: { title: { type: "String" }, secret: { type: "String" } } },
    Contact: { clp: CLOSED, fields: { name: { type: "String", required: true } } },
    Big: { fields: { n: { type: "Number" } } },
  });
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud: cloudStub() } });
  const c = (CSVTrait as any).create({ traits: { db, schema, crud } });
  const router = new ZenithRouter();
  for (const r of c.csv_routes) {
    router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  }
  const dispatch = router.dispatch();
  const call = async (ctx: ZenithRequestContext, method: string, path: string, body?: string) => {
    const res = await dispatch(new Request(`http://x${path}`, { method, body }), ctx);
    return { status: res.status, text: await res.text() };
  };
  return { db, call };
}

const lines = (t: string) => t.trim().split("\n");

Deno.test("csv export: a user gets only the rows it may read, with allowed columns", async () => {
  const { call } = setup();
  const u2 = await call(user("u2"), "GET", "/zen/csv/export/Note?fields=title");
  assertEquals(u2.status, 200);
  assertEquals(lines(u2.text), ["title", "public", `"'=HYPERLINK(""x"")"`]);
  const u1 = await call(user("u1"), "GET", "/zen/csv/export/Note?fields=objectId,title");
  assertEquals(lines(u1.text).length, 4, "header + n1, n2, n3");

  assertEquals(
    (await call(user("u1"), "GET", "/zen/csv/export/Note?fields=ACL")).status,
    400,
    "ACL is never a column",
  );
  assertEquals((await call(user("u1"), "GET", "/zen/csv/export/Note?fields=nope")).status, 400);
});

Deno.test("csv export: closed, server and undefined classes are refused for users", async () => {
  const { call } = setup();
  assertEquals((await call(user("u1"), "GET", "/zen/csv/export/Contact")).status, 403);
  assertEquals((await call(user("u1"), "GET", "/zen/csv/export/_User")).status, 403);
  assertEquals((await call(user("u1"), "GET", "/zen/csv/export/Ghost")).status, 403);
  assertEquals((await call(master, "GET", "/zen/csv/export/Contact")).status, 200);
});

Deno.test("csv export: where is checked like /classes", async () => {
  const { call } = setup();
  const bad = encodeURIComponent(JSON.stringify({ $where: "1" }));
  assertEquals((await call(user("u1"), "GET", `/zen/csv/export/Note?where=${bad}`)).status, 400);
  const ok = encodeURIComponent(JSON.stringify({ title: "mine" }));
  const r = await call(user("u1"), "GET", `/zen/csv/export/Note?fields=title&where=${ok}`);
  assertEquals(lines(r.text), ["title", "mine"]);
});

Deno.test("csv export: stops at the row cap, reading page by page", async () => {
  const many = Array.from(
    { length: MAX_EXPORT_ROWS + 1500 },
    (_, i) => ({ objectId: `b${i}`, n: i }),
  );
  const { call, db } = setup({ Big: many });
  const r = await call(user("u1"), "GET", "/zen/csv/export/Big?fields=n");
  assertEquals(lines(r.text).length, MAX_EXPORT_ROWS + 1);
  assert(db.seen.filter((s) => s.className === "Big").length >= 10);
});

Deno.test("csv: anonymous is a 401; an API key exports public rows; import stays master", async () => {
  const { call } = setup();
  assertEquals((await call(anon, "GET", "/zen/csv/export/Note")).status, 401);
  const k = await call(keyOnly, "GET", "/zen/csv/export/Note?fields=title");
  assertEquals(lines(k.text), ["title", "public", `"'=HYPERLINK(""x"")"`]);
  assertEquals(
    (await call(user("u1"), "POST", "/zen/csv/import/Contact", "name\nx")).status,
    403,
  );
  assertEquals((await call(master, "POST", "/zen/csv/import/Contact", "name\nx")).status, 200);
});

Deno.test("csvCell: quotes, formulas, pointers and dates", () => {
  assertEquals(csvCell("a,b"), '"a,b"');
  assertEquals(csvCell("+1"), "'+1");
  assertEquals(csvCell("@SUM(A1)"), "'@SUM(A1)");
  assertEquals(csvCell({ __type: "Pointer", className: "X", objectId: "o1" }), "o1");
  assertEquals(
    csvCell({ __type: "Date", iso: "2026-01-01T00:00:00.000Z" }),
    "2026-01-01T00:00:00.000Z",
  );
  assertEquals(csvCell(null), "");
});

Deno.test("csv import: a deal that comes won or lost has its date", async () => {
  const db = queryDb({ Deal: [] });
  const schema = schemaOf({
    Deal: {
      fields: {
        title: { type: "String" },
        stage: { type: "String" },
        closeDate: { type: "Date" },
        wonAt: { type: "Date" },
        lostAt: { type: "Date" },
      },
    },
  });
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud: cloudStub() } });
  const { csvManager } = (CSVTrait as any).create({ traits: { db, schema, crud } });
  const start = new Date().toISOString();
  await csvManager.importCSV(
    "Deal",
    `title,stage,closeDate,wonAt
past,won,2026-03-01,
lost,lost,2026-04-01,
future,won,2999-01-01,
none,won,,
said,won,2026-03-01,2026-02-01
open,negotiation,2026-03-01,`,
  );
  const deals = Object.fromEntries(
    (await db.find("Deal", {})).map((d: any) => [d.title, [d.wonAt ?? null, d.lostAt ?? null]]),
  );
  assertEquals(deals.past, ["2026-03-01T00:00:00.000Z", null]);
  assertEquals(deals.lost, [null, "2026-04-01T00:00:00.000Z"]);
  for (const t of ["future", "none"]) assert(deals[t][0] >= start && deals[t][0] < "2999", t);
  assertEquals(deals.said, ["2026-02-01T00:00:00.000Z", null]);
  assertEquals(deals.open, [null, null]);
});

Deno.test("csv import: a batchSize that is not a size is refused before anything is inserted", async () => {
  const { call, db } = setup();
  for (const size of ["abc", "0", "-1", "1.5", "1001"]) {
    const path = `/zen/csv/import/Contact?batchSize=${size}`;
    assertEquals((await call(master, "POST", path, "name\nAna\nBea\n")).status, 400, size);
  }
  assertEquals((await db.find("Contact")).length, 1);
  const ok = await call(
    master,
    "POST",
    "/zen/csv/import/Contact?batchSize=1",
    "name\nAna\nBea\n",
  );
  assertEquals(JSON.parse(ok.text).inserted, 2);
});
