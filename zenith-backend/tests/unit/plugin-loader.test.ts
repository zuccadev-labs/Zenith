import { assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import {
  checkPlugins,
  loadPlugins,
  pluginFailurePolicy,
} from "../../src/security/plugin-signing/loader.ts";
import { emptyTrustStore } from "../../src/security/plugin-signing/trust-store.ts";

const tmp = () => Deno.makeTempDir({ prefix: "zenith-plugin-loader-" });

const sha256Hex = async (text: string) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");

/** A project with plugins/a.ts and plugins/b.ts; the lock records b.ts with other content (tampered). */
async function project() {
  const root = await tmp();
  const dir = join(root, "plugins");
  await Deno.mkdir(dir);
  await Deno.writeTextFile(join(dir, "a.ts"), "export const a = 1;\n");
  await Deno.writeTextFile(join(dir, "b.ts"), "export const b = 'tampered';\n");
  await Deno.writeTextFile(join(dir, "notes.md"), "not a plugin\n");
  const lockfilePath = join(root, "plugins.lock.json");
  await Deno.writeTextFile(
    lockfilePath,
    JSON.stringify({
      "a.ts": await sha256Hex("export const a = 1;\n"),
      "b.ts": await sha256Hex("export const b = 2;\n"),
    }),
  );
  return { root, dir, lockfilePath };
}

const quiet = { log: () => {}, warn: () => {}, trust: emptyTrustStore() };
const env = (vars: Record<string, string>) => (n: string) => vars[n];

Deno.test("checkPlugins: hashes the .ts/.js files against the lock without importing them", async () => {
  const { root, dir, lockfilePath } = await project();
  try {
    const r = (await checkPlugins(dir, { production: false, lockfilePath, ...quiet }))!;
    assertEquals(r.map((p) => p.name), ["a.ts", "b.ts"]);
    assertEquals(r[0].error, undefined);
    assertEquals(r[1].error?.message.includes("integrity check FAILED for 'b.ts'"), true);
    assertEquals(await checkPlugins(join(root, "missing"), { production: true, ...quiet }), null);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("checkPlugins: production needs the lock, and every plugin in it", async () => {
  const { root, dir, lockfilePath } = await project();
  try {
    await Deno.writeTextFile(join(dir, "c.ts"), "export const c = 3;\n");
    const r = (await checkPlugins(dir, { production: true, lockfilePath, ...quiet }))!;
    assertEquals(
      r.find((p) => p.name === "c.ts")?.error?.message.includes("not in plugins.lock.json"),
      true,
    );
    await Deno.remove(lockfilePath);
    await assertRejects(
      () => checkPlugins(dir, { production: true, lockfilePath, ...quiet }),
      Error,
      "plugins.lock.json is missing",
    );
    // Development without a lock: nothing to compare, nothing fails.
    const dev = (await checkPlugins(dir, { production: false, lockfilePath, ...quiet }))!;
    assertEquals(dev.filter((p) => p.error).length, 0);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("checkPlugins: with a trust store, a plugin without a signed manifest fails", async () => {
  const { root, dir, lockfilePath } = await project();
  try {
    const trust = {
      version: "1.0" as const,
      keys: [{
        keyId: "acme:0000000000000000",
        author: "acme",
        publicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        addedAt: new Date().toISOString(),
      }],
    } as any;
    const r = (await checkPlugins(dir, { production: false, lockfilePath, log: () => {}, trust }))!;
    assertEquals(r[0].error?.message.includes("has no .manifest.json"), true);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("pluginFailurePolicy: abort everywhere; skip only in development and only when asked", () => {
  assertEquals(pluginFailurePolicy(false, env({})), "abort");
  assertEquals(pluginFailurePolicy(false, env({ ZENITH_STRICT_PLUGINS: "false" })), "abort");
  assertEquals(
    pluginFailurePolicy(false, env({ ZENITH_ALLOW_UNVERIFIED_PLUGINS: "true" })),
    "skip",
  );
  assertEquals(
    pluginFailurePolicy(true, env({ ZENITH_ALLOW_UNVERIFIED_PLUGINS: "true" })),
    "abort",
  );
});

Deno.test("loadPlugins: a tampered plugin stops the boot in development too", async () => {
  const { root, dir, lockfilePath } = await project();
  const imported: string[] = [];
  try {
    await assertRejects(
      () =>
        loadPlugins({
          dir,
          lockfilePath,
          production: false,
          env: env({}),
          importer: async (u) => void imported.push(u),
          ...quiet,
        }),
      Error,
      "integrity check FAILED for 'b.ts'",
    );
    assertEquals(imported.length, 1, "a.ts, checked, ran before b.ts failed");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("loadPlugins: ZENITH_ALLOW_UNVERIFIED_PLUGINS=true skips it in development, loudly", async () => {
  const { root, dir, lockfilePath } = await project();
  const warnings: string[] = [];
  const imported: string[] = [];
  try {
    const r = await loadPlugins({
      dir,
      lockfilePath,
      production: false,
      env: env({ ZENITH_ALLOW_UNVERIFIED_PLUGINS: "true", ZENITH_STRICT_PLUGINS: "true" }),
      importer: async (u) => void imported.push(u),
      ...quiet,
      warn: (m) => warnings.push(m),
    });
    assertEquals(r, { loaded: ["a.ts"], skipped: ["b.ts"] });
    assertEquals(imported.length, 1);
    assertEquals(imported[0].startsWith("file:///") && imported[0].endsWith("/plugins/a.ts"), true);
    assertEquals(warnings.some((w) => w.includes("ZENITH_STRICT_PLUGINS is deprecated")), true);
    assertEquals(warnings.some((w) => w.includes("SKIPPED")), true);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("loadPlugins: an import that throws is a failure like any other", async () => {
  const { root, dir, lockfilePath } = await project();
  try {
    await Deno.writeTextFile(join(dir, "b.ts"), "export const b = 2;\n");
    await assertRejects(
      () =>
        loadPlugins({
          dir,
          lockfilePath,
          production: true,
          env: env({ ZENITH_ALLOW_UNVERIFIED_PLUGINS: "true" }),
          importer: (u) =>
            u.endsWith("b.ts") ? Promise.reject(new Error("boom")) : Promise.resolve(),
          ...quiet,
        }),
      Error,
      "Plugin 'b.ts' failed: boom",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("loadPlugins: plugins linked into a binary run once and the folder is not read", async () => {
  const { root, dir, lockfilePath } = await project();
  const ran: string[] = [];
  try {
    const r = await loadPlugins({
      dir, // has a tampered b.ts: it must not matter, the folder is not read
      linked: [
        { name: "x.ts", sha256: "0".repeat(64), load: async () => void ran.push("x") },
      ],
      lockfilePath,
      production: true,
      env: env({}),
      importer: () => Promise.reject(new Error("the folder was read")),
      ...quiet,
    });
    assertEquals(r, { loaded: ["x.ts"], skipped: [] });
    assertEquals(ran, ["x"]);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
