// Post-quantum keys in a real browser against a real Zenith with engine-auth: a cookie session signed by syncbin's
// WebAssembly, and a message encrypted from one person to another. `npm run e2e:pq` builds first. Needs what
// offline.e2e.mjs needs, and ENGINE_AUTH_BIN and ZUTOOL_LIB_DIR.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:https";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./browser.mjs";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
const root = new URL("../", import.meta.url);
const SCRIPT = `
import * as sdk from "/dist/index.js";
import { sessionSigner } from "/dist/pq/mod.js";
import { ZenithPostQuantumE2EE } from "/dist/pq/e2ee.js";
const { appId, url } = await (await fetch("/zenith.json")).json();
sdk.Zenith.initialize({ appId, serverURL: url, persist: "cookie", sessionSigner: () => sessionSigner() });
window.t = { sdk, e2ee: new ZenithPostQuantumE2EE(), kid: async () => (await sessionSigner().publicKey()).kid };
`;
const IMPORTS = JSON.stringify({
  imports: {
    "@jsr/zuccadev-labs__syncbin-sign": "/node_modules/@jsr/zuccadev-labs__syncbin-sign/src/index.js",
    "@jsr/zuccadev-labs__syncbin-kem": "/node_modules/@jsr/zuccadev-labs__syncbin-kem/src/index.js",
  },
});
const PAGE = `<!doctype html><title>pq</title><script type="importmap" nonce="n">${IMPORTS}</script><script type="module" src="/page.js"></script>`;
const TYPES = { js: "text/javascript", wasm: "application/wasm", json: "application/json" };

let zenith, engine, site, api, origin, browser;

/** A certificate for this run: the cookie is `Secure`, and only Chrome and Firefox take it from localhost without TLS. */
function certificate() {
  const dir = mkdtempSync(join(tmpdir(), "pq-e2e-"));
  try {
    const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
      "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert], { stdio: "ignore" });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

before(async () => {
  const tls = certificate();
  site = createServer(tls, async (req, res) => {
    const { pathname } = new URL(req.url, "http://x");
    if (pathname === "/") {
      // The policy the guide asks for: WebAssembly and nothing else that evaluates code.
      const csp = `default-src 'none'; script-src 'self' 'nonce-n' 'wasm-unsafe-eval'; connect-src 'self' ${zenith.url}`;
      return res.writeHead(200, { "content-type": "text/html", "content-security-policy": csp }).end(PAGE);
    }
    const body = pathname === "/page.js"
      ? SCRIPT
      : pathname === "/zenith.json"
      ? JSON.stringify(zenith)
      : /^\/(dist|node_modules\/@jsr)\/[\w./-]+$/.test(pathname)
      ? await readFile(new URL(`.${pathname}`, root)).catch(() => null)
      : null;
    res.writeHead(body ? 200 : 404, { "content-type": TYPES[pathname.split(".").pop()] ?? "text/plain" }).end(body);
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  origin = `https://localhost:${site.address().port}`;
  engine = spawn("deno", ["run", "-A", "--unstable-kv", "--config", `${repo}/zenith-backend/deno.json`, `${repo}/sdk/Typescript/e2e/zenith.ts`, origin]);
  zenith = await new Promise((resolve, reject) => {
    let text = "";
    const read = (chunk) => {
      const ready = (text += chunk).match(/^ready (\{.*\})$/m);
      if (ready) resolve(JSON.parse(ready[1]));
    };
    engine.stdout.on("data", read);
    engine.stderr.on("data", read);
    engine.once("exit", (code) => reject(new Error(`Zenith ended with ${code}:\n${text.slice(-3000)}`)));
  });
  assert.ok(zenith.users, "ENGINE_AUTH_BIN and ZUTOOL_LIB_DIR are not set");
  const { port } = new URL(zenith.url);
  api = createServer(tls, (req, res) => {
    const on = request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.rawHeaders);
      r.pipe(res);
    });
    on.on("error", () => res.destroy());
    req.pipe(on);
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  zenith.url = zenith.url.replace(/^http:.*:\d+/, `https://localhost:${api.address().port}`);
  browser = await launch();
});
after(async () => {
  await browser?.close();
  for (const s of [site, api]) {
    s?.closeAllConnections();
    s?.close();
  }
  if (engine && engine.exitCode === null) {
    const ended = new Promise((r) => engine.once("exit", r));
    engine.kill("SIGTERM");
    await ended;
  }
});

const newContext = () => browser.newContext({ ignoreHTTPSErrors: true });
async function tab(context) {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error("page:", e.message));
  await page.goto(origin);
  await page.waitForFunction(() => window.t);
  return page;
}
const logIn = (page, name, password = zenith.password) =>
  page.evaluate(([n, p]) => t.sdk.ZenithUser.logIn(n, p).then((u) => u.id, (e) => `refused ${e.code}`), [name, password]);
const renew = (page) => page.evaluate(() => t.sdk.Zenith.refreshSession());
const whoAmI = (page) => page.evaluate(async () => (await t.sdk.ZenithUser.currentAsync())?.get("username"));

test("a cookie session: renewed, after a reload, from another tab, and kept when another sign-in is refused", async () => {
  const context = await newContext();
  const page = await tab(context);
  assert.doesNotMatch(await logIn(page, "ana"), /^refused/);
  const [cookie] = await context.cookies(zenith.url);
  assert.deepEqual([cookie.name, cookie.httpOnly, cookie.secure], ["__Host-zen-rt", true, true]);
  assert.equal(await renew(page), true);

  await page.reload();
  await page.waitForFunction(() => window.t);
  assert.equal(await whoAmI(page), "ana");
  assert.equal(await renew(page), true);

  const second = await tab(context);
  assert.equal(await renew(second), true);
  assert.equal(await renew(page), true);

  const kid = await page.evaluate(() => t.kid());
  assert.match(await logIn(page, "ana", "not this one"), /^refused/);
  assert.equal(await page.evaluate(() => t.kid()), kid);
  assert.equal(await renew(page), true);

  // A new sign-in has its own key, and the other tab renews with it.
  assert.doesNotMatch(await logIn(page, "ana"), /^refused/);
  assert.notEqual(await page.evaluate(() => t.kid()), kid);
  assert.equal(await renew(second), true);
  await context.close();
});

test("a message from one person to another; the private key survives a reload and cannot be taken out", async () => {
  const [one, two] = [await newContext(), await newContext()];
  const ana = await tab(one), luis = await tab(two);
  await logIn(ana, "ana");
  const luisId = await logIn(luis, "luis");
  const { kid } = await luis.evaluate(() => t.e2ee.ensureDeviceKey());
  const sealed = await ana.evaluate(async (id) => {
    const [peer] = await t.e2ee.getPeerKeys(id);
    return await t.e2ee.encrypt(peer, "nos vemos a las ocho");
  }, luisId);
  assert.equal(sealed.to, kid);
  await luis.reload();
  await luis.waitForFunction(() => window.t);
  const read = (page) =>
    page.evaluate((m) => t.e2ee.decrypt(m).then((b) => new TextDecoder().decode(b), (e) => e.message), sealed);
  assert.equal(await read(luis), "nos vemos a las ocho");
  assert.match(await read(ana), /not on this device/);
  const kept = await luis.evaluate(async () => {
    const db = await new Promise((r) => (indexedDB.open("zenith-pq").onsuccess = (e) => r(e.target.result)));
    const all = await new Promise((r) => (db.transaction("keys").objectStore("keys").getAll().onsuccess = (e) => r(e.target.result)));
    db.close();
    return all.flatMap((v) => [v?.wrap, v?.ed25519]).filter(Boolean).map((k) => k.extractable);
  });
  assert.deepEqual(kept, [false, false]);
  await one.close();
  await two.close();
});
