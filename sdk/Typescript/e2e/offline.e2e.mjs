// Offline in a real browser against a real Zenith: IndexedDB, a cut in the middle of a request, a reload and two tabs.
// `npm run e2e` builds first. Needs Deno, Chrome (E2E_CHROME) and MongoDB (ZENITH_TEST_MONGO).
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
const dist = new URL("../dist/", import.meta.url);

let zenith, engine, site, origin, browser, context;

const PAGE = `<!doctype html><title>offline</title><script type="module">
import * as sdk from "/dist/index.js";
import { ZenithOffline } from "/dist/offline/mod.js";
sdk.Zenith.initialize({ appId: "@app@", serverURL: "@url@" });
const ACL = { "*": { read: true, write: true } };
const offline = new ZenithOffline({ conflict: new URLSearchParams(location.search).get("conflict") ?? "client" });
const Notes = () => new sdk.ZenithQuery("Note").ascending("title");
const titles = (list) => list.map((o) => o.get("title"));
window.t = {
  sdk, offline, Notes, titles,
  add: async (title, more = {}) => offline.saveEventually(new sdk.ZenithObject("Note").set({ title, ACL, ...more })),
  list: (name) => new sdk.ZenithObject("List").set({ name, ACL }),
  waiting: async () => (await offline.pending()).length,
};
</script>`;

before(async () => {
  engine = spawn("deno", ["run", "-A", "--unstable-kv", "--config", `${repo}/zenith-backend/deno.json`, `${repo}/sdk/Typescript/e2e/zenith.ts`]);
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
  site = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://x");
    if (!pathname.startsWith("/dist/")) {
      return res.writeHead(200, { "content-type": "text/html" }).end(PAGE.replace("@app@", zenith.appId).replace("@url@", zenith.url));
    }
    const file = new URL(pathname.slice("/dist/".length), dist);
    if (!file.href.startsWith(dist.href)) return res.writeHead(404).end();
    const code = await readFile(file).catch(() => null);
    res.writeHead(code ? 200 : 404, { "content-type": "text/javascript" }).end(code);
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${site.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.E2E_CHROME ?? "/usr/bin/google-chrome" });
});
after(async () => {
  await browser?.close();
  site?.closeAllConnections();
  site?.close();
  if (engine && engine.exitCode === null) {
    const ended = new Promise((r) => engine.once("exit", r));
    engine.kill("SIGTERM");
    await ended;
  }
});
beforeEach(async () => (context = await browser.newContext()));
afterEach(async () => await context.close());

async function tab(query = "") {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error("page:", e.message));
  await page.goto(`${origin}/${query}`);
  await page.waitForFunction(() => window.t);
  return page;
}
/** What the server has, asked by the test itself. */
async function onServer(where = {}, className = "Note") {
  const res = await fetch(`${zenith.url}/classes/${className}?order=createdAt&where=${encodeURIComponent(JSON.stringify(where))}`, {
    headers: { "X-Parse-Application-Id": zenith.appId },
  });
  const text = await res.text();
  assert.equal(res.status, 200, text);
  return JSON.parse(text).results;
}
const change = (id, body) =>
  fetch(`${zenith.url}/classes/Note/${id}`, {
    method: "PUT",
    headers: { "X-Parse-Application-Id": zenith.appId, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const zenithOnly = () => new RegExp(`^${zenith.url.replaceAll(".", "\\.")}/classes`);
/** Asks the page until it answers what is expected. (`waitForFunction` takes a promise for a yes.) */
async function until(page, ask, expected) {
  const limit = Date.now() + 60_000;
  for (let last; ; await new Promise((r) => setTimeout(r, 50))) {
    if ((last = await page.evaluate(ask)) === expected) return;
    assert.ok(Date.now() < limit, `still ${JSON.stringify(last)}, not ${JSON.stringify(expected)}`);
  }
}
const sent = (page) => until(page, () => t.waiting(), 0);

test("without a connection: writes survive a reload and go out in order when it comes back", async () => {
  const page = await tab();
  await context.route(zenithOnly(), (route) => route.abort());
  await page.evaluate(async () => {
    const list = t.list("groceries");
    await t.add("reload 1", { list });
    await t.add("reload 2", { list });
  });
  await page.reload();
  await page.waitForFunction(() => window.t);
  assert.deepEqual(await page.evaluate(async () => t.titles(await t.offline.query(t.Notes()))), ["reload 1", "reload 2"]);
  assert.equal(await page.evaluate(() => t.waiting()), 3);

  await context.unroute(zenithOnly());
  await sent(page);
  const [list] = await onServer({ name: "groceries" }, "List");
  const notes = await onServer({ title: { $regex: "^reload" } });
  assert.deepEqual(notes.map((n) => [n.title, n.list.objectId]), [["reload 1", list.objectId], ["reload 2", list.objectId]]);
  assert.equal((await onServer({ name: "groceries" }, "List")).length, 1);
});

test("the browser goes offline and online: the queue goes out by itself", async () => {
  const page = await tab();
  await context.setOffline(true);
  await page.evaluate(() => t.add("network"));
  assert.equal(await page.evaluate(() => t.waiting()), 1);
  await context.setOffline(false);
  await sent(page);
  assert.equal((await onServer({ title: "network" })).length, 1);
});

test("the answer is lost after the server wrote: nothing is written twice, not even after a reload", async () => {
  const page = await tab();
  let cut = 0;
  // The request reaches the server; its answer never reaches the page.
  await context.route(zenithOnly(), async (route) => {
    if (!["POST", "PUT"].includes(route.request().method())) return await route.continue();
    await route.fetch().catch(() => {});
    cut++;
    await route.abort().catch(() => {}); // the page may be gone
  });
  await page.evaluate(() => t.add("lost", { n: 1 }));
  while (!cut) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await onServer({ title: "lost" })).length, 1, "the server has it");
  assert.equal(await page.evaluate(() => t.waiting()), 1, "the page does not know");
  await page.reload();
  await page.waitForFunction(() => window.t);
  await context.unroute(zenithOnly());
  await sent(page);
  const [note, twin] = await onServer({ title: "lost" });
  assert.equal(twin, undefined);

  let lost = false;
  await context.route(zenithOnly(), async (route) => {
    if (lost || route.request().method() !== "PUT") return await route.continue();
    lost = true;
    await route.fetch().catch(() => {});
    await route.abort().catch(() => {}); // the page may be gone
  });
  await page.evaluate(async (id) => {
    const o = await new t.sdk.ZenithQuery("Note").get(id);
    await t.offline.saveEventually(o.increment("n", 10));
  }, note.objectId);
  await sent(page);
  assert.equal(lost, true);
  assert.equal((await onServer({ title: "lost" }))[0].n, 11);
});

for (const locks of [true, false]) {
  test(`two tabs share the queue and send it once (${locks ? "Web Locks" : "without them"})`, async () => {
    if (!locks) await context.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
    const [a, b] = [await tab(), await tab()];
    // Counted by the net itself, so that no retry falls between its return and the count.
    const writes = [];
    let net = false;
    await context.route(zenithOnly(), async (route) => {
      if (!net) return await route.abort();
      if (route.request().method() === "POST") writes.push(JSON.parse(route.request().postData()).title);
      await route.continue();
    });
    const name = `tabs-${locks}`;
    for (let i = 0; i < 6; i++) await (i % 2 ? a : b).evaluate((title) => t.add(title), `${name} ${i}`);
    assert.equal(await a.evaluate(() => t.waiting()), 6);
    net = true;
    await Promise.all([a, b].map((p) => p.evaluate(() => t.offline.flush())));
    await sent(a);
    const expected = Array.from({ length: 6 }, (_, i) => `${name} ${i}`);
    assert.deepEqual((await onServer({ title: { $regex: `^${name}` } })).map((n) => n.title), expected);
    assert.deepEqual(writes, expected, "each one left the browser once, in order");
    // A tab that closes while it sends, its write already on the server: the other one ends the work, once.
    let reached;
    const there = new Promise((r) => (reached = r));
    await context.unroute(zenithOnly());
    // It must be that tab: the other one, whose retry could come first, has no network until then.
    await a.route(zenithOnly(), (route) => route.abort());
    await b.route(zenithOnly(), async (route) => {
      if (route.request().method() !== "POST") return await route.continue();
      await route.fetch().catch(() => {});
      reached();
    });
    await b.evaluate((title) => t.add(title), `${name} left`);
    await there;
    await a.unroute(zenithOnly());
    await a.evaluate((title) => t.add(title), `${name} next`);
    assert.equal(await a.evaluate(() => t.waiting()), 2);
    await b.close();
    await sent(a);
    assert.deepEqual((await onServer({ title: { $regex: `^${name} (left|next)` } })).map((n) => n.title), [`${name} left`, `${name} next`]);
  });
}

test("a newer version on the server: each policy, against the server's own check", async () => {
  for (const [policy, title] of [["client", "mine"], ["server", "theirs"]]) {
    const page = await tab(`?conflict=${policy}`);
    await page.evaluate((title) => t.add(title), `conflict ${policy}`);
    await sent(page);
    const [{ objectId }] = await onServer({ title: `conflict ${policy}` });
    await page.evaluate(async (id) => (window.mine = await new t.sdk.ZenithQuery("Note").get(id)), objectId);
    await context.route(zenithOnly(), (route) => route.abort());
    await page.evaluate(() => t.offline.saveEventually(window.mine.set("title", "mine")));
    await change(objectId, { title: "theirs", n: 7 });
    await context.unroute(zenithOnly());
    await sent(page);
    const [now] = await onServer({ n: 7, title });
    assert.equal(now?.objectId, objectId, policy);
    await change(objectId, { n: 0 });
    await page.close();
  }
});

test("a query answers with what is stored first, and alone without a connection", async () => {
  const page = await tab();
  await page.evaluate(() => t.add("kept"));
  await sent(page);
  const ask = () =>
    page.evaluate(async () => {
      let stored = null;
      const now = await t.offline.find(t.Notes().equalTo("title", "kept"), { onStored: (l) => (stored = t.titles(l)) });
      return [stored, t.titles(now)];
    });
  assert.deepEqual(await ask(), [null, ["kept"]]);
  await context.route(zenithOnly(), (route) => route.abort());
  await page.reload();
  await page.waitForFunction(() => window.t);
  assert.deepEqual(await ask(), [["kept"], ["kept"]]);
});

test("users: a live query feeds the store, the next user sees nothing, and signing out erases it", async (ctx) => {
  if (!zenith.users) return ctx.skip("needs engine-auth");
  const page = await tab();
  const signIn = (name) => page.evaluate(([n, p]) => t.sdk.ZenithUser.logIn(n, p), [name, zenith.password]);
  const stored = () => page.evaluate(async () => t.titles(await t.offline.query(t.Notes())));
  await signIn("ana");
  await page.evaluate(() => (window.live = t.offline.follow(t.Notes().equalTo("n", 42), "live")));
  await page.evaluate(() => new Promise((r) => live.subscription.on("open", r)));
  const res = await fetch(`${zenith.url}/classes/Note`, {
    method: "POST",
    headers: { "X-Parse-Application-Id": zenith.appId, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "live", n: 42, ACL: { "*": { read: true, write: true } } }),
  });
  const { objectId } = await res.json();
  const shows = (text) =>
    until(page, async () => t.titles(await t.offline.query(t.Notes(), "live")).join(), text);
  await shows("live");
  await change(objectId, { title: "live!" });
  await shows("live!");

  // A private write made without a connection, a reload in between: still ana's, and with her ACL.
  await context.route(zenithOnly(), (route) => route.abort());
  await page.evaluate(() => t.offline.saveEventually(new t.sdk.ZenithObject("Note").set({ title: "ana's" })));
  await page.reload();
  await page.waitForFunction(() => window.t);
  assert.deepEqual(await stored(), ["ana's", "live!"]);
  await signIn("luis");
  assert.deepEqual(await stored(), []);
  assert.equal(await page.evaluate(() => t.waiting()), 0);
  // With the network back, hers do not go out while he is the one signed in.
  const authors = [];
  await context.unroute(zenithOnly());
  page.on("request", (r) => r.method() === "POST" && zenithOnly().test(r.url()) && authors.push(JSON.parse(r.postData()).title));
  await page.evaluate(() => t.add("luis's"));
  await sent(page);
  await page.evaluate(() => t.offline.flush());
  assert.deepEqual(authors, ["luis's"]);
  await signIn("ana");
  await sent(page);
  assert.equal((await onServer({ title: "ana's" })).length, 0, "nobody else reads it");
  assert.deepEqual(await page.evaluate(async () => t.titles(await t.Notes().equalTo("title", "ana's").find())), ["ana's"]);

  const ana = await page.evaluate(() => t.sdk.ZenithUser.current().id);
  const keys = () => page.evaluate(() => 
    new Promise((resolve) => {
      const open = indexedDB.open("zenith-offline");
      open.onsuccess = () => {
        const all = open.result.transaction("entries").objectStore("entries").getAllKeys();
        all.onsuccess = () => resolve(all.result);
      };
    })
  );
  const hers = async () => (await keys()).filter((k) => String(k).includes(`/u:${ana}/`));
  assert.notEqual((await hers()).length, 0);
  await page.evaluate(() => t.sdk.ZenithUser.logOut());
  assert.deepEqual(await hers(), []);
});
