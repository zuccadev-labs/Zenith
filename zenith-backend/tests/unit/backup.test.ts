/**
 * What goes into a backup and what stays out (traits/backup/contents.ts), and rows as text that lose nothing. The copy
 * of a whole app, against MongoDB: zenith-cli/tests/backup.test.ts.
 */
import { assert, assertEquals } from "@std/assert";
import { Decimal128, ObjectId } from "mongodb";
import { canonical, decodeValue, encodeValue, leftOut } from "../../src/traits/backup/contents.ts";
import { idPages } from "../../src/traits/rest/id-pages.ts";
import { memDb } from "./_route_harness.ts";

Deno.test("backup: every server class the engine names is decided, in or out", async () => {
  const names = new Set<string>();
  const walk = async (dir: URL): Promise<void> => {
    for await (const e of Deno.readDir(dir)) {
      const at = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) await walk(at);
      else if (e.name.endsWith(".ts")) {
        for (const m of (await Deno.readTextFile(at)).matchAll(/"(_[A-Z][A-Za-z]+)"/g)) {
          names.add(m[1]);
        }
      }
    }
  };
  await walk(new URL("../../src/", import.meta.url));
  assert(names.size > 50);
  // A new piece decides here: SERVER_CLASSES if it is data of the app, LEFT_OUT with its reason if not.
  assertEquals([...names].filter((n) => leftOut(n)?.includes("does not know")), []);
});

Deno.test("backup: classes and relations of the app go; sessions, keys and what is not a class do not", () => {
  for (
    const c of [
      "Post",
      "_User",
      "_Role",
      "_File",
      "_AgentDefinition",
      "_Join:users:_Role",
      "_Join:likes:Post",
    ]
  ) {
    assertEquals(leftOut(c), null, c);
  }
  for (
    const c of [
      ...["_Session", "_TenantKey", "_GlobalConfig", "ZenithWebhook", "EmailChannel", "api_keys"],
      ...["_Join:x:_Session", "_Join:Post", "fs.files", "", "../Post", "_Nobody"],
    ]
  ) assert(leftOut(c), c);
});

Deno.test("backup: a row comes back as it was stored", () => {
  const row = {
    objectId: "a",
    createdAt: "2026-01-01T00:00:00.000Z",
    at: new Date(5),
    list: [1, null, { deep: new Date(6) }],
    geo: { __type: "GeoPoint", latitude: 1, longitude: 2 },
    nan: NaN,
    dec: Decimal128.fromString("1.10"),
    id: new ObjectId("0123456789abcdef01234567"),
  };
  const wire = JSON.parse(JSON.stringify(encodeValue(row)));
  assertEquals(wire.at, { __type: "Date", iso: "1970-01-01T00:00:00.005Z" });
  const back = decodeValue(wire) as typeof row;
  assert(Number.isNaN(back.nan));
  assertEquals([back.dec.toString(), back.id.toString()], ["1.10", "0123456789abcdef01234567"]);
  assertEquals(encodeValue(back), wire);
  assertEquals(canonical({ b: 1, a: { d: 1, c: 2 } }), canonical({ a: { c: 2, d: 1 }, b: 1 }));
});

Deno.test("idPages: every object once, from any id on", async () => {
  const db = memDb();
  db.rows.T = Array.from(
    { length: 25 },
    (_, i) => ({ objectId: `x${String(i).padStart(2, "0")}` }),
  );
  const ids = async (after?: string) => {
    const out: string[] = [];
    for await (const page of idPages(db, "T", {}, 10, after)) {
      out.push(...page.map((r) => r.objectId));
    }
    return out;
  };
  const all = db.rows.T.map((r) => r.objectId);
  assertEquals(await ids(), all);
  assertEquals(await ids("x09"), all.slice(10));
  assertEquals(await ids("x24"), []);
});
