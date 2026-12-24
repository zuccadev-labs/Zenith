/**
 * The workerd provider (ADR-025, experimental): the generated Wrangler project, its router (driven
 * in-process over the local provider), the HTTP client, the checks of the runner and what happens to a
 * config that still names celld. `tests/integration/cells-workerd.test.ts` runs the real binary.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  generateWorkerdProject,
  startWorkerd,
  WORKERD_VERSION,
  WorkerdCellsClient,
  workerdWranglerConfig,
} from "../../src/traits/cells/workerd.ts";
import { LocalCellsProvider } from "../../src/traits/cells/local.ts";
import { CellError } from "../../src/traits/cells/types.ts";
import { createCellsApi } from "../../src/traits/cells/api.ts";

const FIXTURE = new URL("../fixtures/cells/counter-cell.js", import.meta.url).pathname;

Deno.test("workerd: wrangler.json declares the bindings and the SQLite migration", () => {
  const c = workerdWranglerConfig({
    name: "zenith-app1",
    classes: [{ className: "Counter", binding: "COUNTER", module: FIXTURE }, {
      className: "Room",
      module: FIXTURE,
    }],
    vars: { MODE: "x" },
  });
  assertEquals(c.main, "zenith-entry.js");
  assertEquals(c.durable_objects.bindings, [
    { name: "COUNTER", class_name: "Counter" },
    { name: "Room", class_name: "Room" },
  ]);
  assertEquals(c.migrations, [{ tag: "v1", new_sqlite_classes: ["Counter", "Room"] }]);
  assertEquals(c.vars, { MODE: "x" });
  // workerd refuses to start without the token, and the config only holds its name.
  assertEquals(c.secrets, { required: ["ZENITH_CELLS_TOKEN"] });
  assertThrows(() => workerdWranglerConfig({ name: "bad name", classes: [] }), CellError);
  assertThrows(
    () =>
      workerdWranglerConfig({
        name: "a",
        classes: [{ className: "A", binding: "X", module: FIXTURE }, {
          className: "B",
          binding: "X",
          module: FIXTURE,
        }],
      }),
    CellError,
    "duplicated",
  );
  for (const extra of [{ vars: { ZENITH_CELLS_TOKEN: "x" } }, { binding: "ZENITH_CELLS_TOKEN" }]) {
    assertThrows(
      () =>
        workerdWranglerConfig({
          name: "a",
          classes: [{ className: "A", module: FIXTURE, binding: (extra as any).binding }],
          vars: (extra as any).vars,
        }),
      CellError,
      "secret",
    );
  }
});

Deno.test("workerd: JavaScript modules run without esbuild; TypeScript is bundled", () => {
  const of = (module: string, bundle?: boolean) =>
    workerdWranglerConfig({ name: "a", classes: [{ className: "A", module }], bundle }).no_bundle;
  assertEquals([of("a.js"), of("a.mjs")], [true, true]);
  assertEquals([of("a.ts"), of("a.js", true)], [undefined, undefined]);
});

/** The generated project, its entry imported here and served over the local provider. */
async function inProcess(token: string | null = "s3cret") {
  const dir = await Deno.makeTempDir({ prefix: "zenith-workerd-" });
  const project = await generateWorkerdProject({
    name: "zenith-test",
    outDir: `${dir}/project`,
    classes: [{ className: "Counter", binding: "COUNTER", module: FIXTURE }],
  });
  // The entry imports cloudflare:workers (workerd only); its router and the copied module run here.
  const entry = await Deno.readTextFile(project.entryPath);
  assert(entry.includes('import { DurableObject } from "cloudflare:workers"'));
  assert(entry.includes("export const Counter = zenithCell(__Zc0);"));
  const router = (await import(`file://${project.routerPath}`)).default;
  const mod = await import(`file://${project.dir}/${project.modules[FIXTURE]}`);
  const provider = new LocalCellsProvider({ dir: `${dir}/state`, hibernateAfterMs: 0 });
  provider.define("Counter", mod.Counter, { binding: "COUNTER" });
  const env = { ...provider.env(), ...(token ? { ZENITH_CELLS_TOKEN: token } : {}) };
  const worker = (input: RequestInfo | URL, init?: RequestInit) =>
    router.fetch(new Request(input, init), env) as Promise<Response>;
  return {
    project,
    provider,
    worker,
    client: (t = token ?? "x") =>
      new WorkerdCellsClient({
        url: "https://workerd.test/",
        token: t,
        fetch: worker as typeof fetch,
      }),
    async close() {
      await provider.close();
      await Deno.remove(dir, { recursive: true });
    },
  };
}

Deno.test("workerd: the entry Worker serves RPC, fetch and ids behind the token", async () => {
  const t = await inProcess();
  try {
    assert((await Deno.readTextFile(`${t.project.dir}/.gitignore`)).includes(".cloudflare/"));
    const ns = t.client().namespace<any>("COUNTER");
    const c = ns.getByName("room/1 é") as any;
    const all = await Promise.all(Array.from({ length: 20 }, () => c.increment()));
    assertEquals(new Set(all).size, 20);
    assertEquals(await c.value(), { n: 20, hits: 20, fired: 0, name: "room/1 é" });
    const e = await assertRejects(() => c.fail(), Error, "on purpose");
    assertEquals(e.name, "RangeError");
    const r = await c.fetch("http://x/a/b?q=1", { method: "POST", body: "hi" });
    assertEquals(await r.json(), { path: "/a/b", q: "1", body: "hi" });
    // Ids: the name resolves to the id workerd (here, the local provider) derives.
    const resolved = await ns.resolveId(ns.idFromName("room/1 é"));
    assertEquals(resolved.id, t.provider.namespace("COUNTER").idFromName("room/1 é").toString());
    const u = await ns.newUniqueIdAsync();
    assertEquals(await (ns.get(u) as any).increment(5), 5);
    assertEquals(await (ns.get(ns.idFromString(u.toString())) as any).increment(), 6);
    assertThrows(() => ns.newUniqueId(), CellError);
    // Wrong token, unknown binding, no token configured.
    await assertRejects(() =>
      (t.client("nope").namespace("COUNTER").getByName("a") as any).value()
    );
    const res = await t.worker("http://workerd.test/__zenith/cells/NOPE/name:a/rpc/value", {
      method: "POST",
      headers: { authorization: "Bearer s3cret" },
      body: "{}",
    });
    assertEquals(res.status, 404);
    await res.body?.cancel();
  } finally {
    await t.close();
  }
  const closed = await inProcess(null);
  try {
    const r = await closed.worker("http://workerd.test/__zenith/cells/COUNTER/name:a/id");
    assertEquals(r.status, 503);
    await r.body?.cancel();
  } finally {
    await closed.close();
  }
});

Deno.test("workerd provider: off unless marked experimental, and needs a token", async () => {
  const api = createCellsApi({ appId: "gate-test" });
  try {
    assertThrows(
      () =>
        api.configure({ provider: "workerd", workerd: { url: "http://x", experimental: false } }),
      CellError,
      "experimental",
    );
    assertThrows(
      () =>
        api.configure({
          provider: "workerd",
          workerd: { url: "http://x", experimental: true, tokenEnv: "ZENITH_TEST_NO_SUCH_VAR" },
        }),
      CellError,
      "token",
    );
    api.configure({
      provider: "workerd",
      workerd: { url: "https://x", token: "t", experimental: true },
    });
    assertEquals(api.provider, "workerd");
    assertEquals(api.local(), null);
    assertThrows(() => api.kv("X"), CellError, "not wired");
  } finally {
    await api.close();
  }
});

Deno.test("workerd client: the token never travels over plain http except to loopback", async () => {
  const mk = (url: string) => new WorkerdCellsClient({ url, token: "t", fetch: (() => {}) as any });
  for (const url of ["http://workerd.example.com", "http://10.0.0.5:8787", "http://[fd00::1]:80"]) {
    assertThrows(() => mk(url), CellError, "must use https");
  }
  assertThrows(() => mk("ftp://workerd.example.com"), CellError, "must be https");
  assertThrows(() => mk("not a url"), CellError, "not a URL");
  for (
    const url of [
      "https://workerd.example.com/",
      "http://localhost:8787",
      "http://workerd.localhost",
      "http://127.0.0.1:8787",
      "http://127.1.2.3",
      "http://[::1]:8787",
    ]
  ) mk(url);
  // The provider checks it when configured, so a bad URL stops the boot.
  const api = createCellsApi({ appId: "workerd-url-test" });
  try {
    assertThrows(
      () =>
        api.configure({
          provider: "workerd",
          workerd: { url: "http://workerd.internal:8787", token: "t", experimental: true },
        }),
      CellError,
      "must use https",
    );
  } finally {
    await api.close();
  }
});

Deno.test("workerd client: unreachable is 502 remote, slow is 504 timeout, a rejected token is 502", async () => {
  const call = async (fetchImpl: typeof fetch, timeoutMs?: number) => {
    const ns = new WorkerdCellsClient({
      url: "https://workerd.test",
      token: "t",
      fetch: fetchImpl,
      timeoutMs,
    }).namespace<any>("COUNTER");
    return await assertRejects(() => ns.getByName("a").value(), CellError);
  };
  const unreachable = await call(() =>
    Promise.reject(new TypeError("error sending request: connection refused"))
  );
  assertEquals(unreachable.code, "remote");
  assert(unreachable.message.includes("unreachable"));
  const slow = await call(
    (_u, init) =>
      new Promise((_r, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      }),
    50,
  );
  assertEquals([slow.code, slow.message], ["timeout", "workerd did not answer within 50 ms"]);
  const rejected = await call(() =>
    Promise.resolve(Response.json({ error: "unauthorized" }, { status: 401 }))
  );
  assertEquals(rejected.code, "remote");
  const missing = await call(() =>
    Promise.resolve(Response.json({ error: "no binding" }, { status: 404 }))
  );
  assertEquals(missing.code, "not_found");
  assertThrows(
    () => new WorkerdCellsClient({ url: "https://workerd.test", token: "t", timeoutMs: 0 }),
    CellError,
    "timeoutMs",
  );
});

Deno.test("workerd router: a cell that cannot be reached is 502 remote, not an error of the cell", async () => {
  const t = await inProcess();
  try {
    const router = (await import(`file://${t.project.routerPath}`)).default;
    const call = async (error: Error) => {
      const ns = {
        idFromName: () => ({}),
        get: () => ({ value: () => Promise.reject(error), fetch: () => Promise.reject(error) }),
      };
      const env = { COUNTER: ns, ZENITH_CELLS_TOKEN: "t" };
      const cell = new WorkerdCellsClient({
        url: "https://workerd.test",
        token: "t",
        fetch: (u, i) => router.fetch(new Request(u, i), env),
      }).namespace<any>("COUNTER").getByName("a") as any;
      return {
        rpc: await assertRejects(() => cell.value(), Error),
        http: await cell.fetch("http://x/"),
      };
    };
    // What workerd throws while the node that owned the cell is gone.
    const lost = await call(
      Object.assign(new Error("Network connection lost."), { retryable: true }),
    );
    assertEquals((lost.rpc as CellError).code, "remote");
    assertEquals(lost.http.status, 503);
    // The cell's own errors are marked `remote`, whatever other properties they have.
    const own = await call(
      Object.assign(new RangeError("mine"), { remote: true, retryable: true }),
    );
    assertEquals([own.rpc.name, own.rpc.message], ["RangeError", "mine"]);
  } finally {
    await t.close();
  }
});

Deno.test("workerd client: a WebSocket upgrade is refused before the request leaves", async () => {
  const ns = new WorkerdCellsClient({
    url: "https://workerd.test",
    token: "t",
    fetch: () => Promise.reject(new Error("must not be called")),
  }).namespace("COUNTER");
  const e = await assertRejects(
    async () =>
      await ns.getByName("a").fetch("http://x/chat", { headers: { upgrade: "websocket" } }),
    CellError,
    "WebSockets",
  );
  assertEquals(e.code, "unsupported");
});

Deno.test("cells: a config that still names celld stops the boot; an unknown provider too", async () => {
  const api = createCellsApi({ appId: "celld-gone-test" });
  const warn = console.warn;
  try {
    const celld = { url: "https://x", token: "t", experimental: true };
    const e = assertThrows(
      () => api.configure({ provider: "celld", celld } as any),
      CellError,
      '"celld" was removed',
    );
    assertEquals(e.code, "unsupported");
    assertThrows(() => api.configure({ provider: "wrokerd" } as any), CellError, "is not");
    // Leftover options of a provider nobody selects change nothing: a warning is enough.
    const said: string[] = [];
    console.warn = (m: string) => void said.push(m);
    api.configure({ provider: "local", celld } as any);
    assertEquals(api.provider, "local");
    assert(said.length === 1 && said[0].includes("cells.workerd"));
  } finally {
    console.warn = warn;
    await api.close();
  }
});

Deno.test("startWorkerd: no binary, a script or another version are refused with what to do", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-workerd-" });
  const saved = Deno.env.get("WORKERD_BIN");
  Deno.env.delete("WORKERD_BIN");
  try {
    const start = (bin?: string, more = {}) =>
      assertRejects(
        () => startWorkerd({ projectDir: dir, port: 1, token: "s3cret-token", bin, ...more }),
        CellError,
      );
    const none = await start();
    assert(none.message.includes(`workerd@${WORKERD_VERSION}`), none.message);
    assert(none.message.includes("does not download"), none.message);
    assert((await start(`${dir}/nope`)).message.includes("cannot read"));
    // npm's `workerd` command is a Node script.
    await Deno.writeTextFile(`${dir}/shim`, "#!/usr/bin/env node\n", { mode: 0o755 });
    assert((await start(`${dir}/shim`)).message.includes("is a script"));
    // Any other executable: not the pinned version.
    assert((await start(Deno.execPath())).message.includes(`not ${WORKERD_VERSION}`));
    assert((await start(undefined, { token: "" })).message.includes("needs a token"));
    const cluster = { addr: "127.0.0.1:1", bucket: "s3://b", key: "short" };
    const short = await start(undefined, { cluster });
    assert(short.message.includes("32 bytes") && !short.message.includes("short"));
  } finally {
    if (saved !== undefined) Deno.env.set("WORKERD_BIN", saved);
    await Deno.remove(dir, { recursive: true });
  }
});
