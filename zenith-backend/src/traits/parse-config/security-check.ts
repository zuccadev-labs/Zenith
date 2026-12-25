/**
 * `GET /security`: Parse Server's security report (`{report: {version, state, groups}}`), with checks of what weakens a
 * Zenith server. A check says what is wrong and what to do about it, by the names of settings, classes and fields:
 * never a value, so the report is safe to show.
 */
import type { ZenithConfig } from "../../core/types.ts";
import { hstsEnabled, staticMasterKeyEnabled } from "../../core/pipeline.ts";
import { isSecretField } from "../../security/read-only.ts";
import { clpAllowsClass } from "../rest/crud.guard.ts";

type State = "success" | "fail";

/** One check, as Parse Dashboard shows it: `warning` and `solution` only when it fails. */
export interface SecurityCheck {
  title: string;
  state: State;
  warning?: string;
  solution?: string;
}
export interface SecurityReport {
  version: string;
  state: State;
  groups: { name: string; state: State; checks: SecurityCheck[] }[];
}

/** What the checks look at. */
export interface SecurityFacts {
  readonly config: ZenithConfig;
  readonly production: boolean;
  /** The process environment. */
  readonly env: (name: string) => string | undefined;
  /** Every class's schema, stored or defined in code. */
  readonly schemas: readonly ClassSchema[];
  /** The API keys, revoked ones included; `null` if this server has none. */
  readonly apiKeys: readonly ApiKeyFacts[] | null;
}
interface ClassSchema {
  className: string;
  definedBy?: string;
  fields?: Record<string, { type?: string; sensitive?: boolean } | undefined>;
  // deno-lint-ignore no-explicit-any
  clp?: any;
}
interface ApiKeyFacts {
  id: string;
  name?: string;
  scopes: readonly string[];
  expiresAt?: string | null;
  revokedAt?: string | null;
}

const NOBODY = { master: false, user: null };
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i;

/** As Parse Server asks of a key or a password (14 characters of four kinds), or 32 characters of any kind. */
export const isStrongSecret = (v: string): boolean =>
  new Set(v).size >= 8 &&
  (v.length >= 32 ||
    (v.length >= 14 && [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].every((kind) => kind.test(v))));

/** Hosts and password of a database URI; `null` when it cannot be read. */
function database(uri: string): { hosts: string[]; password: string | null; tls: boolean } | null {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(?:([^@/]*)@)?([^/?]*)(?:\/[^?]*)?(?:\?(.*))?$/i.exec(uri);
  if (!m) return null;
  const [, scheme, login, hosts, query] = m;
  const options = new URLSearchParams(query ?? "");
  const tls = options.get("tls") ?? options.get("ssl");
  let password = login?.includes(":") ? login.slice(login.indexOf(":") + 1) : null;
  try {
    password = password && decodeURIComponent(password);
  } catch { /* as it is written */ }
  return {
    hosts: hosts.split(",").map((h) => h.replace(/:\d+$/, "")),
    password,
    tls: tls === "true" || (tls === null && scheme.toLowerCase() === "mongodb+srv"),
  };
}

const list = (names: readonly string[]): string =>
  names.length > 10
    ? `${names.slice(0, 10).join(", ")} and ${names.length - 10} more`
    : names.join(", ");

/** Runs every check. */
export function securityReport(facts: SecurityFacts, now = new Date()): SecurityReport {
  const { config, env, production } = facts;
  const check = (title: string, ok: boolean, warning: string, solution: string): SecurityCheck =>
    ok ? { title, state: "success" } : { title, state: "fail", warning, solution };

  const publicUrl = config.publicServerURL;
  const https = !!publicUrl && /^https:/i.test(publicUrl);
  const ownTls = !!env("ZENITH_TLS_CERT_PATH");
  const server = [
    check(
      "Secure master key",
      isStrongSecret(config.masterKey ?? "") &&
        (config.readOnlyMasterKey === undefined || isStrongSecret(config.readOnlyMasterKey)),
      "The masterKey or the readOnlyMasterKey is short or repetitive: it could be guessed.",
      "Use 32 random characters or more, for example from `openssl rand -hex 32`.",
    ),
    check(
      "Master key not accepted over HTTP",
      !staticMasterKeyEnabled(config.masterKeyOverHttp, env("ZENITH_MASTER_KEY_HTTP"), production),
      "Any process on the server's machine that knows the master key has full access.",
      "Set masterKeyOverHttp to false and use a Zen-Internal-Token.",
    ),
    check(
      "Client class creation disabled",
      config.allowClientClassCreation !== true,
      "Any user can create classes.",
      "Set allowClientClassCreation to false.",
    ),
    check(
      "Production mode",
      production,
      "The server runs in development mode, with looser defaults.",
      "Start it with --mode=production or ZENITH_MODE=production.",
    ),
    check(
      "Unsigned plugins refused",
      production || env("ZENITH_ALLOW_UNVERIFIED_PLUGINS") !== "1",
      "Plugins load without checking who signed them.",
      "Remove ZENITH_ALLOW_UNVERIFIED_PLUGINS.",
    ),
  ];

  const network = [
    check(
      "Public URL over HTTPS",
      https,
      publicUrl
        ? "publicServerURL is not https: tokens and passwords travel in the clear."
        : "publicServerURL is not set: links to files take the address each request came with.",
      "Put the server behind TLS and set publicServerURL to its https address.",
    ),
    check(
      "Trusted proxies listed",
      !https || ownTls || !!config.trustedProxies?.length,
      "The public address is https and this server has no certificate, so a proxy is in front, but trustedProxies is " +
        "empty: every client shares one address in the request limits.",
      "List the addresses of the proxy in trustedProxies.",
    ),
    check(
      "HSTS on",
      hstsEnabled(config.hsts, env("ZENITH_HSTS")),
      "Browsers may still try the server over http.",
      "Remove hsts: false and ZENITH_HSTS=off, unless the proxy sends the header.",
    ),
    check(
      "Private addresses closed to Cloud Code",
      production || env("ZENITH_EGRESS_ALLOW_PRIVATE") !== "1",
      "Cloud Code requests can reach any private address.",
      "Remove ZENITH_EGRESS_ALLOW_PRIVATE and list the hosts it needs in ZENITH_EGRESS_ALLOW_HOSTS.",
    ),
  ];

  const db = config.databaseURI ? database(config.databaseURI) : null;
  const remote = !!db && !db.hosts.every((h) => LOOPBACK.test(h));
  const databaseChecks = [
    check(
      "Secure database password",
      !db || (db.password === null ? !remote : isStrongSecret(db.password)),
      db?.password === null
        ? "The database is on another machine and databaseURI has no password."
        : "The database password is short or repetitive.",
      "Give the database user 32 random characters or more.",
    ),
    check(
      "Encrypted database connection",
      !remote || db.tls,
      "The database is on another machine and the connection is not encrypted.",
      "Add tls=true to databaseURI.",
    ),
  ];

  const alive = (facts.apiKeys ?? []).filter((k) =>
    !k.revokedAt && (!k.expiresAt || new Date(k.expiresAt) > now)
  );
  const full = alive.filter((k) => k.scopes.includes("*"));
  const named = (keys: readonly ApiKeyFacts[]) => list(keys.map((k) => k.name ?? k.id));
  const bootstrap = full.filter((k) => /bootstrap/i.test(k.name ?? ""));
  const access = [
    check(
      "Bootstrap API key revoked",
      bootstrap.length === 0,
      `The key made on the first boot still has full access: ${named(bootstrap)}.`,
      "Create keys with the scopes each client needs and revoke it.",
    ),
    check(
      "API keys with full access expire",
      full.every((k) => k.expiresAt),
      `Keys with the scope * and no expiry: ${named(full.filter((k) => !k.expiresAt))}.`,
      "Give them only the scopes they need, or an expiry.",
    ),
  ];

  // The classes of the pieces and of the server have their own rules; these are the ones the project defines.
  const own = facts.schemas.filter((s) =>
    !s.className.startsWith("_") && !s.definedBy?.startsWith("trait:")
  );
  const open = (...ops: ("create" | "update" | "delete" | "addField")[]) =>
    own.filter((s) => ops.some((op) => clpAllowsClass(s.clp, op, NOBODY))).map((s) => s.className);
  const writable = open("create", "update", "delete");
  const growable = open("addField");
  const bare = own.flatMap((s) => {
    const hidden: string[] = s.clp?.protectedFields?.["*"] ?? [];
    return Object.entries(s.fields ?? {})
      .filter(([name, f]) =>
        ["String", "Object", "Array"].includes(f?.type ?? "") && isSecretField(name) &&
        !f?.sensitive && !hidden.includes(name)
      ).map(([name]) => `${s.className}.${name}`);
  });
  const data = [
    check(
      "Writes closed to anonymous users",
      writable.length === 0,
      `Anyone can create, change or delete objects, as far as each ACL lets them, in: ${
        list(writable)
      }.`,
      "Set create, update and delete in the class-level permissions, at least with requiresAuthentication.",
    ),
    check(
      "New fields closed to clients",
      growable.length === 0,
      `Anyone who saves an object can add fields to: ${list(growable)}.`,
      "Set addField to {} in the class-level permissions.",
    ),
    check(
      "Secrets encrypted or hidden",
      bare.length === 0,
      `Fields named as a secret, stored as they are and visible to whoever reads the object: ${
        list(bare)
      }.`,
      "Mark them sensitive (piece fieldEncryption), or list them in protectedFields.",
    ),
    check(
      "Files private by default",
      config.files?.publicRead !== true && config.files?.allowAnonymous !== true,
      "files.publicRead or files.allowAnonymous is on: every file is public, or anyone can upload.",
      "Turn them off and give each file its ACL.",
    ),
  ];

  const group = (name: string, checks: SecurityCheck[]) => ({
    name,
    state: checks.every((c) => c.state === "success") ? "success" as const : "fail" as const,
    checks,
  });
  const groups = [
    group("Server configuration", server),
    group("Network", network),
    group("Database", databaseChecks),
    group("API keys", access),
    group("Classes and files", data),
  ];
  return {
    version: "1.0.0",
    state: groups.every((g) => g.state === "success") ? "success" : "fail",
    groups,
  };
}
