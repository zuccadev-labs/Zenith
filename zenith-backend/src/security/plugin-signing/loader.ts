/**
 * Which plugins may run: the checks the boot applies to `pluginsPath` and `zen compile` applies before linking
 * plugins into a binary. A plugin passes when its SHA-256 matches `plugins.lock.json` (required in production
 * once the folder has plugin files) and, with a trust store, when its `.manifest.json` carries a valid signature.
 *
 * A plugin that fails stops the boot in every mode. In development, `ZENITH_ALLOW_UNVERIFIED_PLUGINS=true`
 * skips it with a loud warning instead; production ignores that variable.
 */

import { asRequest } from "../../core/context.ts";
import { join } from "@std/path";
import { parseManifest } from "./manifest.ts";
import { loadMergedTrustStore } from "./trust-store.ts";
import type { TrustStore } from "./types.ts";
import { verifyPlugin } from "./verifier.ts";

/** A plugin file of the plugins folder and the result of checking it. */
export interface CheckedPlugin {
  /** File name inside the plugins folder (`crm.plugin.ts`). */
  readonly name: string;
  /** Real path of the file. */
  readonly path: string;
  /** SHA-256 of the file, in hex. */
  readonly sha256: string;
  /** Author and key that signed it, when a trust store is configured and the signature is valid. */
  readonly signedBy?: { readonly author: string; readonly keyId: string };
  /** Why it may not run; absent when it passed. */
  readonly error?: Error;
}

/** Options of {@link checkPlugins}. */
export interface CheckPluginsOptions {
  /** Production rules: the lock is required when there are plugin files and every plugin must be in it. */
  readonly production: boolean;
  /** Path of `plugins.lock.json`. Default: `<cwd>/plugins.lock.json`. */
  readonly lockfilePath?: string;
  /** Trust store. Default: the merged global and project stores (`zen plugin trust`). */
  readonly trust?: TrustStore | null;
  /** Logger for informational lines. Default: `console.log`. */
  readonly log?: (msg: string) => void;
}

/** A plugin linked into a `zen compile` binary: checked when the binary was built, loaded from inside it. */
export interface LinkedPlugin {
  /** File name inside the project's plugins folder. */
  readonly name: string;
  /** SHA-256 of the file when it was linked. */
  readonly sha256: string;
  /** Imports the linked module. */
  readonly load: () => Promise<unknown>;
}

const sha256Hex = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");

const isPluginFile = (name: string) => name.endsWith(".ts") || name.endsWith(".js");

/**
 * Checks every `.ts`/`.js` file at the top of `dir`, in name order, without importing any.
 * Returns `null` when `dir` does not exist. Throws when the folder as a whole cannot pass (no lock in
 * production, a lock that is not JSON); a single plugin that fails comes back with `error`.
 */
export async function checkPlugins(
  dir: string,
  opts: CheckPluginsOptions,
): Promise<CheckedPlugin[] | null> {
  const log = opts.log ?? console.log;
  const names: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) {
      if (e.isFile && isPluginFile(e.name)) names.push(e.name);
    }
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  }
  names.sort();

  const lockfilePath = opts.lockfilePath ?? join(Deno.cwd(), "plugins.lock.json");
  let lockfile: Record<string, string> | null = null;
  try {
    lockfile = JSON.parse(await Deno.readTextFile(lockfilePath));
    log(`[SecOps] plugins.lock.json: ${lockfilePath}`);
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) {
      throw new Error(
        `plugins.lock.json is not valid JSON (${lockfilePath}): ${(e as Error).message}`,
      );
    }
    // Nothing to verify without plugin files: the binary of a fresh `zen init` project (empty plugins/) boots.
    if (opts.production && names.length > 0) {
      throw new Error(
        `[SecOps] ABORT: plugins.lock.json is missing (${lockfilePath}) and production mode requires it. ` +
          "Run 'zen plugins-lock' to generate it.",
      );
    }
  }

  const trust = opts.trust !== undefined ? opts.trust : await loadMergedTrustStore();
  const out: CheckedPlugin[] = [];
  for (const name of names) {
    const path = await Deno.realPath(join(dir, name));
    const sha256 = await sha256Hex(await Deno.readFile(path));
    const expected = lockfile?.[name];
    const fail = (msg: string) => out.push({ name, path, sha256, error: new Error(msg) });

    if (expected && expected !== sha256) {
      fail(
        `[SecOps] Plugin integrity check FAILED for '${name}': plugins.lock.json expects ` +
          `${expected.slice(0, 16)}… but the file is ${sha256.slice(0, 16)}…`,
      );
      continue;
    }
    if (!expected && opts.production) {
      fail(
        `[SecOps] Plugin '${name}' is not in plugins.lock.json. Run 'zen plugins-lock' to register it.`,
      );
      continue;
    }
    if (trust && trust.keys.length > 0) {
      let raw: string;
      try {
        raw = await Deno.readTextFile(`${path}.manifest.json`);
      } catch (e) {
        if (!(e instanceof Deno.errors.NotFound)) throw e;
        fail(
          `[SecOps] Plugin '${name}' has no .manifest.json and a trust store is configured. ` +
            `Run 'zen plugin sign ${name} --author=<id>' to sign it.`,
        );
        continue;
      }
      let result;
      try {
        result = await verifyPlugin({ pluginPath: path, manifest: parseManifest(raw), trust });
      } catch (e) {
        fail(`[SecOps] Plugin '${name}' has an unreadable manifest: ${(e as Error).message}`);
        continue;
      }
      if (!result.ok) {
        fail(
          `[SecOps] Plugin signature verification FAILED for '${name}': ${result.reason}${
            result.detail ? ` (${result.detail})` : ""
          }`,
        );
        continue;
      }
      out.push({ name, path, sha256, signedBy: { author: result.author, keyId: result.keyId } });
      continue;
    }
    out.push({ name, path, sha256 });
  }
  return out;
}

/**
 * What to do with a plugin that fails its checks or its import: `"abort"` stops the boot, `"skip"` leaves
 * it out. Only development with `ZENITH_ALLOW_UNVERIFIED_PLUGINS=true` skips.
 */
export function pluginFailurePolicy(
  production: boolean,
  env: (name: string) => string | undefined = (n) => Deno.env.get(n),
): "abort" | "skip" {
  return !production && env("ZENITH_ALLOW_UNVERIFIED_PLUGINS") === "true" ? "skip" : "abort";
}

/** Options of {@link loadPlugins}. */
export interface LoadPluginsOptions {
  /** Plugins folder to check and import (`pluginsPath`). Ignored when `linked` is given. */
  readonly dir?: string;
  /** Plugins linked into a `zen compile` binary: the only ones that run, and the folder is not read. */
  readonly linked?: readonly LinkedPlugin[];
  /** Production mode: `plugins.lock.json` is required; `ZENITH_ALLOW_UNVERIFIED_PLUGINS` is ignored. */
  readonly production: boolean;
  /** Path of `plugins.lock.json` (default: in the working directory). */
  readonly lockfilePath?: string;
  /**
   * Trust store to verify signatures against (default: the merged trust store; `null` for none).
   */
  readonly trust?: TrustStore | null;
  /** Reads environment variables (default: `Deno.env.get`). */
  readonly env?: (name: string) => string | undefined;
  /** Imports a checked file. Default: dynamic `import()` of its file URL. */
  readonly importer?: (url: string) => Promise<unknown>;
  /** Informational log (default: the console). */
  readonly log?: (msg: string) => void;
  /** Warning log (default: the console). */
  readonly warn?: (msg: string) => void;
}

/** Checks and imports the plugins; returns the names that ran and those that were skipped. */
export async function loadPlugins(
  opts: LoadPluginsOptions,
): Promise<{ loaded: string[]; skipped: string[] }> {
  const log = opts.log ?? console.log;
  const warn = opts.warn ?? console.warn;
  const env = opts.env ?? ((n: string) => Deno.env.get(n));
  const loaded: string[] = [], skipped: string[] = [];

  if (env("ZENITH_STRICT_PLUGINS") !== undefined) {
    warn(
      "[PluginLoader] ZENITH_STRICT_PLUGINS is deprecated and has no effect: a plugin that fails its checks " +
        "stops the boot by default. ZENITH_ALLOW_UNVERIFIED_PLUGINS=true skips it, in development only.",
    );
  }
  const policy = pluginFailurePolicy(opts.production, env);
  if (opts.production && env("ZENITH_ALLOW_UNVERIFIED_PLUGINS") === "true") {
    warn("[PluginLoader] ZENITH_ALLOW_UNVERIFIED_PLUGINS is ignored in production mode.");
  }
  const fail = (name: string, err: Error) => {
    const msg = `[PluginLoader] Plugin '${name}' failed: ${err.message}`;
    if (policy === "abort") throw new Error(msg);
    warn(
      `⚠️⚠️ ${msg}\n⚠️⚠️ SKIPPED because ZENITH_ALLOW_UNVERIFIED_PLUGINS=true. ` +
        "The server is running without this plugin; never use this variable outside development.",
    );
    skipped.push(name);
  };

  if (opts.linked) {
    // A compiled binary: the plugins were checked by `zen compile`; the folder next to the binary is ignored.
    log(
      `[PluginLoader] ${opts.linked.length} plugin(s) linked into the binary; ${
        opts.dir ?? "the plugins folder"
      } is not read.`,
    );
    for (const p of opts.linked) {
      try {
        await p.load();
        loaded.push(p.name);
        log(`  ✅ ${p.name} [linked, SHA-256 ${p.sha256.slice(0, 16)}…]`);
      } catch (e) {
        fail(p.name, e as Error);
      }
    }
    return { loaded, skipped };
  }

  if (!opts.dir) return { loaded, skipped };
  const checked = await checkPlugins(opts.dir, {
    production: opts.production,
    lockfilePath: opts.lockfilePath,
    trust: opts.trust,
    log,
  });
  if (checked === null) {
    log(`[PluginLoader] Plugin directory '${opts.dir}' not found, skipping.`);
    return { loaded, skipped };
  }
  const importer = opts.importer ?? ((url: string) => asRequest(() => import(url)));
  for (const p of checked) {
    if (p.error) {
      fail(p.name, p.error);
      continue;
    }
    try {
      await importer(`file:///${p.path.replace(/\\/g, "/").replace(/^\/+/, "")}`);
      loaded.push(p.name);
      log(
        `  ✅ ${p.name} [SHA-256 ${p.sha256.slice(0, 16)}…]${
          p.signedBy ? ` signed by ${p.signedBy.author} (${p.signedBy.keyId})` : ""
        }`,
      );
    } catch (e) {
      fail(p.name, e as Error);
    }
  }
  return { loaded, skipped };
}
