/**
 * Who a cell works for (cells/grant.ts) and what crosses between the runtimes (cells/portable.ts), without a server:
 * `tests/integration/cells-parity.test.ts` runs the same on a real workerd with MongoDB.
 */
import { DatabaseSync } from "node:sqlite";
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { type ZenithContext, zenithContext } from "../../src/core/context.ts";
import { createCellsApi } from "../../src/traits/cells/api.ts";
import {
  alarmCredential,
  cellDeadline,
  checkGrants,
  GRANT_TTL_MS,
  grantKey,
  mintContext,
  verifyGrant,
} from "../../src/traits/cells/grant.ts";
import { LocalCellsProvider } from "../../src/traits/cells/local.ts";
import { cellDecode, cellEncode } from "../../src/traits/cells/portable.ts";
import { CellError, type DurableObjectState } from "../../src/traits/cells/types.ts";
import { generateWorkerdProject } from "../../src/traits/cells/workerd.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ANA = {
  appId: "app1",
  tenantId: "acme",
  auth: { userId: "ana", roles: ["Editor"], sessionId: "sid-secret" },
  agentRun: { master: false, user: { objectId: "ana" }, sessionToken: "r:secret", params: {} },
} as unknown as ZenithContext;

Deno.test("cells grant: a call back runs as its caller, for its class, app and five minutes", async () => {
  const key = await grantKey("master", "app1");
  const o = { key, appId: "app1", token: "deploy" };
  const { p, m } = await zenithContext.run(ANA, () => mintContext(key, "app1", ["ROOM", "OTHER"]));
  const grant = `zc1.${p}.ROOM.${m!.ROOM}`;
  const { cls, context } = await verifyGrant(grant, o);
  assertEquals(cls, "ROOM");
  assertEquals([context.appId, context.tenantId, context.auth?.userId], ["app1", "acme", "ana"]);
  assertEquals([context.masterKey, context.job], [undefined, undefined]);
  // Nothing that opens a session leaves with it.
  assert(!atob(p!.replaceAll("-", "+").replaceAll("_", "/")).includes("secret"));
  const refused = async (g: string | null, over: Partial<typeof o> & { now?: number } = {}) =>
    assertEquals(
      (await assertRejects(() => verifyGrant(g, { ...o, ...over })) as Any).httpStatus,
      401,
    );
  await refused(null);
  await refused(`zc1.${p}.OTHER.${m!.ROOM}`);
  await refused(grant, { appId: "app2" });
  await refused(grant, { key: await grantKey("rotated", "app1") });
  await refused(grant, { now: Date.now() + GRANT_TTL_MS + 1 });
  // Without a request it is the server's, as in Zen.DB.
  const boot = await mintContext(key, "app1", ["ROOM"]);
  const server = await verifyGrant(`zc1.${boot.p}.ROOM.${boot.m!.ROOM}`, o);
  assertEquals(server.context, { appId: "app1", job: "cells" });
});

Deno.test("cells grant: an alarm is the server in the customer that armed it, and needs the deployment", async () => {
  const key = await grantKey("master", "app1");
  const o = { key, appId: "app1", token: "deploy" };
  const { t } = await zenithContext.run(ANA, () => mintContext(key, "app1", ["ROOM"]));
  const { context } = await verifyGrant(await alarmCredential("deploy", t, "ROOM"), o);
  assertEquals(context, { appId: "app1", job: "cells.alarm:ROOM", tenantId: "acme" });
  const refused = async (g: string, over: Partial<typeof o> & { now?: number } = {}) =>
    assertEquals(
      (await assertRejects(() => verifyGrant(g, { ...o, ...over })) as Any).httpStatus,
      401,
    );
  await refused(await alarmCredential("not the deployment", t, "ROOM"));
  const forged = `${btoa(JSON.stringify({ app: "app1", tenant: "other" })).replace(/=+$/, "")}.${
    t.split(".")[1]
  }`;
  await refused(await alarmCredential("deploy", forged, "ROOM"));
  await refused(await alarmCredential("deploy", t, "ROOM"), { now: Date.now() + 61_000 });
  await refused(await alarmCredential("deploy", t, "ROOM"), { appId: "app2" });
});

Deno.test("cells.grants: a typo or a name that is taken stops the boot", () => {
  checkGrants({
    ROOM: [
      "db",
      "db:server",
      "ai",
      "agents",
      "function:a b",
      "kv:CACHE",
      "queue:MAIL",
      "r2:FILES",
      "r2:PUB/a/b",
      "d1:SQL",
      "workflow:FLOW",
    ],
  });
  for (
    const bad of [
      ["dbx"],
      ["kv:"],
      ["kv:a-b"],
      ["kv:DB"],
      ["kv:A", "queue:A"],
      ["r2:"],
      ["r2:A/"],
      ["r2:a-b/x"],
      ["r2:A", "r2:A/x"],
      ["d1:"],
      ["d1:A/x"],
      ["function:"],
      [
        "kv:TAKEN",
      ],
    ]
  ) {
    assertThrows(() => checkGrants({ ROOM: bad }, ["TAKEN"]), CellError, "cells.grants.ROOM");
  }
});

Deno.test("local cells: each event runs as its caller, an alarm as nobody's user", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-cells-" });
  const alarms: unknown[] = [];
  const who = () => {
    const s = zenithContext.getStore();
    return [s?.auth?.userId, s?.tenantId, s?.job];
  };
  class Who {
    constructor(private ctx: DurableObjectState) {}
    async who(ms: number) {
      await sleep(ms);
      return who();
    }
    async arm() {
      await this.ctx.storage.setAlarm(Date.now() + 20);
    }
    alarm() {
      alarms.push(who());
    }
  }
  // An index of an earlier version, without the customer.
  const old = new DatabaseSync(`${dir}/_index.sqlite`);
  old.exec(
    "CREATE TABLE alarms (cls TEXT, id TEXT, at INTEGER, retry INTEGER DEFAULT 0, PRIMARY KEY (cls, id))",
  );
  old.close();
  const cells = new LocalCellsProvider({ dir, appId: "app1" });
  try {
    const c = cells.define("Who", Who, { binding: "WHO" }).getByName("a") as Any;
    const as = (userId: string, tenantId: string, fn: () => Promise<unknown>) =>
      zenithContext.run({ appId: "app1", tenantId, auth: { userId, roles: [] } }, fn);
    assertEquals(
      await Promise.all([
        as("ana", "acme", () => c.who(20)),
        as("bob", "other", () => c.who(10)),
        c.who(0),
      ]),
      [["ana", "acme", undefined], ["bob", "other", undefined], [undefined, undefined, undefined]],
    );
    await as("ana", "acme", () => c.arm());
    while (!alarms.length) await sleep(10);
    assertEquals(alarms, [[undefined, "acme", "cells.alarm:WHO"]]);
  } finally {
    await cells.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("cells.identityMs: shorter than five minutes, never longer", () => {
  const api = createCellsApi();
  for (const identityMs of [0, -1, NaN, 300_001]) {
    assertThrows(() => api.configure({ identityMs }), Error, "cells.identityMs");
  }
  api.configure({ identityMs: 60_000 });
});

Deno.test("cells.grants on local: only what is declared, and not after its five minutes", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-cells-" });
  const api = createCellsApi();
  class Env {
    constructor(_ctx: unknown, private env: Any) {}
    keys() {
      return Object.keys(this.env).sort();
    }
    count() {
      return this.env.DB.count("Note", {});
    }
  }
  try {
    api.configure({
      ...{ appId: "grants-local", dir, kv: ["CACHE"], vars: { V: 1 } },
      grants: { SOME: ["db"], NONE: [] },
    });
    for (const n of ["Some", "None", "Old"]) {
      api.define(n, class extends Env {}, { binding: n.toUpperCase() });
    }
    const keys = async (b: string) =>
      (await (api.namespace(b).getByName("a") as Any).keys()).filter((k: string) =>
        !k.startsWith("_")
      );
    assertEquals(await keys("SOME"), ["DB", "NONE", "OLD", "SOME", "V"]);
    assertEquals(await keys("NONE"), ["NONE", "OLD", "SOME", "V"]);
    assertEquals(await keys("OLD"), ["CACHE", "NONE", "OLD", "SOME", "V"]);
    const late = await assertRejects(() =>
      cellDeadline.run(
        { until: Date.now() - 1 },
        () => (api.namespace("SOME").getByName("a") as Any).count(),
      )
    ) as Any;
    assertEquals([late.code, late.httpStatus], [212, 401]);
  } finally {
    await api.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("cells codec: what it cannot carry is refused, and plain JSON does not change", () => {
  const plain = { a: [1, "x", null, true], __type: "Date", iso: "2026-01-01T00:00:00.000Z" };
  assertEquals(cellEncode(plain), plain);
  const loop: Any = {};
  loop.self = loop;
  for (const bad of [() => 1, Symbol("s"), loop, Promise.resolve(1), new Response("x"), /x/]) {
    assertThrows(() => cellEncode({ bad }), TypeError);
  }
  assertThrows(() => cellDecode({ __z: "function", v: "x" }), TypeError);
  const odd = JSON.parse('{"__proto__":{"x":1},"__z":"date"}');
  assertEquals(cellDecode(JSON.parse(JSON.stringify(cellEncode(odd)))), odd);
  assertEquals(({} as Any).x, undefined);
});

Deno.test("workerd project: grants need Zenith's URL, https or loopback, and modules without imports", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-workerd-" });
  const module = new URL("../fixtures/cells/counter-cell.js", import.meta.url).pathname;
  const make = (more: Any, file = module) =>
    generateWorkerdProject({
      ...{
        name: "grants",
        outDir: dir,
        classes: [{ className: "Counter", binding: "C", module: file }],
      },
      ...more,
    });
  const has = (name: string) => Deno.stat(`${dir}/${name}`).then(() => true, () => false);
  try {
    const db = { grants: { C: ["db"] } };
    await assertRejects(() => make(db), CellError, "zenithURL");
    await assertRejects(
      () => make({ ...db, zenithURL: "http://10.0.0.1:1409" }),
      CellError,
      "https",
    );
    await assertRejects(() => make({ grants: { D: ["db"] } }), CellError, "no class");
    const ts = `${dir}/cell.ts`;
    await Deno.writeTextFile(ts, "export class Counter {}");
    const url = { zenithURL: "http://127.0.0.1:1409" };
    await assertRejects(() => make({ ...db, ...url }, ts), CellError, "self-contained");
    assert((await make({ ...db, ...url })).capnpPath);
    const capnp = await Deno.readTextFile(`${dir}/workerd.capnp`);
    // The one address it opens, and the token only by its name.
    assertEquals(capnp.match(/external/g)?.length, 1);
    assert(capnp.includes('address = "127.0.0.1:1409"') && !capnp.includes("network"));
    assert(capnp.includes('fromEnvironment = "ZENITH_CELLS_TOKEN"'));
    // KV stays inside workerd, so it needs none of it; and the file of the earlier project goes.
    assertEquals((await make({ grants: { C: ["kv:CACHE"] } })).capnpPath, undefined);
    assertEquals([await has("workerd.capnp"), await has("wrangler.json")], [false, true]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("cells.limits: checked at boot, and a class nobody declared is not a new series", async () => {
  const seen: Record<string, string>[] = [];
  const ratelimit = () => ({ limit: () => Promise.resolve({ allowed: false, resetMs: 1500 }) });
  const metrics = () => ({ increment: (_: string, l: Any) => seen.push(l), histogram() {} });
  const api = createCellsApi({}, { ratelimit, metrics });
  for (
    const bad of [
      ...[{ requestsPerMinute: 0 }, { requestsPerMinute: 1.5 }],
      { requestsPerMinutePerCell: "9" },
      { perMinute: 9 },
    ]
  ) {
    assertThrows(() => api.configure({ limits: { ROOM: bad as Any } }), CellError, "limits.ROOM");
  }
  const limits = { ROOM: { requestsPerMinute: 1 } };
  assertThrows(() => createCellsApi().configure({ limits }), CellError, "rate limit piece");
  api.configure({
    limits,
    provider: "workerd",
    workerd: { url: "http://127.0.0.1:9", token: "t", experimental: true },
  });
  const ask = (binding: string) => (api.namespace(binding).getByName("a") as Any).hi();
  await assertRejects(() => ask("ROOM"), Error, "all the cells of ROOM is 1 per minute");
  await assertRejects(() => ask("ROOM_OF_ANA"));
  await api.close();
  assertEquals(seen.map((l) => [l.class, l.result]), [["ROOM", "limited"], ["other", "error"]]);
});
