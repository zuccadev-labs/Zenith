/**
 * Workflows and cron triggers of the cells (cells/workflow.ts, cells/cron-cell.ts) on the local provider: a process that
 * is killed, a run that lasts, what is deleted by its age and who fires a trigger. What a cell sees is in
 * tests/integration/cells-parity.test.ts.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { zenithContext } from "../../src/core/context.ts";
import { CRON_SOURCE, nextCron, parseCron } from "../../src/core/cron.ts";
import { createCellsApi } from "../../src/traits/cells/api.ts";
import { ZenithCronCell } from "../../src/traits/cells/cron-cell.ts";
import { CELL_DATA_CLASS, createDataOps } from "../../src/traits/cells/data-ops.ts";
import { LocalCellsProvider } from "../../src/traits/cells/local.ts";
import { CellError } from "../../src/traits/cells/types.ts";
import { workflowClass, workflowMs } from "../../src/traits/cells/workflow.ts";
import { Slow } from "../fixtures/cells/flow-process.ts";
import { fakeDb } from "./_fake_db.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

async function until<T>(what: () => Promise<T | undefined> | T | undefined, ms = 20_000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    const v = await what();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting");
}
async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "zenith-workflows-" });
  try {
    await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}
const options = { sanitizeOps: false, sanitizeResources: false };

Deno.test(
  "workflows: a killed process goes on from the last step that finished",
  options,
  () =>
    withDir(async (dir) => {
      const log = `${dir}/log`;
      const lines = async () => (await Deno.readTextFile(log).catch(() => "")).trim().split("\n");
      const script = new URL("../fixtures/cells/flow-process.ts", import.meta.url).pathname;
      const child = new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", "--no-check", "--frozen", script, dir, log],
        ...{ stdout: "null", stderr: "null" },
      }).spawn();
      await until(async () => (await lines()).includes("second 1") || undefined, 60_000);
      child.kill("SIGKILL");
      await child.status;
      Slow.log = log;
      const p = new LocalCellsProvider({ dir });
      const cell = p.define("Slow", workflowClass(Slow, "SLOW"), { binding: "SLOW" })
        .getByName("wf:x") as Any;
      const { output } = await until(async () => {
        const s = await cell.act(null, "status");
        return s.status === "complete" ? s : undefined;
      });
      assertEquals(output, "done");
      assertEquals(await lines(), ["first", "second 1", "second 2", "third"]);
      await p.close();
    }),
);

Deno.test(
  "workflows: a run of more than four minutes goes on in another alarm",
  options,
  () =>
    withDir(async (dir) => {
      const now = Date.now;
      let ahead = 0;
      let runs = 0;
      const ran: string[] = [];
      class Long {
        async run(_event: unknown, step: Any) {
          runs++;
          for (const name of ["a", "b", "c"]) {
            await step.do(name, () => {
              ran.push(name);
              ahead += 250_000;
            });
          }
        }
      }
      const p = new LocalCellsProvider({ dir });
      try {
        Date.now = () => now() + ahead;
        const cell = p.define("Long", workflowClass(Long, "LONG")).getByName("wf:x") as Any;
        const o = { id: "x" };
        assertEquals([
          await cell.create("r1", o),
          await cell.create("r1", o),
          await cell.create("r2", o),
        ], [
          ...[true, true, false],
        ]);
        const status = () => cell.act(null, "status").then((s: Any) => s.status);
        await until(async () => await status() === "complete" || undefined);
        assertEquals(ran, ["a", "b", "c"]);
        assert(runs >= 3, `each step in its own run, not ${runs}`);
        // Asked twice with one id, an event arrives once; and an instance that ended takes none.
        await assertRejects(
          () => cell.act("r3", "sendEvent", { type: "x" }),
          Error,
          "complete",
        );
        await cell.alarm?.();
      } finally {
        Date.now = now;
        await p.close();
      }
    }),
);

Deno.test(
  "workflows: a server that closes while one waits stops well, and the next one goes on",
  options,
  () =>
    withDir(async (dir) => {
      const ran: string[] = [];
      class Waits {
        async run(_event: unknown, step: Any) {
          // A sleep that waits in the process, next to a step that is running.
          await Promise.all([
            step.do("long", { retries: { limit: 1, delay: 0 } }, async ({ attempt }: Any) => {
              ran.push(`long ${attempt}`);
              if (attempt === 1) await new Promise((r) => setTimeout(r, 400));
            }),
            step.sleep("short", 200),
          ]);
        }
      }
      const open = () => {
        const p = new LocalCellsProvider({ dir });
        const cell = p.define("Waits", workflowClass(Waits, "WAITS")).getByName("wf:x") as Any;
        return { p, cell };
      };
      const one = open();
      await one.cell.create(null, { id: "x" });
      await until(() => ran.length || undefined);
      await one.p.close();
      await new Promise((r) => setTimeout(r, 600)); // nothing it had pending throws
      const two = open();
      await until(async () =>
        (await two.cell.act(null, "status")).status === "complete" || undefined
      );
      assertEquals(ran, ["long 1", "long 2"]);
      await two.p.close();
    }),
);

Deno.test(
  "workflows: retention deletes the instance, and later what says whose it was",
  options,
  () =>
    withDir(async (dir) => {
      const db = fakeDb() as Any;
      const p = new LocalCellsProvider({ dir });
      class Quick {
        run() {}
      }
      p.define("Quick", workflowClass(Quick, "QUICK"), { binding: "__ZenithWF_QUICK" });
      const ops = createDataOps({
        ...{ db: () => db, appId: () => "app", contents: () => undefined, maxBytes: () => 1 },
        cells: (binding) => p.namespace(binding),
        ...{
          className: () => "Quick",
          erase: () => Promise.resolve(),
          eraseKv: () => Promise.resolve(),
        },
      });
      const run = (op: string, ...args: unknown[]) =>
        zenithContext.run(
          { appId: "app", tenantId: "acme" },
          async () =>
            (await ops.run({
              ...{ cls: "X", grants: ["workflow:QUICK"], op: `workflow.${op}` },
              args: ["QUICK", ...args],
            })).value as Any,
        );
      // Sorted: two created in one call are stored at once, in either order.
      const cells = () => db.rows[CELL_DATA_CLASS].map((r: Any) => r.cell).sort();
      await run("create", [{ id: "x", retention: { successRetention: 0 } }, { id: "y" }]);
      assertEquals(cells(), ["wf@acme:x", "wf@acme:y"]);
      await until(() =>
        run("act", "x", "status").then(() => undefined, (e) => e.code === "not_found")
      );
      for (const r of db.rows[CELL_DATA_CLASS]) r.checkAt = 1;
      await run("create", [{ id: "z" }]);
      assertEquals(cells(), ["wf@acme:y", "wf@acme:z"]);
      await run("act", "z", "delete");
      assertEquals(cells(), ["wf@acme:y"]);
      // The grant names the workflow.
      await assertRejects(
        () =>
          ops.run({
            cls: "X",
            grants: ["workflow:OTHER"],
            op: "workflow.act",
            args: ["QUICK", "y", "status"],
          }),
        Error,
        "workflow:QUICK",
      );
      await p.close();
    }),
);

Deno.test(
  "workflows: a short cells.identityMs is for callers, not for what the server runs",
  options,
  () =>
    withDir(async (dir) => {
      class Slow {
        #env: Any;
        constructor(_ctx: unknown, env: Any) {
          this.#env = env;
        }
        async run(_event: unknown, step: Any) {
          await step.do("long", () => new Promise((r) => setTimeout(r, 400)));
          await step.do("after", { retries: { limit: 0, delay: 0 } }, async () => {
            await this.#env.SQL.exec("CREATE TABLE t (v)");
          });
        }
      }
      const db = fakeDb() as Any;
      const api = createCellsApi({}, { db: () => db });
      api.configure({
        ...{ dir, appId: "identity-test", identityMs: 200 },
        grants: { SLOW: ["d1:SQL"], X: ["workflow:SLOW"] },
      });
      api.define("Slow", workflowClass(Slow, "SLOW"), { binding: "__ZenithWF_SLOW" });
      const own = await api.workflow("SLOW").create({ id: "x" });
      const last = await until(async () => {
        const s = await own.status();
        return ["complete", "errored"].includes(s.status) ? s : undefined;
      });
      assertEquals([last.status, last.error], ["complete", undefined]);
      await api.close();
    }),
);

Deno.test("workflows: durations", () => {
  assertEquals(["5 seconds", "1 minute", "1.5 hours", 7].map((v) => workflowMs(v, "x")), [
    ...[5000, 60_000, 5400_000, 7],
  ]);
  for (const bad of ["5", "", "-1 second", -1, NaN, null, "6 years", {}]) {
    assertThrows(() => workflowMs(bad, "x"), Error, "5 years at most");
  }
});

Deno.test("cells cron: who fires each time, and the parser that runs outside Zenith", async () => {
  const db = fakeDb() as Any;
  const ops = createDataOps({
    ...{ db: () => db, appId: () => "app", contents: () => undefined, maxBytes: () => 1 },
    cells: () => ({}) as Any,
    ...{ className: () => "", erase: () => Promise.resolve(), eraseKv: () => Promise.resolve() },
  });
  const claim = (owner: string, at: number) => ops.claimCron(owner, "B", "* * * * *", at);
  const first = await Promise.all(["a", "b", "c"].map((o) => claim(o, 60)));
  assertEquals(first.filter(Boolean).length, 1);
  const winner = ["a", "b", "c"][first.indexOf(true)];
  // It stopped before finishing and asks again.
  assertEquals([await claim(winner, 60), await claim("z", 60), await claim(winner, 0)], [
    true,
    false,
    false,
  ]);
  const next = await Promise.all(["a", "b", "c"].map((o) => claim(o, 120)));
  assertEquals(next.filter(Boolean).length, 1);

  const own = new Function(`${CRON_SOURCE}\nreturn { parseCron, nextCron };`)();
  for (const cron of ["* * * * *", "0 6 * * MON", "*/7 1-5 1,15 FEB *", "0 0 29 2 *"]) {
    assertEquals(own.nextCron(own.parseCron(cron), 1e12), nextCron(parseCron(cron), 1e12), cron);
  }
});

Deno.test("cells cron: the triggers of the configuration, no more; a wrong one stops the boot", async () => {
  const kept = new Map<string, unknown>();
  let alarm: number | null = null;
  const fired: unknown[] = [];
  const storage = {
    kv: {
      get: (k: string) => structuredClone(kept.get(k)),
      put: (k: string, v: unknown) => kept.set(k, v),
    },
    setAlarm: (at: number) => Promise.resolve(void (alarm = at)),
    deleteAlarm: () => Promise.resolve(void (alarm = null)),
  };
  const target = {
    getByName: (name: string) => ({
      scheduled: (e: Any) => {
        fired.push([name, e.cron]);
        return e.cron === "0 0 1 1 *" ? Promise.reject(new Error("its own")) : Promise.resolve();
      },
    }),
  };
  const cell = new ZenithCronCell({ storage } as Any, { A: target } as Any);
  await cell.arm([{ binding: "A", cron: "0 0 1 1 *" }, { binding: "A", cron: "* * * * *" }]);
  const list = kept.get("crons") as Any[];
  assertEquals(alarm, list[1].next);
  // Late by days: once.
  for (const c of list) c.next = Date.now() - 3 * 86400_000;
  const late = list[0].next;
  await cell.arm(list.map(({ binding, cron }) => ({ binding, cron })));
  assertEquals(alarm, late, "arming again does not lose a time that has not fired");
  await cell.alarm();
  assertEquals(fired, [["cron", "0 0 1 1 *"], ["cron", "* * * * *"]]);
  assert(alarm! > Date.now());
  await cell.alarm();
  assertEquals(fired.length, 2);
  await cell.arm([]);
  assertEquals([alarm, kept.get("crons")], [null, []]);
  await assertRejects(
    () => cell.arm([{ binding: "B", cron: "* * * * *" }]),
    Error,
    "cells.crons.B",
  );

  const api = createCellsApi({});
  assertThrows(() => api.configure({ crons: { A: ["61 * * * *"] } }), CellError, "cells.crons.A");
  await api.close();
});
