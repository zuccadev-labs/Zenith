/**
 * The cache piece and its RESP backend without a real Redis: the protocol encoder and parser, the URL,
 * a RespClient against a fake RESP server on localhost (AUTH, SELECT, pipelined replies, error replies,
 * reconnecting after the server drops the connection), the boot policy (production stops on an unreachable
 * cache, development falls back to memory) and the trait failing open when the backend fails.
 * tests/integration/cache-redis.test.ts runs the same backend against a real Redis.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import {
  encodeCommand,
  parseReply,
  parseRespUrl,
  redactRespUrl,
  RespClient,
  RespError,
} from "../../src/adapters/cache/resp-client.ts";
import type { CacheBackend } from "../../src/adapters/cache/resp-cache.adapter.ts";
import { master, routerFor } from "./_route_harness.ts";
import { CacheTrait, connectCache } from "../../src/traits/cache/cache.trait.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

Deno.test("RESP: commands are arrays of bulk strings (binary-safe lengths)", () => {
  assertEquals(
    dec.decode(encodeCommand(["SET", "k", "héllo"])),
    "*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$6\r\nhéllo\r\n",
  );
});

Deno.test("RESP: replies of every type, and incomplete buffers wait for more", () => {
  const p = (s: string) => parseReply(enc.encode(s))?.value;
  assertEquals(p("+OK\r\n"), "OK");
  assertEquals(p(":42\r\n"), 42);
  assertEquals(p("$5\r\nhello\r\n"), "hello");
  assertEquals(p("$-1\r\n"), null);
  assertEquals(p("*2\r\n$1\r\na\r\n:1\r\n"), ["a", 1]);
  assertEquals(p("*2\r\n$1\r\n0\r\n*0\r\n"), ["0", []]);
  const err = p("-WRONGPASS invalid\r\n");
  assert(err instanceof RespError);
  assertEquals(parseReply(enc.encode("$5\r\nhel")), undefined);
  assertEquals(parseReply(enc.encode("*2\r\n$1\r\na\r\n")), undefined);
  // Two replies back to back: the first ends where the second starts.
  const two = enc.encode("+OK\r\n:7\r\n");
  const first = parseReply(two)!;
  assertEquals(parseReply(two, first.end)?.value, 7);
});

Deno.test("RESP: URLs, credentials and TLS", () => {
  assertEquals(parseRespUrl("redis://localhost"), {
    hostname: "localhost",
    port: 6379,
    tls: false,
    username: undefined,
    password: undefined,
    db: undefined,
  });
  const t = parseRespUrl("rediss://app:s%40cret@cache.internal:6380/2");
  assertEquals([t.tls, t.username, t.password, t.port, t.db], [true, "app", "s@cret", 6380, 2]);
  assertEquals(parseRespUrl("redis://:pw@127.0.0.1:1").password, "pw");
  for (const bad of ["http://x", "redis://x/abc", "nope"]) {
    let threw = false;
    try {
      parseRespUrl(bad);
    } catch {
      threw = true;
    }
    assert(threw, bad);
  }
  assert(!redactRespUrl("redis://:hunter2@h:1").includes("hunter2"));
});

/** A fake RESP server: replies from `reply(args)`, records what it received, can drop connections. */
function fakeServer(reply: (args: string[]) => string) {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const seen: string[][] = [];
  const conns = new Set<Deno.Conn>();
  (async () => {
    for await (const conn of listener) {
      conns.add(conn);
      (async () => {
        const buf = new Uint8Array(65536);
        let pending = new Uint8Array(0);
        try {
          while (true) {
            const n = await conn.read(buf);
            if (n === null) break;
            const merged = new Uint8Array(pending.length + n);
            merged.set(pending);
            merged.set(buf.subarray(0, n), pending.length);
            pending = merged;
            let at = 0;
            while (true) {
              const r = parseReply(pending, at);
              if (!r) break;
              at = r.end;
              const args = r.value as string[];
              seen.push(args);
              await conn.write(enc.encode(reply(args)));
            }
            pending = pending.slice(at);
          }
        } catch {
          // closed
        } finally {
          conns.delete(conn);
        }
      })();
    }
  })().catch(() => {});
  const port = (listener.addr as Deno.NetAddr).port;
  return {
    port,
    seen,
    dropAll: () => {
      for (const c of conns) c.close();
      conns.clear();
    },
    close: () => {
      for (const c of conns) c.close();
      listener.close();
    },
  };
}

Deno.test({
  name:
    "RespClient: AUTH with user and password, SELECT, pipelined replies, error replies, reconnect",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const store = new Map<string, string>();
    const srv = fakeServer(([cmd, ...a]) => {
      switch (cmd.toUpperCase()) {
        case "AUTH":
          return a.join(" ") === "app s3cret" ? "+OK\r\n" : "-WRONGPASS bad\r\n";
        case "SELECT":
        case "PING":
          return cmd.toUpperCase() === "PING" ? "+PONG\r\n" : "+OK\r\n";
        case "SET":
          store.set(a[0], a[1]);
          return "+OK\r\n";
        case "GET": {
          const v = store.get(a[0]);
          return v === undefined ? "$-1\r\n" : `$${enc.encode(v).length}\r\n${v}\r\n`;
        }
        default:
          return `-ERR unknown command '${cmd}'\r\n`;
      }
    });
    const client = new RespClient(`redis://app:s3cret@127.0.0.1:${srv.port}/3`);
    try {
      await client.connect();
      assertEquals(srv.seen.slice(0, 3), [["AUTH", "app", "s3cret"], ["SELECT", "3"], ["PING"]]);
      // Several commands in flight at once come back in order.
      const [, , a, b] = await Promise.all([
        client.set("a", "1"),
        client.set("b", "2"),
        client.get("a"),
        client.get("b"),
      ]);
      assertEquals([a, b], ["1", "2"]);
      assertEquals(await client.get("missing"), null);
      await assertRejects(() => client.command("NOPE"), RespError, "unknown command");
      assertEquals(await client.get("a"), "1", "an error reply leaves the connection usable");
      // The server drops the connection: the next command reconnects (and authenticates again).
      srv.dropAll();
      // Until the client sees the drop, a command may still fail on the old connection.
      let again: string | null = null;
      for (let i = 0; again === null && i < 200; i++) {
        await new Promise((r) => setTimeout(r, 25));
        again = await client.get("b").catch(() => null);
      }
      assertEquals(again, "2");
      assertEquals(srv.seen.filter(([c]) => c === "AUTH").length, 2);
    } finally {
      client.close();
      srv.close();
    }
  },
});

Deno.test({
  name: "RespClient: a wrong password fails the connection with the server's error",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const srv = fakeServer(([cmd]) =>
      cmd === "AUTH" ? "-WRONGPASS invalid password\r\n" : "+PONG\r\n"
    );
    const client = new RespClient(`redis://:nope@127.0.0.1:${srv.port}`);
    try {
      await assertRejects(() => client.connect(), RespError, "WRONGPASS");
    } finally {
      client.close();
      srv.close();
    }
  },
});

Deno.test({
  name: "RespClient: a command issued during the handshake waits for AUTH and SELECT",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    let late: Promise<string | null> | undefined;
    const srv = fakeServer(([cmd]) => {
      if (cmd === "AUTH") late = client.get("x");
      return cmd === "GET" ? "$1\r\nv\r\n" : cmd === "PING" ? "+PONG\r\n" : "+OK\r\n";
    });
    const client = new RespClient(`redis://app:s3cret@127.0.0.1:${srv.port}/3`);
    try {
      await client.connect();
      assertEquals(await late, "v");
      assertEquals(srv.seen.slice(0, 2).map(([c]) => c), ["AUTH", "SELECT"]);
    } finally {
      client.close();
      srv.close();
    }
  },
});

Deno.test("cache boot: no cacheURI is the in-memory cache", async () => {
  const cache = (CacheTrait as any).create({ traits: {} }).cache;
  assertEquals(
    await connectCache(cache, undefined, { appId: "a", production: true }),
    "memory",
  );
  assertEquals(cache.adapter, null);
});

Deno.test("cache boot: unreachable in production stops the boot; in development it warns and stays in memory", async () => {
  // Nothing listens on a port just closed.
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  const uri = `redis://:topsecret@127.0.0.1:${port}`;

  const prod = (CacheTrait as any).create({ traits: {} }).cache;
  const err = await assertRejects(() => connectCache(prod, uri, { appId: "a", production: true }));
  assertStringIncludes((err as Error).message, "unreachable");
  assert(!(err as Error).message.includes("topsecret"), "the password is not logged");

  const dev = (CacheTrait as any).create({ traits: {} }).cache;
  const warnings: string[] = [];
  assertEquals(
    await connectCache(dev, uri, { appId: "a", production: false, warn: (m) => warnings.push(m) }),
    "memory",
  );
  assertEquals(dev.adapter, null);
  assertStringIncludes(warnings[0], "in-memory cache");
  await dev.set("k", { v: 1 });
  assertEquals(await dev.get("k"), { v: 1 });
});

Deno.test("cache: with an external backend, reads and writes go to it and fail open", async () => {
  const data = new Map<string, unknown>();
  let broken = false;
  const check = () => {
    if (broken) throw new Error("connection reset");
  };
  const backend: CacheBackend = {
    get: async (k) => (check(), data.get(k) ?? null),
    set: async (k, v) => void (check(), data.set(k, v)),
    delete: async (k) => (check(), data.delete(k)),
    invalidateByTag: async () => (check(), 0),
    clear: async () => (check(), data.clear()),
    ping: async () => check(),
    close: () => {},
  };
  const cache = (CacheTrait as any).create({ traits: {} }).cache;
  assertEquals(
    await connectCache(cache, "redis://x", {
      appId: "a",
      production: true,
      connect: async () => backend,
    }),
    "external",
  );
  await cache.set("k", 1);
  assertEquals(data.get("k"), 1);
  assertEquals(await cache.get("k"), 1);
  broken = true;
  const warn = console.warn;
  console.warn = () => {};
  try {
    assertEquals(await cache.get("k"), null, "a failed read is a miss");
    await cache.set("k2", 2); // a failed write is skipped
    await assertRejects(() => cache.delete("k"), Error, "connection reset");
  } finally {
    console.warn = warn;
  }
});

Deno.test("cache routes: the key is decoded, and a missing one is Parse's 101", async () => {
  // deno-lint-ignore no-explicit-any
  const trait = (CacheTrait as any).create({ traits: {} });
  const call = routerFor(trait["cache-routes"]);
  await trait.cache.set("user:1/profile é", { a: 1 });
  const path = `/cache/${encodeURIComponent("user:1/profile é")}`;
  assertEquals((await call(master, "GET", path)).body, {
    key: "user:1/profile é",
    value: { a: 1 },
  });
  assertEquals((await call(master, "DELETE", path)).status, 204);
  const gone = await call(master, "GET", path);
  assertEquals([gone.status, gone.body], [404, { code: 101, error: "not found" }]);
  assertEquals((await call(master, "GET", "/cache/%E0%A4%A")).status, 400);
});
