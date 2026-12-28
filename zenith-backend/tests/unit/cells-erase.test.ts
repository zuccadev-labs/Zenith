/**
 * Deleting what a customer keeps in the cells (cells/data-ops.ts) after the configuration changed, on the local
 * provider. On workerd it is in tests/integration/cells-parity.test.ts.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { zenithContext } from "../../src/core/context.ts";
import { createCellsApi } from "../../src/traits/cells/api.ts";
import { CELL_DATA_CLASS, createDataOps } from "../../src/traits/cells/data-ops.ts";
import { WORKFLOW_BINDING, workflowClass } from "../../src/traits/cells/workflow.ts";
import { isReservedClass } from "../../src/traits/rest/crud.guard.ts";
import { fakeDb } from "./_fake_db.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const SECRET = "what-the-customer-kept";

/** Whether some file under `dir` has `text`. */
async function onDisk(dir: string, text: string): Promise<boolean> {
  for await (const e of Deno.readDir(dir)) {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory) {
      if (await onDisk(path, text)) return true;
    } else if (new TextDecoder("latin1").decode(await Deno.readFile(path)).includes(text)) {
      return true;
    }
  }
  return false;
}

Deno.test("cells: a customer is deleted after its grants and workflows left the configuration", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-cells-erase-" });
  const db = fakeDb() as Any;
  const open = (grants: Record<string, string[]>) => {
    const api = createCellsApi({}, { db: () => db });
    api.configure({ dir, appId: "erase-test", grants });
    return api;
  };
  const as = (tenantId: string, fn: () => Promise<unknown>) =>
    zenithContext.run({ appId: "erase-test", tenantId }, fn) as Promise<Any>;
  try {
    const one = open({ X: ["d1:SQL", "kv:CACHE", "workflow:QUICK"] });
    class Waits {
      async run(_event: unknown, step: Any) {
        await step.sleep("long", "1 day");
      }
    }
    one.define("QuickClass", workflowClass(Waits, "QUICK"), {
      binding: `${WORKFLOW_BINDING}QUICK`,
    });
    const env = one.env() as Any;
    for (const tenant of ["acme", "other"]) {
      await as(tenant, async () => {
        await env.SQL.exec("CREATE TABLE t (v)");
        await env.SQL.prepare("INSERT INTO t VALUES (?)").bind(`${SECRET} ${tenant}`).run();
        await one.kv("CACHE").put("k", `${SECRET} ${tenant}`);
        await env.QUICK.create({ id: "w", params: { v: `${SECRET} ${tenant}` } });
      });
    }
    await one.close();
    assert(await onDisk(dir, `${SECRET} acme`));

    const two = open({});
    assertEquals(await two.eraseTenant("acme"), { [CELL_DATA_CLASS]: 2 });
    await two.close();
    assert(!await onDisk(dir, `${SECRET} acme`), "nothing of the customer stays on disk");
    assertEquals(db.rows[CELL_DATA_CLASS].map((r: Any) => r.tenantId), ["other", "other"]);

    const three = open({ X: ["d1:SQL", "kv:CACHE", "workflow:QUICK"] });
    three.define("QuickClass", workflowClass(Waits, "QUICK"), {
      binding: `${WORKFLOW_BINDING}QUICK`,
    });
    const now = three.env() as Any;
    await as("acme", async () => {
      await assertRejects(() => now.SQL.prepare("SELECT v FROM t").all(), Error, "no such table");
      assertEquals(await three.kv("CACHE").get("k"), null);
      await assertRejects(() => now.QUICK.get("w"), Error, "instance.not_found");
    });
    await as("other", async () => {
      assertEquals(await now.SQL.prepare("SELECT v FROM t").first("v"), `${SECRET} other`);
      assertEquals(await three.kv("CACHE").get("k"), `${SECRET} other`);
      assertEquals((await now.QUICK.get("w")).id, "w");
    });
    await three.close();
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("cells D1: the record of a database is read once, and the second deletion finds late writes", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-cells-erase-" });
  const db = fakeDb() as Any;
  let reads = 0;
  const read = db.read;
  db.read = (...args: unknown[]) => (reads++, read(...args));
  const api = createCellsApi({}, { db: () => db });
  try {
    api.configure({ dir, appId: "erase-late", grants: { X: ["d1:SQL"] } });
    const sql = (api.env() as Any).SQL;
    const as = (fn: () => Promise<unknown>) =>
      zenithContext.run({ appId: "erase-late", tenantId: "acme" }, fn) as Promise<Any>;
    await as(() => sql.exec("CREATE TABLE t (v)"));
    const first = reads;
    await as(() => sql.exec("INSERT INTO t VALUES (1)"));
    assertEquals([first > 0, reads], [true, first]);
    assertEquals(await api.eraseTenant("acme"), { [CELL_DATA_CLASS]: 1 });
    // As a replica that had already seen the record writes, before it knows that the customer is gone.
    await as(() => sql.exec("CREATE TABLE late (v)"));
    db.rows[CELL_DATA_CLASS] = [];
    await api.eraseTenant("acme");
    await assertRejects(() => as(() => sql.exec("SELECT * FROM late")), Error, "no such table");
  } finally {
    await api.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("cells D1: a customer made again is recorded again by a replica that knew the one before", async () => {
  const db = fakeDb() as Any;
  const erased: string[] = [];
  const cell = { batch: () => Promise.resolve([]), exec: () => Promise.resolve({}) };
  // Two replicas on workerd: one database, the same cells, and what each process remembers.
  const replica = () =>
    createDataOps({
      ...{ db: () => db, appId: () => "app", contents: () => undefined, maxBytes: () => 1 },
      cells: () => ({ getByName: () => cell }) as Any,
      className: () => "ZenithD1",
      erase: (row) => Promise.resolve(void erased.push(row.cell)),
      eraseKv: () => Promise.resolve(),
    });
  const [a, b] = [replica(), replica()];
  const write = () =>
    zenithContext.run(
      { appId: "app", tenantId: "acme" },
      () => b.run({ cls: "X", grants: ["d1:SQL"], op: "d1.exec", args: ["SQL", "SELECT 1"] }),
    );
  const now = Date.now;
  try {
    await write();
    assertEquals(await a.eraseTenant("acme"), { [CELL_DATA_CLASS]: 1 });
    // Used all the time: each call must not put the reading off.
    for (const later of [40_000, 80_000]) {
      Date.now = () => now() + later;
      await write();
    }
  } finally {
    Date.now = now;
  }
  assertEquals(db.rows[CELL_DATA_CLASS].map((r: Any) => r.cell), ["d1@acme:SQL"]);
  assertEquals(await a.eraseTenant("acme"), { [CELL_DATA_CLASS]: 1 });
  assertEquals(erased.at(-1), "d1@acme:SQL");
});

Deno.test("cells: nobody but the engine touches the classes of the bindings of data", () => {
  for (const name of ["_CellObject", "_CellObjectUpload", "_CellData", "_CellCron"]) {
    assert(isReservedClass(name), name);
  }
});
