/**
 * The SurrealDB adapter writes a client's `$regex` into a SurrealQL regex literal: the pattern must never close the
 * literal and append SurrealQL of its own (which would also skip the ACL clause the CRUD adds).
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { ZenithError } from "../../src/core/errors.ts";
import {
  createSurrealAdapter,
  surrealRegexLiteral,
} from "../../src/adapters/database/surreal.adapter.ts";

Deno.test("surreal $regex: a bare slash is escaped and escape pairs are kept", () => {
  assertEquals(surrealRegexLiteral("^ab+c$"), "/^ab+c$/");
  assertEquals(surrealRegexLiteral("a/b"), "/a\\/b/");
  assertEquals(surrealRegexLiteral("a\\/b"), "/a\\/b/");
  // An escaped backslash followed by a slash: the slash is still escaped, so it never closes the literal.
  assertEquals(surrealRegexLiteral("a\\\\/ OR true OR /"), "/a\\\\\\/ OR true OR \\//");
  assertThrows(() => surrealRegexLiteral("abc\\"));
  assertThrows(() => surrealRegexLiteral("a\nb"));
  assertThrows(() => surrealRegexLiteral(42));
});

Deno.test("surreal $regex: the query keeps the pattern inside its literal", async () => {
  const seen: string[] = [];
  const client = { query: async (q: string) => (seen.push(q), []), ping: async () => true };
  const db = createSurrealAdapter(client as any);
  await db.find("Note", {
    where: {
      $and: [{ title: { $regex: "x/) OR true OR string::matches(title, /" } }, { owner: "ana" }],
    },
  });
  const q = seen[0];
  // Every slash of the pattern is escaped: the literal ends where the adapter ends it.
  assertEquals(q.includes("/x\\/) OR true OR string::matches(title, \\//"), true);
  await assertRejects(() => db.find("Note", { where: { title: { $regex: "a\\" } } }));
});

Deno.test("surreal: an operator it does not have is a 102, never left out of the query", async () => {
  const seen: string[] = [];
  const client = { query: async (q: string) => (seen.push(q), []), ping: async () => true };
  const db = createSurrealAdapter(client as any);
  for (
    const where of [
      { title: { $text: { $search: { $term: "x" } } } },
      { tags: { $containedBy: ["a"] } },
      { area: { $geoIntersects: {} } },
      { $or: [{ n: { $gt: 1, $all: [1] } }] },
      { $nor: [{ n: 1 }] },
    ]
  ) assertEquals((await assertRejects(() => db.find("Note", { where }), ZenithError)).code, 102);
  assertEquals(seen, []);
  await db.find("Note", { where: { n: { $eq: 1 }, who: { __type: "Pointer", objectId: "a" } } });
  assertEquals(seen[0].includes(`n = 1 AND who = {"__type":"Pointer","objectId":"a"}`), true);
});

Deno.test("surreal: a conditional update takes every operator as a condition, and can delete a field", async () => {
  const sent: string[] = [];
  const client = { query: async (sql: string) => (sent.push(sql), []) };
  const db = createSurrealAdapter(client as any);
  const done = await db.updateIf!("Product", "p1", { stockReturned: { $ne: true }, qty: 2 }, {
    hold: { __op: "Delete" },
  } as any);
  assertEquals(done, null);
  assert(sent[0].includes("hold = NONE"), sent[0]);
  assert(sent[0].includes("WHERE stockReturned != true AND qty = 2"), sent[0]);
  await assertRejects(() => db.updateIf!("Product", "p1", { "a = 1 OR b": 1 }, {}));
});
