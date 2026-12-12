/**
 * The zenith.master audit lines (src/security/master-audit.ts, written by src/core/pipeline.ts): each network request
 * granted master access by the static master key or a Zen-Internal-Token leaves one line with its method, path and
 * address, and a refused master key leaves a rate-limited one. Never the presented value, a header or the query.
 */
import { assert, assertEquals } from "@std/assert";
import { generateKeyPairSync } from "node:crypto";
import { extractContext } from "../../src/core/pipeline.ts";
import { signInternalToken } from "../../src/security/internal-token.ts";
import {
  AuditWindow,
  MASTER_AUDIT_FIELD_MAX,
  MASTER_REFUSAL_WINDOW_MS,
  MASTER_REFUSALS_PER_WINDOW,
  MasterRefusalLimiter,
} from "../../src/security/master-audit.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";

const MASTER = "m".repeat(64);
const WRONG = "w".repeat(64);

function request(
  headers: Record<string, string>,
  socket = "127.0.0.1",
  url = "http://localhost/schemas/Game?where=secretvalue",
): Request {
  const req = new Request(url, { method: "POST", headers });
  (req as unknown as { __socketAddr: { hostname: string } }).__socketAddr = { hostname: socket };
  return req;
}

/** Runs `fn` with console.log/warn captured; returns the zenith.master lines, parsed, and every raw line. */
async function captured(fn: () => Promise<unknown>) {
  const raw: string[] = [];
  const log = console.log, warn = console.warn;
  console.log = (...a: unknown[]) => void raw.push(a.map(String).join(" "));
  console.warn = (...a: unknown[]) => void raw.push(a.map(String).join(" "));
  try {
    await fn().catch(() => {});
  } finally {
    console.log = log;
    console.warn = warn;
  }
  const master = raw.filter((l) => l.includes('"zenith.master"')).map((l) => JSON.parse(l));
  return { master, raw };
}

Deno.test("master audit: the master key over loopback logs master_key.used with method, path and address, never the key", async () => {
  const step = extractContext({ configMasterKey: MASTER, appId: "app1" });
  let granted: boolean | undefined;
  const { master, raw } = await captured(async () => {
    granted = (await step(request({ "X-Parse-Master-Key": MASTER }), { appId: "" })).masterKey;
  });
  assertEquals(granted, true);
  assertEquals(master.length, 1);
  const [e] = master;
  assertEquals(e["event.action"], "master_key.used");
  assertEquals(e["event.dataset"], "zenith.master");
  assertEquals(e["event.category"], "authentication");
  assertEquals(e["event.outcome"], "success");
  assertEquals(e["http.request.method"], "POST");
  assertEquals(e["url.path"], "/schemas/Game");
  assertEquals(e["client.ip"], "127.0.0.1");
  assertEquals(e["zenith.client_ip_source"], "socket");
  assertEquals(e["zenith.app_id"], "app1");
  for (const l of raw) {
    assert(!l.includes(MASTER), "the master key is never logged");
    assert(!l.includes("secretvalue"), "the query string is never logged");
  }
});

Deno.test("master audit: a wrong master key logs master_key.refused (wrong_value) without the presented value", async () => {
  const step = extractContext({ configMasterKey: MASTER });
  const { master, raw } = await captured(() =>
    step(request({ "X-Parse-Master-Key": WRONG }), { appId: "" })
  );
  assertEquals(master.length, 1);
  assertEquals(master[0]["event.action"], "master_key.refused");
  assertEquals(master[0]["event.outcome"], "failure");
  assertEquals(master[0]["reason"], "wrong_value");
  for (const l of raw) {
    assert(!l.includes(WRONG) && !l.includes(MASTER), "no key value is logged");
  }
});

Deno.test("master audit: each refusal says why (off over HTTP, not loopback, proxy headers)", async () => {
  const reason = async (
    opts: Parameters<typeof extractContext>[0],
    headers: Record<string, string>,
    socket?: string,
  ) => {
    const { master } = await captured(() =>
      extractContext(opts)(request({ "X-Parse-Master-Key": MASTER, ...headers }, socket), {
        appId: "",
      })
    );
    assertEquals(master.length, 1);
    return master[0]["reason"];
  };
  assertEquals(await reason({ configMasterKey: MASTER, staticMasterKey: false }, {}), "http_off");
  assertEquals(await reason({ configMasterKey: MASTER }, {}, "203.0.113.9"), "not_loopback");
  assertEquals(
    await reason({ configMasterKey: MASTER }, { "X-Forwarded-For": "203.0.113.9" }),
    "proxy_headers",
  );
});

Deno.test("master audit: refusals are capped per reason and minute; the summary line counts what was dropped", async () => {
  let now = 0;
  const step = extractContext({
    configMasterKey: MASTER,
    masterRefusals: new MasterRefusalLimiter(undefined, undefined, () => now),
  });
  const { master } = await captured(async () => {
    for (let i = 0; i < MASTER_REFUSALS_PER_WINDOW + 15; i++) {
      await step(request({ "X-Parse-Master-Key": WRONG }), { appId: "" });
    }
    // Still inside the window: nothing more, and no summary yet.
    await step(request({}), { appId: "" });
    // The flood stopped; the next request of any kind, once the window has closed, writes the summary.
    now = MASTER_REFUSAL_WINDOW_MS;
    await step(request({}), { appId: "" });
    await step(request({}), { appId: "" });
  });
  const refused = master.filter((e) => e["event.action"] === "master_key.refused");
  const summary = master.filter((e) => e["event.action"] === "master_key.refused_suppressed");
  assertEquals(refused.length, MASTER_REFUSALS_PER_WINDOW);
  assertEquals(summary.length, 1, "written once");
  assertEquals(summary[0]["zenith.suppressed"], { wrong_value: 15 });
  assertEquals(summary[0]["event.dataset"], "zenith.master");

  const w = new AuditWindow(2, 1000, () => now);
  now = 0;
  assertEquals([w.take(), w.take(), w.take(), w.take()], [true, true, false, false]);
  assertEquals(w.drain(), 0, "not until the window closes");
  now = 1000;
  assertEquals(w.drain(), 2);
  assertEquals(w.drain(), 0);
});

Deno.test("master audit: Internet noise does not use up the lines of a wrong key typed on the server", async () => {
  const step = extractContext({ configMasterKey: MASTER });
  const { master } = await captured(async () => {
    for (let i = 0; i < 20; i++) {
      await step(request({ "X-Parse-Master-Key": WRONG }, "203.0.113.9"), { appId: "" });
      await step(request({ "X-Parse-Master-Key": WRONG, "X-Forwarded-For": "203.0.113.9" }), {
        appId: "",
      });
    }
    await step(request({ "X-Parse-Master-Key": WRONG }), { appId: "" });
  });
  const by = (r: string) => master.filter((e) => e.reason === r).length;
  assertEquals(by("not_loopback"), MASTER_REFUSALS_PER_WINDOW);
  assertEquals(by("proxy_headers"), MASTER_REFUSALS_PER_WINDOW);
  assertEquals(by("wrong_value"), 1);
});

Deno.test("master audit: a remote client sending a proxy header is not_loopback, not proxy_headers", async () => {
  const step = extractContext({ configMasterKey: MASTER });
  const { master } = await captured(() =>
    step(request({ "X-Parse-Master-Key": MASTER, "X-Real-IP": "x" }, "203.0.113.9"), {
      appId: "",
    })
  );
  assertEquals(master.length, 1);
  assertEquals(master[0].reason, "not_loopback");
});

Deno.test("master audit: an API key with scope * logs api_key.used with its public id, never its secret", async () => {
  const manager = new ApiKeyManager(new InMemoryStore());
  const created = await manager.create({
    appId: "app1",
    prefix: "sk",
    env: "live",
    scopes: ["*"],
    allowedIps: ["198.51.100.7"],
    expiresIn: "30d",
    name: "ops",
    createdBy: "test",
  });
  const narrow = await manager.create({
    appId: "app1",
    prefix: "sk",
    env: "live",
    scopes: ["data:read"],
    name: "reader",
    createdBy: "test",
  });
  const step = extractContext({ configMasterKey: MASTER, apiKeyManager: manager, appId: "app1" });
  const { master, raw } = await captured(async () => {
    await step(request({ Authorization: `Bearer ${created.plaintext}` }, "198.51.100.7"), {
      appId: "",
    });
    await step(request({ Authorization: `Bearer ${narrow.plaintext}` }, "198.51.100.7"), {
      appId: "",
    });
  });
  assertEquals(master.length, 1, "only the * key is master access");
  assertEquals(master[0]["event.action"], "api_key.used");
  assertEquals(master[0]["key.id"], created.record.id);
  assertEquals(master[0]["key.env"], "live");
  assertEquals(master[0]["url.path"], "/schemas/Game");
  assertEquals(master[0]["client.ip"], "198.51.100.7");
  for (const l of raw) assert(!l.includes(created.plaintext), "the key's secret is never logged");
});

Deno.test("master audit: long paths are cut, and escaped characters stay one JSON line", async () => {
  const step = extractContext({ configMasterKey: MASTER });
  const long = "/classes/" + "a".repeat(1000);
  const { master, raw } = await captured(async () => {
    await step(request({ "X-Parse-Master-Key": MASTER }, undefined, `http://localhost${long}`), {
      appId: "",
    });
    await step(
      request({ "X-Parse-Master-Key": MASTER }, undefined, 'http://localhost/a%0Ab%22c"d'),
      { appId: "" },
    );
  });
  assertEquals(master.length, 2);
  assertEquals(master[0]["url.path"].length, MASTER_AUDIT_FIELD_MAX);
  assertEquals(master[1]["url.path"], "/a%0Ab%22c%22d");
  // Each line is one JSON document on one line, whatever the path carries.
  for (const l of raw.filter((l) => l.includes("zenith.master"))) assert(!l.includes("\n"));
});

Deno.test("master audit: a Zen-Internal-Token logs internal_token.used with its public claims, never the token", async () => {
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const signed = signInternalToken(keys.privateKey, { sub: "billing-job", appId: "app1" });
  const claims = JSON.parse(atob(signed.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  const step = extractContext({
    configMasterKey: MASTER,
    publicKeyStr: keys.publicKey,
    appId: "app1",
  });
  let granted: boolean | undefined;
  const { master, raw } = await captured(async () => {
    granted = (await step(request({ "Zen-Internal-Token": signed }, "198.51.100.7"), {
      appId: "",
    })).masterKey;
  });
  assertEquals(granted, true);
  assertEquals(master.length, 1);
  const [e] = master;
  assertEquals(e["event.action"], "internal_token.used");
  assertEquals(e["event.outcome"], "success");
  assertEquals(e["http.request.method"], "POST");
  assertEquals(e["url.path"], "/schemas/Game");
  assertEquals(e["client.ip"], "198.51.100.7");
  assertEquals(e["zenith.internal.iss"], "zenith-internal");
  assertEquals(e["zenith.internal.sub"], "billing-job");
  assertEquals(e["zenith.internal.jti"], claims.jti);
  for (const l of raw) assert(!l.includes(signed), "the token is never logged");
});

Deno.test("master audit: a request without master credentials logs nothing", async () => {
  const step = extractContext({ configMasterKey: MASTER });
  const { master } = await captured(() =>
    step(request({ "X-Parse-Session-Token": "r:abc", "X-Parse-Application-Id": "app1" }), {
      appId: "",
    })
  );
  assertEquals(master.length, 0);
});
