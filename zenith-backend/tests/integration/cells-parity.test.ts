/**
 * The same cells, with everything `cells.grants` gives them, on the local provider and on workerd: one suite, one set
 * of expected answers. Two engines of the app share the database and take turns to answer the calls of workerd.
 *
 * - `ZENITH_TEST_MONGO`: MongoDB. Without it everything here is skipped.
 * - `WORKERD_BIN`: the workerd executable of `WORKERD_VERSION`. Without it the workerd half is skipped.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { encodeBase64Url } from "@std/encoding/base64url";
import { MongoClient } from "mongodb";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { asRequest, type ZenithContext, zenithContext } from "../../src/core/context.ts";
import { grantKey, mintContext } from "../../src/traits/cells/grant.ts";
import {
  generateWorkerdProject,
  startWorkerd,
  type WorkerdNode,
} from "../../src/traits/cells/workerd.ts";
import { fakeLlm } from "../unit/_fake_llm.ts";
import { Bound, Peer, Server } from "../fixtures/cells/bound-cell.js";
import { Data, Part } from "../fixtures/cells/data-cell.js";
import { Flow, Starter, Stranger, Ticker } from "../fixtures/cells/flow.js";
import { cellFrame } from "../../src/traits/cells/r2.ts";
import { freePort } from "../_free_port.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const BIN = Deno.env.get("WORKERD_BIN");
const MODULE = new URL("../fixtures/cells/bound-cell.js", import.meta.url).pathname;
const FLOW_MODULE = new URL("../fixtures/cells/flow.js", import.meta.url).pathname;
const DATA_MODULE = new URL("../fixtures/cells/data-cell.js", import.meta.url).pathname;
if (!MONGO) console.warn("[skip] cells-parity: set ZENITH_TEST_MONGO");
else if (!BIN) console.warn("[skip] cells-parity, workerd: set WORKERD_BIN");

const MIB = 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: () => Promise<T | undefined>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await what();
    if (v) return v;
    await sleep(50);
  }
  throw new Error("timed out waiting");
}
const GRANTS = {
  BOUND: ["db", "ai", "function:whoami", "kv:CACHE", "queue:MAIL"],
  SERVER: ["db", "db:server", "function:whoami", "function:ask-bound"],
  PEER: ["function:whoami"],
  DATA: ["r2:FILES", "r2:OTHER", "d1:SQL", "d1:SQL2"],
  PART: ["r2:FILES/pub/", "d1:SQL2"],
  FLOW: ["db"],
  TICKER: ["db"],
  STARTER: ["workflow:FLOW"],
  STRANGER: ["db"],
};
const say = (content: string) => ({
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
});

const CLP = Object.fromEntries(
  ["find", "count", "get", "create", "update", "delete", "addField"].map((
    o,
  ) => [o, { requiresAuthentication: true }]),
);
// One customer's rows, a class that is nobody's, and one the caller may not write.
defineSchema("CellNote", {}, { tenantScoped: true, clp: CLP } as Any);
defineSchema("FlowMark", {}, { tenantScoped: true } as Any);
defineSchema("CellClosed", {}, { clp: { ...CLP, create: {} } } as Any);

/** What the consumer of MAIL got, and how many times each trigger and function ran. */
const mail: Any[] = [];
let saves = 0;

function cloudCode() {
  Zen.Cells.define("Bound", Bound as Any, { binding: "BOUND" });
  Zen.Cells.define("Server", Server as Any, { binding: "SERVER" });
  Zen.Cells.define("Peer", Peer as Any, { binding: "PEER" });
  Zen.Cells.define("Data", Data as Any, { binding: "DATA" });
  Zen.Cells.define("Part", Part as Any, { binding: "PART" });
  Zen.Cells.define("Ticker", Ticker as Any, { binding: "TICKER" });
  Zen.Cells.define("Starter", Starter as Any, { binding: "STARTER" });
  Zen.Cells.define("Stranger", Stranger as Any, { binding: "STRANGER" });
  Zen.Cells.defineWorkflow("Flow", Flow as Any, { binding: "FLOW" });
  Zen.Cloud.define("whoami", (r: Any) => {
    const store = zenithContext.getStore();
    const who = r.user?.objectId ?? (store?.job ? "server" : "nobody");
    return Promise.resolve(`${who}@${store?.tenantId ?? "-"}`);
  }, { requireUser: false } as Any);
  Zen.Cloud.define(
    "ask-bound",
    () => (Zen.Cells.get("BOUND", "a") as Any).echo(1),
    { requireUser: false } as Any,
  );
  Zen.Cloud.define("notGranted", () => Promise.resolve("never"));
  Zen.Cloud.beforeSave("CellNote", (r: Any) => {
    saves++;
    if (r.object?.title === "bad") throw new Error("the trigger said no");
  });
  Zen.Cells.consume("MAIL", (batch: Any) => {
    const store = zenithContext.getStore();
    mail.push({ body: batch.messages[0].body, tenantId: store?.tenantId, job: !!store?.job });
  });
}

/** Each replica loads its Cloud Code. */
const registerAgent = () =>
  Zen.Agents.registerAgent({
    ...{ id: "parity", name: "Parity", description: "", systemPrompt: "Help.", isBuiltin: false },
    userAccess: true,
    tools: [{
      ...{ name: "whoami", description: "Who asks", parameters: {} },
      handler: (_i: unknown, ctx: Any) =>
        Promise.resolve({
          user: ctx.user?.objectId,
          store: zenithContext.getStore()?.auth?.userId,
        }),
    }],
  } as Any);

interface World {
  appId: string;
  dir: string;
  masterKey: string;
  llm: ReturnType<typeof fakeLlm>;
  db: ReturnType<MongoClient["db"]>;
  /** Cloud Code of `userId` in `tenantId`. */
  as(userId: string | null, tenantId: string | null, fn: () => Promise<Any>): Promise<Any>;
  cell(binding: string, name: string): Any;
  /** One request to an engine, as the network brings it. */
  http(path: string, init: RequestInit): Promise<Response>;
  /** What happens to each call of workerd to Zenith before an engine gets it (`null`: nothing). */
  onCall: { way: null | ((next: () => Promise<Response>, req: Request) => Promise<Response>) };
  calls: Request[];
  engines: Any[];
  node?: WorkerdNode;
  /** Kills workerd, as a machine that goes off, and starts it again, with another project if it comes. */
  crash(changes?: { grants: Record<string, string[]>; workflows: [] }): Promise<void>;
  /** The last of the two engines. */
  app: Any;
}

async function withWorld(
  provider: "local" | "workerd",
  test: (w: World) => Promise<void>,
  config: Any = {},
) {
  await using llm = fakeLlm();
  const dir = await Deno.makeTempDir({ prefix: "zenith-cells-parity-" });
  Deno.env.set("ZENITH_FILES_DIR", `${dir}/files`);
  const appId = `cells${provider}${Date.now()}`;
  const masterKey = crypto.randomUUID() + crypto.randomUUID();
  const token = crypto.randomUUID();
  const zenithPort = freePort();
  const workerdPort = freePort();
  mail.length = 0;
  saves = 0;
  cloudCode();
  const handlers: Array<(r: Request) => Promise<Response>> = [];
  const onCall: World["onCall"] = { way: null };
  const calls: Request[] = [];
  const engines: Any[] = [];
  let turn = 0;
  const http = (path: string, init: RequestInit) => {
    const req = new Request(`http://zenith.test${path}`, init);
    (req as Any).__socketAddr = { transport: "tcp", hostname: "10.1.2.3", port: 9 };
    return handlers[turn++ % handlers.length](req);
  };
  const server = Deno.serve({ hostname: "127.0.0.1", port: zenithPort, onListen() {} }, (req) => {
    calls.push(req);
    const next = async () => {
      const { pathname } = new URL(req.url);
      return await http(pathname, {
        method: req.method,
        headers: req.headers,
        body: pathname.endsWith("/stream") ? req.body : await req.bytes(),
      });
    };
    return onCall.way ? onCall.way(next, req) : next();
  });
  const close: Array<() => Promise<unknown>> = [];
  try {
    let node: WorkerdNode | undefined;
    let start: (() => Promise<WorkerdNode>) | undefined;
    let generate: (changes: Any) => ReturnType<typeof generateWorkerdProject>;
    if (provider === "workerd") {
      const options = {
        name: "zenith-parity",
        outDir: `${dir}/project`,
        classes: Object.entries({
          ...{ Bound: MODULE, Server: MODULE, Peer: MODULE, Data: DATA_MODULE, Part: DATA_MODULE },
          ...{ Ticker: FLOW_MODULE, Starter: FLOW_MODULE, Stranger: FLOW_MODULE },
        }).map(([className, module]) => ({ className, binding: className.toUpperCase(), module })),
        workflows: [{ className: "Flow", binding: "FLOW", module: FLOW_MODULE }],
        crons: true,
        ...{ grants: GRANTS, zenithURL: `http://127.0.0.1:${zenithPort}` },
        vars: { REGION: 'e"u\\' },
        agentSessions: true,
      };
      generate = (changes) => generateWorkerdProject({ ...options, ...changes });
      const project = await generate({});
      start = () => startWorkerd({ projectDir: project.dir, port: workerdPort, token });
      node = await start();
      close.push(() => node!.close());
    }
    let app: Any;
    for (const n of [1, 2]) {
      app = await createZenithApp({
        ...{ appId, masterKey, port: 1, serverURL: "http://localhost:1/parse" },
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        rateLimit: { store: "mongo" },
        ...config,
        features: { ai: true, agents: true, cells: true, queue: true, ...config.features },
        cells: {
          provider,
          ...{ dir: `${dir}/cells-${n}`, grants: GRANTS, vars: { REGION: 'e"u\\' } },
          maxObjectBytes: 6 * MIB,
          workerd: { url: `http://127.0.0.1:${workerdPort}`, token, experimental: true },
          ...config.cells,
        },
        aiConfig: {
          providers: {
            local: { kind: "openai-compatible", baseURL: `${llm.url}/v1`, model: "m" },
          },
          limits: { perUserPerDay: 2 },
        },
      } as Any);
      handlers.push(app.handler as Any);
      engines.push(app.engine);
      registerAgent();
    }
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    close.push(async () => {
      await client.db(appId).dropDatabase();
      await client.close();
    });
    await test({
      ...{
        appId,
        dir,
        masterKey,
        llm,
        http,
        onCall,
        calls,
        engines,
        node,
        app,
        db: client.db(appId),
      },
      async crash(changes) {
        Deno.kill(node!.pid, "SIGKILL");
        await node!.close();
        if (changes) await generate(changes);
        node = await start!();
      },
      as: (userId, tenantId, fn) =>
        asRequest(() =>
          zenithContext.run({
            appId,
            ...(userId ? { auth: { userId, roles: [] } } : {}),
            ...(userId
              ? {
                principal: { kind: "user", userId, roles: [], ...(tenantId ? { tenantId } : {}) },
              }
              : {}),
            ...(tenantId ? { tenantId } : {}),
          } as ZenithContext, fn)
        ),
      cell: (binding, name) => Zen.Cells.get(binding, name, appId),
    });
  } finally {
    for (const c of close) await c();
    await server.shutdown();
    Deno.env.delete("ZENITH_FILES_DIR");
    await Deno.remove(dir, { recursive: true });
  }
}

const both = (name: string, test: (w: World) => Promise<void>, config?: Any) => {
  for (const provider of ["local", "workerd"] as const) {
    Deno.test({
      name: `cells on ${provider}: ${name}`,
      ignore: !MONGO || (provider === "workerd" && !BIN),
      sanitizeOps: false,
      sanitizeResources: false,
      fn: () => withWorld(provider, test, config),
    });
  }
};
const onWorkerd = (name: string, test: (w: World) => Promise<void>) =>
  Deno.test({
    name: `cells on workerd: ${name}`,
    ignore: !MONGO || !BIN,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: () => withWorld("workerd", test),
  });

const ACL_ANA = { ana: { read: true, write: true } };

both("env.DB is Zen.DB: ACL, CLP, triggers, customers and reserved classes", async (w) => {
  const ana = (fn: () => Promise<Any>) => w.as("ana", "acme", fn);
  const c = w.cell("BOUND", "a"), server = w.cell("SERVER", "a");
  const when = new Date("2026-01-02T03:04:05.678Z");
  const made = await ana(() =>
    c.use("DB", "insert", "CellNote", { title: "one", when, n: 1, ACL: ACL_ANA })
  );
  assertEquals([made.title, made.tenantId, typeof made.objectId], ["one", "acme", "string"]);
  assertEquals(saves, 1);
  const id = made.objectId;
  const read = (who: string, tenant: string | null) =>
    w.as(who, tenant, () => c.use("DB", "find", "CellNote", { where: { title: "one" } }));
  // Exactly what Zen.DB answers, dates included.
  const direct = await ana(() => Zen.DB.find("CellNote", { where: { title: "one" }, limit: 100 }));
  assertEquals(await read("ana", "acme"), direct);
  assertEquals((await read("bob", "acme")).length, 0); // the ACL
  assertEquals((await read("ana", "other")).length, 0); // the customer
  assertEquals((await read("ana", null)).length, 0);
  assertEquals(await ana(() => c.use("DB", "count", "CellNote", {})), 1);
  assertEquals(await ana(() => c.use("DB", "increment", "CellNote", id, "n", 2)), 3);
  assertEquals(
    (await ana(() => c.use("DB", "update", "CellNote", id, { title: "two" }))).title,
    "two",
  );
  assertEquals(await ana(() => c.use("DB", "updateIf", "CellNote", id, { n: 1 }, { n: 9 })), null);
  assertEquals((await ana(() => c.use("DB", "updateIf", "CellNote", id, { n: 3 }, { n: 9 }))).n, 9);
  assertEquals(
    (await ana(() => c.use("DB", "findOne", "CellNote", { where: { n: 9 } }))).objectId,
    id,
  );

  const fails = (cell: Any, who: string, ...args: unknown[]) =>
    w.as(who, "acme", async () => {
      const e = await cell.tryUse("DB", ...args);
      return [e.name, e.code, e.httpStatus];
    });
  assertEquals(await fails(c, "ana", "insert", "CellClosed", { a: 1 }), ["ZenithError", 119, 403]);
  assertEquals(await fails(c, "bob", "update", "CellNote", id, { title: "x" }), [
    "ZenithError",
    101,
    404,
  ]);
  assertEquals(await fails(c, "bob", "delete", "CellNote", id), ["ZenithError", 101, 404]);
  for (const reserved of ["_Job", "_Session", "_GlobalConfig"]) {
    assertEquals(await fails(server, "ana", "find", reserved, {}, { useMasterKey: true }), [
      ...["ZenithError", 119, 403],
    ]);
  }
  // Nor the ones that say where the contents of the buckets are: neither a cell nor /classes with the master key.
  const names = ["_CellObject", "_CellObjectUpload", "_CellData", "_CellCron"];
  for (const name of names) {
    assertEquals(await fails(server, "ana", "insert", name, { a: 1 }, { useMasterKey: true }), [
      ...["ZenithError", 119, 403],
    ], name);
    const r = await w.app.handler(
      Object.assign(
        new Request(`http://127.0.0.1/classes/${name}`, {
          method: "POST",
          headers: {
            ...{ "x-parse-application-id": w.appId, "x-parse-master-key": w.masterKey },
            "content-type": "application/json",
          },
          body: "{}",
        }),
        { __socketAddr: { transport: "tcp", hostname: "127.0.0.1", port: 9 } },
      ),
    );
    const { error } = await r.json();
    assert(
      r.status === 403 && error.includes(`${name} is internal`),
      `${name} ${r.status} ${error}`,
    );
  }
  // The master key of a call is a grant of its own.
  assertEquals(await fails(c, "ana", "find", "CellNote", {}, { useMasterKey: true }), [
    ...["ZenithError", 119, 403],
  ]);
  const denied = await ana(() => w.cell("PEER", "a").keys());
  assert(!denied.includes("DB") && !denied.includes("AI") && !denied.includes("CACHE"));
  const trigger = await ana(() => c.tryUse("DB", "insert", "CellNote", { title: "bad" }));
  assert(trigger.message.includes("the trigger said no"), JSON.stringify(trigger));
  await ana(() => c.use("DB", "delete", "CellNote", id));
  assertEquals(await ana(() => c.use("DB", "count", "CellNote", {})), 0);

  // As the server it sees every row of its customer, and none of another's.
  const S = { useMasterKey: true };
  await w.as("bob", "acme", () => c.use("DB", "insert", "CellNote", { title: "bob", ACL: {} }));
  const theirs = await w.as(
    "eve",
    "other",
    () => c.use("DB", "insert", "CellNote", { title: "eve" }),
  );
  const all = await ana(() => server.use("DB", "find", "CellNote", {}, S));
  assertEquals(all.map((r: Any) => r.title), ["bob"]);
  assertEquals(
    await fails(server, "ana", "update", "CellNote", theirs.objectId, { title: "x" }, S),
    [
      ...["ZenithError", 101, 404],
    ],
  );
  assertEquals(await fails(server, "ana", "delete", "CellNote", theirs.objectId, S), [
    ...["ZenithError", 101, 404],
  ]);
  assertEquals(await fails(server, "ana", "insert", "CellNote", { tenantId: "other" }, S), [
    ...["ZenithError", 119, 403],
  ]);
});

both("env.AI counts against the user and the customer of the call", async (w) => {
  const c = w.cell("BOUND", "ai");
  w.llm.answer(say("one"), say("two"), say("three"), say("four"));
  const chat = (who: string, tenant: string) =>
    w.as(who, tenant, () => c.tryUse("AI", "chat", "hi", { maxTokens: 5 }));
  assertEquals((await chat("ana", "acme")).value.text, "one");
  assertEquals((await chat("ana", "acme")).value.text, "two");
  const over = await chat("ana", "acme");
  assertEquals([over.name, over.code, over.httpStatus], ["ZenithError", 155, 429]);
  assertEquals((await chat("bob", "acme")).value.text, "three");
  assertEquals((await chat("ana", "other")).value.text, "four");
  // A cell does not lift the limit itself.
  for (const o of [{ limited: false }, { useMasterKey: true }, { caller: { master: true } }]) {
    const e = await w.as("ana", "acme", () => c.tryUse("AI", "chat", "hi", o));
    assertEquals([e.code, e.httpStatus], [142, 400], JSON.stringify(e));
  }
});

/** A streamed answer of the model that the test feeds. `gone` settles when its reader leaves. */
function modelStream() {
  const line = (v: unknown) =>
    new TextEncoder().encode(`data: ${typeof v === "string" ? v : JSON.stringify(v)}\n\n`);
  let to: ReadableStreamDefaultController<Uint8Array>;
  const gone = Promise.withResolvers<void>();
  let asked = 0;
  let endless = "";
  const chunk = (content: string, finish_reason: string | null = null) =>
    line({ model: "m", choices: [{ index: 0, delta: { content }, finish_reason }] });
  const body = new ReadableStream<Uint8Array>({
    start: (c) => void (to = c),
    pull(c) {
      if (!endless) return;
      asked++;
      c.enqueue(chunk(endless));
    },
    cancel: () => gone.resolve(),
  });
  return {
    answer: new Response(body, { headers: { "content-type": "text/event-stream" } }),
    say: (text: string) => to.enqueue(chunk(text)),
    /** From now on, `text` each time it is read. */
    repeat: (text: string) => {
      endless = text;
      to.enqueue(chunk(text));
    },
    asked: () => asked,
    end() {
      to.enqueue(chunk("", "stop"));
      to.enqueue(line("[DONE]"));
      to.close();
    },
    cut: () => to.error(new Error("cut")),
    gone: gone.promise,
  };
}
const within = <T>(p: Promise<T>, ms = 10_000) =>
  Promise.race([p, sleep(ms).then(() => Promise.reject(new Error("timed out waiting")))]);

both("env.AI.stream: chunks as they come, to a loop, a WebSocket and a response", async (w) => {
  const c = w.cell("BOUND", "stream");
  const ana = (fn: () => Promise<Any>) => w.as("ana", "acme", fn);
  const bob = (fn: () => Promise<Any>) => w.as("bob", "acme", fn);
  // A loop: the text, and the whole reply at the end, as Zen.AI gives it.
  const one = modelStream();
  w.llm.answer(one.answer);
  one.say("a");
  one.say("ñ");
  one.end();
  const { got } = await ana(() => c.stream("hi", { maxTokens: 5 }));
  assertEquals(got.slice(0, 2), ["a", "ñ"]);
  assertEquals([got.length, got[2].type, got[2].reply.text], [3, "done", "añ"]);
  assertEquals(w.llm.received.at(-1)!.body.stream, true);

  // A streamed response: the first chunk is out before the model says the second.
  const two = modelStream();
  w.llm.answer(two.answer);
  const r = await ana(() => c.fetch("http://c/ai"));
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  two.say("first");
  assertEquals((await within(reader.read()) as Any).value, "first");
  two.say("second");
  assertEquals((await within(reader.read()) as Any).value, "second");
  two.end();
  assertEquals((await within(reader.read()) as Any).done, true);
  assertEquals(await ana(() => c.said()), "all");

  // It counts as any other call, and the refusal is the same as chat's.
  const over = await ana(() => c.stream("hi"));
  assertEquals([over.got, over.name, over.code, over.httpStatus], [[], "ZenithError", 155, 429]);

  // A WebSocket.
  const three = modelStream();
  w.llm.answer(three.answer);
  await bob(async () => {
    const { webSocket } = await c.fetch("http://c/", { headers: { upgrade: "websocket" } });
    const heard: string[] = [];
    webSocket.addEventListener("message", (e: Any) => heard.push(e.data));
    webSocket.accept();
    webSocket.send("ai");
    three.say("x");
    await until(() => Promise.resolve(heard.includes("x") || undefined));
    three.say("y");
    three.end();
    await until(() => Promise.resolve(heard.includes("done") || undefined));
    assertEquals(heard, ["hello", "x", "y", "done"]);
    webSocket.close();
  });
  // Refused before it starts, as the other calls.
  const bad = await bob(() => c.stream("hi", { limited: false }));
  assertEquals([bad.code, bad.httpStatus], [142, 400]);
  const none = await bob(() =>
    w.cell("PEER", "s").tryUse("AI", "stream", "hi").catch((e: Any) => e)
  );
  assert(none.message.includes("undefined"), "a class without the grant has no env.AI");
});

both(
  "env.AI.stream: who stops reading ends the model's call, and a slow one holds it",
  async (w) => {
    const c = w.cell("BOUND", "stop");
    const ana = (fn: () => Promise<Any>) => w.as("ana", "acme", fn);
    const bob = (fn: () => Promise<Any>) => w.as("bob", "acme", fn);
    // `break`, with the model still talking.
    const one = modelStream();
    w.llm.answer(one.answer);
    one.say("a");
    one.say("b");
    assertEquals(await ana(() => c.stream("hi", {}, 1)), { got: ["a"] });
    await within(one.gone);
    // Whoever reads the cell's response leaves. workerd hears of it when it sends the next chunk.
    const two = modelStream();
    w.llm.answer(two.answer);
    two.say("a");
    const r = await ana(() => c.fetch("http://c/ai"));
    const reader = r.body.getReader();
    await within(reader.read());
    await reader.cancel();
    if (w.node) two.say("b");
    await within(two.gone);
    // A cell that takes one chunk and waits: the model's answer stays where it is, instead of piling up here.
    const three = modelStream();
    w.llm.answer(three.answer);
    three.repeat("x".repeat(16 * 1024));
    const slow = bob(() => c.stream("hi", {}, 2, 3000));
    let before = -1;
    await until(async () => {
      before = three.asked();
      await sleep(500);
      return before > 0 && three.asked() === before || undefined;
    }, 2900);
    assertEquals((await slow).got.length, 2);
    await within(three.gone);
    // And one that never stops is stopped.
    const four = modelStream();
    w.llm.answer(four.answer);
    four.repeat("x".repeat(256 * 1024));
    const much = await bob(() => c.stream("hi"));
    assertEquals([much.name, much.code, much.httpStatus], ["CellError", "capacity", 503]);
    assertEquals(much.got.length, 31);
    await within(four.gone);
  },
);

both("env.AI.stream: a failure half way is a CellError, and nothing is asked twice", async (w) => {
  const c = w.cell("BOUND", "fail");
  const asked = w.llm.received.length;
  const one = modelStream();
  w.llm.answer(one.answer);
  one.say("a");
  const run = w.as("ana", "acme", () => c.stream("hi"));
  await until(() => Promise.resolve(w.llm.received.length > asked || undefined));
  await sleep(200);
  one.cut();
  const e = await run;
  assertEquals([e.got, e.name, e.code], [["a"], "CellError", "remote"]);
  assert(e.message.startsWith("the model's stream failed"), e.message);
  assertEquals(w.llm.received.length, asked + 1);
});

onWorkerd("a stream of Zenith that is cut is not taken for a whole one", async (w) => {
  const c = w.cell("BOUND", "cutstream");
  const one = modelStream();
  w.llm.answer(one.answer);
  one.say("a");
  w.onCall.way = async (next) => {
    const r = await next();
    // The first line, and the connection closes in good order.
    const reader = r.body!.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return new Response(value, { status: r.status, headers: r.headers });
  };
  const e = await w.as("ana", "acme", () => c.stream("hi"));
  assertEquals([e.got, e.name, e.code], [["a"], "CellError", "remote"]);
  assertEquals([w.calls.length, w.llm.received.length], [1, 1]);
  await within(one.gone);
});

both("values and errors arrive the same", async (w) => {
  await w.as("ana", "acme", async () => {
    const c = w.cell("BOUND", "v");
    const pointer = { __type: "Pointer", className: "_User", objectId: "ana" };
    const values: Array<[unknown, string]> = [
      [new Date(5), "[object Date]"],
      [new Uint8Array([0, 255]), "[object Uint8Array]"],
      [new Float32Array([1.5]), "[object Float32Array]"],
      [new Uint8Array([7]).buffer, "[object ArrayBuffer]"],
      [new Map<unknown, unknown>([["a", new Set([1n])]]), "[object Map]"],
      [undefined, "[object Undefined]"],
      [NaN, "[object Number]"],
      [-0, "[object Number]"],
      [{ pointer, "é ": ["ñ", null, { __z: "date", v: 1 }] }, "[object Object]"],
    ];
    for (const [value, type] of values) {
      assertEquals(await c.seen(value), type);
      assertEquals(await c.echo(value), value);
    }
    const errorOf = async (fn: () => Promise<unknown>) => {
      const e = await assertRejects(fn) as Any;
      return [e.name, e.message, e.code];
    };
    assertEquals(await errorOf(() => c.throws()), ["RangeError", "on purpose", 1234]);
    assertEquals(await errorOf(() => c.fetch("http://c/throws")), [
      "RangeError",
      "on purpose",
      1234,
    ]);
    for (const name of ["nope", "_private"]) {
      assertEquals(await errorOf(() => c[name]()), [
        "TypeError",
        `The RPC receiver does not implement the method "${name}".`,
        undefined,
      ]);
    }
    const [name, message, code] = await errorOf(() => c.unclonable());
    assertEquals([name, code], ["CellError", "bad_request"]);
    assert(String(message).startsWith("RPC results must be cloneable"));
    assertEquals((await errorOf(() => c.echo(() => 1)))[2], "bad_request");
    // From one cell to another, and to the database and back.
    assertEquals(await errorOf(() => c.peer("throws")), ["RangeError", "on purpose", 1234]);
    assertEquals(await c.peer("echo", new Date(7)), new Date(7));
    const e = await c.tryUse("DB", "find", "CellNote", { nope: 1 });
    assertEquals([e.name, e.httpStatus], ["ZenithError", 400]);
    assertEquals((await c.fetch("http://c/")).status, 426);
    assertEquals(await w.cell("PEER", "v").keys(), [
      "AGENT_SESSIONS",
      "BOUND",
      "DATA",
      "FUNCTIONS",
      "PART",
      "PEER",
      "REGION",
      "SERVER",
      "STARTER",
      "STRANGER",
      "TICKER",
    ]);
  });
});

both("each event runs as its caller, and an alarm as the server in its customer", async (w) => {
  const c = w.cell("BOUND", "who");
  // At the same time, in one cell: the first one to arrive does not lend its identity to the others.
  const who = (user: string, tenant: string, ms: number) => w.as(user, tenant, () => c.whoSlow(ms));
  assertEquals(
    await Promise.all([who("ana", "acme", 60), who("bob", "other", 30), who("eve", "acme", 0)]),
    ["ana@acme", "bob@other", "eve@acme"],
  );
  // Through another cell, the user is the same and the grants are the other's.
  assertEquals(await w.as("bob", "acme", () => c.peer("whoSlow", 0)), "bob@acme");
  const missing = await w.as("ana", "acme", () => c.tryUse("FUNCTIONS", "run", "notGranted"));
  assertEquals([missing.code, missing.httpStatus], [119, 403]);
  // What the constructor waits for is there in the first call, on behalf of who made it.
  assertEquals(await w.as("ana", "acme", () => w.cell("BOUND", "warm").started()), "ana@acme");

  await w.as("eve", "other", () => c.use("DB", "insert", "CellNote", { title: "theirs" }));
  await w.as("ana", "acme", () => w.cell("BOUND", "alarm").arm({ title: "alarm" }));
  const row = await until(async () =>
    await w.db.collection("CellNote").findOne({ title: "alarm" }) ?? undefined
  );
  // Of its customer it sees every row (none yet), and it writes there; the user who armed it is gone.
  assertEquals([row.who, row.tenantId, row.seen], ["server@acme", "acme", 0]);
});

both("env.<KV>: one space per customer", async (w) => {
  const c = w.cell("BOUND", "kv");
  const kv = (tenant: string | null, ...args: unknown[]) =>
    w.as("ana", tenant, () => c.use("CACHE", ...args));
  await kv("acme", "put", "k", "acme's", { metadata: { a: 1 } });
  await kv(null, "put", "k", new Uint8Array([1, 2]));
  assertEquals(await kv("acme", "get", "k"), "acme's");
  assertEquals(await kv("other", "get", "k"), null);
  assertEquals(new Uint8Array(await kv(null, "get", "k", "arrayBuffer")), new Uint8Array([1, 2]));
  assertEquals((await kv("acme", "list")).keys.map((k: Any) => [k.name, k.metadata]), [["k", {
    a: 1,
  }]]);
  assertEquals((await kv("other", "list")).keys, []);
  // Cloud Code sees the same entries.
  const own = Zen.Cells.env(w.appId).CACHE as Any;
  if (own) assertEquals(await w.as("ana", "acme", () => own.get("k")), "acme's");
  await kv("acme", "delete", "k");
  assertEquals(await kv("acme", "get", "k"), null);
  // A customer that leaves takes its entries, and nobody else's.
  for (const tenant of ["acme", "other", null]) await kv(tenant, "put", "k2", `of ${tenant}`);
  await w.app.engine.cells.eraseTenant("acme");
  assertEquals(await kv("acme", "get", "k2"), null);
  assertEquals([await kv("other", "get", "k2"), await kv(null, "get", "k2")], [
    ...["of other", "of null"],
  ]);
  await kv("acme", "put", "k2", "again");
  assertEquals(await kv("acme", "get", "k2"), "again");
});

both("env.<QUEUE>: the consumer gets the message as it was, in its customer", async (w) => {
  const c = w.cell("BOUND", "q");
  const body = { at: new Date(9), bytes: new Uint8Array([3]) };
  await w.as("ana", "acme", () => c.use("MAIL", "send", body));
  await until(() => Promise.resolve(mail.length || undefined));
  assertEquals(mail, [{ body, tenantId: "acme", job: true }]);
  await w.as("ana", "other", () => c.use("MAIL", "sendBatch", [{ body: 1 }, { body: 2 }]));
  await until(() => Promise.resolve(mail.length === 3 || undefined));
  assertEquals(mail.slice(1).map((m) => m.tenantId), ["other", "other"]);
});

both("WebSockets from Zen.Cells: text, bytes, the caller, a refusal and the end", async (w) => {
  await w.as("ana", "acme", async () => {
    const headers = { upgrade: "websocket" };
    const c = w.cell("BOUND", "ws");
    const r = await c.fetch("http://c/chat", { headers });
    assertEquals(r.status, 101);
    const got: unknown[] = [];
    let closed: unknown;
    r.webSocket.addEventListener("message", (e: Any) => got.push(e.data));
    r.webSocket.addEventListener("close", (e: Any) => closed = [e.code, e.reason]);
    r.webSocket.accept();
    r.webSocket.send("hi");
    r.webSocket.send(new Uint8Array([1, 2, 3]));
    await until(() => Promise.resolve(got.length === 3 || undefined));
    assertEquals(got[0], "hello");
    assertEquals(
      new Set(
        got.map((g) => typeof g === "string" ? g : [...new Uint8Array(g as ArrayBuffer)].join()),
      ),
      new Set(["hello", "hi from ana@acme", "1,2,3"]),
    );
    r.webSocket.send("bye");
    await until(() => Promise.resolve(closed));
    assertEquals(closed, [4001, "bye"]);
    const no = await c.fetch("http://c/no", { headers });
    assertEquals([no.status, await no.text(), no.webSocket], [403, "not you", undefined]);
  });
});

const IDENTITY_MS = 3000;
const SESSION_KEY = "k".repeat(32);

/** A refresh token as the engine keeps it: one it cannot open would end the session. */
async function sealed(tokenHash: string): Promise<string> {
  const bytes = (s: string) => new TextEncoder().encode(s);
  const key = await crypto.subtle.importKey("raw", bytes(SESSION_KEY), "AES-GCM", false, [
    "encrypt",
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = { name: "AES-GCM", iv, additionalData: bytes(tokenHash) };
  const ct = new Uint8Array(await crypto.subtle.encrypt(box, key, bytes("refresh")));
  return `v1.${encodeBase64Url(new Uint8Array([...iv, ...ct]))}`;
}
both(
  "a WebSocket keeps its identity while its session stands, and is closed when it does not",
  async (w) => {
    const user = (objectId: string) => ({ __type: "Pointer", className: "_User", objectId });
    const row = (name: string, doc: Any) =>
      w.db.collection(name).insertOne({ _id: crypto.randomUUID().slice(0, 10), ...doc } as Any);
    const later = Date.now() + 3600_000;
    await row("_Tenant", { tenantId: "acme", name: "Acme", status: "active" });
    await row("_Tenant", { tenantId: "gone", name: "Gone", status: "active" });
    await row("_Role", { name: "editor", users: [user("bob")] });
    const opened: Any[] = [];
    Zen.Cloud.define("open", async (r: Any) => {
      const { webSocket } = await Zen.Cells.get("BOUND", `s-${r.params.name}`).fetch("http://c/", {
        headers: { upgrade: "websocket" },
      }) as Any;
      const s = { webSocket, heard: [] as string[], closed: undefined as Any };
      webSocket.addEventListener("message", (e: Any) => s.heard.push(e.data));
      webSocket.addEventListener("close", (e: Any) => s.closed = [e.code, e.reason]);
      webSocket.accept();
      opened.push(s);
      return opened.length - 1;
    }, { requireUser: true } as Any);
    /** A socket that `name` opens with a session of their own, over HTTP, as a client does. */
    const open = async (name: string, session: Any = {}, tenant = "acme") => {
      const token = `r:${name.charCodeAt(0).toString(16).padStart(64, "0")}`;
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const tokenHash = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join(
        "",
      );
      await w.db.collection("_User").insertOne({ _id: name, username: name } as Any);
      await row("_TenantMember", { tenantId: tenant, userId: name, role: "member" });
      await row("_Session", {
        ...{ sub: name, user: user(name), groups: [], scope: "", clientId: "zenith" },
        tokenHash,
        ...{
          refresh: await sealed(tokenHash),
          accessExp: Math.floor(later / 1000),
          leaseUntil: 0,
          expiresAt: later,
        },
        ...session,
      });
      const r = await w.http("/functions/open", {
        method: "POST",
        headers: {
          "x-parse-application-id": w.appId,
          "x-parse-session-token": token,
          "zen-tenant-id": tenant,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name }),
      });
      const { result } = await r.json();
      return { name, tenant, ...{ get: () => opened[result] } };
    };
    type Open = Awaited<ReturnType<typeof open>>;
    const ask = async (s: Open) => {
      const { webSocket, heard } = s.get();
      const word = crypto.randomUUID();
      webSocket.send(word);
      const answer = await until(() =>
        Promise.resolve(heard.find((h: string) => h.startsWith(word)))
      );
      return answer.slice(word.length + 6);
    };

    /** A busy machine can renew late; an identity that is not renewed never comes back. */
    const works = (s: Open) =>
      until(async () => await ask(s) === `${s.name}@${s.tenant}` || undefined);

    const stays = await open("stays");
    // Its handle ends as a cookie session's does, while the session goes on.
    const cookie = await open("cookie", { accessUntil: Date.now() + 1500 });
    // Nobody can say whether this one stands: its engine-auth does not answer.
    const unknown = await open("unknown", { accessExp: Math.floor(Date.now() / 1000) + 7 });
    const revoked = await open("revoked");
    const deleted = await open("deleted");
    const bob = await open("bob");
    const left = await open("left");
    const suspended = await open("tom", {}, "gone");
    // Not a session Zenith can look at again: nothing renews it.
    const plain: Open = await w.as("plain", "acme", async () => {
      const { webSocket } = await w.cell("BOUND", "plain").fetch("http://c/", {
        headers: { upgrade: "websocket" },
      });
      const heard: string[] = [];
      webSocket.addEventListener("message", (e: Any) => heard.push(e.data));
      webSocket.accept();
      return { name: "plain", tenant: "acme", get: () => ({ webSocket, heard }) } as Any;
    });
    const all = [stays, cookie, revoked, deleted, bob, left, suspended];
    for (const s of all) await works(s);

    // Twice the life of an identity, and more.
    await sleep(IDENTITY_MS * 2.2);
    for (const s of all) await works(s);
    assertEquals(await ask(plain), "212");

    await w.db.collection("_Session").deleteOne({ sub: "revoked" });
    await w.db.collection("_User").deleteOne({ _id: "deleted" } as Any);
    await w.as(null, null, async () => {
      const [role] = await Zen.DB.find("_Role", { where: { name: "editor" } }, {
        useMasterKey: true,
      });
      await Zen.DB.delete("_Role", role.objectId, { useMasterKey: true });
    });
    await w.db.collection("_TenantMember").deleteOne({ userId: "left" });
    // By each engine: one keeps what it read of a customer for up to 30 s.
    for (const e of w.engines) await e.tenantManager.updateTenant("gone", { status: "suspended" });
    const ended = [
      [revoked, 4001, "The session of this WebSocket has ended.", 209, 401],
      [deleted, 4001, "The session of this WebSocket has ended.", 209, 401],
      [bob, 4003, "Your roles have changed.", 119, 403],
      [left, 4003, "Your place in this tenant has changed.", 119, 403],
      [suspended, 4003, "This tenant is suspended.", 119, 403],
    ] as const;
    for (const [s, code, reason, error, httpStatus] of ended) {
      assertEquals(await until(() => Promise.resolve(s.get().closed)), [code, reason], s.name);
      // The cell hears it too, and why its `env` does not answer any more.
      const seen = await until(() =>
        w.as("ana", "acme", () => w.cell("BOUND", `s-${s.name}`).closed())
      );
      assertEquals([seen.code, seen.reason], [code, reason]);
      assertEquals([seen.env.code, seen.env.httpStatus, seen.env.message], [
        ...[error, httpStatus, reason],
      ]);
    }
    // Without an answer the socket is left open, and the identity ends when its time comes.
    await until(async () => await ask(unknown) === "212" || undefined);
    assertEquals(unknown.get().closed, undefined);
    await works(stays);
    await works(cookie);
    for (const s of [stays, cookie, unknown, plain]) s.get().webSocket.close();
  },
  {
    features: { multiTenant: true },
    engineAuth: {
      ...{ url: "http://127.0.0.1:9", issuer: "http://127.0.0.1:9", audience: "https://z.test" },
      ...{ clientId: "zenith", sessionKey: btoa(SESSION_KEY) },
    },
    cells: { identityMs: IDENTITY_MS },
  },
);

both(
  "cells.limits: one count for every engine, a clear error, and metrics that name no cell",
  async (w) => {
    // The whole test in one minute: that is the window.
    const left = 60_000 - Date.now() % 60_000;
    if (left < 15_000) await sleep(left);
    const [one, two] = w.engines.map((e) => (name: string, binding = "BOUND") =>
      e.cells.namespace(binding).getByName(name)
    );
    const refusal = async (p: Promise<unknown>) => {
      const e = await assertRejects(() => p) as Any;
      return [e.code, e.httpStatus ?? e.status, e.message.replace(/\d+ s\.$/, "N s.")];
    };
    await w.as("ana", "acme", async () => {
      // Each cell takes three, whichever engine asks. What a cell asks another does not count.
      assertEquals([await one("a").echo(1), await two("a").echo(2)], [1, 2]);
      assertEquals(await one("a").peer("whoSlow", 0), "ana@acme");
      const mine = "The request limit of a cell of BOUND is 3 per minute; try again in N s.";
      assertEquals(await refusal(two("a").echo(4)), [155, 429, mine]);
      assertEquals(await refusal(one("a").fetch("http://c/")), [155, 429, mine]);
      // The class takes six, and the two refused above are not among them.
      await assertRejects(() => two("b").throws(), Error, "on purpose");
      assertEquals([await one("b").echo(5), await two("c").echo(6)], [5, 6]);
      const all = "The request limit of all the cells of BOUND is 6 per minute; try again in N s.";
      assertEquals(await refusal(one("d").echo(7)), [155, 429, all]);
      // Another class has its own, or none. Code of Zenith that a cell runs counts, and the cell gets the error.
      const seen = await one("s", "SERVER").tryUse("FUNCTIONS", "run", "ask-bound");
      assertEquals([seen.code, seen.httpStatus], [155, 429]);
    });
    // Over HTTP too.
    const r = await w.engines[0]["cells-routes"].find((x: Any) => x.path.includes("/rpc/"))
      .handler(
        new Request("http://z/zen/cells/BOUND/a/rpc/echo", { method: "POST", body: "{}" }),
      );
    assertEquals([r.status, (await r.json()).code], [429, 155]);

    const counted: Record<string, number> = {};
    for (const e of w.engines) {
      const { counters, histograms } = e["metric-registry"].snapshot();
      for (const { name, labels, value } of counters) {
        if (name !== "zenith_cells_requests_total") continue;
        const key = `${labels.class} ${labels.kind} ${labels.result}`;
        counted[key] = (counted[key] ?? 0) + value;
        assertEquals(Object.keys(labels).sort(), ["class", "kind", "result"]);
      }
      const times = histograms.filter((h: Any) =>
        h.name === "zenith_cells_request_duration_seconds"
      );
      assert(times.length > 0 && times.every((h: Any) => Object.keys(h.labels).join() === "class"));
    }
    assertEquals(counted, {
      ...{ "BOUND rpc ok": 5, "BOUND rpc error": 1, "BOUND rpc limited": 4 },
      ...{ "BOUND fetch limited": 1, "SERVER rpc ok": 1 },
    });
  },
  { cells: { limits: { BOUND: { requestsPerMinute: 6, requestsPerMinutePerCell: 3 } } } },
);

both("an agent's session keeps the conversation and its user", async (w) => {
  const made = await w.db.collection("ADKSession").insertOne({
    _id: "session0001" as Any,
    agentId: "parity",
    userId: { __type: "Pointer", className: "_User", objectId: "ana" },
  } as Any);
  assert(made.acknowledged);
  const run = () =>
    w.as("ana", "acme", () => Zen.Agents.run("parity", "hi", { sessionId: "session0001" }));
  w.llm.answer({
    model: "m",
    choices: [{
      index: 0,
      finish_reason: "tool_calls",
      message: {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: "whoami", arguments: "{}" } }],
      },
    }],
  }, say("hello ana"));
  assertEquals((await run()).finalAnswer, "hello ana");
  const tool = w.llm.received.at(-1)!.body.messages.at(-1);
  assertEquals(JSON.parse(tool.content), { user: "ana", store: "ana" });
  // The run had two model calls, and two a day is the limit.
  await assertRejects(run, Error, "Too many requests");
});

const contents = async (w: World): Promise<string[]> => {
  try {
    return Array.from(Deno.readDirSync(`${w.dir}/files`), (f) => f.name);
  } catch {
    return await Promise.resolve([]);
  }
};

both("env.<R2>: put, get, head, delete, ranges, conditions and metadata", async (w) => {
  const c = w.cell("DATA", "r2");
  const r2 = (method: string, ...args: unknown[]) =>
    w.as("ana", "acme", () => c.r2("FILES", method, ...args));
  const value = async (method: string, ...args: unknown[]) => {
    const r = await r2(method, ...args);
    assert("value" in r, JSON.stringify(r));
    return r.value;
  };
  const fails = async (method: string, ...args: unknown[]) => {
    const { name, code, message } = await r2(method, ...args);
    assertEquals(name, "CellError", message);
    return [code, message];
  };
  const expiry = new Date("2027-01-02T03:04:05Z");
  const put = await value("put", "a/é.txt", "hello world", {
    httpMetadata: { contentType: "text/plain", cacheExpiry: expiry },
    customMetadata: { "a.b": "1", $c: "2" },
    sha256: "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
  });
  assertEquals([put.key, put.size, put.etag], [
    ...["a/é.txt", 11, "5eb63bbbe01eeed093cb22bb8f5acdc3"],
  ]);
  assertEquals(put.httpEtag, `"${put.etag}"`);
  assert(put.uploaded instanceof Date && Math.abs(Date.now() - put.uploaded.getTime()) < 60_000);
  assertEquals(Object.keys(put.checksums), ["md5", "sha256"]);
  assertEquals(put.customMetadata, { "a.b": "1", $c: "2" });
  assertEquals(put.headers, { "content-type": "text/plain", expires: expiry.toUTCString() });
  assertEquals(await value("head", "a/é.txt"), put);
  const got = await value("get", "a/é.txt");
  assertEquals([got.text, got.isStream, got.used, got.range, got.version], [
    ...["hello world", true, true, { offset: 0, length: 11 }, put.version],
  ]);
  assertEquals([await value("get", "nope"), await value("head", "nope")], [null, null]);

  // Ranges.
  const range = async (range: unknown) => {
    const o = await value("get", "a/é.txt", { range });
    return [o.text, o.range.offset, o.range.length];
  };
  assertEquals(await range({ offset: 6 }), ["world", 6, 5]);
  assertEquals(await range({ offset: 1, length: 3 }), ["ell", 1, 3]);
  assertEquals(await range({ length: 100 }), ["hello world", 0, 11]);
  assertEquals(await range({ suffix: 4 }), ["orld", 7, 4]);
  for (const range of [{ offset: 11 }, { suffix: 0 }, { offset: -1 }]) {
    const [code, message] = await fails("get", "a/é.txt", { range });
    assert(code === "bad_request" && message.endsWith("(10039)"), message);
  }
  assertEquals(
    (await fails("get", "a/é.txt", { range: { suffix: 1, offset: 1 } }))[0],
    "bad_request",
  );
  const byHeaders = async (headers: Record<string, string>) =>
    (await w.as("ana", "acme", () => c.r2Headers("a/é.txt", headers))).value;
  assertEquals((await byHeaders({ range: "bytes=0-4" })).text, "hello");
  assertEquals((await byHeaders({ range: "lines=1" })).text, "hello world");
  const notModified = await byHeaders({ "if-none-match": `W/"${put.etag}"` });
  assertEquals([notModified.etag, notModified.text], [put.etag, undefined]);
  assertEquals(
    (await byHeaders({ "if-modified-since": put.uploaded.toUTCString() })).text,
    undefined,
  );
  assertEquals((await byHeaders({ "if-match": '"other"' })).text, undefined);

  // Conditions: the object of `get` without its body, and a `put` that is not done.
  assertEquals((await value("get", "a/é.txt", { onlyIf: { etagMatches: "x" } })).text, undefined);
  assertEquals(
    (await value("get", "a/é.txt", { onlyIf: { etagMatches: put.etag } })).text,
    "hello world",
  );
  const past = new Date(Date.now() - 3600_000);
  assertEquals(
    (await value("get", "a/é.txt", { onlyIf: { uploadedBefore: past } })).text,
    undefined,
  );
  assertEquals(await value("put", "a/é.txt", "no", { onlyIf: { etagDoesNotMatch: "*" } }), null);
  assertEquals(await value("put", "new", "no", { onlyIf: { etagMatches: "*" } }), null);
  assertEquals((await value("put", "new", "yes", { onlyIf: { etagDoesNotMatch: "*" } })).size, 3);
  // One of many writers creates the key.
  const many = await Promise.all(
    Array.from(
      { length: 8 },
      (_, i) => value("put", "race", `w${i}`, { onlyIf: { etagDoesNotMatch: "*" } }),
    ),
  );
  assertEquals(many.filter((o) => o !== null).length, 1);
  await Promise.all(Array.from({ length: 8 }, (_, i) => value("put", "race", `v${i}`)));
  assert((await value("get", "race")).text.startsWith("v"));

  // What is not there is said, never ignored.
  assertEquals((await fails("get", "new", { ssecKey: "k" }))[0], "unsupported");
  assertEquals(
    (await fails("put", "new", "x", { storageClass: "InfrequentAccess" }))[0],
    "unsupported",
  );
  assertEquals((await fails("put", "new", "x", { nope: 1 }))[0], "bad_request");
  assertEquals((await fails("put", "new", "x", { customMetadata: { a: 1 } }))[0], "bad_request");
  assertEquals(
    (await fails("put", "new", "x", { customMetadata: { a: "x".repeat(9000) } }))[0],
    "bad_request",
  );
  assert((await fails("put", "new", "x", { md5: "00" }))[1].endsWith("(10037)"));
  assertEquals(
    (await fails("get", "new", { onlyIf: { etagMatches: put.httpEtag } }))[0],
    "bad_request",
  );
  for (const key of ["", "x".repeat(1025), "\ud800", undefined]) {
    assertEquals((await fails("head", key))[0], "bad_request");
  }
  assertEquals((await value("get", "new")).text, "yes");
  const text = async (how: string) => {
    const r = await w.as("ana", "acme", () => c.r2Put("kind", how));
    return r.value ? (await value("get", "kind")).text : r.name;
  };
  assertEquals(await Promise.resolve(text("blob")), "blob");
  assertEquals([await text("view"), await text("nothing"), await text("number")], [
    "hi",
    "",
    "TypeError",
  ]);
  assertEquals((await w.as("ana", "acme", () => c.r2Put("kind", "headers"))).value.headers, {
    ...{ "cache-control": "no-cache", "content-type": "text/plain" },
  });

  await value("delete", "a/é.txt");
  await value("delete", ["new", "race", "kind", "never there"]);
  assertEquals((await value("list")).objects, []);
  // Every content that was replaced, refused or deleted is gone from the storage.
  assertEquals(await contents(w), []);
});

both("env.<R2>: list by prefix, delimiter, pages and metadata", async (w) => {
  const c = w.cell("DATA", "list");
  const list = async (options?: unknown) => {
    const r = await w.as("ana", "acme", () => c.r2("FILES", "list", options));
    if (!r.value) return [r.code];
    const { objects, delimitedPrefixes, truncated, cursor } = r.value;
    assertEquals(truncated, cursor !== undefined);
    return [objects.map((o: Any) => o.key), delimitedPrefixes, cursor, objects];
  };
  const keys = [
    "a",
    "a/1",
    "a/2",
    "a/b/3",
    "a0",
    "b/1",
    "\u{ffff}",
    "\u{1f600}",
    "2026-01-01T00:00:00.000Z",
  ];
  await w.as("ana", "acme", async () => {
    for (const key of keys) {
      await c.r2("FILES", "put", key, key, {
        ...{ customMetadata: { k: "v" }, httpMetadata: { contentType: "text/plain" } },
      });
    }
  });
  // In the order of the UTF-8 bytes, not of UTF-16.
  const all = [
    "2026-01-01T00:00:00.000Z",
    "a",
    "a/1",
    "a/2",
    "a/b/3",
    "a0",
    "b/1",
    "\u{ffff}",
    "\u{1f600}",
  ];
  const [found, none, , objects] = await list();
  assertEquals([found, none], [all, []]);
  assertEquals([objects[0].httpMetadata, objects[0].customMetadata], [undefined, undefined]);
  const [, , , full] = await list({ include: ["httpMetadata", "customMetadata"], limit: 1 });
  assertEquals([full[0].httpMetadata, full[0].customMetadata], [{ contentType: "text/plain" }, {
    k: "v",
  }]);
  assertEquals((await list({ prefix: "a/" }))[0], ["a/1", "a/2", "a/b/3"]);
  assertEquals((await list({ delimiter: "/" })).slice(0, 2), [
    ["2026-01-01T00:00:00.000Z", "a", "a0", "\u{ffff}", "\u{1f600}"],
    ["a/", "b/"],
  ]);
  assertEquals((await list({ delimiter: "/", prefix: "a/" })).slice(0, 2), [["a/1", "a/2"], [
    "a/b/",
  ]]);
  assertEquals((await list({ startAfter: "a0" }))[0], ["b/1", "\u{ffff}", "\u{1f600}"]);
  for (const options of [{}, { delimiter: "/" }, { prefix: "a" }]) {
    const [whole, groups] = await list(options);
    for (const limit of [1, 2, 3]) {
      const got: unknown[][] = [[], []];
      let cursor: unknown;
      do {
        const page = await list({ ...options, limit, cursor });
        assert(page[0].length + page[1].length <= limit);
        got[0].push(...page[0]);
        got[1].push(...page[1]);
        cursor = page[2];
      } while (cursor);
      assertEquals(got, [whole, groups], JSON.stringify([options, limit]));
    }
  }
  for (
    const bad of [{ limit: 0 }, { limit: 1001 }, { cursor: "x" }, { include: ["x"] }, { foo: 1 }]
  ) {
    assertEquals(await list(bad), ["bad_request"], JSON.stringify(bad));
  }
});

both("env.<R2>: each bucket, customer and prefix apart", async (w) => {
  const c = w.cell("DATA", "apart"), part = w.cell("PART", "apart");
  const r2 = (tenant: string | null, bucket: string, method: string, ...args: unknown[]) =>
    w.as("ana", tenant, () => c.r2(bucket, method, ...args));
  await r2("acme", "FILES", "put", "k", "acme's");
  await r2(null, "FILES", "put", "k", "the app's");
  await r2("acme", "OTHER", "put", "k", "the other bucket's");
  assertEquals((await r2("acme", "FILES", "get", "k")).value.text, "acme's");
  assertEquals((await r2(null, "FILES", "get", "k")).value.text, "the app's");
  // A key is a text: no path leaves the space of its customer.
  const tricks = [
    ...["../acme/k", "..%2Facme%2Fk", "../../acme/FILES/k", "/k", "k\0", '","acme","FILES"]\0k'],
    ...["acme:FILES/k", "%00", ".."],
  ];
  for (const key of tricks) {
    assertEquals((await r2("other", "FILES", "get", key)).value, null, key);
    await r2("other", "FILES", "put", key, "other's");
    assertEquals((await r2("other", "FILES", "get", key)).value.text, "other's", key);
  }
  assertEquals((await r2("other", "FILES", "list")).value.objects.length, tricks.length);
  assertEquals((await r2("acme", "FILES", "list")).value.objects.length, 1);
  assertEquals((await r2("acme", "FILES", "get", "k")).value.text, "acme's");
  // An upload in parts belongs to its bucket, key and customer.
  const id = (await w.as("ana", "acme", () => c.r2Multipart("up", [3]))).value.uploadId;
  assertEquals(typeof id, "string");
  // No name of a customer is empty or a path.
  for (const tenant of ["", "..", "acme/FILES", "acme%2F"]) {
    const e = await w.as("ana", null, () =>
      zenithContext.run(
        { ...zenithContext.getStore(), tenantId: tenant } as ZenithContext,
        () => c.r2("FILES", "get", "k"),
      ));
    assertEquals([e.name, e.code], ["CellError", "bad_request"], tenant);
  }

  const mine = (method: string, ...args: unknown[]) =>
    w.as("ana", "acme", () => part.r2("FILES", method, ...args));
  assertEquals((await mine("put", "pub/x", "x")).value.key, "pub/x");
  assertEquals((await mine("get", "pub/x")).value.text, "x");
  assertEquals((await mine("list", { prefix: "pub/" })).value.objects.length, 1);
  for (
    const [method, ...args] of [
      ...[["get", "k"], ["head", "pub"], ["put", "k", "x"], ["delete", ["pub/x", "k"]], ["list"]],
      ...[["list", { prefix: "p" }], ["createMultipartUpload", "k"], ["get", "../pub/x"]],
    ] as Array<[string, ...unknown[]]>
  ) {
    const e = await mine(method, ...args);
    assertEquals([e.name, e.code, e.httpStatus], ["ZenithError", 119, 403], method);
  }
  assertEquals((await mine("get", "pub/x")).value.text, "x");
  // Cloud Code is the server: whole buckets, in the customer of the request.
  const own = Zen.Cells.env(w.appId).FILES as Any;
  assertEquals(await w.as("ana", "acme", async () => await (await own.get("k")).text()), "acme's");
  // A customer that leaves takes its objects and their contents, and nobody else's.
  const before = (await contents(w)).length;
  const erased = await w.app.engine.cells.eraseTenant("other");
  assertEquals(erased, { _CellObject: tricks.length });
  assertEquals(before - (await contents(w)).length, tricks.length);
  assertEquals((await r2("other", "FILES", "list")).value.objects, []);
  assertEquals((await r2("acme", "FILES", "get", "k")).value.text, "acme's");
});

both("env.<R2>: large contents are streamed, up to the limit, and in parts", async (w) => {
  const c = w.cell("DATA", "large");
  const ana = (fn: () => Promise<Any>) => w.as("ana", "acme", fn);
  // Larger than what a call without a content may carry.
  const size = 3 * MIB + 7;
  assertEquals((await ana(() => c.r2Large("large", size))).value, { size, read: size, wrong: 0 });
  const over = await ana(() => c.r2Large("large", 6 * MIB + 1));
  assertEquals([over.name, over.code, over.httpStatus], ["CellError", "storage_limit", 507]);
  // A source that breaks half way stores nothing, and the object is still the one before.
  const broken = await ana(() => c.r2Large("large", size, 2 * MIB));
  assert(broken.message, `a broken source must fail: ${JSON.stringify(broken)}`);
  assertEquals((await ana(() => c.r2("FILES", "head", "large"))).value.size, size);
  assertEquals(await until(async () => (await contents(w)).length === 1 || undefined), true);

  const PART = 5 * MIB;
  const made = (await ana(() =>
    c.r2Multipart("parts", [PART, PART, 10], "complete", { customMetadata: { a: "b" } })
  )).value;
  assertEquals([made.size, made.same, made.customMetadata], [2 * PART + 10, true, { a: "b" }]);
  assert(/^[0-9a-f]{32}-3$/.test(made.etag), made.etag);
  const edge = await ana(() =>
    c.r2Edge("parts", PART - 1, 2)
  );
  assertEquals(edge, new Uint8Array([(PART / 65536 - 1) % 251, 0]));
  assertEquals((await ana(() => c.r2Edge("parts", 2 * PART - 1, 11))).length, 11);
  const small = await ana(() => c.r2Multipart("small", [10, 10]));
  assert(small.message.endsWith("(10011)"), small.message);
  const uneven = await ana(() => c.r2Multipart("small", [PART, PART + 1, 1]));
  assert(uneven.message.endsWith("(10048)"), uneven.message);
  const late = await ana(() => c.r2Multipart("small", [10], "abort"));
  assertEquals([late.value.name, late.value.code], ["CellError", "not_found"]);
  assertEquals((await ana(() => c.r2("FILES", "head", "small"))).value, null);
  // The objects, and the parts of the two uploads that were neither completed nor aborted.
  assertEquals((await contents(w)).length, 1 + 3 + 2 + 3);
  // Those go when their time ends, with the next upload.
  await w.db.collection("_CellObjectUpload").updateMany({ expiresAt: { $exists: true } }, {
    $set: { expiresAt: 1 },
  });
  await ana(() => c.r2Multipart("small", [1]));
  assertEquals((await contents(w)).length, 1 + 3 + 1);
  assertEquals(await w.db.collection("_CellObjectUpload").countDocuments({}), 0);
});

both("env.<D1>: statements, values, batch as one transaction and errors", async (w) => {
  const c = w.cell("DATA", "sql");
  const as = (fn: () => Promise<Any>) => w.as("ana", "acme", fn);
  const ok = async (work: Promise<Any>) => {
    const r = await work;
    assert("value" in r, JSON.stringify(r));
    return r.value;
  };
  const d1 = (method: string, sql: string, params?: unknown[], ...args: unknown[]) =>
    ok(as(() => c.d1("SQL", method, sql, params, ...args)));
  const fails = async (work: () => Promise<Any>) => {
    const { name, code, message } = await as(work);
    assertEquals([name, code], ["CellError", "bad_request"], message);
    return message;
  };
  const made = await ok(as(() =>
    c.d1Call(
      "SQL",
      "exec",
      "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT UNIQUE, n REAL, b BLOB)\n\n" +
        "CREATE TABLE child (id INTEGER PRIMARY KEY, t INTEGER REFERENCES t(id))\n",
    )
  ));
  assertEquals([made.count, typeof made.duration], [2, "number"]);
  const insert = await d1("run", "INSERT INTO t (a, n, b) VALUES (?, ?, ?)", [
    ...["é", 1.5, new Uint8Array([1, 2])],
  ]);
  assertEquals([insert.success, insert.results], [true, []]);
  const { changes, last_row_id, changed_db, served_by, size_after } = insert.meta;
  assertEquals([changes, last_row_id, changed_db, served_by], [1, 1, true, "zenith"]);
  assert(size_after > 0);
  const row = { id: 1, a: "é", n: 1.5, b: [1, 2] };
  const all = await d1("all", "SELECT * FROM t WHERE a = ?1 OR a = ?1", ["é"]);
  assertEquals([all.results, all.meta.changes, all.meta.changed_db], [[row], 0, false]);
  assertEquals(await d1("first", "SELECT * FROM t"), row);
  assertEquals(await d1("first", "SELECT * FROM t", [], "n"), 1.5);
  assertEquals(await d1("first", "SELECT * FROM t WHERE id = 9"), null);
  assertEquals(await d1("raw", "SELECT id, a FROM t"), [[1, "é"]]);
  assertEquals(await d1("raw", "SELECT id, id + 1 AS id FROM t", [], { columnNames: true }), [
    ...[["id", "id"], [1, 2]],
  ]);
  assertEquals(await d1("raw", "SELECT ?, ?, ?, typeof(?)", [true, false, null, 1.5]), [
    ...[[1, 0, null, "real"]],
  ]);
  assertEquals(await d1("raw", "SELECT hex(?)", [new Uint8Array([171, 1]).buffer]), [["AB01"]]);
  assertEquals((await d1("run", "INSERT INTO t (a) VALUES ('r') RETURNING id, a")).results, [
    { id: 2, a: "r" },
  ]);

  // One that fails: none is done.
  const both = await fails(() =>
    c.d1Batch("SQL", [["INSERT INTO t (a) VALUES (?)", "x"], ["INSERT INTO t (a) VALUES (?)", "é"]])
  );
  assert(both.startsWith("D1_ERROR: UNIQUE constraint failed: t.a"), both);
  assertEquals(await d1("first", "SELECT count(*) AS n FROM t", [], "n"), 2);
  const batch = await ok(
    as(() =>
      c.d1Batch("SQL", [["INSERT INTO t (a) VALUES (?)", "x"], ["SELECT count(*) AS n FROM t"]])
    ),
  );
  assertEquals(batch.map((r: Any) => r.results), [[], [{ n: 3 }]]);
  assertEquals(await ok(as(() => c.d1Batch("SQL", []))), []);
  // Nor does a statement end the transaction of the batch.
  for (const end of ["COMMIT", "/* x */ ROLLBACK", "SAVEPOINT a", "BEGIN"]) {
    await fails(() => c.d1Batch("SQL", [["INSERT INTO t (a) VALUES ('no')"], [end]]));
  }
  assertEquals(await d1("first", "SELECT count(*) AS n FROM t WHERE a = 'no'", [], "n"), 0);
  // exec() stops at the line that fails, and the ones before stay.
  const line = await fails(() =>
    c.d1Call(
      "SQL",
      "exec",
      "INSERT INTO t (a) VALUES ('l1')\nNOPE\nINSERT INTO t (a) VALUES ('l3')",
    )
  );
  assert(line.startsWith("D1_EXEC_ERROR: Error in line 2: NOPE"), line);
  assertEquals(await d1("raw", "SELECT a FROM t WHERE a LIKE 'l_'"), [["l1"]]);

  const wrong = (sql: string, params?: unknown[], method = "run", ...args: unknown[]) =>
    fails(() => c.d1("SQL", method, sql, params, ...args));
  assertEquals(await wrong("SELECT * FROM nope"), "D1_ERROR: no such table: nope");
  assert((await wrong("INSERT INTO child (t) VALUES (99)")).includes("FOREIGN KEY constraint"));
  await wrong("SELECT ?, ?", [1]);
  await wrong("SELECT ?", [1, 2]);
  await wrong("");
  await wrong(`SELECT '${"x".repeat(100_000)}'`);
  await wrong(`SELECT ${Array(101).fill("?").join()}`, Array(101).fill(1));
  for (const own of ["ATTACH 'x' AS y", "PRAGMA journal_mode = DELETE", "SELECT * FROM _cf_KV"]) {
    await wrong(own);
  }
  for (const value of [{ a: 1 }, 1n, ["x"], undefined]) {
    assert((await wrong("SELECT ?", [value])).startsWith("D1_TYPE_ERROR"));
  }
  assert((await wrong("SELECT 1 AS a", [], "first", "b")).startsWith("D1_COLUMN_NOTFOUND"));
  assert((await wrong("SELECT ?", ["x".repeat(1_000_000)])).includes("1 MB"));
  // An answer that is too large is not done half way: the write is not there either.
  const large = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000) ";
  assert(
    (await wrong(
      `${large}INSERT INTO t (a) SELECT 'big' || x || hex(zeroblob(400)) FROM c RETURNING a`,
    ))
      .includes("1 MiB"),
  );
  assertEquals(await d1("first", "SELECT count(*) AS n FROM t WHERE a LIKE 'big%'", [], "n"), 0);
  for (const method of ["withSession", "dump"]) {
    const { name, code } = await as(() => c.d1Call("SQL", method));
    assertEquals([name, code], ["CellError", "unsupported"]);
  }
});

both("env.<D1>: each database and customer apart, with one writer for every replica", async (w) => {
  const c = w.cell("DATA", "one"), part = w.cell("PART", "two");
  const d1 = (
    tenant: string | null,
    name: string,
    method: string,
    sql: string,
    params?: unknown[],
  ) => w.as("ana", tenant, () => c.d1(name, method, sql, params));
  const TABLE = "CREATE TABLE IF NOT EXISTS n (v)";
  for (const tenant of ["acme", "other", null]) {
    for (const name of ["SQL", "SQL2"]) {
      await d1(tenant, name, "run", TABLE);
      await d1(tenant, name, "run", "INSERT INTO n VALUES (?)", [`${tenant} ${name}`]);
    }
  }
  for (const tenant of ["acme", "other", null]) {
    for (const name of ["SQL", "SQL2"]) {
      const { value } = await d1(tenant, name, "raw", "SELECT v FROM n");
      assertEquals(value, [[`${tenant} ${name}`]]);
    }
  }
  // Two classes with the grant share the database; without it, nothing: neither the binding nor its cell.
  const shared = await w.as("ana", "acme", () => part.d1("SQL2", "raw", "SELECT v FROM n"));
  assertEquals(shared.value, [["acme SQL2"]]);
  const names: string[] = await w.as("ana", "acme", () => part.names());
  assert(!names.includes("SQL") && !names.some((n) => n.startsWith("__Zenith")), names.join());
  for (const tenant of ["", "..", "acme:SQL", "acme%3ASQL"]) {
    const e = await w.as("ana", null, () =>
      zenithContext.run(
        { ...zenithContext.getStore(), tenantId: tenant } as ZenithContext,
        () => c.d1("SQL", "raw", "SELECT v FROM n"),
      ));
    assertEquals([e.name, e.code], ["CellError", "bad_request"], tenant);
  }
  // Writers at once, from several cells: none is lost.
  await Promise.all(
    Array.from(
      { length: 30 },
      (_, i) =>
        w.as(
          "ana",
          "acme",
          () => w.cell("DATA", `w${i % 5}`).d1("SQL", "run", "UPDATE n SET v = v || '.'"),
        ),
    ),
  );
  const { value } = await d1("acme", "SQL", "first", "SELECT v FROM n");
  assertEquals(value.v, `acme SQL${".".repeat(30)}`);
  // Cloud Code, in the customer of the request.
  const own = Zen.Cells.env(w.appId).SQL2 as Any;
  assertEquals(
    await w.as("ana", "other", () => own.prepare("SELECT v FROM n").first("v")),
    "other SQL2",
  );

  assertEquals(await w.app.engine.cells.eraseTenant("acme"), { _CellData: 2 });
  assert((await d1("acme", "SQL", "raw", "SELECT v FROM n")).message.includes("no such table"));
  assertEquals((await d1("other", "SQL", "raw", "SELECT v FROM n")).value, [["other SQL"]]);
});

const marks = async (w: World, tenantId?: string) =>
  (await w.db.collection("FlowMark").find(tenantId ? { tenantId } : {}).sort({ key: 1 }).toArray())
    .map((m) => m.key as string);
const ended = async (instance: Any, status = "complete", ms = 20_000) => {
  let last: Any;
  try {
    return await until(async () => {
      last = await instance.status();
      return last.status === status ? last : undefined;
    }, ms);
  } catch {
    throw new Error(`not ${status}: ${JSON.stringify(last)}`);
  }
};

both("env.<WORKFLOW>: steps, retries, sleeps and events", async (w) => {
  const as = (fn: () => Promise<Any>) => w.as("ana", "acme", fn);
  const flow = Zen.Cells.workflow("FLOW", w.appId) as Any;
  const started = Date.now();
  const basic = await as(() => flow.create({ id: "one", params: { what: "basic", tag: "one" } }));
  await as(() => ended(basic, "waiting"));
  const { output, rollback } = await as(() => ended(basic));
  assert(Date.now() - started >= 2000, "the sleep lasts");
  assertEquals([rollback, output], [null, {
    ...{ isDate: true, list: ["same name 1 1", "same name 2 1", "same name 3 1"] },
    ...{ a: "one a", b: "one b", all: "one all", id: "one" },
  }]);
  // Each step once, although run() started again after the sleep, and in the customer that created it.
  assertEquals(await marks(w, "acme"), ["one a", "one all", "one b"]);

  const event = await as(() => flow.create({ params: { x: [new Date(1), 2n] } }));
  assert(/^[0-9a-f-]{36}$/.test(event.id));
  assertEquals((await as(() => ended(event))).output, {
    ...{ payload: { x: [new Date(1), 2n] }, timestamp: true, instanceId: event.id },
    workflowName: "FLOW",
  });

  const retry = await as(() => flow.create({ params: { what: "retry", tag: "r" } }));
  const got = (await as(() => ended(retry))).output;
  assertEquals([got.third, got.delays], [[3, "10 minutes", 2], [[1, "x"]]]);
  assertEquals(got.caught, [
    ["TypeError", "attempt 3"],
    ["NonRetryableError", "attempt 1"],
    ["WorkflowTimeoutError", "it took longer than 50 ms"],
    ["Error", "x"],
    ["CellError", 'what the step "too large" gives is larger than 1 MiB'],
    [
      "CellError",
      'what the step "a stream" gives: a stream cannot be kept; put it in an R2 bucket',
    ],
    ...[["rollback", "unsupported"], ["option", "unsupported"], ["name", "bad_request"]],
    ...[["duration", "bad_request"], ["past", "bad_request"], ["type", "bad_request"]],
  ]);
  assertEquals((await marks(w)).filter((k) => k.startsWith("r ")), ["r 1", "r 2", "r 3"]);

  const events = await as(() => flow.create({ id: "ev", params: { what: "events" } }));
  await as(() => ended(events, "waiting"));
  await as(() => events.sendEvent({ type: "go", payload: { n: 1 } }));
  // This one arrives while nobody waits for it, and is kept.
  await as(() => events.sendEvent({ type: "go", payload: 2 }));
  const heard = (await as(() => ended(events))).output;
  assertEquals([heard.first.payload, heard.first.type, heard.late, heard.second], [
    ...[{ n: 1 }, "go", "WorkflowTimeoutError", 2],
  ]);
  assert(heard.first.timestamp instanceof Date);

  const fails = await as(() => flow.create({ params: { what: "fails" } }));
  assertEquals(await as(() => ended(fails, "errored")), {
    ...{ status: "errored", error: { name: "RangeError", message: "it broke" }, rollback: null },
  });
});

both("env.<WORKFLOW>: create, pause, resume, restart, terminate and delete", async (w) => {
  const s = w.cell("STARTER", "s");
  const as = (fn: () => Promise<Any>, tenant: string | null = "acme") => w.as("ana", tenant, fn);
  const ok = async (...args: unknown[]) => {
    const r = await as(() => s.flow(...args));
    assert("value" in r, JSON.stringify([args, r]));
    return r.value;
  };
  const fails = async (text: string, ...args: unknown[]) => {
    const r = await as(() => s.flow(...args));
    assert(r.name === "CellError" && r.message.includes(text), JSON.stringify([args, r]));
  };
  const status = (id: string, wanted: string) =>
    until(async () => (await ok("status", id)).status === wanted || undefined, 20_000);
  const letGo = (tag: string) =>
    w.db.collection("FlowMark").insertOne({ key: `${tag} go`, tenantId: "acme" } as Any);
  const mine = async (tag: string) => (await marks(w)).filter((k) => k.startsWith(`${tag} `));

  assertEquals(await ok("create", { id: "p", params: { what: "slow", tag: "p" } }), "p");
  await fails("(instance.already_exists)", "create", { id: "p" });
  await until(async () => (await mine("p")).includes("p slow 1") || undefined);
  // The step it has started ends; the next one does not start.
  await ok("pause", "p");
  assertEquals((await ok("status", "p")).status, "waitingForPause");
  await letGo("p");
  await status("p", "paused");
  await sleep(500);
  assertEquals(await mine("p"), ["p before", "p go", "p slow 1"]);
  await ok("resume", "p");
  await status("p", "complete");
  assertEquals(await mine("p"), ["p after", "p before", "p go", "p slow 1"]);
  await fails("resume(): the instance is complete", "resume", "p");
  await fails("terminate(): the instance is complete", "terminate", "p");
  await fails("sendEvent(): the instance is complete", "sendEvent", "p", { type: "x" });
  // From a step: the ones before keep what they gave.
  await fails("no step", "restart", "p", { from: { name: "nope" } });
  await ok("restart", "p", { from: { name: "slow" } });
  await status("p", "complete");
  assertEquals(await mine("p"), [
    ...["p after", "p after", "p before", "p go", "p slow 1", "p slow 1"],
  ]);
  await ok("restart", "p");
  await status("p", "complete");
  assertEquals((await mine("p")).filter((k) => k === "p before").length, 2);

  // Terminated in the middle of a step: what comes after never runs.
  await ok("create", { id: "t", params: { what: "slow", tag: "t" } });
  await until(async () => (await mine("t")).includes("t slow 1") || undefined);
  await fails("rollback", "terminate", "t", { rollback: true });
  await ok("terminate", "t");
  assertEquals((await ok("status", "t")).status, "terminated");
  await letGo("t");
  await sleep(500);
  assertEquals(await mine("t"), ["t before", "t go", "t slow 1"]);

  await ok("delete", "t");
  await fails("(instance.not_found)", "get", "t");
  const batch = await ok("createBatch", {
    instances: [{ id: "b1" }, { id: "p" }, { id: "b1" }, { id: "b2", params: { x: 1 } }],
  });
  assertEquals([batch.created, batch.errors.map((e: Any) => [e.index, e.id, e.code])], [
    ...[["b1", "b2"], [[1, "p", 10405], [2, "b1", 10415]]],
  ]);
  assertEquals((await ok("createBatch", { count: 2 })).created.length, 2);
  assertEquals(await ok("createBatch", [{ id: "b1" }, { id: "b3" }]), ["b3"]);
  const gone = await ok("deleteBatch", ["b1", "nope"]);
  assertEquals([gone.deleted, gone.errors[0].id], [[{ id: "b1" }], "nope"]);

  for (const id of ["", "-a", "..", "a/b", "a%2Fb", "x".repeat(101), "a:b"]) {
    await fails("(instance.invalid_id)", "get", id);
    await fails("(instance.invalid_id)", "create", { id });
  }
  await fails("(body)", "create", { schedule: { cron: "x", scheduledTime: 1 } });
  await fails("(body)", "create", { retention: { successRetention: "31 days" } });
  await fails("(body)", "createBatch", { instances: [] });
  await fails("subscribe", "subscribe", "p");

  // Another customer, or none, does not see them; a class without the grant has no binding.
  for (const tenant of ["other", null]) {
    const r = await as(() => s.flow("get", "p"), tenant);
    assert(r.message?.includes("(instance.not_found)"), JSON.stringify(r));
  }
  assertEquals((await as(() => s.flow("create", { id: "p" }), "other")).value, "p");
  assertEquals((await as(() => w.cell("STRANGER", "s").flow("get", "p"))).name, "TypeError");
  // What is left goes with the customer: p, b2, b3 and the two of `count`.
  assertEquals(await w.app.engine.cells.eraseTenant("acme"), { _CellData: 5 });
  await fails("(instance.not_found)", "get", "p");
  assertEquals((await as(() => s.flow("get", "p"), "other")).value, "p");
});

both(
  "cron triggers fire once with two replicas",
  async (w) => {
    const at = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
    const expected = ["flow */1 * * * *", "scheduled * * * * *"];
    const fired = async () => {
      const all = (await marks(w)).filter((k) => k.includes(String(at)));
      return all.length >= 2 ? all : undefined;
    };
    await until(fired, 90_000);
    await sleep(2000);
    const all = (await fired())!;
    assertEquals(all.map((k) => k.slice(0, k.indexOf(` ${at}`))), expected);
    if (w.node) {
      const id = all[0].split(" ").at(-1)!;
      // As the server, without a customer: said here, not left to what the tests before leave in the process.
      const { output } = await w.as(
        null,
        null,
        async () => ended(await Zen.Cells.workflow("FLOW", w.appId).get(id)),
      );
      assertEquals(output.schedule, { cron: "*/1 * * * *", scheduledTime: at });
    }
  },
  { cells: { crons: { FLOW: ["*/1 * * * *"], TICKER: ["* * * * *"] } } },
);

onWorkerd("a customer whose cells left the project is not deleted by halves", async (w) => {
  const as = (tenant: string, fn: () => Promise<Any>) => w.as("ana", tenant, fn);
  const env = Zen.Cells.env(w.appId) as Any;
  await as("sql", () => env.SQL.exec("CREATE TABLE t (v)"));
  await as("flow", () => env.FLOW.create({ id: "x" }));
  const erase = (tenant: string) => w.app.engine.cells.eraseTenant(tenant);
  await w.crash({ grants: { BOUND: ["kv:CACHE"] }, workflows: [] });
  for (const [tenant, what] of [["sql", "a d1: grant"], ["flow", "the workflow FLOW"]]) {
    const e = await assertRejects(() => erase(tenant), Error, what) as Any;
    assertEquals(e.code, "unsupported");
  }
  assertEquals(await w.db.collection("_CellData").countDocuments(), 2);
  await w.crash({ grants: {}, workflows: [] });
  await assertRejects(() => erase("sql"), Error, "a kv: grant");
  // With the project as it was, what they kept is there and is deleted.
  await w.crash({} as Any);
  assertEquals((await as("sql", () => env.SQL.prepare("SELECT v FROM t").all())).results, []);
  assertEquals([await erase("sql"), await erase("flow")], [{ _CellData: 1 }, { _CellData: 1 }]);
  await assertRejects(
    () => as("sql", () => env.SQL.exec("SELECT v FROM t")),
    Error,
    "no such table",
  );
});

onWorkerd("a workflow goes on after a crash, without the steps that finished", async (w) => {
  const as = (fn: () => Promise<Any>) => w.as("ana", "acme", fn);
  const flow = Zen.Cells.workflow("FLOW", w.appId);
  const own = await as(() => flow.create({ id: "c", params: { what: "slow", tag: "c" } }));
  await until(async () => (await marks(w)).includes("c slow 1") || undefined);
  await w.crash();
  await w.db.collection("FlowMark").insertOne({ key: "c go", tenantId: "acme" } as Any);
  await as(() => ended(own, "complete", 40_000));
  // The attempt that was cut is one that failed, and the step before it is not done again.
  assertEquals(await marks(w), ["c after", "c before", "c go", "c slow 1", "c slow 2"]);
});

onWorkerd(
  "a call that is cut is asked again and done once, whichever engine answers",
  async (w) => {
    const c = w.cell("BOUND", "cut");
    let cut = 0;
    // The engine does it, and its answer never arrives.
    w.onCall.way = async (next) => {
      const r = await next();
      if (cut++ % 2 === 0) {
        await r.body?.cancel();
        return new Response("bad gateway", { status: 502 });
      }
      return r;
    };
    const ana = (fn: () => Promise<Any>) => w.as("ana", "acme", fn);
    const made = await ana(() => c.use("DB", "insert", "CellNote", { title: "once", n: 0 }));
    assertEquals([made.title, cut], ["once", 2]);
    assertEquals(await ana(() => c.use("DB", "increment", "CellNote", made.objectId, "n")), 1);
    await ana(() => c.use("MAIL", "send", "once"));
    const refused = await ana(() => c.tryUse("DB", "insert", "CellNote", { title: "bad" }));
    assert(refused.message.includes("the trigger said no"));
    await ana(() => c.use("DB", "delete", "CellNote", made.objectId));
    assertEquals(cut, 10);
    // A write in a database, and the lines of an exec() that stops half way: once too.
    const data = w.cell("DATA", "cut");
    const exec = (sql: string) => ana(() => data.d1Call("SQL", "exec", sql));
    assertEquals((await exec("CREATE TABLE n (v)")).value.count, 1);
    const stopped = await exec("INSERT INTO n VALUES (1)\nNOPE");
    assert(stopped.message.startsWith("D1_EXEC_ERROR: Error in line 2"), stopped.message);
    await ana(() => data.d1Batch("SQL", [["INSERT INTO n VALUES (?)", 2]]));
    assertEquals((await ana(() => data.d1("SQL", "raw", "SELECT v FROM n"))).value, [[1], [2]]);
    assertEquals(cut, 18);
    assertEquals(await w.db.collection("CellNote").countDocuments({}), 0);
    assertEquals(await w.db.collection("_Job").countDocuments({}), 1);
    // One per insert: neither the increment nor the delete runs beforeSave.
    assertEquals(saves, 2);
    // A model is not asked twice: the answer was lost and the cell hears it.
    w.llm.answer(say("lost"));
    cut = 0;
    const lost = await ana(() => c.tryUse("AI", "chat", "hi"));
    assertEquals([lost.name, lost.code, w.llm.received.length], ["CellError", "remote", 1]);
  },
);

onWorkerd(
  "Zenith unreachable is a clear error, in time",
  async (w) => {
    const c = w.cell("BOUND", "down");
    w.onCall.way = () => Promise.resolve(new Response("down", { status: 503 }));
    const start = performance.now();
    const e = await w.as("ana", "acme", () => c.tryUse("DB", "find", "CellNote", {}));
    assertEquals([e.name, e.code], ["CellError", "remote"]);
    assert(e.message.startsWith("Zenith is unreachable (db.find): HTTP 503"), e.message);
    assert(performance.now() - start < 10_000);
    assertEquals(w.calls.length, 3);
  },
);

onWorkerd(
  "the route is closed to whoever has no grant for that class, app and moment",
  async (w) => {
    const key = await grantKey(w.masterKey, w.appId);
    const mint = (k = key, app = w.appId) =>
      w.as("ana", "acme", () => mintContext(k, app, ["BOUND", "PEER", "PART"]));
    const ask = async (
      grant: string | null,
      op = "db.count",
      args: unknown[] = ["CellNote", {}],
      size = 0,
    ) => {
      const r = await w.http("/zen/cells/bindings", {
        method: "POST",
        headers: {
          "zen-application-id": w.appId,
          ...(grant ? { "zen-cells-grant": grant } : {}),
        },
        body: JSON.stringify({ op, args, pad: "x".repeat(size) }),
      });
      return [r.status, (await r.json()).code];
    };
    const { p, m, t } = await mint();
    const good = `zc1.${p}.BOUND.${m!.BOUND}`;
    assertEquals(await ask(good), [200, undefined]);
    assertEquals(await ask(null), [401, 212]);
    assertEquals(await ask(`zc1.${p}.SERVER.${m!.BOUND}`), [401, 212]);
    assertEquals(await ask(`zc1.${p}x.BOUND.${m!.BOUND}`), [401, 212]);
    const other = await mint(await grantKey("another master key", w.appId));
    assertEquals(await ask(`zc1.${other.p}.BOUND.${other.m!.BOUND}`), [401, 212]);
    const otherApp = await mint(key, "otherapp");
    assertEquals(await ask(`zc1.${otherApp.p}.BOUND.${otherApp.m!.BOUND}`), [401, 212]);
    // The class of a grant reaches what `cells.grants` gives it, whatever it asks for.
    for (
      const [op, ...args] of [
        ["db.find", "CellNote", {}],
        ["ai.chat", "hi"],
        ["functions.run", "notGranted"],
        ["agents.turn", "parity", [], "hi"],
        ["queue.send", "MAIL", [{ body: 1 }]],
        ["r2.head", "FILES", "k"],
        ["d1.batch", "SQL", [{ sql: "SELECT 1", params: [] }]],
      ]
    ) assertEquals(await ask(`zc1.${p}.PEER.${m!.PEER}`, op as string, args), [403, 119]);
    // The route of the contents, the same.
    const stream = async (grant: string | null, op: string, args: unknown[], body = "x") => {
      const r = await w.http("/zen/cells/bindings/stream", {
        method: "POST",
        headers: { "zen-application-id": w.appId, ...(grant ? { "zen-cells-grant": grant } : {}) },
        body: cellFrame({ op, args }, new Blob([body])) as BodyInit,
      });
      const code = r.ok ? undefined : (await r.json()).code;
      await r.body?.cancel().catch(() => {});
      return [r.status, code];
    };
    const part = `zc1.${p}.PART.${m!.PART}`;
    assertEquals(await stream(part, "r2.put", ["FILES", "pub/a", {}]), [200, undefined]);
    assertEquals(await stream(part, "r2.put", ["FILES", "a", {}]), [403, 119]);
    assertEquals(await stream(part, "r2.put", ["OTHER", "pub/a", {}]), [403, 119]);
    assertEquals((await stream(part, "db.count", ["CellNote", {}]))[0], 400);
    assertEquals(await stream(good, "r2.get", ["FILES", "pub/a", {}]), [403, 119]);
    for (const grant of [null, `${part}x`, t]) {
      assertEquals(await stream(grant, "r2.put", ["FILES", "pub/a", {}]), [401, 212]);
    }
    // A content never goes by the other route, where it would be held in memory.
    assertEquals((await ask(part, "r2.put", ["FILES", "pub/a", {}]))[0], 400);

    // The ticket of an alarm opens nothing without the deployment's token.
    assertEquals(await ask(t), [401, 212]);
    assertEquals(await ask(good, "db.count", ["CellNote", {}], 1024 * 1024 + 1), [
      413,
      (await ask(good, "db.count", ["CellNote", {}], 1024 * 1024 + 1))[1],
    ]);
    // The master key is not a grant.
    const master = await w.http("/zen/cells/bindings", {
      method: "POST",
      headers: { "zen-application-id": w.appId, "x-parse-master-key": w.masterKey },
      body: "{}",
    });
    assert(master.status === 401 || master.status === 403, String(master.status));
    await master.body?.cancel();
    // The cells of every user call from one address: past the limit per address, with a grant they go on.
    for (let i = 0; i < 110; i++) assertEquals((await ask(good))[0], 200);
    const statuses = new Set<unknown>();
    for (let i = 0; i < 110; i++) statuses.add((await ask(null))[0]);
    assert(statuses.has(429), "without one, the limit per address holds");
  },
);

onWorkerd("what one call costs", async (w) => {
  const c = w.cell("BOUND", "cost");
  const ms = async (n: number, fn: () => Promise<unknown>) => {
    const all: number[] = [];
    for (let i = 0; i < n; i++) {
      const start = performance.now();
      await fn();
      all.push(performance.now() - start);
    }
    all.sort((a, b) => a - b);
    return `${all[n >> 1].toFixed(1)} ms (p95 ${all[Math.floor(n * 0.95)].toFixed(1)})`;
  };
  const note = await w.as("ana", "acme", () => c.use("DB", "insert", "CellNote", { title: "x" }));
  const where = { where: { objectId: note.objectId } };
  const as = (fn: () => Promise<unknown>) => () => w.as("ana", "acme", fn);
  await as(() => c.echo(1))();
  console.log("[cells-parity] a call to the cell:", await ms(200, as(() => c.echo(1))));
  console.log(
    "[cells-parity] with one env.DB.findOne:",
    await ms(200, as(() => c.use("DB", "findOne", "CellNote", where))),
  );
  console.log(
    "[cells-parity] the same Zen.DB.findOne here:",
    await ms(200, as(() => Zen.DB.findOne("CellNote", where))),
  );
  console.log(
    "[cells-parity] with one env.DB.insert:",
    await ms(200, as(() => c.use("DB", "insert", "CellNote", { a: 1 }))),
  );
  let n = 0;
  w.llm.answer(...Array.from({ length: 100 }, () => say("x")));
  console.log(
    "[cells-parity] with one env.AI.chat:",
    await ms(100, () => w.as(`u${n++}`, "acme", () => c.use("AI", "chat", "hi"))),
  );
});
