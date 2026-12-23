/** Zen.Auth.requireRecentAuth: a recent sign-in (and a second factor) for a sensitive step, from Cloud Code. */
import { assertEquals, assertThrows } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { Zen, ZenReauthRequired } from "../../src/core/cloud.ts";
import { principalOf } from "../../src/core/router.ts";
import type { ZenithPrincipal } from "../../src/core/types.ts";

const user = (extra: Record<string, unknown> = {}): ZenithPrincipal =>
  ({ kind: "user", userId: "u1", roles: [], ...extra }) as ZenithPrincipal;
const ago = (s: number) => Date.now() - s * 1000;

Deno.test("recent auth: a sign-in inside the window passes; an older one or an unknown time is refused", () => {
  Zen.Auth.requireRecentAuth({ principal: user({ authTime: ago(10) }) }, 300);
  for (
    const p of [user({ authTime: ago(301) }), user(), user({ authTime: Date.now() + 3_600_000 })]
  ) {
    const e = assertThrows(
      () => Zen.Auth.requireRecentAuth({ principal: p }, 300),
      ZenReauthRequired,
    );
    assertEquals([e.code, e.reason, e.maxAgeSeconds], [210, "reauth_required", 300]);
  }
});

Deno.test("recent auth: with mfa, the sign-in must also have passed a second factor", () => {
  Zen.Auth.requireRecentAuth({ principal: user({ authTime: ago(5), mfa: true }) }, 300, {
    mfa: true,
  });
  const e = assertThrows(
    () => Zen.Auth.requireRecentAuth({ principal: user({ authTime: ago(5) }) }, 300, { mfa: true }),
    ZenReauthRequired,
  );
  assertEquals([e.code, e.mfa], [210, true]);
});

Deno.test("recent auth: the master key, an API key and a webhook are refused; nobody there can sign in again", () => {
  const others: ZenithPrincipal[] = [
    { kind: "master" },
    { kind: "apiKey", keyId: "k", scopes: [], metadata: {} },
    { kind: "inbound", app: "a", tenantId: "t" },
  ];
  for (const principal of others) {
    assertThrows(() => Zen.Auth.requireRecentAuth({ principal }, 300), ZenReauthRequired);
  }
  assertThrows(() => Zen.Auth.requireRecentAuth({}, 300), ZenReauthRequired);
  // A request without a principal (only the session) reads request.auth.
  Zen.Auth.requireRecentAuth({ auth: { authTime: ago(1), mfa: true } }, 60, { mfa: true });
});

Deno.test("recent auth: the window is an integer from 1 second to a day", () => {
  for (const s of [0, -1, 1.5, 86_401, NaN]) {
    assertThrows(
      () => Zen.Auth.requireRecentAuth({ principal: user({ authTime: ago(0) }) }, s),
      TypeError,
    );
  }
  Zen.Auth.requireRecentAuth({ principal: user({ authTime: ago(0) }) }, 86_400);
});

Deno.test("recent auth: the principal carries the session's mfa and authTime", () => {
  const p = principalOf(
    { auth: { userId: "u1", roles: [], mfa: true, authTime: 1_700_000_000_000 } } as never,
  );
  assertEquals(p, {
    kind: "user",
    userId: "u1",
    roles: [],
    mfa: true,
    authTime: 1_700_000_000_000,
  });
  const q = principalOf({ auth: { userId: "u1", roles: [] } } as never);
  assertEquals(q, { kind: "user", userId: "u1", roles: [] });
});

Deno.test("recent auth: a Cloud Function that refuses answers 400 {code: 210, error, reason}", async () => {
  const stub = (name: string, cap: string) =>
    createTraitDescriptor({
      name,
      provides: [cap],
      consumes: [],
      state: [],
      runtimes: ["deno"],
      create: () => ({ [cap]: {} }),
    });
  const caps = composeZenith([
    stub("Db", "db"),
    stub("Acl", "acl"),
    stub("Schema", "schema"),
    CloudCodeTrait,
  ])
    .traits as any;
  const route = (caps["cloudcode-routes"] as any[]).find((r) =>
    r.path === "/functions/:functionName"
  );
  caps.cloud.define("approveProd", (req: any) => {
    Zen.Auth.requireRecentAuth(req, 300, { mfa: true });
    return "approved";
  });
  const res: Response = await route.handler(
    new Request("http://x/functions/approveProd", { method: "POST", body: "{}" }),
    { masterKey: true, master: true },
  );
  const body = await res.json();
  assertEquals([res.status, body.code, body.reason], [400, 210, "reauth_required"]);
});
