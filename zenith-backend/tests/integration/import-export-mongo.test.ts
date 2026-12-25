/**
 * `POST /zen/import/:className` and `GET /zen/export/:className` on MongoDB: ids and dates kept, a result per row, no
 * triggers or events unless asked, and an export of more than one page, with both kinds of id, that imports back the
 * same objects.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/import-export-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "import and export: identity and dates survive a round trip in every format",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `impexp${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const readOnlyMasterKey = crypto.randomUUID();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const { engine, handler } = await createZenithApp(
        {
          appId,
          masterKey,
          readOnlyMasterKey,
          serverURL: "http://localhost:1/parse",
          port: 1,
          databaseURI: `${MONGO}/${appId}?directConnection=true`,
          features: {},
        } as Any,
      );
      const raw = async (
        method: string,
        path: string,
        body?: BodyInit,
        type = "application/json",
        key: string | null = masterKey,
      ) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "content-type": type,
            ...(key ? { "X-Parse-Master-Key": key } : {}),
          },
          body,
        });
        (req as Any).__socketAddr = { hostname: "127.0.0.1" };
        return await handler!(req);
      };
      const send = async (method: string, path: string, body?: unknown): Promise<Any> => {
        const r = await raw(method, path, body === undefined ? undefined : JSON.stringify(body));
        return { status: r.status, body: await r.json() };
      };
      const fields = {
        title: { type: "String", required: true },
        n: { type: "Number" },
        due: { type: "Date" },
        parent: { type: "Pointer", targetClass: "Item" },
        tags: { type: "Array" },
        apiKey: { type: "String" },
        likes: { type: "Relation", targetClass: "Item" },
      };
      for (const c of ["Item", "Copy"]) await send("POST", `/schemas/${c}`, { fields });
      const events: string[] = [];
      (engine as Any).cloud.beforeSave("Item", (r: Any) => void events.push(r.object.title));

      const dates = {
        createdAt: "2020-01-01T00:00:00.000Z",
        updatedAt: "2021-02-03T04:05:06.000Z",
      };
      const rows = [
        { objectId: "abc123", title: "one", n: 1, ...dates, ACL: { "*": { read: true } } },
        {
          objectId: "f".repeat(24),
          title: "hex",
          createdAt: { __type: "Date", iso: dates.createdAt },
        },
        { title: "no id" },
        { objectId: "bad id", title: "x" },
        { objectId: "t", title: 5 },
        { n: 3 },
        { objectId: "d", title: "x", createdAt: "yesterday" },
        { objectId: "abc123", title: "again" },
        "nope",
        { objectId: "acl", title: "x", ACL: "all" },
      ];
      const dry = (await send("POST", "/zen/import/Item?dryRun=true", rows)).body;
      assertEquals([dry.dryRun, dry.created, dry.failed], [true, 4, 6]);
      assertEquals(await client.db(appId).collection("Item").countDocuments(), 0);

      const done = await send("POST", "/zen/import/Item", rows);
      assertEquals(done.status, 200, JSON.stringify(done.body));
      assertEquals(
        [done.body.total, done.body.created, done.body.updated, done.body.failed],
        [10, 3, 0, 7],
      );
      assertEquals(
        done.body.results.map((r: Any) => r.error?.code ?? r.success.objectId?.length),
        [6, 24, 24, 111, 111, 142, 111, 137, 107, 123],
      );
      assertEquals(events, [], "an import runs no triggers by itself");
      const one = (await send("GET", "/classes/Item/abc123")).body;
      assertEquals([one.createdAt, one.updatedAt, one.n], [dates.createdAt, dates.updatedAt, 1]);
      assertEquals(one.ACL, { "*": { read: true } });
      // Dates are stored as dates: the class still sorts and filters by them.
      const stored = await client.db(appId).collection("Item").findOne({ _id: "abc123" } as Any);
      assert(stored!.createdAt instanceof Date && stored!.updatedAt instanceof Date);

      // Overwrite: changes what the row names, keeps the rest, and sets the dates it carries.
      const over = (await send("POST", "/zen/import/Item?mode=overwrite&triggers=true", [
        { objectId: "abc123", title: "uno", updatedAt: "2022-01-01T00:00:00.000Z" },
        { objectId: "new1", title: "new" },
      ])).body;
      assertEquals([over.updated, over.created], [1, 1]);
      assertEquals(events.sort(), ["new", "uno"], "triggers=true runs them");
      const uno = (await send("GET", "/classes/Item/abc123")).body;
      assertEquals(
        [uno.title, uno.n, uno.createdAt, uno.updatedAt],
        ["uno", 1, dates.createdAt, "2022-01-01T00:00:00.000Z"],
      );

      // The same id many times over: the rows apply in order, and only the first one creates.
      const same = Array.from({ length: 10 }, (_, n) => ({ objectId: "same", title: `v${n}`, n }));
      for (let round = 0; round < 10; round++) {
        const r = (await send("POST", "/zen/import/Item?mode=overwrite", same)).body;
        assertEquals(r.results.map((x: Any) => x.success.created), same.map((_, n) => n === 0));
        const last = (await send("GET", "/classes/Item/same")).body;
        assertEquals([last.title, last.n], ["v9", 9]);
        await send("DELETE", "/classes/Item/same");
      }

      // Several pages, strings and hexadecimal ids, and values a CSV has to quote or guard.
      const many = Array.from({ length: 1000 }, (_, i) => ({
        ...(i % 2 ? { objectId: `row${i}` } : {}),
        title: i % 3 ? `-t,"${i}"\nx` : `=${i}`,
        n: -i,
        due: { __type: "Date", iso: dates.updatedAt },
        parent: { __type: "Pointer", className: "Item", objectId: "abc123" },
        tags: ["a", i],
        apiKey: "sk-secret",
        ...dates,
      }));
      assertEquals((await send("POST", "/zen/import/Item", { results: many })).body.created, 1000);
      const related = await send("PUT", "/classes/Item/row1", {
        likes: {
          __op: "AddRelation",
          objects: [{ __type: "Pointer", className: "Item", objectId: "abc123" }],
        },
      });
      assertEquals(related.status, 200);
      const all = async (c: string) => {
        const docs = await client.db(appId).collection(c).find().sort({ _id: 1 }).toArray();
        return JSON.stringify(docs);
      };
      const original = await all("Item");
      for (
        const [format, type] of [
          ["ndjson", "application/x-ndjson"],
          ["json", "application/json"],
          ["csv", "text/csv"],
        ]
      ) {
        const file = await raw("GET", `/zen/export/Item?format=${format}`);
        assertEquals(file.status, 200);
        assert(file.headers.get("content-type")!.startsWith(type), format);
        const text = await file.text();
        // The client sends it in parts of at most 1000 rows; here NDJSON and JSON are cut, CSV with its header.
        const parts: string[] = [];
        if (format === "ndjson") {
          const lines = text.trimEnd().split("\n");
          assertEquals(lines.length, 1004);
          assertEquals(new Set(lines.map((l) => JSON.parse(l).objectId)).size, 1004, "each once");
          parts.push(lines.slice(0, 600).join("\n"), lines.slice(600).join("\n"));
        } else if (format === "json") {
          const results = JSON.parse(text).results;
          parts.push(JSON.stringify({ results: results.slice(0, 500) }));
          parts.push(JSON.stringify(results.slice(500)));
        } else {
          const half = async (where: unknown) =>
            await (await raw(
              "GET",
              `/zen/export/Item?format=csv&where=${encodeURIComponent(JSON.stringify(where))}`,
            )).text();
          parts.push(await half({ n: { $gt: -500 } }), await half({ n: { $lte: -500 } }));
          parts.push(await half({ n: { $exists: false } }));
        }
        for (const part of parts) {
          const r = await (await raw("POST", "/zen/import/Copy", part, type)).json();
          assertEquals(
            [r.failed, r.updated],
            [0, 0],
            JSON.stringify(r.results?.find((x: Any) => x.error)),
          );
        }
        assertEquals(await all("Copy"), original, `${format} brings back the same objects`);
        await send("DELETE", "/purge/Copy");
      }

      // Access: the master key only; read-only access exports without secrets and imports nothing.
      const as = async (key: string | null, method: string, path: string) =>
        await raw(method, path, method === "POST" ? "[]" : undefined, undefined, key);
      for (const [m, p] of [["GET", "/zen/export/Item"], ["POST", "/zen/import/Item"]]) {
        const r = await as(null, m, p);
        assert(r.status === 401 || r.status === 403, `${m} ${r.status}`);
        await r.body?.cancel();
      }
      assertEquals(
        (await (await as(readOnlyMasterKey, "POST", "/zen/import/Item")).json()).code,
        119,
      );
      const asked = `/zen/export/Item?where=${encodeURIComponent('{"apiKey":"sk-secret"}')}`;
      assertEquals((await (await as(readOnlyMasterKey, "GET", asked)).json()).code, 119);
      const seen = await (await as(readOnlyMasterKey, "GET", "/zen/export/Item")).text();
      assert(seen.includes('"apiKey":"[redacted]"') && !seen.includes("sk-secret"));
      assertEquals(
        (await (await as(readOnlyMasterKey, "GET", "/zen/export/_Hooks")).json()).code,
        119,
      );

      // What an import refuses before reading any row.
      const refused = async (path: string, body: unknown = []) =>
        (await send("POST", `/zen/import/${path}`, body)).body.code;
      assertEquals(await refused("Nope"), 103);
      assertEquals(await refused("_User"), 119);
      assertEquals(await refused("_Session"), 119);
      assertEquals(await refused("_Hooks"), 119);
      assertEquals(await refused("Item?mode=replace"), 142);
      assertEquals(await refused("Item", Array.from({ length: 1001 }, () => ({}))), 142);
      assertEquals((await send("GET", "/zen/export/Item?format=xls")).body.code, 142);
      assertEquals((await send("GET", "/zen/export/Item?where={")).body.code, 102);
      const role = await send("POST", "/zen/import/_Role", [{ objectId: "r1", name: "staff" }]);
      assertEquals(role.body.created, 1, JSON.stringify(role.body));
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});

Deno.test({
  name:
    "csv import: typed by the fields of the class, whose records the pieces and their owner can use",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `csvimp${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const { handler } = await createZenithApp(
        {
          appId,
          masterKey,
          serverURL: "http://localhost:1/parse",
          port: 1,
          databaseURI: `${MONGO}/${appId}?directConnection=true`,
        } as Any,
      );
      const call = async (method: string, path: string, body?: string, type = "text/csv") => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": masterKey,
            "content-type": type,
          },
          ...(body === undefined ? {} : { body }),
        });
        (req as Any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        const text = await r.text();
        return { status: r.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
      };
      const products = "sku,name,salePrice,stockQty\nS1,Silla,80.5,5\nS2,Mesa,barata,1\nS3,,10,1\n";
      const made = (await call("POST", "/zen/csv/import/Product", products)).body;
      assertEquals([made.inserted, made.skipped], [1, 2]);
      assertEquals(made.errors.map((e: Any) => [e.row, e.field]), [[3, "salePrice"], [4, "name"]]);
      const [chair] = (await call("GET", "/zen/erp/products")).body.results;
      assertEquals([chair.salePrice, chair.stockQty, chair.unit], [80.5, 5, "unit"]);

      await call(
        "POST",
        "/zen/csv/import/Contact",
        'name,email,owner,tags\nMarta,m@example.com,u1,"[""vip""]"\n',
      );
      const [marta] = (await call("GET", "/zen/crm/contacts")).body.results;
      assertEquals(marta.owner, { __type: "Pointer", className: "_User", objectId: "u1" });
      assertEquals([marta.ACL, marta.tags], [{ u1: { read: true, write: true } }, ["vip"]]);

      const odd = await call("POST", "/zen/csv/import/Product", "sku,name,price\nS1,Silla,80\n");
      assertEquals([odd.status, odd.body.code], [400, 142], "a column the class has not");
      // What it exports, it takes back.
      const file = (await call("GET", "/zen/csv/export/Contact")).text;
      const back = await call("POST", "/zen/csv/import/Contact?dryRun=true", file);
      assertEquals([back.body.valid, back.body.errors], [1, []], file);
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});
