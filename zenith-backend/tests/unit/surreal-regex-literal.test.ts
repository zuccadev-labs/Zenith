/**
 * The SurrealDB adapter writes a client's `$regex` into a SurrealQL regex literal: the pattern must never close the
 * literal and append SurrealQL of its own (which would also skip the ACL clause the CRUD adds).
 */
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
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
