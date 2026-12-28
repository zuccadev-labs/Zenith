/**
 * The same cells, with everything `cells.grants` gives them, on the local provider and on workerd: one suite, one set
 * of expected answers. Two engines of the app share the database and take turns to answer the calls of workerd.
 *
 * - `ZENITH_TEST_MONGO`: MongoDB. Without it everything here is skipped.
 * - `WORKERD_BIN`: the workerd executable of `WORKERD_VERSION`. Without it the workerd half is skipped.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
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

// deno-lint-ignore no-explicit-any
type Any = any;
const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const BIN = Deno.env.get("WORKERD_BIN");
const MODULE = new URL("../fixtures/cells/bound-cell.js", import.meta.url).pathname;
if (!MONGO) console.warn("[skip] cells-parity: set ZENITH_TEST_MONGO");
else if (!BIN) console.warn("[skip] cells-parity, workerd: set WORKERD_BIN");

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
function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const { port } = l.addr as Deno.NetAddr;
  l.close();
  return port;
}

const GRANTS = {
  BOUND: ["db", "ai", "function:whoami", "kv:CACHE", "queue:MAIL"],
  SERVER: ["db", "db:server", "function:whoami", "function:ask-bound"],
  PEER: ["function:whoami"],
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
defineSchema("CellClosed", {}, { clp: { ...CLP, create: {} } } as Any);

/** What the consumer of MAIL got, and how many times each trigger and function ran. */
const mail: Any[] = [];
let saves = 0;

function cloudCode() {
  Zen.Cells.define("Bound", Bound as Any, { binding: "BOUND" });
  Zen.Cells.define("Server", Server as Any, { binding: "SERVER" });
  Zen.Cells.define("Peer", Peer as Any, { binding: "PEER" });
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
}

async function withWorld(
  provider: "local" | "workerd",
  test: (w: World) => Promise<void>,
  config: Any = {},
) {
  await using llm = fakeLlm();
  const dir = await Deno.makeTempDir({ prefix: "zenith-cells-parity-" });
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
        body: await req.bytes(),
      });
    };
    return onCall.way ? onCall.way(next, req) : next();
  });
  const close: Array<() => Promise<unknown>> = [];
  try {
    let node: WorkerdNode | undefined;
    if (provider === "workerd") {
      const project = await generateWorkerdProject({
        name: "zenith-parity",
        outDir: `${dir}/project`,
        classes: ["Bound", "Server", "Peer"].map((className) => ({
          ...{ className, binding: className.toUpperCase(), module: MODULE },
        })),
        ...{ grants: GRANTS, zenithURL: `http://127.0.0.1:${zenithPort}` },
        vars: { REGION: 'e"u\\' },
        agentSessions: true,
      });
      node = await startWorkerd({ projectDir: project.dir, port: workerdPort, token });
      close.push(node.close);
    }
    for (const n of [1, 2]) {
      const app = await createZenithApp({
        ...{ appId, masterKey, port: 1, serverURL: "http://localhost:1/parse" },
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        rateLimit: { store: "mongo" },
        ...config,
        features: { ai: true, agents: true, cells: true, queue: true, ...config.features },
        cells: {
          provider,
          ...{ dir: `${dir}/cells-${n}`, grants: GRANTS, vars: { REGION: 'e"u\\' } },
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
      ...{ appId, masterKey, llm, http, onCall, calls, engines, node, db: client.db(appId) },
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
      "FUNCTIONS",
      "PEER",
      "REGION",
      "SERVER",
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
      await w.db.collection("_User").insertOne({ _id: name, username: name } as Any);
      await row("_TenantMember", { tenantId: tenant, userId: name, role: "member" });
      await row("_Session", {
        ...{ sub: name, user: user(name), groups: [], scope: "", clientId: "zenith" },
        tokenHash: [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join(""),
        ...{ refresh: "x", accessExp: Math.floor(later / 1000), leaseUntil: 0, expiresAt: later },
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
      ...{ clientId: "zenith", sessionKey: btoa("k".repeat(32)) },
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
      w.as("ana", "acme", () => mintContext(k, app, ["BOUND", "PEER"]));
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
      ]
    ) assertEquals(await ask(`zc1.${p}.PEER.${m!.PEER}`, op as string, args), [403, 119]);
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
