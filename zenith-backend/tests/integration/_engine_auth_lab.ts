/**
 * The real engine-auth for Zenith's integration tests: its binary, its FFI libraries and a temporary
 * state directory. Needs ENGINE_AUTH_BIN and ZUTOOL_LIB_DIR (see engine-auth.test.ts). ZUTOOL_LIB_DIR is also where
 * Zenith's token verifier is loaded from; ENGINE_AUTH_LIB_DIR, when set, is where engine-auth's own libraries come
 * from instead, so Zenith can be tested with the auth facade alone against an engine-auth 0.2.0, which needs
 * auth_core and the other auth_* features.
 */
import { freePort } from "../_free_port.ts";
import { assert } from "@std/assert";

export const BIN = Deno.env.get("ENGINE_AUTH_BIN");
export const LIB_DIR = Deno.env.get("ZUTOOL_LIB_DIR");
/** Where engine-auth's own feature libraries come from (default: LIB_DIR). */
export const ENGINE_LIB_DIR = Deno.env.get("ENGINE_AUTH_LIB_DIR") || LIB_DIR;
export const AUD = "https://zenith.example.test";
export const PASSWORD = "una frase larga y fácil";

/** The engine-auth version of `ENGINE_AUTH_BIN` (`engine-auth --version`), or null when it does not say. */
export const VERSION: number[] | null = (() => {
  if (!BIN) return null;
  try {
    const out = new Deno.Command(BIN, { args: ["--version"], stdout: "piped", stderr: "null" })
      .outputSync();
    const m = new TextDecoder().decode(out.stdout).match(/(\d+)\.(\d+)\.(\d+)/);
    return m ? m.slice(1).map(Number) : null;
  } catch {
    return null;
  }
})();

/** Whether `ENGINE_AUTH_BIN` is at least `v` (`"0.1.13"`): tests of newer operations are ignored on older ones. */
export function engineAuthAtLeast(v: string): boolean {
  if (!VERSION) return false;
  const want = v.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (VERSION[i] !== want[i]) return VERSION[i] > want[i];
  }
  return true;
}

// The apps these tests boot compose the cells piece; its local provider writes under `.zenith/cells` in the
// working directory unless told otherwise. Point it at a temporary directory so a test run leaves the tree clean.
if (!Deno.env.get("ZENITH_CELLS_DIR")) {
  Deno.env.set("ZENITH_CELLS_DIR", Deno.makeTempDirSync({ prefix: "zenith-cells-" }));
}

// ─── engine-auth ─────────────────────────────────────────────────────────────

export class EngineAuth {
  constructor(
    readonly url: string,
    readonly dir: string,
    readonly child: Deno.ChildProcess,
    /** The local account API socket, when started with `{socket: true}`. */
    readonly socket?: string,
  ) {}

  static async start(
    extra: Record<string, unknown> = {},
    opts: { socket?: boolean } = {},
  ): Promise<EngineAuth> {
    const dir = await Deno.makeTempDir({ prefix: "zenith-engine-auth-" });
    await Deno.mkdir(`${dir}/features`);
    // Every auth library there: engine-auth 0.2.0 splits the facade into auth_core, auth_password, auth_totp,
    // auth_ldap and auth_oidc; before, libzutool_auth was the only one. engine-auth 0.4.0 adds sign (the
    // signatures capability of cookie sessions), copied when the folder has it.
    for await (const e of Deno.readDir(ENGINE_LIB_DIR!)) {
      if (/^libzutool_(auth(_[a-z]+)?|sign)\.so$/.test(e.name)) {
        await Deno.copyFile(`${ENGINE_LIB_DIR}/${e.name}`, `${dir}/features/${e.name}`);
      }
    }
    const built = await new Deno.Command(BIN!, {
      args: ["manifest", "build", `${dir}/features`],
      stdout: "null",
      stderr: "piped",
    }).output();
    assert(built.success, new TextDecoder().decode(built.stderr));
    const port = freePort();
    const url = `http://127.0.0.1:${port}`;
    const cfg = {
      issuer: url,
      bind: [`127.0.0.1:${port}`],
      signup: "open",
      trustedProxies: ["127.0.0.1"],
      clients: [{
        id: "zenith",
        name: "Zenith",
        redirectUris: ["http://127.0.0.1/cb"],
        audiences: [AUD, "https://otro.example.test"],
        firstParty: true,
      }],
      ...extra,
    };
    await Deno.writeTextFile(`${dir}/config.json`, JSON.stringify(cfg));
    const log = await Deno.open(`${dir}/engine.log`, { write: true, create: true });
    const socket = opts.socket ? `${dir}/account.sock` : undefined;
    const child = new Deno.Command(BIN!, {
      args: [
        "--state-dir",
        dir,
        "--manifest",
        `${dir}/features/features.json`,
        ...(socket ? ["--socket", socket] : []),
        "serve",
      ],
      stdout: "null",
      stderr: "piped",
    }).spawn();
    child.stderr.pipeTo(log.writable).catch(() => {});
    let ended = "it is still running";
    child.status.then((s) => ended = `it ended with code ${s.code}, signal ${s.signal}`);
    let last: unknown = "no answer yet";
    const t = Date.now();
    for (;;) {
      try {
        const up = (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) })).ok;
        if (up && (!socket || (await Deno.stat(socket).then(() => true, () => false)))) break;
        last = up ? "it answers, but its socket is missing" : "/healthz says no";
      } catch (e) {
        last = e;
      }
      if (Date.now() - t > 20_000) {
        throw new Error(
          `engine-auth did not start: ${ended}; ${last}; its log: ${await Deno.readTextFile(
            `${dir}/engine.log`,
          )}`,
        );
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return new EngineAuth(url, dir, child, socket);
  }

  async cli(args: string[], stdin = ""): Promise<{ ok: boolean; out: any }> {
    const p = new Deno.Command(BIN!, {
      args: [
        "--state-dir",
        this.dir,
        "--manifest",
        `${this.dir}/features/features.json`,
        "-o",
        "json",
        ...args,
      ],
      stdin: "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
    const w = p.stdin.getWriter();
    await w.write(new TextEncoder().encode(stdin));
    await w.close();
    const o = await p.output();
    let out: any = null;
    try {
      out = JSON.parse(new TextDecoder().decode(o.stdout));
    } catch { /* none */ }
    return { ok: o.success, out };
  }

  async stop() {
    try {
      this.child.kill("SIGTERM");
    } catch { /* gone */ }
    await this.child.status;
    await Deno.remove(this.dir, { recursive: true }).catch(() => {});
  }
}
