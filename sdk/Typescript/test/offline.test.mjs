// Offline: the local store, the queue of writes and the kept queries, against a small server with Zenith's rules for
// request ids and versions. IndexedDB, several tabs and a real Zenith are in test/browser. Runs on the build.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

class FakeStorage {
  #m = new Map();
  getItem(k) { return this.#m.get(k) ?? null; }
  setItem(k, v) { this.#m.set(k, String(v)); }
  removeItem(k) { this.#m.delete(k); }
  clear() { this.#m.clear(); }
}
globalThis.window = { localStorage: new FakeStorage(), sessionStorage: new FakeStorage() };

const { LiveQueryClient, Zenith, ZenithObject, ZenithQuery, ZenithUser } = await import("../dist/index.js");
const { AsyncStorageOfflineStore, MemoryOfflineStore, ZenithOffline } = await import("../dist/offline/mod.js");
const { applyFields, matches, sortBy } = await import("../dist/offline/match.js");

Zenith.initialize({ appId: "off-app", serverURL: "http://zenith.invalid" });

/** `/classes` as Zenith serves it: request ids that run once, `Zen-If-Updated-At`, and a net that fails on demand. */
function server() {
  const s = { rows: new Map(), seen: new Map(), log: [], down: false, loseAnswers: 0, answer: null, clock: Date.parse("2026-01-01") };
  let ids = 0;
  const tick = () => new Date((s.clock += 1000)).toISOString();
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  s.put = (id, fields) => s.rows.set(id, { ...s.rows.get(id), ...fields, objectId: id, updatedAt: tick() });
  globalThis.fetch = async (url, init) => {
    if (s.down) throw new TypeError("fetch failed");
    const { pathname, searchParams } = new URL(String(url));
    const [, , className, id] = pathname.split("/");
    const body = init.body ? JSON.parse(init.body) : undefined;
    const h = init.headers;
    const token = h["X-Parse-Session-Token"];
    if (pathname === "/login") return json({ objectId: body.username, username: body.username, sessionToken: `r:${body.username}` });
    if (pathname === "/logout") return json({});
    s.log.push({ method: init.method, className, id, body, token, tenant: h["Zen-Tenant-Id"] });
    const special = s.answer?.({ method: init.method, className, id, body });
    if (special) return special;
    if (init.method === "GET") {
      if (id) return s.rows.has(id) ? json(s.rows.get(id)) : json({ code: 101, error: "not found" }, 404);
      const where = JSON.parse(searchParams.get("where") ?? "{}");
      return json({ results: [...s.rows.values()].filter((r) => r.c === className && matches(r, where, () => [])).map(({ c, ...r }) => r) });
    }
    const rid = `${token}${h["Zen-Request-Id"]}`;
    if (s.seen.has(rid)) return json({ code: 159, error: "Duplicate request", result: s.seen.get(rid) }, 400);
    let row = id ? s.rows.get(id) : undefined;
    if (id && !row) return json({ code: 101, error: "not found" }, 404);
    if (h["Zen-If-Updated-At"] && h["Zen-If-Updated-At"] !== row.updatedAt) return json({ code: 650, error: "changed" }, 409);
    const now = tick();
    if (init.method === "DELETE") {
      s.rows.delete(id);
      row = {};
    } else {
      const objectId = id ?? `srv${++ids}`;
      row = { createdAt: now, ...applyFields(row ?? {}, body), c: className, objectId, updatedAt: now };
      s.rows.set(objectId, row);
    }
    const { objectId, createdAt, updatedAt } = row;
    s.seen.set(rid, { objectId, createdAt, updatedAt });
    if (s.loseAnswers > 0) {
      s.loseAnswers--;
      throw new TypeError("connection reset");
    }
    return json(row, id ? 200 : 201);
  };
  return s;
}

let api, store, open = [];
const tab = (options = {}) => {
  const o = new ZenithOffline({ store, ...options });
  open.push(o);
  return o;
};
/** Sends until nothing can be sent, as the timer would. */
const settle = async (o) => {
  for (let i = 0; i < 20 && (await o.pending()).some((w) => !w.error); i++) await o.flush();
};
const until = async (done, what) => {
  const limit = Date.now() + 20_000;
  while (!await done()) {
    assert.ok(Date.now() < limit, `never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
};
const titles = (list) => list.map((o) => o.get("title"));
const note = (fields) => new ZenithObject("Note").set(fields);
const Notes = () => new ZenithQuery("Note");

beforeEach(async () => {
  api = server();
  store = new MemoryOfflineStore();
  await ZenithUser.logIn("ana", "x");
});
afterEach(async () => {
  for (const o of open.splice(0)) o.close();
  await ZenithUser.logOut();
  Zenith.setTenant(undefined);
});

test("pin, query, unpin: the local store answers without the network", async () => {
  const off = tab();
  const rows = ["b", "a", "c"].map((title, n) => new ZenithObject("Note", { objectId: title, title, n, updatedAt: "2026-01-01T00:00:00.000Z" }));
  await off.pin(rows, "home");
  await off.pin(rows[0]);
  api.down = true;
  assert.deepEqual(titles(await off.query(Notes().ascending("title"))), ["a", "b", "c"]);
  assert.deepEqual(titles(await off.query(Notes().greaterThan("n", 0).descending("n").limit(1))), ["c"]);
  assert.deepEqual(titles(await off.query(Notes(), "_default")), ["b"]);
  await off.unpinAll("home");
  assert.deepEqual(titles(await off.query(Notes())), ["b"]);
  await off.unpin(rows[0]);
  assert.deepEqual(await off.query(Notes()), []);
  await assert.rejects(() => off.pin(rows).then(() => off.query(Object.assign(Notes(), { _where: { place: { $nearSphere: {} } } }))), (e) => e.code === 102);
});

test("writes wait without a connection, survive a reload and go out in order with their pointers", async () => {
  const off = tab();
  api.down = true;
  const list = new ZenithObject("List").set("name", "shopping");
  const bread = note({ title: "bread", list });
  await off.saveEventually(bread); // saves the list first
  bread.set("title", "rye bread").increment("times", 2);
  await off.saveEventually(bread);
  const gone = note({ title: "gone" });
  await off.saveEventually(gone);
  await off.destroyEventually(gone);
  const [here] = await off.query(Notes().equalTo("title", "rye bread").include("list"));
  assert.equal(here.get("list").name, "shopping");
  assert.equal(here.get("times"), 2);
  assert.equal(here.id, undefined);
  assert.deepEqual((await off.pending()).map((w) => w.kind), ["create", "create", "update", "create", "delete"]);
  off.close();

  api.down = false;
  const after = tab(); // the page again
  await settle(after);
  assert.deepEqual(api.log.map((r) => [r.method, r.className, r.id]), [
    ["POST", "List", undefined], ["POST", "Note", undefined], ["PUT", "Note", "srv2"], ["POST", "Note", undefined], ["DELETE", "Note", "srv3"],
  ]);
  assert.deepEqual(api.rows.get("srv2").list, { __type: "Pointer", className: "List", objectId: "srv1" });
  assert.deepEqual([api.rows.get("srv2").title, api.rows.get("srv2").times], ["rye bread", 2]);
  // Only what changed went in the second save.
  assert.deepEqual(Object.keys(api.log[2].body).sort(), ["times", "title"]);

  // An object read before it was sent is still the same one afterwards.
  here.set("done", true);
  await after.saveEventually(here);
  await settle(after);
  assert.equal(api.rows.get("srv2").done, true);
  assert.equal(api.rows.size, 2);
});

test("a lost answer is not a second write, and the new object learns its id", async () => {
  const off = tab();
  const sent = [];
  off.on("sent", (e) => sent.push(e.objectId));
  api.loseAnswers = 1;
  const n = note({ title: "once" });
  await off.saveEventually(n);
  await settle(off);
  n.increment("times");
  api.loseAnswers = 1;
  await off.saveEventually(n);
  await settle(off);
  assert.equal(api.rows.size, 1);
  assert.equal(api.rows.get("srv1").times, 1);
  assert.equal(n.id, "srv1");
  assert.ok(n.updatedAt instanceof Date);
  assert.deepEqual(sent, ["srv1", "srv1"]);
});

for (const locks of [true, false]) {
  test(`two tabs send each write once (${locks ? "Web Locks" : "without Web Locks"})`, async () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    if (!locks) Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
    try {
      const [a, b] = [tab(), tab()];
      api.down = true;
      for (let i = 0; i < 6; i++) await (i % 2 ? a : b).saveEventually(note({ title: `n${i}` }));
      api.down = false;
      await until(async () => {
        await Promise.all([a.flush(), b.flush()]);
        return (await a.pending()).length === 0;
      }, "the queue empties");
      assert.deepEqual([...api.rows.values()].map((r) => r.title), ["n0", "n1", "n2", "n3", "n4", "n5"]);
      assert.equal(api.log.length, 6, "not one request was sent twice");
    } finally {
      if (!locks) Object.defineProperty(globalThis, "navigator", real);
    }
  });
}

test("a repeat the server is still applying keeps its write until the result is known", async () => {
  const off = tab();
  let answers = 0;
  api.answer = ({ method }) => method === "POST" && ++answers <= 3 && new Response(JSON.stringify({ code: 159, error: "Duplicate request", pending: true }), { status: 409 });
  await off.saveEventually(note({ title: "once" }));
  for (let i = 0; i < 3; i++) {
    await until(() => answers === i + 1, "a request");
    assert.deepEqual((await off.pending()).map((w) => [w.kind, w.error]), [["create", undefined]]);
    await off.flush();
  }
  await settle(off);
  assert.deepEqual([...api.rows.values()].map((r) => r.title), ["once"]);
});

test("without Web Locks, a tab that dies while it sends leaves the write to the other, which does not repeat it", async () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const clock = Date.now;
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
  const network = globalThis.fetch;
  try {
    let posts = 0;
    // The first request reaches the server and its tab never hears of it again.
    globalThis.fetch = async (url, init) => {
      if (init.method !== "POST" || ++posts > 1) return await network(url, init);
      await network(url, init);
      return await new Promise(() => {});
    };
    const [dead, alive] = [tab(), tab()];
    await dead.saveEventually(note({ title: "n0" }));
    await until(() => posts === 1 && api.rows.size === 1, "the server has the first");
    await alive.saveEventually(note({ title: "n1" }));
    await alive.flush();
    assert.equal((await alive.pending()).length, 2, "the other one still holds the turn");
    Date.now = () => clock() + 60_000;
    await settle(alive);
    assert.deepEqual([...api.rows.values()].map((r) => r.title), ["n0", "n1"]);
  } finally {
    Date.now = clock;
    Object.defineProperty(globalThis, "navigator", real);
  }
});

test("the device has no room: the save says so, keeps the change, and nothing is written twice", async () => {
  const off = tab();
  const real = store.transact;
  const full = () => Promise.reject(new DOMException("full", "QuotaExceededError"));
  const mine = note({ title: "big" });
  store.transact = full;
  await assert.rejects(() => off.saveEventually(mine), { name: "QuotaExceededError" });
  store.transact = real;
  assert.deepEqual(await off.pending(), []);
  // No room left once the server has it: the write waits, and its repeat is not a second one.
  const network = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const answer = await network(url, init);
    if (init.method === "POST") store.transact = full;
    return answer;
  };
  await off.saveEventually(mine);
  await until(() => store.transact === full, "the server has it");
  await off.flush();
  globalThis.fetch = network;
  store.transact = real;
  assert.equal((await off.pending()).length, 1);
  await settle(off);
  assert.deepEqual([[...api.rows.values()].map((r) => r.title), mine.objectId], [["big"], "srv1"]);
});

test("a browser that refuses to store: find still answers with the server, and a save is an error", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const refuse = () => Promise.reject(new DOMException("denied", "SecurityError"));
  api.put("n1", { c: "Note", title: "there" });
  const off = new ZenithOffline({ store: { read: refuse, transact: refuse } });
  open.push(off);
  assert.deepEqual(titles(await off.find(Notes())), ["there"]);
  assert.equal(warn.mock.callCount(), 1);
  await assert.rejects(() => off.saveEventually(note({ title: "x" })), { name: "SecurityError" });
});

async function conflict(policy) {
  api.put("n1", { c: "Note", title: "first", n: 1 });
  const off = tab({ conflict: policy });
  const [mine] = await off.find(Notes());
  await off.pin(mine);
  api.down = true;
  mine.set("title", "mine");
  await off.saveEventually(mine);
  mine.set("n", 5);
  await off.saveEventually(mine);
  api.down = false;
  api.put("n1", { title: "theirs", other: true });
  const lost = [];
  off.on("overruled", (c) => lost.push([c.write.fields, c.server.get("title")]));
  await settle(off);
  return { off, lost, row: api.rows.get("n1") };
}

test("a newer version on the server: the client's fields win by default, and the rest stays", async () => {
  const { row } = await conflict(undefined);
  assert.deepEqual([row.title, row.n, row.other], ["mine", 5, true]);
});

test("a newer version on the server: \"server\" drops the writes and stores what the server has", async () => {
  const { off, lost, row } = await conflict("server");
  assert.deepEqual([row.title, row.n], ["theirs", 1]);
  assert.deepEqual(lost, [[{ title: "mine" }, "theirs"], [{ n: 5 }, "theirs"]]);
  assert.deepEqual(titles(await off.query(Notes())), ["theirs"]);
});

test("a newer version on the server: a function decides, and its own writes are no conflict", async () => {
  const asked = [];
  const { off, row } = await conflict(({ write, server }) => {
    asked.push(write.fields);
    return { title: `${write.fields.title} + ${server.get("title")}` };
  });
  assert.deepEqual(asked, [{ title: "mine" }], "the second write is over the version the first one made");
  assert.deepEqual([row.title, row.n], ["mine + theirs", 5]);
  // Two copies of the object in the page: the second one was read before the first was saved.
  const [[one], [two]] = [await off.query(Notes()), await off.query(Notes())];
  await off.saveEventually(one.set("title", "again"));
  await settle(off);
  await off.saveEventually(two.set("n", 6));
  await settle(off);
  assert.equal(asked.length, 1);
  assert.equal(api.rows.get("n1").n, 6);
});

test("a refused write stays with its reason, holds what hangs from it, and can go again or be forgotten", async () => {
  const off = tab();
  const failed = [];
  off.on("failed", (w) => failed.push(w.error.code));
  api.answer = ({ body }) => body?.name === "bad" && new Response(JSON.stringify({ code: 142, error: "no" }), { status: 400 });
  const list = new ZenithObject("List").set("name", "bad");
  await off.saveEventually(note({ title: "in the list", list }));
  await off.saveEventually(note({ title: "alone" }));
  await until(() => api.rows.size === 1, "the write that depends on nobody goes");
  const [refused, held] = await off.pending();
  assert.deepEqual([failed, refused.error.code, held.error], [[142], 142, undefined]);
  await off.retry(refused.id, { name: "good" });
  await settle(off);
  assert.equal(api.rows.size, 3);

  await off.saveEventually(note({ title: "in a bad list", list: new ZenithObject("List").set("name", "bad") }));
  await until(async () => (await off.pending())[0]?.error, "the list is refused");
  await off.discard((await off.pending())[0].id);
  await until(async () => (await off.pending())[0]?.error?.code === 101, "the note says its list will not exist");
});

test("a server that fails is tried again, a sign-in page of the network is no answer, and a 500 for ever is a refusal", async () => {
  const off = tab();
  const answers = [new Response("<html>Wi-Fi</html>"), new Response("", { status: 503 }), new Response("{}", { status: 500 })];
  api.answer = () => answers.shift();
  await off.saveEventually(note({ title: "x" }));
  await settle(off);
  assert.equal(api.rows.size, 1);
  api.answer = () => new Response("{}", { status: 500 });
  await off.saveEventually(note({ title: "y" }));
  await settle(off);
  assert.equal((await off.pending())[0].error.code, 500);
});

test("each user sees their own, signing out erases it, and an ended session keeps only the writes", async () => {
  const off = tab();
  api.down = true;
  await off.pin(new ZenithObject("Note", { objectId: "p1", title: "ana's" }));
  await off.saveEventually(note({ title: "ana's new" }));
  api.down = false;
  api.answer = () => new Response("", { status: 503 });
  await ZenithUser.logIn("ben", "x"); // without signing out first
  assert.deepEqual([await off.query(Notes()), await off.pending()], [[], []]);
  await ZenithUser.logIn("ana", "x");
  assert.deepEqual(titles(await off.query(Notes().ascending("title"))), ["ana's", "ana's new"]);

  await Zenith.endSession("invalid");
  assert.deepEqual(await off.query(Notes()), []);
  await ZenithUser.logIn("ana", "x");
  assert.deepEqual(titles(await off.query(Notes())), ["ana's new"]);

  await ZenithUser.logOut();
  assert.equal((await store.read(["off-app/u:ana/"])).size, 0);
  await ZenithUser.logIn("ana", "x");
  assert.deepEqual([await off.query(Notes()), await off.pending()], [[], []]);
  assert.ok(api.log.every((r) => r.token === "r:ana"), "nothing went out as another user");
});

test("signing out in the middle of a request stores nothing of it afterwards", async () => {
  const off = tab();
  let answer;
  const network = globalThis.fetch;
  globalThis.fetch = (url, init) =>
    init.method === "GET" ? new Promise((r) => (answer = () => r(new Response(JSON.stringify({ results: [{ objectId: "s", title: "secret" }] }))))) : network(url, init);
  const asking = off.find(Notes()).catch((e) => e.code);
  await until(() => answer, "the request leaves");
  await ZenithUser.logOut();
  answer();
  assert.equal(await asking, 206);
  assert.equal((await store.read([""])).size, 0);
});

test("a token without its user is refused, and so are passwords", async () => {
  const off = tab();
  const account = new ZenithUser({ username: "new" });
  await assert.rejects(() => off.saveEventually(account), (e) => e.code === 142);
  await Zenith.setSessionTokenAsync("r:somebody");
  await assert.rejects(() => off.query(Notes()), (e) => e.code === 206);
  await ZenithUser.logIn("ana", "x");
});

test("find: what is kept first, then the server; without a connection, what is kept; old queries leave", async () => {
  api.put("n1", { c: "Note", title: "one", done: false });
  const off = tab({ maxQueries: 1 });
  const open = () => Notes().equalTo("done", false).ascending("title");
  assert.deepEqual(titles(await off.find(open())), ["one"]);
  api.put("n2", { c: "Note", title: "two", done: false });
  let stored;
  const fresh = await off.find(open(), { onStored: (list) => (stored = titles(list)) });
  assert.deepEqual([stored, titles(fresh)], [["one"], ["one", "two"]]);

  api.down = true;
  fresh[0].set("done", true);
  await off.saveEventually(fresh[0]);
  await off.saveEventually(note({ title: "new", done: false }));
  assert.deepEqual(titles(await off.find(open())), ["new", "two"], "with the waiting writes applied");
  await assert.rejects(() => off.find(Notes()), TypeError);
  api.down = false;
  await settle(off);
  // The one just used stays, whatever the clock says.
  const now = Date.now;
  Date.now = () => 1000;
  try {
    await off.find(Notes());
  } finally {
    Date.now = now;
  }
  api.down = true;
  assert.deepEqual(titles(await off.find(Notes())).length, 3);
  await assert.rejects(() => off.find(open()), TypeError);
});

test("the customer of a write is the one it was made for", async () => {
  const off = tab();
  api.down = true;
  Zenith.setTenant("acme");
  await off.saveEventually(note({ title: "for acme" }));
  Zenith.setTenant("globex");
  await off.saveEventually(note({ title: "for globex" }));
  assert.deepEqual(titles(await off.query(Notes())), ["for globex"]);
  Zenith.setTenant(null);
  api.down = false;
  await settle(off);
  assert.deepEqual(api.log.map((r) => r.tenant), ["acme", "globex"]);
});

test("follow: a live query keeps the pins, in the order of its events, and asks again after a cut", async () => {
  api.put("n1", { c: "Note", title: "one" });
  api.put("n2", { c: "Note", title: "two" });
  const off = tab();
  const real = LiveQueryClient.open;
  LiveQueryClient.open = () => {};
  try {
    const { subscription, stop } = off.follow(Notes(), "live");
    subscription._emitLifecycle("open");
    const at = (s) => ({ __type: "Date", iso: `2026-02-01T00:00:0${s}.000Z` });
    subscription._emit("update", { __type: "Object", className: "Note", objectId: "n1", title: "one!", updatedAt: at(1) });
    subscription._emit("update", { className: "Note", objectId: "n1", title: "older", updatedAt: "2025-01-01T00:00:00.000Z" });
    subscription._emit("create", { className: "Note", objectId: "n3", title: "three", updatedAt: at(2) });
    subscription._emit("delete", { className: "Note", objectId: "n2" });
    const shown = async () => titles(await off.query(Notes().ascending("title"), "live")).join();
    await until(async () => await shown() === "one!,three", "the events are applied over the answer");
    subscription._emit("leave", { className: "Note", objectId: "n3", title: "three" });
    await until(async () => await shown() === "one!", "what leaves the query loses the pin");
    api.rows.delete("n1"); // while the socket was cut
    subscription._emitLifecycle("open");
    await until(async () => await shown() === "two", "the whole answer again");
    stop();
  } finally {
    LiveQueryClient.open = real;
  }
});

test("AsyncStorage, versions 2 and 3: the same store, one transaction after another", async () => {
  for (const version of [2, 3]) {
    const m = new Map();
    const slow = (f) => async (...a) => (await new Promise((r) => setTimeout(r, 1)), f(...a));
    const storage = {
      getItem: slow((k) => m.get(k) ?? null),
      setItem: slow((k, v) => m.set(k, v)),
      removeItem: slow((k) => m.delete(k)),
      getAllKeys: slow(() => [...m.keys()]),
      ...(version === 3
        ? { setMany: slow((o) => Object.entries(o).forEach(([k, v]) => m.set(k, v))), removeMany: slow((ks) => ks.forEach((k) => m.delete(k))) }
        : { multiSet: slow((es) => es.forEach(([k, v]) => m.set(k, v))), multiRemove: slow((ks) => ks.forEach((k) => m.delete(k))) }),
    };
    m.set("the app's", "1");
    store = new AsyncStorageOfflineStore(storage);
    await Promise.all(Array.from({ length: 10 }, () =>
      store.transact(["n"], (e) => ({ changes: [["n", (e.get("n") ?? 0) + 1]], result: 0 }))));
    assert.equal((await store.read(["n"])).get("n"), 10);
    const off = tab();
    await off.saveEventually(note({ title: `v${version}` }));
    await settle(off);
    assert.equal(api.rows.size, version - 1);
    await off.clear();
    assert.deepEqual([...m.keys()].sort(), ["ZenithOffline/n", "the app's"].sort());
  }
});

test("matches and sortBy: the server's meaning", () => {
  const p = { __type: "Pointer", className: "User", objectId: "u" };
  const row = { a: 5, tags: ["x", "y"], owner: { objectId: "u", className: "User", __type: "Pointer" }, at: { __type: "Date", iso: "2026-01-02T00:00:00.000Z" }, deep: { k: null }, path: { to: "a.b" } };
  const yes = [{ tags: "x" }, { owner: p }, { a: { $gt: 4, $lte: 5 } }, { at: { $gt: { __type: "Date", iso: "2026-01-01T00:00:00.000Z" } } }, { "deep.k": null }, { missing: null },
    { tags: { $all: ["x", "y"] } }, { a: { $in: [1, 5] } }, { tags: { $regex: "^X", $options: "i" } }, { $or: [{ a: 1 }, { a: 5 }] }, { missing: { $exists: false } }, { a: { $ne: 4 } },
    { tags: { $regex: "^\\Qx\\E$" } }, { "path.to": { $regex: "a\\.b" } },
    { owner: { $inQuery: { className: "User", where: { ok: true } } } }];
  const no = [{ tags: "z" }, { a: { $gt: "4" } }, { a: { $nin: [5] } }, { $nor: [{ a: 5 }] }, { missing: { $gt: 0 } }, { owner: { $notInQuery: { className: "User", where: {} } } }];
  const rowsOf = () => [{ objectId: "u", ok: true }];
  for (const w of yes) assert.equal(matches(row, w, rowsOf), true, JSON.stringify(w));
  for (const w of no) assert.equal(matches(row, w, rowsOf), false, JSON.stringify(w));
  // As LiveQuery on the server: text only, never a pattern that could hang the page.
  for (const w of [{ $regex: "(a+)+$" }, { $regex: "x.*" }, { $regex: "x", $options: "s" }, { $regex: "x".repeat(257) }, { $regex: 5 }]) {
    assert.throws(() => matches(row, { tags: w }, rowsOf), (e) => e.code === 102, JSON.stringify(w));
  }
  assert.deepEqual(sortBy([{ n: 2, k: "b" }, { n: 2, k: "a" }, {}, { n: 3 }], "-n,k").map((r) => [r.n, r.k]), [[3, undefined], [2, "a"], [2, "b"], [undefined, undefined]]);
});

test("a user's session token and password are never stored with the offline data", async () => {
  const off = tab();
  const stored = async () => JSON.stringify([...await store.read([""])]);
  const user = await ZenithUser.logIn("ana", "x");
  api.down = true;
  await off.pin(user);
  // The one read back after a reload has the token set again, as a change.
  ZenithUser._currentUser = null;
  const back = await ZenithUser.currentAsync();
  back.set("city", "Mérida");
  await off.saveEventually(back);
  assert.match(await stored(), /Mérida/);
  back.set("password", "a long new phrase");
  await off.pin(back);
  await assert.rejects(off.saveEventually(back), /never stored/);
  assert.doesNotMatch(await stored(), /sessionToken|r:ana|long new phrase/);
});
