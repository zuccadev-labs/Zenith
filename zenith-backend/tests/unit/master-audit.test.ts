/**
 * The zenith.master audit lines (src/security/master-audit.ts, written by src/core/pipeline.ts): each network request
 * granted master access by the static master key or a Zen-Internal-Token leaves one line with its method, path and
 * address, and a refused master key leaves a rate-limited one. Never the presented value, a header or the query.
 */
import { assert, assertEquals } from "@std/assert";
import { generateKeyPairSync } from "node:crypto";
import { extractContext } from "../../src/core/pipeline.ts";
import { signInternalToken } from "../../src/security/internal-token.ts";
import { AuditWindow, MASTER_REFUSALS_PER_WINDOW } from "../../src/security/master-audit.ts";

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

Deno.test("master audit: refusals are capped per minute, and the next window reports how many were dropped", async () => {
  const step = extractContext({ configMasterKey: MASTER });
  const { master } = await captured(async () => {
    for (let i = 0; i < MASTER_REFUSALS_PER_WINDOW + 15; i++) {
      await step(request({ "X-Parse-Master-Key": WRONG }), { appId: "" });
    }
  });
  assertEquals(master.length, MASTER_REFUSALS_PER_WINDOW);

  let now = 0;
  const w = new AuditWindow(2, 1000, () => now);
  assertEquals(w.take(), { suppressed: 0 });
  assertEquals(w.take(), { suppressed: 0 });
  assertEquals(w.take(), null);
  assertEquals(w.take(), null);
  now = 1000;
  assertEquals(w.take(), { suppressed: 2 });
  assertEquals(w.take(), { suppressed: 0 });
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
