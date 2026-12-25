/** The checks of `GET /security` (traits/parse-config/security-check.ts): each one fails for its own reason only. */
import { assert, assertEquals } from "@std/assert";
import {
  isStrongSecret,
  type SecurityFacts,
  securityReport,
} from "../../src/traits/parse-config/security-check.ts";

const STRONG = "k3J-x9Qp_72mZtRvWb8yLsNdHfGcAe41";
const CLOSED = { create: {}, update: {}, delete: {}, addField: {}, find: { "*": true } };

/** A server with nothing to say about it, with `over` on top. */
const facts = (
  over: Partial<Omit<SecurityFacts, "config">> & {
    config?: Record<string, unknown>;
    vars?: Record<string, string>;
  } = {},
): SecurityFacts => {
  const { config, vars = {}, ...rest } = over;
  return {
    production: true,
    env: (name) => vars[name],
    schemas: [{
      className: "Post",
      clp: { ...CLOSED, protectedFields: { "*": ["apiKey"] } },
      fields: {
        title: { type: "String" },
        apiKey: { type: "String" },
        token: { type: "String", sensitive: true },
        tokenCount: { type: "Number" },
      },
    }],
    apiKeys: [{ id: "k", name: "app", scopes: ["data:read"] }],
    ...rest,
    config: {
      masterKey: STRONG,
      masterKeyOverHttp: false,
      publicServerURL: "https://api.test",
      trustedProxies: ["10.0.0.1"],
      databaseURI: `mongodb+srv://app:${STRONG}@db.test/x`,
      ...config,
    } as unknown as SecurityFacts["config"],
  };
};
const failing = (f: SecurityFacts) =>
  securityReport(f).groups.flatMap((g) => g.checks).filter((c) => c.state === "fail")
    .map((c) => c.title);

Deno.test("security report: a careful server passes, in Parse's shape", () => {
  const r = securityReport(facts());
  assertEquals(failing(facts()), []);
  assertEquals([r.version, r.state], ["1.0.0", "success"]);
  assert(r.groups.every((g) => g.state === "success" && g.checks.length > 0));
  assertEquals(r.groups[0].checks[0], { title: "Secure master key", state: "success" });
});

Deno.test("security report: each weakness fails its own check, with what to do and no value", () => {
  const post = facts().schemas[0];
  const cases: [string, Parameters<typeof facts>[0]][] = [
    ["Secure master key", { config: { masterKey: "changeme" } }],
    ["Secure master key", { config: { readOnlyMasterKey: "a".repeat(40) } }],
    ["Master key not accepted over HTTP", { vars: { ZENITH_MASTER_KEY_HTTP: "on" } }],
    ["Client class creation disabled", { config: { allowClientClassCreation: true } }],
    ["Production mode", { production: false }],
    ["Unsigned plugins refused", {
      production: false,
      vars: { ZENITH_ALLOW_UNVERIFIED_PLUGINS: "1" },
    }],
    ["Public URL over HTTPS", { config: { publicServerURL: "http://api.test" } }],
    ["Public URL over HTTPS", { config: { publicServerURL: undefined } }],
    ["Trusted proxies listed", { config: { trustedProxies: [] } }],
    ["HSTS on", { config: { hsts: false } }],
    [
      "Private addresses closed to Cloud Code",
      { production: false, vars: { ZENITH_EGRESS_ALLOW_PRIVATE: "1" } },
    ],
    ["Secure database password", { config: { databaseURI: "mongodb+srv://app:s3cr3t@db.test/x" } }],
    ["Secure database password", { config: { databaseURI: "mongodb+srv://db.test/x" } }],
    [
      "Encrypted database connection",
      { config: { databaseURI: `mongodb://app:${STRONG}@10.0.0.5:27017,10.0.0.6/x?tls=false` } },
    ],
    [
      "Bootstrap API key revoked",
      {
        apiKeys: [{
          id: "b",
          name: "shop - bootstrap (created on first boot)",
          scopes: ["*"],
          expiresAt: "2999-01-01T00:00:00Z",
        }],
      },
    ],
    ["API keys with full access expire", { apiKeys: [{ id: "x", scopes: ["*"] }] }],
    [
      "Writes closed to anonymous users",
      { schemas: [{ ...post, clp: { ...post.clp, delete: { "*": true } } }] },
    ],
    ["New fields closed to clients", {
      schemas: [{ ...post, clp: { ...post.clp, addField: undefined } }],
    }],
    ["Secrets encrypted or hidden", { schemas: [{ ...post, clp: CLOSED }] }],
    ["Files private by default", { config: { files: { publicRead: true } } }],
  ];
  for (const [title, over] of cases) {
    const f = facts(over);
    const expected = over!.production === false && title !== "Production mode"
      ? ["Production mode", title]
      : [title];
    assertEquals(failing(f), expected, JSON.stringify(over));
    const r = securityReport(f);
    assertEquals(r.state, "fail");
    const text = JSON.stringify(r);
    for (const secret of ["changeme", "s3cr3t", STRONG]) assert(!text.includes(secret), title);
    const c = r.groups.flatMap((g) => g.checks).find((x) => x.title === title)!;
    assert(c.warning && c.solution, title);
  }
});

Deno.test("security report: what is not the project's, not alive or not remote does not count", () => {
  assertEquals(
    failing(facts({
      config: { databaseURI: "mongodb://127.0.0.1:27017/x" },
      schemas: [
        { className: "_Session", fields: { sessionToken: { type: "String" } } },
        { className: "Contact", definedBy: "trait:ZenithCRMTrait" },
      ],
      apiKeys: [
        { id: "a", scopes: ["*"], revokedAt: "2020-01-01T00:00:00Z" },
        { id: "b", scopes: ["*"], expiresAt: "2020-01-01T00:00:00Z" },
      ],
    })),
    [],
  );
  assertEquals(failing(facts({ apiKeys: null })), []);
  assert(
    isStrongSecret("Abcdefgh123!xyz") && !isStrongSecret("abcdefgh123xyz") && !isStrongSecret(""),
  );
});
