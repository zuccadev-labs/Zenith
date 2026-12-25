/** The log's redaction, its console capture and the query of `/scriptlog` (traits/observability). */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { captureConsole, uncaptured } from "../../src/observability/console-capture.ts";
import { redactLogText, redactLogValue } from "../../src/traits/observability/log-redaction.ts";
import {
  LogBuffer,
  type LogEntry,
  parseLogQuery,
  parseScriptLogQuery,
} from "../../src/traits/observability/log-buffer.ts";
import { LogStore, MAX_QUEUE } from "../../src/traits/observability/log-store.ts";
import { zenithContext } from "../../src/core/context.ts";

const R = "[redacted]";

Deno.test("log redaction: secrets by name, by shape and by value, and the rest as it was", () => {
  const known = ["the-master-key-value"];
  for (
    const [text, kept] of [
      ["key is the-master-key-value.", `key is ${R}.`],
      ["mongodb://ana:pw@db.test/x", `mongodb://${R}@db.test/x`],
      ["got Bearer abcdefgh12345", `got Bearer ${R}`],
      ["session r:0123456789abcdef0123 ok", `session ${R} ok`],
      ["jwt eyJhbGciOi.eyJzdWIi.c2ln end", `jwt ${R} end`],
      ["password=hunter2 user=ana", `password=${R} user=ana`],
      ['{"apiKey":"sk-1","n":1}', `{"apiKey":${R},"n":1}`],
      ["order 12: saved (3 lines), code: E_TOTAL", "order 12: saved (3 lines), code: E_TOTAL"],
      ["tokenCount: 42", "tokenCount: 42"],
    ]
  ) assertEquals(redactLogText(text, known), kept);
  assertEquals(
    redactLogValue({ user: "ana", secret: "x", deep: [{ token: "t", url: "http://a:b@h/" }] }),
    { user: "ana", secret: R, deep: [{ token: R, url: `http://${R}@h/` }] },
  );
  const e = redactLogValue(new Error("password=abc")) as Record<string, string>;
  assertEquals([e.name, e.message], ["Error", `password=${R}`]);
  assertEquals(redactLogValue(undefined), "undefined");
  assert(String(redactLogValue("x".repeat(20_000))).length < 9_000);
  assert(String(redactLogValue({ a: "x".repeat(20_000) })).length < 9_000);
  // A huge line does not hold the server.
  const start = performance.now();
  for (const unit of ["a", "a.", "password ", '"', "r:", "eyJaaaaa."]) {
    redactLogValue(unit.repeat(1_000_000));
  }
  assert(performance.now() - start < 2_000);
});

Deno.test("console capture: a line goes to the app that wrote it, once, and still to the console", () => {
  zenithContext.exit(() => {
    const got: string[] = [];
    const sink = (app: string) => (level: string, args: unknown[]) => {
      got.push(`${app} ${level} ${args.join(" ")}`);
      console.debug("from the sink: not captured");
      throw new Error("a sink that fails changes nothing");
    };
    const offA = captureConsole("a", sink("a"));
    console.log("[test] only app");
    const offB = captureConsole("b", sink("b"));
    try {
      zenithContext.run({ appId: "a" }, () => console.warn("[test] in a", 1));
      zenithContext.run({ appId: "b" }, () => console.error("[test] in b"));
      zenithContext.run({ appId: "other" }, () => console.info("[test] in another"));
      console.log("[test] whose is it?");
      uncaptured(() => zenithContext.run({ appId: "a" }, () => console.log("[test] ours")));
    } finally {
      offA();
      offB();
    }
    console.log("[test] after");
    assertEquals(got, ["a info [test] only app", "a warn [test] in a 1", "b error [test] in b"]);
  });
});

Deno.test("/scriptlog: Parse's parameters and defaults, and a bad one is an error", () => {
  const q = (s: string) => parseScriptLogQuery(new URL(`http://x/scriptlog${s}`));
  assertEquals(q(""), { level: "info", limit: 100, order: "desc" });
  assertEquals(
    q("?level=ERROR&from=2026-01-01T00:00:00Z&until=2026-01-02T00:00:00Z&size=5&order=ASC&search=a%20b"),
    {
      level: "error",
      since: new Date("2026-01-01T00:00:00Z"),
      until: new Date("2026-01-02T00:00:00Z"),
      limit: 5,
      order: "asc",
      search: "a b",
    },
  );
  assertEquals((q("?n=7&size=5") as { limit: number }).limit, 7);
  for (const bad of ["level=loud", "from=x", "until=x", "size=0", "size=1001", "order=up"]) {
    assert(q(`?${bad}`).toString().startsWith(bad.split("=")[0]), bad);
  }
  assertEquals(typeof parseLogQuery(new URL(`http://x/?search=${"a".repeat(201)}`)), "string");
});

Deno.test("log buffer: until, search in the message and its arguments, and order", () => {
  const b = new LogBuffer();
  b.push("info", "Order saved", [{ id: "A-1" }]);
  b.push("warn", "slow");
  b.push("error", "order failed");
  const of = (q: Parameters<LogBuffer["query"]>[0]) => b.query(q).map((e) => e.message);
  assertEquals(of({ search: "ORDER" }), ["Order saved", "order failed"]);
  assertEquals(of({ search: "a-1" }), ["Order saved"]);
  assertEquals(of({ order: "desc", limit: 2 }), ["order failed", "slow"]);
  assertEquals(of({ order: "asc", limit: 2 }), ["Order saved", "slow"]);
  assertEquals(of({ limit: 2 }), ["slow", "order failed"]);
  assertEquals(of({ until: new Date(0) }), []);
});

Deno.test("log store: an outage keeps the entries, bounded, and says how many it lost", async () => {
  // deno-lint-ignore no-explicit-any
  const rows: any[] = [];
  let down = true;
  const db = {
    supports: () => true,
    // deno-lint-ignore no-explicit-any
    create: (_c: string, d: any) =>
      down ? Promise.reject(new Error("down")) : Promise.resolve(rows.push(d)),
  };
  const store = new LogStore(db, { ttlDays: 1, level: "info" });
  const entry = (seq: number, level: LogEntry["level"] = "info"): LogEntry => ({
    seq,
    level,
    message: `m${seq}`,
    timestamp: new Date().toISOString(),
  });
  store.add(entry(0, "debug"));
  for (let i = 1; i <= MAX_QUEUE + 5; i++) store.add(entry(i));
  await store.flush();
  assertEquals(rows.length, 0);
  down = false;
  await store.flush();
  await store.stop();
  assertEquals(rows.length, MAX_QUEUE + 1);
  assertEquals(new Set(rows.map((r) => r.message)).size, MAX_QUEUE + 1, "each once");
  assert(rows.some((r) => r.message.includes("5 entries were left out")));
  assert(!rows.some((r) => r.message === "m0"), "below the level");
  assertThrows(() => new LogStore({ supports: () => false }, { ttlDays: 1, level: "info" }));
});
