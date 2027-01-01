// The module clients (notifications, favorites and tags, email, calendar, automations, CSV, files, API keys) go
// through RESTController.send: refusals are ZenithErrors, a 209 ends the session. Plus the deprecated cookie adapter
// and the AI/Web3 wrappers. Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CookieStorageAdapter,
  Zenith,
  ZenithAPIKey,
  ZenithAutomation,
  ZenithCalendar,
  ZenithCloud,
  ZenithCloudFunctionMissingError,
  ZenithCSV,
  ZenithERP,
  ZenithEmail,
  ZenithError,
  ZenithFavoritesTags,
  ZenithFile,
  ZenithNotifications,
} from "../dist/index.js";

Zenith.initialize({ appId: "mod-app", serverURL: "http://zenith.invalid" });

function serve(answer) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    const call = { method: init?.method, path: u.pathname, query: u.search, headers: init?.headers ?? {}, body: init?.body };
    calls.push(call);
    const a = answer(call);
    const body = typeof a.body === "string" ? a.body : JSON.stringify(a.body ?? {});
    return new Response(body, { status: a.status ?? 200, headers: { "content-type": a.type ?? "application/json" } });
  };
  return calls;
}

test("a refusal of any module is a ZenithError with the server's code", async () => {
  serve(() => ({ status: 403, body: { code: 119, error: "Not allowed." } }));
  const clients = [
    () => new ZenithNotifications(Zenith).list(),
    () => new ZenithFavoritesTags(Zenith).listFavorites(),
    () => new ZenithEmail(Zenith).listChannels(),
    () => new ZenithCalendar(Zenith).listEvents(),
    () => new ZenithAutomation(Zenith).listRules(),
    () => new ZenithCSV(Zenith).schema(),
    () => new ZenithFile("a.txt", new Blob(["x"], { type: "text/plain" })).save(),
  ];
  for (const call of clients) {
    await assert.rejects(call, (e) => e instanceof ZenithError && e.code === 119 && e.message === "Not allowed.");
  }
});

test("a 209 on a module call ends the session", async () => {
  await Zenith.setSessionTokenAsync("r:gone");
  serve(() => ({ status: 400, body: { code: 209, error: "Invalid session token." } }));
  await assert.rejects(() => new ZenithFavoritesTags(Zenith).listTags("w1"), (e) => e.code === 209);
  assert.equal(Zenith.sessionToken, undefined);
});

test("queries, ids and bodies are sent as the server expects", async () => {
  const calls = serve((c) => (c.path.startsWith("/zen/csv/export") ? { body: "a,b\n1,2", type: "text/csv" } : { body: { ok: true } }));
  await new ZenithEmail(Zenith).listThreads({ channelId: "c1", limit: 5, status: undefined });
  await new ZenithFavoritesTags(Zenith).getTagsForRecord("Deal", "d/1");
  await new ZenithCSV(Zenith).import("Contact", "name\nAna", { dryRun: true });
  assert.equal(await new ZenithCSV(Zenith).export("Contact", { fields: ["name", "email"] }), "a,b\n1,2");
  await new ZenithNotifications(Zenith).markRead("n1");
  assert.deepEqual(calls.map((c) => [c.method, c.path + c.query]), [
    ["GET", "/zen/email/threads?channelId=c1&limit=5"],
    ["GET", "/zen/tags/record/Deal/d%2F1"],
    ["POST", "/zen/csv/import/Contact?dryRun=true"],
    ["GET", "/zen/csv/export/Contact?fields=name%2Cemail"],
    ["PUT", "/zen/notifications/n1/read"],
  ]);
  assert.equal(calls[2].headers["Content-Type"], "text/plain");
  assert.equal(calls[2].body, "name\nAna");
});

test("ZenithAPIKey: the master key when configured, otherwise the client's own key or session", async () => {
  const record = { id: "ABCD2345", name: "k", prefix: "sk", env: "live", scopes: [], createdAt: "2026-12-01T00:00:00Z" };
  const calls = serve(() => ({ body: { results: [record] } }));
  await ZenithAPIKey.list({ apiKey: "sk_live_manager" });
  assert.equal(calls[0].headers["Authorization"], "Bearer sk_live_manager");
  assert.equal(calls[0].headers["X-Parse-Master-Key"], undefined);
  await Zenith.setSessionTokenAsync("r:me");
  await ZenithAPIKey.list();
  assert.equal(calls[1].headers["X-Parse-Session-Token"], "r:me");
  await Zenith.setSessionTokenAsync(undefined);

  Zenith.initialize({ appId: "mod-app", serverURL: "http://zenith.invalid", masterKey: "mk" });
  const [key] = await ZenithAPIKey.list();
  assert.equal(calls[2].headers["X-Parse-Master-Key"], "mk");
  await key.revoke("old");
  assert.equal(calls[3].path, "/zen/api-keys/ABCD2345/revoke");
  assert.equal(calls[3].headers["X-Parse-Master-Key"], "mk");
  Zenith.initialize({ appId: "mod-app", serverURL: "http://zenith.invalid" });
});

test("CookieStorageAdapter writes a session cookie, Secure and SameSite=Strict, and is deprecated", async () => {
  const written = [];
  globalThis.document = {
    get cookie() { return "Zenith/a/sessionToken=legacy"; },
    set cookie(v) { written.push(v); },
  };
  const warn = console.warn;
  const warnings = [];
  console.warn = (m) => warnings.push(String(m));
  try {
    const store = new CookieStorageAdapter();
    new CookieStorageAdapter();
    await store.setItem("Zenith/a/sessionToken", "r:1");
    assert.equal(written[0], "Zenith%2Fa%2FsessionToken=r%3A1; path=/; secure; samesite=strict");
    assert.doesNotMatch(written[0], /max-age|expires/i);
    // The year-long cookie of an older version is not read, and is removed.
    assert.equal(await store.getItem("Zenith/a/sessionToken"), null);
    assert.equal(written[1], "Zenith/a/sessionToken=; path=/; max-age=0");
    assert.equal(warnings.filter((w) => w.includes("deprecated")).length, 1);
  } finally {
    console.warn = warn;
    delete globalThis.document;
  }
});

test("Zenith.AI and Zenith.Web3 explain a missing app function with a typed error", async () => {
  serve(() => ({ status: 400, body: { code: 141, error: 'Invalid function: "ai_prompt".' } }));
  await assert.rejects(
    () => Zenith.AI.prompt("bot", "hi"),
    (e) => e instanceof ZenithCloudFunctionMissingError && e.code === 141 && e.functionName === "ai_prompt" &&
      /does not define/.test(e.message),
  );
  serve(() => ({ status: 400, body: { code: 141, error: 'Invalid function: "web3_call".' } }));
  await assert.rejects(() => Zenith.Web3.call("0x1", "balanceOf", []), (e) => e.functionName === "web3_call");
  // A function that exists but fails keeps its own error.
  serve(() => ({ status: 400, body: { code: 141, error: "Out of credits." } }));
  await assert.rejects(() => Zenith.AI.prompt("bot", "hi"), (e) => !(e instanceof ZenithCloudFunctionMissingError) && e.code === 141);
});

test("a filter on a protected field is a ZenithProtectedFieldError (code 119)", async () => {
  const { ZenithQuery, ZenithProtectedFieldError } = await import("../dist/index.js");
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ code: 119, error: "This user is not allowed to query salary on class Employee" }), { status: 403 });
  await assert.rejects(
    () => new ZenithQuery("Employee").equalTo("salary", 1).find(),
    (e) => e instanceof ZenithProtectedFieldError && e.code === 119 && e.field === "salary" && e.className === "Employee",
  );
  globalThis.fetch = async () => new Response(JSON.stringify({ code: 119, error: "Permission denied." }), { status: 403 });
  await assert.rejects(() => new ZenithQuery("Employee").find(), (e) => e.code === 119 && !(e instanceof ZenithProtectedFieldError));
});

test("the calls that only the master key may make send it; those of a person do not", async () => {
  const saved = Zenith.getConfig();
  Zenith.initialize({ ...saved, masterKey: "mk" });
  try {
    const calls = serve(() => ({ body: {} }));
    const pointer = { __type: "Pointer", className: "_User", objectId: "u" };
    const rules = new ZenithAutomation(Zenith);
    const master = [
      () => ZenithERP.Products.list(), () => ZenithERP.Products.get("p"), () => ZenithERP.Products.create({ sku: "a", name: "a", salePrice: 1 }),
      () => ZenithERP.Products.update("p", {}), () => ZenithERP.Products.delete("p"), () => ZenithERP.Inventory.getStock("p"),
      () => ZenithERP.Orders.create({ type: "sale", items: [] }), () => ZenithERP.Orders.update("o", {}), () => ZenithERP.Orders.approve("o"),
      () => ZenithERP.Orders.fulfill("o"), () => ZenithERP.Orders.list({}, { useMasterKey: true }),
      () => ZenithERP.Invoices.create({ customer: pointer, lines: [] }), () => ZenithERP.Invoices.update("i", {}),
      () => ZenithERP.Employees.list(), () => ZenithERP.Employees.create({}),
      () => rules.listRules(), () => rules.getRule("r"), () => rules.createRule({}), () => rules.updateRule("r", {}), () => rules.toggleRule("r"),
      () => rules.testRule("r", {}), () => rules.getLogs("r"), () => rules.deleteRule("r"), () => rules.listActions(),
      () => new ZenithCSV(Zenith).import("Contact", "name\nAna"), () => new ZenithCSV(Zenith).export("Contact"),
      () => new ZenithCSV(Zenith).schema(), () => new ZenithCalendar(Zenith).bookSlot("s", "a@example.test"),
    ];
    for (const call of master) {
      await call();
      assert.equal(calls.at(-1).headers["X-Parse-Master-Key"], "mk", `${calls.at(-1).method} ${calls.at(-1).path}`);
    }
    for (const call of [() => ZenithERP.Orders.list(), () => ZenithERP.Orders.get("o"), () => ZenithERP.Invoices.list(), () => ZenithERP.Invoices.get("i")]) {
      await call();
      assert.equal(calls.at(-1).headers["X-Parse-Master-Key"], undefined, calls.at(-1).path);
    }
  } finally {
    Zenith.initialize(saved);
  }
});

test("ZenithCloud.run sends a FormData as is and an object as JSON", async () => {
  const calls = serve(() => ({ body: { result: 7 } }));
  const form = new FormData();
  form.append("doc", new Blob(["x"]), "a.txt");
  assert.equal(await ZenithCloud.run("up", form), 7);
  assert.equal(await ZenithCloud.run("up", { a: 1 }), 7);
  assert.equal(calls[0].path, "/functions/up");
  assert.equal(calls[0].body, form);
  assert.equal(calls[0].headers["Content-Type"], undefined); // fetch writes it, with the boundary
  assert.equal(calls[1].body, '{"a":1}');
  assert.equal(calls[1].headers["Content-Type"], "application/json");
});

test("the lists of the CRM and the employees send every option", async () => {
  const calls = serve(() => ({ body: { results: [] } }));
  const options = { limit: 5, skip: 10, order: "-createdAt", where: { a: 1 }, count: true };
  const { ZenithCRM } = await import("../dist/index.js");
  for (const list of [ZenithCRM.Contacts.list, ZenithCRM.Leads.list, ZenithCRM.Deals.list, ZenithERP.Employees.list]) await list(options);
  const query = { limit: "5", skip: "10", order: "-createdAt", where: '{"a":1}' };
  const sent = calls.map((c) => Object.fromEntries(new URLSearchParams(c.query)));
  assert.deepEqual(sent, [{ ...query, count: "1" }, { ...query, count: "1" }, { ...query, count: "1" }, query]);
});
