/** Request ids: whose they are, a repeat while the first runs, a lease taken over by one, and a failed write. */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  IDEMPOTENCY_LEASE_MS,
  idempotencyCaller,
  onceRequest,
  requestIdOf,
} from "../../src/traits/rest/idempotency.ts";
import { ZenithError } from "../../src/core/errors.ts";

type Row = Record<string, unknown>;

function rowsDb() {
  const rows = new Map<string, Row>();
  const holds = (r: Row | undefined, c: Row) =>
    !!r && Object.entries(c).every(([k, v]) => r[k] === v);
  return {
    rows,
    read: (_c: string, id: string) => Promise.resolve(structuredClone(rows.get(id) ?? null)),
    create: (_c: string, d: Row) => {
      if (rows.has(String(d.objectId))) return Promise.reject(new Error("E11000"));
      rows.set(String(d.objectId), { ...d });
      return Promise.resolve(d);
    },
    updateIf: (_c: string, id: string, cond: Row, d: Row) => {
      const r = rows.get(id);
      if (!holds(r, cond)) return Promise.resolve(null);
      return Promise.resolve(Object.assign(r!, d));
    },
    deleteIf: (_c: string, id: string, cond: Row) =>
      Promise.resolve(holds(rows.get(id), cond) && rows.delete(id)),
    delete: () => Promise.reject(new Error("not used")),
  };
}
const req = (id?: string) =>
  new Request("http://x/", id === undefined ? {} : { headers: { "Zen-Request-Id": id } });
const refusal = async (p: Promise<unknown>) => await assertRejects(() => p, ZenithError);

Deno.test("requestIdOf: absent is undefined, malformed is refused", () => {
  assertEquals(requestIdOf(req()), undefined);
  assertEquals(requestIdOf(req("abcdefgh-1")), "abcdefgh-1");
  for (const bad of ["short", "with space 1", "x".repeat(129)]) {
    assertEquals(assertThrows(() => requestIdOf(req(bad)), ZenithError).code, 102);
  }
});

Deno.test("idempotencyCaller tells users, keys, customers and nobody apart", () => {
  const who = [
    undefined,
    { principal: { kind: "user", userId: "u1", roles: [] } },
    { principal: { kind: "user", userId: "u2", roles: [] } },
    { principal: { kind: "user", userId: "u1", roles: [] }, tenantId: "t1" },
    { principal: { kind: "apiKey", keyId: "u1", scopes: [], metadata: {} } },
    { principal: { kind: "master" } },
  ].map((c) => idempotencyCaller(c as never));
  assertEquals(new Set(who).size, who.length);
});

Deno.test("a repeat while the first runs is pending; done, it says what the first one wrote", async () => {
  const db = rowsDb();
  const opts = { scope: "s", requestId: "request-1" };
  let finish!: (v: Row) => void;
  const first = onceRequest(db, opts, () => new Promise<Row>((r) => (finish = r)));
  while (!finish) await new Promise((r) => setTimeout(r, 1));
  const pending = await refusal(onceRequest(db, opts, () => Promise.reject("ran twice")));
  assertEquals([pending.code, pending.httpStatus, pending.extra], [159, 409, { pending: true }]);
  finish({ objectId: "o1", updatedAt: "2026-01-01T00:00:00.000Z", secret: "x" });
  assertEquals((await first).objectId, "o1");
  const done = await refusal(onceRequest(db, opts, () => Promise.reject("ran twice")));
  assertEquals(done.extra, { result: { objectId: "o1", updatedAt: "2026-01-01T00:00:00.000Z" } });
  assert(!JSON.stringify([...db.rows.values()]).includes("secret"));
});

Deno.test("a lapsed lease is taken over by one repeat; a failed write is forgotten", async () => {
  const db = rowsDb();
  let clock = 1000;
  const opts = { scope: "s", requestId: "request-2", now: () => clock };
  // The first server never comes back.
  void onceRequest(db, opts, () => new Promise(() => {}));
  while (!db.rows.size) await new Promise((r) => setTimeout(r, 1));
  clock += IDEMPOTENCY_LEASE_MS + 1;
  let runs = 0;
  const write = async () => {
    runs++;
    await new Promise((r) => setTimeout(r, 5));
    return { objectId: "o2" };
  };
  const answers = await Promise.allSettled([1, 2, 3].map(() => onceRequest(db, opts, write)));
  assertEquals([runs, answers.filter((a) => a.status === "fulfilled").length], [1, 1]);

  const again = { ...opts, requestId: "request-3" };
  await assertRejects(
    () => onceRequest(db, again, () => Promise.reject(new Error("no"))),
    Error,
    "no",
  );
  assertEquals(await onceRequest(db, again, () => Promise.resolve({ objectId: "o3" })), {
    objectId: "o3",
  });
});
