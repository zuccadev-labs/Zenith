/**
 * Which library answers `auth.verify` (auth_core first, then the auth facade) and what engine-auth's `engine/status`
 * says it lacks. The real libraries run in tests/integration/engine-auth.test.ts.
 */
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import type { Feature } from "@zuccadev-labs/syncbin-ffi";
import {
  openVerifier,
  VERIFIER_FEATURES,
  verifierNotice,
} from "../../src/traits/auth/engine-auth.ts";
import {
  missingCapabilities,
  reportEngineAuthStatus,
} from "../../src/traits/auth/account-client.ts";

/** A fake syncbin-ffi: `libs` maps a feature id to its version and operations; an absent id fails to open. */
function fakeOpen(libs: Record<string, { version: string; ops: string[] }>) {
  const opened: { id: string; dir?: string }[] = [];
  const closed: string[] = [];
  const open = (id: string, o: { dir?: string }) => {
    opened.push({ id, dir: o.dir });
    const lib = libs[id];
    if (!lib) throw new Error(`libzutool_${id}.so: cannot open shared object file`);
    return {
      id,
      info: () => ({
        id,
        version: lib.version,
        abi: "syncbin.ffi/1",
        operations: lib.ops.map((name) => ({ name, args: "", returns: "" })),
      }),
      call: () => ({}),
      close: () => void closed.push(id),
    } as unknown as Feature;
  };
  return { open, opened, closed };
}

Deno.test("verifier: auth_core is tried first", () => {
  assertEquals([...VERIFIER_FEATURES], ["auth_core", "auth"]);
  const f = fakeOpen({
    auth_core: { version: "1.0.0", ops: ["auth.verify", "pkce.verify"] },
    auth: { version: "1.3.5", ops: ["auth.verify", "password.verify"] },
  });
  const v = openVerifier("/libs", f.open);
  assertEquals([v.id, v.version, v.skipped], ["auth_core", "1.0.0", []]);
  assertEquals(f.opened, [{ id: "auth_core", dir: "/libs" }]);
  assertEquals(verifierNotice(v), "token verifier: auth_core 1.0.0");
});

Deno.test("verifier: without auth_core, the auth facade answers and the notice says why", () => {
  const f = fakeOpen({ auth: { version: "1.3.5", ops: ["auth.verify"] } });
  const v = openVerifier(undefined, f.open);
  assertEquals([v.id, v.version], ["auth", "1.3.5"]);
  assertEquals(f.opened.map((o) => o.id), ["auth_core", "auth"]);
  assertEquals(f.opened[0].dir, undefined);
  const notice = verifierNotice(v);
  assertStringIncludes(notice, "token verifier: auth 1.3.5");
  assertStringIncludes(notice, "auth_core: libzutool_auth_core.so");
});

Deno.test("verifier: a library without auth.verify is closed and skipped", () => {
  const f = fakeOpen({
    auth_core: { version: "0.9.0", ops: ["pkce.verify"] },
    auth: { version: "1.3.5", ops: ["auth.verify"] },
  });
  const v = openVerifier("/libs", f.open);
  assertEquals(v.id, "auth");
  assertEquals(f.closed, ["auth_core"]);
  assertEquals(v.skipped, [{
    id: "auth_core",
    reason: "auth_core 0.9.0 does not offer auth.verify",
  }]);
});

Deno.test("verifier: neither library is an error naming both", () => {
  const f = fakeOpen({ auth: { version: "1.0.0", ops: ["password.verify"] } });
  const e = assertThrows(() => openVerifier("/libs", f.open), Error);
  assertStringIncludes(e.message, "auth_core: libzutool_auth_core.so");
  assertStringIncludes(e.message, "auth: auth 1.0.0 does not offer auth.verify");
  assertEquals(f.closed, ["auth"]);
});

Deno.test("engine/status: capabilities the app needs and engine-auth lacks", () => {
  const status = { version: "0.2.0", capabilities: ["tokens", "passwords"] };
  assertEquals(missingCapabilities({}, status), []);
  assertEquals(missingCapabilities({ provider: "local" }, status), []);
  const both = missingCapabilities({ mfa: { enabled: true }, provider: "corp" }, status);
  assertEquals(both.length, 2);
  assertStringIncludes(both[0], "totp");
  assertStringIncludes(both[1], "ldap");
  assertEquals(
    missingCapabilities({ mfa: { enabled: true }, provider: "corp" }, {
      capabilities: ["tokens", "passwords", "totp", "ldap"],
    }),
    [],
  );
  // engine-auth before 0.2.0 reports no capabilities: nothing is claimed missing.
  assertEquals(missingCapabilities({ mfa: { enabled: true } }, { version: "0.1.17" }), []);
});

Deno.test("engine/status at boot: logs features, warns what is missing, never throws", async () => {
  const info: string[] = [];
  const warn: string[] = [];
  const log = { info: (m: string) => void info.push(m), warn: (m: string) => void warn.push(m) };
  const missing = await reportEngineAuthStatus(
    {
      engineStatus: () =>
        Promise.resolve({
          version: "0.2.0",
          features: [{ id: "auth_core", version: "1.0.0" }],
          capabilities: ["tokens", "passwords"],
        }),
    },
    { mfa: { enabled: true } },
    log,
  );
  assertEquals(missing.length, 1);
  assertEquals(info, [
    "engine-auth 0.2.0: features auth_core 1.0.0; capabilities tokens, passwords",
  ]);
  assertStringIncludes(warn[0], "totp");

  warn.length = 0;
  const none = await reportEngineAuthStatus(
    {
      engineStatus: () => Promise.reject(new Error("socket down")),
    },
    { mfa: { enabled: true } },
    log,
  );
  assertEquals(none, []);
  assert(warn[0].includes("did not answer"));
});
