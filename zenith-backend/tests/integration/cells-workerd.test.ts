/**
 * The workerd provider (ADR-025) against the real binary, never a double:
 *
 * - `WORKERD_BIN`: the workerd executable of `WORKERD_VERSION`. Without it every test here is skipped.
 * - `ZENITH_TEST_WORKERD_BUCKET` (`s3://NAME[/PREFIX]`, with its `AWS_*` variables): the bucket of the
 *   two-node test, which is skipped without it. The test writes under its own prefix and leaves it there.
 * - `ZENITH_TEST_MONGO`: MongoDB, for the test that boots an app.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { createCellsApi } from "../../src/traits/cells/api.ts";
import {
  generateWorkerdProject,
  startWorkerd,
  WORKERD_VERSION,
  WorkerdCellsClient,
  type WorkerdNode,
} from "../../src/traits/cells/workerd.ts";
import { CellError } from "../../src/traits/cells/types.ts";

const FIXTURES = new URL("../fixtures/cells/", import.meta.url).pathname;
const BIN = Deno.env.get("WORKERD_BIN");
const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const BUCKET = Deno.env.get("ZENITH_TEST_WORKERD_BUCKET");
if (!BIN) {
  console.warn(
    `[skip] cells-workerd: set WORKERD_BIN to the workerd ${WORKERD_VERSION} executable`,
  );
} else if (!BUCKET) {
  console.warn(
    "[skip] cells-workerd, two nodes: set ZENITH_TEST_WORKERD_BUCKET and its AWS_* variables",
  );
}

if (BIN && !MONGO) console.warn("[skip] cells-workerd, app boot: set ZENITH_TEST_MONGO");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

async function until(cond: () => Promise<boolean>, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(100);
  }
  throw new Error("timed out waiting");
}

/** Every write waits for the disk, one after another: on a busy one, 50 of them can pass the default 30 s. */
const timeoutMs = 120_000;

const cells = (node: WorkerdNode, token: string) =>
  new WorkerdCellsClient({ url: node.url, token, timeoutMs }).namespace<any>("COUNTER");

async function project(dir: string): Promise<string> {
  const p = await generateWorkerdProject({
    name: "zenith-it",
    outDir: `${dir}/project`,
    classes: [
      { className: "Counter", binding: "COUNTER", module: `${FIXTURES}counter-cell.js` },
      { className: "Echo", binding: "ECHO", module: `${FIXTURES}echo-ws-cell.js` },
    ],
  });
  return p.dir;
}

/** Sends `text` over a WebSocket and resolves with the answer, or rejects if it does not open. */
function wsCall(url: string, text: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers } as any);
    ws.onopen = () => ws.send(text);
    ws.onmessage = (e) => {
      ws.onclose = () => resolve(e.data);
      ws.close(1000);
    };
    ws.onerror = () => reject(new Error("the WebSocket did not open"));
  });
}

Deno.test({
  name: "workerd: one node serves the generated project, and its state survives a restart",
  ignore: !BIN,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "zenith-workerd-it-" });
    const token = crypto.randomUUID();
    const projectDir = await project(dir);
    const options = { projectDir, port: freePort(), token, dataDir: `${dir}/state` };
    let node = await startWorkerd(options);
    const api = createCellsApi({ appId: "workerd-it" });
    try {
      // Through the capability, as Cloud Code and the admin routes use it.
      api.configure({
        provider: "workerd",
        workerd: { url: node.url, token, timeoutMs, experimental: true },
      });
      const c = api.namespace<any>("COUNTER").getByName("room/1 é") as any;

      // One cell handles concurrent calls one at a time: every read-modify-write sees the previous one.
      const all: number[] = await Promise.all(Array.from({ length: 50 }, () => c.increment()));
      assertEquals(all.toSorted((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
      assertEquals(await c.value(), { n: 50, hits: 50, fired: 0, name: "room/1 é" });

      const r = await c.fetch("http://x/a/b?q=7", { method: "POST", body: "hi" });
      assertEquals(await r.json(), { path: "/a/b", q: "7", body: "hi" });
      const e = await assertRejects(() => c.fail(), Error, "on purpose");
      assertEquals(e.name, "RangeError");
      await c.arm(300);
      await until(async () => (await c.value()).fired === 1, 15_000);

      // Ids are made by workerd and are the same cell however it is addressed.
      const ns = cells(node, token);
      const { id } = await ns.resolveId(ns.idFromName("room/1 é"));
      assertEquals((await (ns.get(ns.idFromString(id)) as any).value()).n, 50);

      // Killed, not stopped: what was acknowledged is on disk.
      Deno.kill(node.pid, "SIGKILL");
      await node.close();
      node = await startWorkerd(options);
      assertEquals(await c.value(), { n: 50, hits: 50, fired: 1, name: "room/1 é" });
    } finally {
      await api.close();
      await node.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "workerd: KV needs no way to Zenith, and a project that gets one keeps the state it had",
  ignore: !BIN,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "zenith-workerd-it-" });
    const token = crypto.randomUUID();
    const start = async (grants: Record<string, string[]>, zenithURL?: string) => {
      const p = await generateWorkerdProject({
        ...{ name: "zenith-kv", outDir: `${dir}/project`, grants, zenithURL },
        classes: [
          { className: "Counter", binding: "COUNTER", module: `${FIXTURES}counter-cell.js` },
          { className: "Bound", binding: "BOUND", module: `${FIXTURES}bound-cell.js` },
        ],
      });
      const options = { projectDir: p.dir, port: freePort(), token, dataDir: `${dir}/state` };
      return { capnp: !!p.capnpPath, node: await startWorkerd(options) };
    };
    const bound = (node: WorkerdNode) =>
      new WorkerdCellsClient({ url: node.url, token, timeoutMs }).namespace<any>("BOUND")
        .getByName("a") as any;
    let { node, capnp } = await start({ BOUND: ["kv:CACHE"] });
    try {
      assertEquals(capnp, false);
      await bound(node).use("CACHE", "put", "k", new Uint8Array([1, 2]), { expirationTtl: 60 });
      const got = await bound(node).use("CACHE", "get", "k", "arrayBuffer");
      assertEquals(new Uint8Array(got), new Uint8Array([1, 2]));
      assertEquals(await (cells(node, token).getByName("a") as any).increment(), 1);
      await node.close();
      ({ node, capnp } = await start(
        { BOUND: ["db", "kv:CACHE"] },
        "https://zenith.example.com:8443",
      ));
      assertEquals(capnp, true);
      assertEquals(await (cells(node, token).getByName("a") as any).increment(), 2);
      assertEquals((await bound(node).use("CACHE", "list")).keys.length, 1);
      // A call that Zenith did not make has no identity to call it back with.
      const e = await bound(node).tryUse("DB", "find", "Note", {});
      assertEquals([e.name, e.code], ["CellError", "unsupported"]);
    } finally {
      await node.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "workerd: a missing or wrong token is refused, and the token is not in the project or argv",
  ignore: !BIN,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "zenith-workerd-it-" });
    const token = crypto.randomUUID();
    const projectDir = await project(dir);
    const node = await startWorkerd({ projectDir, port: freePort(), token, dataDir: `${dir}/s` });
    try {
      const rpc = `${node.url}/__zenith/cells/COUNTER/name:a/rpc/increment`;
      const ws = `${node.url.replace("http", "ws")}/__zenith/cells/ECHO/name:a/fetch/chat`;
      for (const headers of [{}, { authorization: "Bearer nope" }, { authorization: token }]) {
        const r = await fetch(rpc, { method: "POST", headers: headers as HeadersInit, body: "{}" });
        assertEquals([r.status, await r.json()], [401, { error: "unauthorized" }]);
        await assertRejects(() => wsCall(ws, "x", headers as Record<string, string>), Error);
      }
      const bad = cells(node, "nope").getByName("a") as any;
      assertEquals((await assertRejects(() => bad.value(), CellError, "401")).code, "remote");
      assertEquals((await (cells(node, token).getByName("a") as any).value()).n, 0);

      // The router lets an authenticated WebSocket through to the cell.
      const headers = { authorization: `Bearer ${token}` };
      assertEquals(await wsCall(ws, "hi", headers), "hi:1");
      assertEquals(await wsCall(ws, "again", headers), "again:2");

      for await (const f of Deno.readDir(projectDir)) {
        if (f.isFile) {
          assert(!(await Deno.readTextFile(`${projectDir}/${f.name}`)).includes(token), f.name);
        }
      }
      if (Deno.build.os === "linux") {
        assert(!(await Deno.readTextFile(`/proc/${node.pid}/cmdline`)).includes(token));
      }
    } finally {
      await node.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "workerd: an app boots on it and serves a cell; a config with celld does not boot",
  ignore: !BIN || !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "zenith-workerd-it-" });
    const token = crypto.randomUUID();
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const appId = `workerd${Date.now()}`;
    const boot = (cells: unknown) =>
      createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        cells,
      } as any);
    const node = await startWorkerd({
      projectDir: await project(dir),
      port: freePort(),
      token,
      dataDir: `${dir}/state`,
    });
    try {
      const remote = { url: node.url, token, timeoutMs, experimental: true };
      await assertRejects(() => boot({ provider: "celld", celld: remote }), Error, "was removed");
      const { handler } = await boot({ provider: "workerd", workerd: remote });
      const increment = async () => {
        const req = new Request("http://127.0.0.1/zen/cells/COUNTER/a/rpc/increment", {
          method: "POST",
          headers: { "X-Parse-Application-Id": appId, "X-Parse-Master-Key": masterKey },
          body: JSON.stringify({ args: [5] }),
        });
        // As the server does: the socket's address travels with the request.
        (req as any).__socketAddr = { transport: "tcp", hostname: "127.0.0.1", port: 9 };
        const r = await (handler!(req) as Promise<Response>);
        return [r.status, await r.json()];
      };
      assertEquals(await increment(), [200, { value: 5 }]);
      await node.close();
      const [status, body] = await increment();
      assertEquals([status, body.code, body.reason], [502, 100, "remote"]);
      assert(!JSON.stringify(body).includes(token));
    } finally {
      await node.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "workerd cluster: another node takes over a killed owner's cell with every acknowledged write",
  ignore: !BIN || !BUCKET,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "zenith-workerd-it-" });
    const token = crypto.randomUUID();
    const projectDir = await project(dir);
    const key = crypto.randomUUID() + crypto.randomUUID();
    const bucket = `${BUCKET!.replace(/\/+$/, "")}/zenith-it-${crypto.randomUUID().slice(0, 8)}`;
    const env = Object.fromEntries(
      Object.entries(Deno.env.toObject()).filter(([k]) => k.startsWith("AWS_")),
    );
    const start = (n: number) =>
      startWorkerd({
        projectDir,
        port: freePort(),
        token,
        dataDir: `${dir}/node-${n}`,
        cluster: { addr: `127.0.0.1:${freePort()}`, bucket, key },
        env,
      });
    const owner = await start(1);
    const other = await start(2);
    try {
      const acked: number[] = [];
      const a = cells(owner, token).getByName("shared") as any;
      const b = cells(other, token).getByName("shared") as any;
      // The first node to be asked owns the cell; both reach it.
      for (let i = 0; i < 20; i++) acked.push(await a.increment());
      for (let i = 0; i < 20; i++) acked.push(await b.increment());
      assertEquals(acked, Array.from({ length: 40 }, (_, i) => i + 1));

      // Writes in flight at the kill: some are acknowledged, the rest fail as an unreachable cell.
      const inFlight = Array.from({ length: 100 }, () =>
        b.increment().then(
          (n: number) => void acked.push(n),
          (e: unknown) => assertEquals((e as CellError).code, "remote", String(e)),
        ));
      await sleep(20);
      const killed = performance.now();
      Deno.kill(owner.pid, "SIGKILL");
      await Promise.all(inFlight);
      await until(() => b.increment().then((n: number) => !!acked.push(n), () => false), 90_000);
      console.log(`[cells-workerd] failover: ${Math.round(performance.now() - killed)} ms`);

      // No acknowledged write was lost: a lost one would hand its number out again.
      const { n, hits } = await b.value();
      assertEquals(new Set(acked).size, acked.length);
      assert(n >= Math.max(...acked) && n >= acked.length, `${n} after ${acked.length} acks`);
      assertEquals(hits, n);
    } finally {
      await owner.close();
      await other.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
