/**
 * The static master key and the address a request comes from (src/core/pipeline.ts): a loopback socket carrying a
 * proxy header is a reverse proxy on the same host, not the operator, and the key can be switched off over HTTP.
 */
import { assertEquals } from "@std/assert";
import {
  extractContext,
  PROXY_HEADERS,
  proxyBootWarnings,
  staticMasterKeyEnabled,
} from "../../src/core/pipeline.ts";

const MASTER = "m".repeat(64);

function request(headers: Record<string, string>, socket = "127.0.0.1"): Request {
  const req = new Request("http://localhost/schemas", { headers });
  (req as unknown as { __socketAddr: { hostname: string } }).__socketAddr = { hostname: socket };
  return req;
}

const silenced = async <T>(fn: () => Promise<T>): Promise<T> => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
};

Deno.test("client address source: socket, forwarded by a trusted proxy, relayed by an untrusted one, unknown", async () => {
  const step = extractContext({ audit: false, trustedProxies: ["10.0.0.1"] });
  const src = async (req: Request) => (await step(req, { appId: "" })).clientIpSource;
  assertEquals(await src(request({}, "198.51.100.1")), "socket");
  assertEquals(await src(request({ "X-Forwarded-For": "198.51.100.1" }, "10.0.0.1")), "forwarded");
  // A proxy not in trustedProxies: the address is the proxy's, shared by everyone behind it.
  assertEquals(await src(request({ "X-Forwarded-For": "198.51.100.1" }, "10.0.0.2")), "relayed");
  assertEquals(await src(new Request("http://localhost/schemas")), "unknown");
});

Deno.test("trusted proxies: a range names every proxy in it, and the client is the first hop outside", async () => {
  const step = extractContext({ audit: false, trustedProxies: ["10.0.8.0/24", "::1"] });
  const ip = async (hops: string, socket: string) =>
    (await step(request({ "X-Forwarded-For": hops }, socket), { appId: "" })).clientIp;
  assertEquals(await ip("203.0.113.7, 198.51.100.1, 10.0.8.9", "10.0.8.77"), "198.51.100.1");
  assertEquals(await ip("198.51.100.1", "::1"), "198.51.100.1");
  assertEquals(
    await ip("198.51.100.1", "10.0.9.1"),
    "10.0.9.1",
    "outside the range nobody is believed",
  );
});

Deno.test("master key: a loopback socket without proxy headers is local", async () => {
  const step = extractContext({ configMasterKey: MASTER, audit: false });
  const ctx = await step(request({ "X-Parse-Master-Key": MASTER }), { appId: "" });
  assertEquals(ctx.masterKey, true);
});

for (
  const [header, value] of [
    ["X-Forwarded-For", "203.0.113.9"],
    ["Forwarded", "for=203.0.113.9"],
    ["X-Real-IP", "203.0.113.9"],
    ["CF-Connecting-IP", "203.0.113.9"],
    ["True-Client-IP", "203.0.113.9"],
  ]
) {
  Deno.test(`master key: a loopback socket carrying ${header} is a same-host proxy, not local`, async () => {
    const step = extractContext({ configMasterKey: MASTER, audit: false });
    const ctx = await silenced(() =>
      step(request({ "X-Parse-Master-Key": MASTER, [header]: value }), { appId: "" })
    );
    assertEquals(ctx.masterKey, undefined);
  });
}

Deno.test("master key: the proxy headers checked are the five a proxy uses to name the client", () => {
  assertEquals([...PROXY_HEADERS].sort(), [
    "cf-connecting-ip",
    "forwarded",
    "true-client-ip",
    "x-forwarded-for",
    "x-real-ip",
  ]);
});

Deno.test("master key: off over HTTP, not even localhost gets it", async () => {
  const step = extractContext({ configMasterKey: MASTER, audit: false, staticMasterKey: false });
  const ctx = await silenced(() => step(request({ "X-Parse-Master-Key": MASTER }), { appId: "" }));
  assertEquals(ctx.masterKey, undefined);
});

Deno.test("master key: ZENITH_MASTER_KEY_HTTP wins over the setting; by default on in development, off in production", () => {
  assertEquals(staticMasterKeyEnabled(undefined, undefined), true);
  assertEquals(staticMasterKeyEnabled(undefined, undefined, false), true);
  assertEquals(
    staticMasterKeyEnabled(undefined, undefined, true),
    false,
    "production: off unless turned on",
  );
  assertEquals(
    staticMasterKeyEnabled(true, undefined, true),
    true,
    "masterKeyOverHttp: true turns it on",
  );
  assertEquals(
    staticMasterKeyEnabled(undefined, "on", true),
    true,
    "ZENITH_MASTER_KEY_HTTP=on turns it on",
  );
  assertEquals(staticMasterKeyEnabled(false, undefined), false);
  assertEquals(staticMasterKeyEnabled(true, "off"), false);
  assertEquals(staticMasterKeyEnabled(false, "on"), true);
  assertEquals(staticMasterKeyEnabled(undefined, "nonsense"), true);
  assertEquals(staticMasterKeyEnabled(undefined, "nonsense", true), false);
});

Deno.test("boot: production warns when trustedProxies is empty and when the master key is on over HTTP", () => {
  assertEquals(proxyBootWarnings({}, false, undefined), []);
  // Production: the master key is off by default, so only trustedProxies warns; turned on, it warns too.
  assertEquals(proxyBootWarnings({}, true, undefined).length, 1);
  assertEquals(proxyBootWarnings({}, true, "on").length, 2);
  assertEquals(proxyBootWarnings({ trustedProxies: ["10.0.0.2"] }, true, "off"), []);
  assertEquals(proxyBootWarnings({ trustedProxies: ["10.0.0.0/8", "ingress"] }, false).length, 1);
});
