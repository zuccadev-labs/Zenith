/**
 * ScyllaAdapter with a fake cassandra client that records each statement and answers like the
 * database would (`[applied]` and, on a failed IF, the current values of its columns). There is no
 * ScyllaDB in CI: these tests check the CQL, not a real cluster.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { type CqlClient, createScyllaAdapter } from "../../src/adapters/database/scylla.adapter.ts";
import { EngineAuthFacade } from "../../src/traits/auth/engine-auth.ts";

type Stmt = { cql: string; params: unknown[] };

function fakeClient(answers: Array<Record<string, unknown>[]>) {
  const log: Stmt[] = [];
  const client = {
    execute: (cql: string, params: unknown[] = []) => {
      log.push({ cql, params });
      return Promise.resolve({ rows: answers.shift() ?? [] });
    },
  } as unknown as CqlClient;
  return { client, log };
}

Deno.test("scylla updateIf: an LWT with the conditions, applied → the updated object", async () => {
  const { client, log } = fakeClient([[{ "[applied]": true }]]);
  const db = createScyllaAdapter(client);
  const now = 1_800_000_000_000;
  const out = await db.updateIf!("_Session", "s1", {
    tokenHash: "h",
    leaseUntil: { $lt: now },
  }, { leaseUntil: now + 30_000 });
  assertEquals(out, { objectId: "s1", leaseUntil: now + 30_000 });
  assertEquals(log, [{
    cql: "UPDATE _Session SET leaseUntil = ? WHERE id = ? IF tokenHash = ? AND leaseUntil < ?",
    params: [now + 30_000, "s1", "h", now],
  }]);
});

Deno.test("scylla updateIf: not applied → null; null and $exists compare with null", async () => {
  const { client, log } = fakeClient([[{ "[applied]": false, status: "done" }]]);
  const db = createScyllaAdapter(client);
  const out = await db.updateIf!("Job", "j1", {
    status: "pending",
    leaseUntil: null,
    owner: { $exists: false },
  }, { leaseUntil: "2026-12-01T00:00:00.000Z", note: { __op: "Delete" } });
  assertEquals(out, null);
  assertEquals(
    log[0].cql,
    "UPDATE Job SET leaseUntil = ?, note = null WHERE id = ? IF status = ? AND leaseUntil = null AND owner = null",
  );
  assertEquals(log[0].params, ["2026-12-01T00:00:00.000Z", "j1", "pending"]);
});

Deno.test("scylla updateIf: without conditions it still needs the row (IF EXISTS)", async () => {
  const { client, log } = fakeClient([[{ "[applied]": false }]]);
  assertEquals(await createScyllaAdapter(client).updateIf!("Cart", "c1", {}, { a: 1 }), null);
  assertEquals(log[0].cql, "UPDATE Cart SET a = ? WHERE id = ? IF EXISTS");
});

Deno.test("scylla updateIf: Increment reads, guards the read value and retries a lost race", async () => {
  const { client, log } = fakeClient([
    [{ stockQty: 5 }], // read
    [{ "[applied]": false, stockQty: 4 }], // someone else took one; $gte 2 still holds
    [{ stockQty: 4 }], // read again
    [{ "[applied]": true }],
  ]);
  const db = createScyllaAdapter(client);
  const out = await db.updateIf!("Product", "p1", { stockQty: { $gte: 2 } }, {
    stockQty: { __op: "Increment", amount: -2 },
  });
  assertEquals(out, { objectId: "p1", stockQty: 2 });
  assertEquals(log.map((s) => s.cql), [
    "SELECT stockQty FROM Product WHERE id = ?",
    "UPDATE Product SET stockQty = ? WHERE id = ? IF stockQty >= ? AND stockQty = ?",
    "SELECT stockQty FROM Product WHERE id = ?",
    "UPDATE Product SET stockQty = ? WHERE id = ? IF stockQty >= ? AND stockQty = ?",
  ]);
  assertEquals(log[1].params, [3, "p1", 2, 5]);
  assertEquals(log[3].params, [2, "p1", 2, 4]);
});

Deno.test("scylla updateIf: Increment whose condition no longer holds → null, no retry", async () => {
  const { client, log } = fakeClient([
    [{ stockQty: 2 }],
    [{ "[applied]": false, stockQty: 1 }],
  ]);
  const out = await createScyllaAdapter(client).updateIf!("Product", "p1", {
    stockQty: { $gte: 2 },
  }, { stockQty: { __op: "Increment", amount: -2 } });
  assertEquals(out, null);
  assertEquals(log.length, 2);
});

Deno.test("scylla updateIf: refuses what CQL cannot express safely", async () => {
  const db = createScyllaAdapter(fakeClient([]).client);
  await assertRejects(
    () => db.updateIf!("Post", "p", {}, { tags: { __op: "AddUnique", objects: ["a"] } }),
    Error,
    "AddUnique",
  );
  await assertRejects(
    () => db.updateIf!("Post; DROP TABLE x", "p", {}, { a: 1 }),
    Error,
    "not a valid CQL identifier",
  );
  await assertRejects(
    () => db.updateIf!("Post", "p", { a: { $regex: "x" } }, { a: 1 }),
    Error,
    "$regex",
  );
});

Deno.test("scylla: objectId is the id column, in queries, inserts and results", async () => {
  const { client, log } = fakeClient([
    [{ id: { toString: () => "u-1" }, name: "Ada" }],
    [],
    [],
  ]);
  const db = createScyllaAdapter(client);
  assertEquals(await db.findOne("Person", { where: { objectId: "u-1" } }), {
    objectId: "u-1",
    name: "Ada",
  });
  assertEquals(log[0].cql, "SELECT * FROM Person WHERE id = ? LIMIT 1");
  await db.find("Person", { where: { name: "Ada", age: { $gte: 18 } }, limit: 10 });
  assertEquals(
    log[1].cql,
    "SELECT * FROM Person WHERE name = ? AND age >= ? LIMIT 10 ALLOW FILTERING",
  );
  const created = await db.insert("Person", { name: "Bob", skip: undefined } as never);
  assertEquals(typeof created.objectId, "string");
  assertEquals(log[2].cql, "INSERT INTO Person (id, name) VALUES (?, ?)");
  assertEquals(log[2].params, [created.objectId, "Bob"]);
});

Deno.test("scylla: the engine-auth facade boots on the Scylla adapter (it has updateIf)", () => {
  const db = createScyllaAdapter(fakeClient([]).client);
  // Before, a database adapter without updateIf made this constructor throw.
  new EngineAuthFacade(
    {
      issuer: "https://auth.example.test",
      clientId: "zenith",
      audience: "zenith",
      sessionKey: btoa(String.fromCharCode(...new Uint8Array(32))),
    },
    db as never,
    { feature: {} as never, log: () => {} },
  );
});
