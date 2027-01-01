/**
 * Customers of a shared Zenith (ADR-022): who a request belongs to, checked, never taken from a header.
 *
 * - **Customers** live in `_Tenant` (`tenantId`, `name`, `status`, optional `oauth`), members in `_TenantMember`.
 * - **The gate** (`tenant-gate`, order 10) fixes `ctx.tenantId` for every route: an API key's customer, a member's
 *   choice (`Zen-Tenant-Id`, membership checked), a customer's OAuth token on `/t/:tenantId/…`, or the master's
 *   header. A suspended customer is refused. Routes under `/t/:tenantId/` only serve that customer.
 * - **Customers' own keys:** `/t/:tenantId/keys`, for a key of that customer with scope `tenant:admin`. New keys
 *   belong to the same customer, never widen their creator's scopes, and pass the micro-apps' `keyPolicy`
 *   (licenses piece). The last `tenant:admin` key cannot be revoked.
 * - **People's device keys** (`dk_…`, the device authorization flow, traits/auth/device-authorization.ts): a member
 *   approves a device for one customer and one micro-app; the key gets that app's functions at most, passes the
 *   same key policies and cap, belongs to the customer (its admin lists and revokes it on `/t/:tenantId/keys`) and
 *   stops working as soon as its owner is no longer a member (the gate checks it on every request).
 * - **Customers' own members:** `/t/:tenantId/members`, for the same keys: list, invite (by email), change a role,
 *   remove. A customer never adds a user by itself: it invites an email, always answered the same (202) whether an
 *   account has it or not, and the user joins by accepting with its own session (`/zen/tenant-invitations`), only
 *   with that email verified. Invitations expire (7 days), can be revoked, and are capped per customer. The list
 *   shows the username and email only of members who joined by accepting. The master key may still add a user
 *   directly (operator tooling). The last member holding a micro-app's `ownerRoles` stays, checked again after the
 *   write. Every read, change and refusal is audited (`zenith.tenant`; emails only as a SHA-256), and a removed
 *   member's LiveQuery sockets in that customer close.
 * - **The operator** (`superadmin` from `_Role`) acts in a customer it is not a member of only when it asks, with
 *   `Zen-Tenant-Id` and `Zen-Act-As-Operator: 1`: its principal says `operator: true` (no `tenantRole`), the
 *   customer's licences still apply, and every such request is audited (`zenith.tenant`).
 * - **Deleting a customer** (master, `DELETE /tenants/:tenantId`): with the fieldEncryption piece its data keys are
 *   shredded first (GDPR art. 17; if that fails nothing is deleted), then its keys are revoked and its members,
 *   invitations and `_Tenant` row deleted. Rows of tenant-scoped classes stay: their sensitive fields read as null.
 *   A shredded customer's id cannot be used again.
 */
import {
  describeAnswers,
  describeBodies,
  object,
  oneOf,
  results,
} from "../../core/openapi-body.ts";
import { definedSchemaNames, isTenantScoped } from "../../core/cloud-schema.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { clientPaging, PAGE_PARAMS, textSearch } from "../rest/crud.guard.ts";
import { ensureIndexes, type GateContext, type RequestGate } from "../../core/gates.ts";
import type { ZenithPrincipal } from "../../core/types.ts";
import { claimList, OidcVerifier } from "../../security/oidc-jwt.ts";
import { grantsKeyManagement, hasScope, unknownScope } from "../../security/api-keys/scopes.ts";
import { SUPERADMIN } from "../../security/permissions.ts";
import type { ApiKeyManager } from "../../security/api-keys/manager.ts";
import { ZenithError } from "../../core/errors.ts";
import { inTurn } from "../../security/inbound-replay.ts";
import { apiKeyRecord } from "../../security/api-keys/routes.ts";
import type { ApiKeyScope } from "../../security/api-keys/types.ts";
import { MICRO_APPS, type MicroApp, ownerRoles } from "../../core/micro-apps.ts";
import { errRes, mountPrefix } from "../../core/trait-utils.ts";

export const TENANT_CLASS = "_Tenant";
export const MEMBER_CLASS = "_TenantMember";
export const INVITATION_CLASS = "_TenantInvitation";

/** How long an invitation can be accepted. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60_000;
/** Pending invitations a customer may have at once. */
export const MAX_PENDING_INVITATIONS = 100;
/** Invitations a customer may send per hour, per replica. */
export const INVITATIONS_PER_HOUR = 30;

/** How a customer's identity provider signs its users in (OAuth 2.0 / OIDC access tokens). */
export interface TenantOAuth {
  /** The provider's issuer, exactly as its tokens carry it in `iss`. */
  issuer: string;
  /** The audience the tokens must carry; by default the URL of the resource (`<publicServerURL>/t/<id>/mcp`). */
  audience?: string;
  /** Scopes every token must carry. */
  scopes?: string[];
  /** Claim paths: `teams` (default `groups`) and `roles` (default `roles`), dotted (`realm_access.roles`). */
  claims?: { teams?: string; roles?: string };
}

/** A customer (`_Tenant`) of the tenant piece. */
export interface Tenant {
  /** The customer's id. */
  tenantId: string;
  /** Display name. */
  name: string;
  /** A suspended customer's requests are refused. */
  status: "active" | "suspended";
  /** The customer's own OAuth/OIDC provider for its members, if any. */
  oauth?: TenantOAuth;
  /** Free-form data of the customer. */
  metadata?: Record<string, unknown>;
  /** When the customer was created. */
  createdAt?: string;
}

/** What a customer admin asks for when creating a key, as a micro-app's `keyPolicy` sees it. */
export interface KeyRequest {
  /** The customer the key is for. */
  tenantId: string;
  /** The key's name. */
  name: string;
  /** Scopes the key asks for. */
  scopes: string[];
  /** Free-form data of the key. */
  metadata: Record<string, unknown>;
}

/** A micro-app's veto over a customer's new key: a text refuses it with that reason. */
export type KeyPolicy = (
  creator: ZenithPrincipal,
  requested: KeyRequest,
) => string | void | undefined | Promise<string | void | undefined>;

/**
 * The scopes a device key for `app` may hold: the micro-app's Cloud Code functions, as `functions:invoke:<prefix>*`
 * for a name prefix or `functions:invoke:<name>` for each listed name. Empty when the app declares none.
 */
export function deviceScopesOf(app: MicroApp | undefined): string[] {
  const f = app?.functions;
  const scopes = typeof f === "string"
    ? [`functions:invoke:${f}*`]
    : Array.isArray(f)
    ? f.map((n) => `functions:invoke:${n}`)
    : [];
  return scopes.filter((sc) => unknownScope([sc]) === undefined);
}

/** What a member approved for a device, as the device authorization flow hands it to {@link KeyRequest} checks. */
export interface DeviceKeyDraft {
  /** The micro-app the key is for. */
  app: string;
  /** The device's name and platform, as it sent them. */
  name: string;
  platform: string;
  /** Scopes chosen at approval; absent means all of the app's functions ({@link deviceScopesOf}). */
  scopes?: unknown;
  /**
   * Kept in `metadata.device`, for the app to enforce: slugs, or `["*"]` for all. Always both on a minted key; a
   * consumer reads a missing list as nothing.
   */
  projects: string[];
  environments: string[];
  /** ISO 8601 expiry (the flow computes it). */
  expiresAt: string;
}

/** Letters, digits, `-` and `_`: a slug or a Parse objectId. */
const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** A member's role: letters, digits, `-` and `_`, 1 to 64. */
const MEMBER_ROLE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** A `_User` objectId as a path or body value. */
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** An email as an invitation keeps it: trimmed, lowercase, one `@`, at most 254 characters. */
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}$/;

/** Where the audit trail's e-mail key is kept when `ZENITH_AUDIT_HMAC_KEY` is not set: a server class (master only). */
export const AUDIT_KEY_CLASS = "_AuditKey";
/** The row of the invitations' e-mail key in AUDIT_KEY_CLASS. */
export const AUDIT_KEY_ID = "tenant-email-hmac";

const hmacKey = (raw: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/**
 * The key of the audit trail's e-mail hashes: a secret of its own, never derived from another one (a hash keyed by the
 * master key would let whoever reads the logs and holds that key test guesses offline), and never logged.
 *
 * 1. `ZENITH_AUDIT_HMAC_KEY` when it is set (at least 32 characters);
 * 2. otherwise 32 random bytes kept in `_AuditKey` (master key only), created by the first replica that needs it: a
 *    replica that loses the race reads the winner's;
 * 3. without a database, a random key per process: hashes then compare within that process only.
 */
async function loadAuditKey(db: any): Promise<CryptoKey> {
  const fromEnv = Deno.env.get("ZENITH_AUDIT_HMAC_KEY");
  if (fromEnv) {
    if (fromEnv.length < 32) {
      throw new Error("ZENITH_AUDIT_HMAC_KEY must be at least 32 characters.");
    }
    return await hmacKey(new TextEncoder().encode(fromEnv));
  }
  if (typeof db?.read !== "function" || typeof db?.create !== "function") {
    return await hmacKey(crypto.getRandomValues(new Uint8Array(32)));
  }
  const stored = async () => {
    const row = await db.read(AUDIT_KEY_CLASS, AUDIT_KEY_ID);
    return typeof row?.key === "string" ? unb64(row.key) : null;
  };
  let raw = await stored();
  if (!raw) {
    try {
      await db.create(AUDIT_KEY_CLASS, {
        objectId: AUDIT_KEY_ID,
        key: b64(crypto.getRandomValues(new Uint8Array(32))),
        ACL: {},
      });
    } catch (_e) {
      // Another replica created it first: its key is the one.
    }
    raw = await stored();
    if (!raw) throw new Error("The audit e-mail key could not be stored.");
  }
  return await hmacKey(raw);
}

/**
 * HMAC-SHA256 (hex) of a normalised email under the server's audit key: the audit trail tells invitations apart
 * without keeping the address, and a reader of the logs cannot test guesses without the key.
 */
async function emailHash(
  key: () => Promise<CryptoKey>,
  email: string,
): Promise<string | undefined> {
  try {
    const d = await crypto.subtle.sign("HMAC", await key(), new TextEncoder().encode(email));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch (e) {
    // The audit line goes without the hash rather than failing the request; the key itself is never in the log.
    console.error("[ZenithTenant] audit e-mail key unavailable:", (e as Error)?.message ?? "error");
    return undefined;
  }
}

/**
 * An email from a body or a profile, as invitations compare it: trimmed, NFKC, ASCII letters lowercased; undefined if
 * it is not one. An address with non-ASCII characters that NFKC changes (the Kelvin sign `\u212A`, full-width
 * letters) is refused, so two different strings never compare as one; other non-ASCII stays as it is and only
 * matches itself.
 */
export const emailOf = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  const n = t.normalize("NFKC");
  // deno-lint-ignore no-control-regex
  if (n !== t && /[^\x00-\x7f]/.test(t)) return undefined;
  const e = n.replace(/[A-Z]/g, (c) => c.toLowerCase());
  return e.length <= 254 && EMAIL.test(e) ? e : undefined;
};
const CACHE_MS = 30_000;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const refuse = (
  status: number,
  code: number,
  error: string,
  headers: Record<string, string> = {},
) => json({ code, error }, status, headers);

const bearerOf = (req: Request): string | undefined => {
  const h = req.headers.get("authorization");
  return h?.startsWith("Bearer ") ? h.slice(7).trim() || undefined : undefined;
};

/** The resource URL of a customer's path, from `publicServerURL` when set (behind a proxy), else the request's origin and mount. */
export function resourceUrl(req: Request, path: string, publicServerURL?: string): string {
  const base = (publicServerURL || `${new URL(req.url).origin}${mountPrefix(req)}`)
    .replace(/\/+$/, "");
  return base + path;
}

/**
 * @barrits-trait ZenithTenant
 * @barrits-summary ZenithTenant
 * @barrits-provides tenant-routes, tenant, tenantManager, tenant-gate
 * @barrits-consumes db
 * @barrits-tags uses:api-key-manager, uses:field-encryption
 * @barrits-state tenants
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const TenantTrait = createTraitDescriptor({
  name: "ZenithTenant",
  provides: ["tenant-routes", "tenant", "tenantManager", "tenant-gate"],
  consumes: ["db"],
  tags: ["uses:api-key-manager", "uses:field-encryption"],
  state: ["tenants"],
  runtimes: ["deno"],
  summary:
    "Customers of a shared Zenith: who each request belongs to (API key, membership or the customer's OAuth), suspension, and customers' own API keys.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];

    /** The classes whose objects belong to a customer: those Cloud Code declared `tenantScoped`. */
    const scopedClasses = () => definedSchemaNames().filter(isTenantScoped);
    /** Deletes a customer's objects, adding to `erased` as it goes. No triggers run: the owner is leaving. */
    const eraseObjects = async (tenantId: string, erased: Record<string, number>) => {
      // Not declared (`uses:cms`): the cms piece uses this one, and that would be a cycle. Read when it is needed.
      const cms = await deps.traits["cms"]?.eraseTenant?.(tenantId);
      if (cms) erased["_CmsEntry"] = (erased["_CmsEntry"] ?? 0) + cms;
      const files = await deps.traits["storage"]?.eraseTenant?.(tenantId);
      if (files) erased["_File"] = (erased["_File"] ?? 0) + files;
      const cells: Record<string, number> = await deps.traits["cells"]?.eraseTenant?.(tenantId) ??
        {};
      for (const [cls, n] of Object.entries(cells)) erased[cls] = (erased[cls] ?? 0) + n;
      const vectors = await deps.traits["vectordb"]?.eraseTenant?.(tenantId);
      if (vectors) erased["_VectorPoint"] = (erased["_VectorPoint"] ?? 0) + vectors;
      for (const cls of scopedClasses()) {
        for (;;) {
          const rows: Array<{ objectId: string }> = await db.find(cls, { tenantId }, {
            limit: 1000,
            keys: ["objectId"],
          });
          if (!rows.length) break;
          // Fifty at a time: one by one, a customer with many objects would take minutes.
          for (let i = 0; i < rows.length; i += 50) {
            await Promise.all(rows.slice(i, i + 50).map((r) => db.delete(cls, r.objectId)));
          }
          erased[cls] = (erased[cls] ?? 0) + rows.length;
        }
      }
      // And out of the search indexes, in the indexer's next turn.
      await deps.traits["search"]?.sweepSoon?.();
    };
    const countObjects = async (tenantId: string): Promise<Record<string, number>> => {
      const out: Record<string, number> = {};
      const own = [
        ...scopedClasses(),
        ...(deps.traits["cms"] ? ["_CmsEntry"] : []),
        ...(deps.traits["storage"] ? ["_File"] : []),
        ...(deps.traits["cells"] ? ["_CellObject", "_CellData"] : []),
      ];
      for (const cls of own) {
        const n = await db.count(cls, { tenantId });
        if (n) out[cls] = n;
      }
      return out;
    };
    const cache = new Map<string, { tenant: Tenant | null; at: number }>();
    const keyPolicies: KeyPolicy[] = [];
    let memberLimit: (tenantId: string) => Promise<number | undefined> = () =>
      Promise.resolve(undefined);
    let keyLimit: (tenantId: string) => Promise<number | undefined> = () =>
      Promise.resolve(undefined);
    let publicServerURL: string | undefined;
    /** The audit e-mail hashes' key, loaded on first use (loadAuditKey); a failed load is tried again next time. */
    let auditKeyLoad: Promise<CryptoKey> | null = null;
    const auditKey = (): Promise<CryptoKey> =>
      auditKeyLoad ??= loadAuditKey(db).catch((e) => {
        auditKeyLoad = null;
        throw e;
      });
    let oidc = new OidcVerifier();
    const manager = (): ApiKeyManager | null =>
      (deps.traits["api-key-manager"] as (() => ApiKeyManager | null) | undefined)?.() ?? null;

    const strip = (doc: Record<string, unknown> | null): Tenant | null => {
      if (!doc) return null;
      const { objectId: _o, updatedAt: _u, ACL: _a, ...rest } = doc as Record<string, unknown>;
      return rest as unknown as Tenant;
    };

    const getTenant = async (tenantId: string): Promise<Tenant | null> => {
      const hit = cache.get(tenantId);
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.tenant;
      const tenant = strip(await db.findOne(TENANT_CLASS, { tenantId }));
      cache.set(tenantId, { tenant, at: Date.now() });
      return tenant;
    };

    /** The user's membership row in a customer, or null (its `role` goes to the principal). */
    const membership = async (tenantId: string, userId: string) =>
      await db.findOne(MEMBER_CLASS, { tenantId, userId }) as { role?: string } | null;

    /** The OAuth principal of a customer's token, or the reason it is refused. */
    const oauthPrincipal = async (
      tenant: Tenant,
      token: string,
      audience: string,
    ): Promise<ZenithPrincipal | string> => {
      const o = tenant.oauth;
      if (!o?.issuer) return "this tenant accepts no OAuth tokens";
      const r = await oidc.verify(token, {
        issuer: o.issuer,
        audience: o.audience ?? audience,
        scopes: o.scopes,
      });
      if (!r.ok) return `invalid token (${r.reason})`;
      return {
        kind: "oauth",
        tenantId: tenant.tenantId,
        sub: r.claims.sub as string,
        groups: claimList(r.claims, o.claims?.teams ?? "groups"),
        roles: claimList(r.claims, o.claims?.roles ?? "roles"),
        scopes: r.scopes,
        claims: r.claims,
      };
    };

    const isMaster = (ctx: any) =>
      ctx.master === true || ctx.masterKey === true || (ctx.apiKey?.scopes ?? []).includes("*");

    /** `/t/:tenantId/…`: the customer in the path, or undefined. */
    const pathTenant = (g: GateContext): string | undefined =>
      g.route.path.startsWith("/t/:tenantId") ? g.ctx.params?.tenantId : undefined;

    /** One JSON line per operator decision (`event.dataset: zenith.tenant`): who, which customer, what route. */
    const auditOperator = (g: GateContext, tenantId: string, outcome: string, reason?: string) =>
      console.log(JSON.stringify({
        "@timestamp": new Date().toISOString(),
        "log.level": outcome === "success" ? "info" : "warn",
        "event.kind": "event",
        "event.category": "iam",
        "event.action": "tenant.act_as_operator",
        "event.dataset": "zenith.tenant",
        "event.outcome": outcome,
        "user.id": g.ctx.auth?.userId ?? null,
        "tenant.id": tenantId,
        "http.request.method": g.req.method,
        "url.path": g.route.path,
        ...(g.functionName ? { "function.name": g.functionName } : {}),
        "client.ip": g.ctx.clientIp ?? null,
        ...(reason ? { reason } : {}),
      }));

    /**
     * A `superadmin` that is not a member of `tenantId` and asked to act there as the operator
     * (`Zen-Act-As-Operator: 1`): null lets it in, anything else is the refusal. The role comes from `_Role`
     * membership, resolved here, never from the identity provider's groups or the token's claims. Every decision,
     * yes or no, is audited. Without the header nothing changes: a stranger is refused.
     */
    const operatorEntry = async (g: GateContext, tenantId: string): Promise<Response | null> => {
      const notMember = () => refuse(403, 119, "You are not a member of this tenant.");
      if (g.req.headers.get("zen-act-as-operator") !== "1") return notMember();
      const deny = (reason: string) => {
        auditOperator(g, tenantId, "failure", reason);
        return notMember();
      };
      if (g.ctx.apiKey) return deny("api_key");
      // Only a customer chosen by header: the customer's own paths (/t/:tenantId/…: its keys, licences, MCP) are
      // for the customer's credentials, never the operator's.
      if (pathTenant(g)) return deny("tenant_path");
      const resolve = deps.traits?.["authentication"]?.resolveUserRoles;
      if (typeof resolve !== "function") return deny("no_role_resolver");
      let roles: unknown;
      try {
        roles = await resolve(g.ctx.auth.userId);
      } catch (_e) {
        return deny("roles_unavailable");
      }
      if (!Array.isArray(roles) || !roles.map(String).includes(SUPERADMIN)) {
        return deny("not_superadmin");
      }
      auditOperator(g, tenantId, "success");
      return null;
    };

    const gate: RequestGate = {
      order: 10,
      async before(g) {
        const ctx = g.ctx;
        const inPath = pathTenant(g);
        const asked = inPath ?? ctx.requestedTenantId;
        // A key that belongs to a customer: that customer only (the pipeline already refused another header).
        if (ctx.apiKey?.tenantId) {
          if (inPath && inPath !== ctx.apiKey.tenantId) {
            return refuse(403, 119, "This API key belongs to another tenant.");
          }
          // A person's device key works only while that person is a member of the key's customer.
          if (ctx.apiKey.kind === "device") {
            const owner = ctx.apiKey.ownerId;
            if (!owner || !(await membership(ctx.apiKey.tenantId, owner))) {
              return refuse(
                403,
                119,
                "The owner of this device key is not a member of this tenant.",
              );
            }
          }
        } else if (asked && !ctx.tenantId) {
          if (isMaster(ctx)) {
            ctx.tenantId = asked;
          } else if (ctx.auth?.userId) {
            const member = await membership(asked, ctx.auth.userId);
            if (!member) {
              const op = await operatorEntry(g, asked);
              if (op) return op;
              ctx.tenantId = asked;
              if (ctx.principal?.kind === "user") {
                const { tenantRole: _r, tenantRoleRaw: _raw, ...rest } = ctx.principal;
                ctx.principal = { ...rest, tenantId: asked, operator: true };
              }
            } else {
              ctx.tenantId = asked;
              if (ctx.principal?.kind === "user") {
                const role = member.role ?? "member";
                ctx.principal = {
                  ...ctx.principal,
                  tenantId: asked,
                  tenantRole: role,
                  tenantRoleRaw: role,
                };
              }
            }
          } else if (inPath && !ctx.apiKey) {
            const token = bearerOf(g.req);
            if (token) {
              const tenant = await getTenant(inPath);
              const audience = resourceUrl(g.req, `/t/${inPath}/mcp`, publicServerURL);
              const p = tenant ? await oauthPrincipal(tenant, token, audience) : "unknown tenant";
              if (typeof p === "string") {
                return refuse(401, 209, p, {
                  "WWW-Authenticate": `Bearer error="invalid_token"`,
                });
              }
              ctx.principal = p;
              ctx.tenantId = inPath;
            }
          } else if (inPath && ctx.apiKey) {
            return refuse(403, 119, "This API key does not belong to this tenant.");
          }
        }
        if (inPath && ctx.tenantId && ctx.tenantId !== inPath) {
          return refuse(403, 119, "This credential belongs to another tenant.");
        }
        if (ctx.tenantId) {
          const tenant = await getTenant(ctx.tenantId);
          if (!tenant) return refuse(404, 101, "Tenant not found.");
          if (tenant.status === "suspended" && !isMaster(ctx)) {
            return refuse(403, 119, "This tenant is suspended.");
          }
        }
      },
    };

    // ── Customers' own keys ────────────────────────────────────────────────────
    /** The key admin of `tenantId` behind this request, or the refusal. */
    const keyAdmin = (ctx: any, tenantId: string): Response | null => {
      if (isMaster(ctx)) return null;
      if (ctx.apiKey?.tenantId !== tenantId || !hasScope(ctx.apiKey.scopes, "tenant:admin")) {
        return refuse(403, 119, "This needs a key of this tenant with scope tenant:admin.");
      }
      return null;
    };
    const ownKeys = async (appId: string, tenantId: string) =>
      (await manager()!.listByApp(appId)).filter((k) => k.tenantId === tenantId);
    const active = (k: { revokedAt?: string; expiresAt?: string }) =>
      !k.revokedAt && !(k.expiresAt && new Date(k.expiresAt) <= new Date());
    /** A refusal of a key operation: the HTTP status and Parse code the routes answer with. */
    const keyError = (status: number, code: number, message: string) =>
      Object.assign(new Error(message), { status, code });
    const needManager = (): ApiKeyManager => {
      const m = manager();
      if (!m) throw keyError(503, 1, "API keys are not ready.");
      return m;
    };
    /** Refuses a key over the cap of the customer's licenses. */
    const keyLeft = async (appId: string, tenantId: string) => {
      const limit = await keyLimit(tenantId);
      if (limit !== undefined && (await ownKeys(appId, tenantId)).filter(active).length >= limit) {
        throw keyError(403, 119, `This tenant's licenses allow ${limit} active keys.`);
      }
    };
    /** One change at a time of a customer's keys, in any replica: two at once cannot pass a check only one may. */
    const keyTurn = <T>(tenantId: string, fn: () => Promise<T>): Promise<T> =>
      inTurn(
        db,
        `tenant-keys\0${tenantId}`,
        "This tenant's keys are being changed right now. Try again.",
        fn,
      );

    /**
     * A customer's own keys, with one set of rules for `/t/:tenantId/keys` and `Zen.Keys` (Cloud Code): never `*`,
     * never wider than the creator's scopes, the micro-apps' key policies, the licences' cap on active keys, and the
     * last `tenant:admin` key stays. Records never carry the hash; the secret is returned once, by `create`.
     */
    const tenantKeys = {
      list: async (appId: string, tenantId: string) => {
        needManager();
        return await ownKeys(appId, tenantId);
      },
      create: async (
        appId: string,
        tenantId: string,
        draft: { name?: unknown; scopes?: unknown; metadata?: unknown; expiresIn?: unknown },
        by: { principal: ZenithPrincipal; scopes: readonly ApiKeyScope[]; createdBy: string },
      ) => {
        const m = needManager();
        if (!(await getTenant(tenantId))) throw keyError(404, 101, "Tenant not found.");
        const name = draft.name;
        if (typeof name !== "string" || !name.trim() || name.length > 100) {
          throw keyError(400, 142, "name: 1 to 100 characters.");
        }
        const scopes: string[] = Array.isArray(draft.scopes)
          ? draft.scopes.map(String)
          : ["functions:invoke"];
        // Never `*`, and never key management of the app (keys:manage, keys:*): a customer's keys stay its own.
        if (!scopes.length || scopes.some(grantsKeyManagement)) {
          throw keyError(400, 142, "scopes: a non-empty list without *, keys:* or keys:manage.");
        }
        const unknown = unknownScope(scopes);
        if (unknown !== undefined) {
          throw keyError(400, 142, `Unknown scope ${JSON.stringify(unknown)}.`);
        }
        const wider = scopes.find((sc) => !hasScope(by.scopes as ApiKeyScope[], sc as ApiKeyScope));
        if (wider) throw keyError(403, 119, `You cannot grant ${wider}.`);
        const metadata: Record<string, unknown> =
          draft.metadata && typeof draft.metadata === "object" && !Array.isArray(draft.metadata)
            ? { ...draft.metadata as Record<string, unknown> }
            : {};
        // Fields only the server writes (a rotation's link) never come from a client.
        delete metadata.rotatedFrom;
        for (const policy of keyPolicies) {
          const why = await policy(by.principal, { tenantId, name, scopes, metadata });
          if (typeof why === "string" && why) throw keyError(403, 119, why);
        }
        const capped = await keyLimit(tenantId) !== undefined;
        const create = async () => {
          if (capped) await keyLeft(appId, tenantId);
          return await m.create({
            appId,
            prefix: "sk",
            env: "live",
            scopes: scopes as ApiKeyScope[],
            name: name.trim(),
            createdBy: by.createdBy,
            ...(typeof draft.expiresIn === "string" ? { expiresIn: draft.expiresIn } : {}),
            metadata,
            tenantId,
          });
        };
        try {
          const created = await (capped ? keyTurn(tenantId, create) : create());
          return { key: created.plaintext, record: created.record };
        } catch (e) {
          // A refusal of ours, or of the turn (409), keeps its status; the manager's are about the draft.
          if (typeof (e as { status?: number }).status === "number" || e instanceof ZenithError) {
            throw e;
          }
          throw keyError(400, 142, (e as Error).message);
        }
      },
      revoke: async (
        appId: string,
        tenantId: string,
        keyId: string,
        revokedBy: string,
        reason: string,
      ) => {
        const m = needManager();
        await keyTurn(tenantId, async () => {
          const keys = (await ownKeys(appId, tenantId)).filter(active);
          const target = keys.find((k) => k.id === keyId);
          if (!target) throw keyError(404, 101, "Key not found.");
          const admins = keys.filter((k) => hasScope(k.scopes, "tenant:admin"));
          if (hasScope(target.scopes, "tenant:admin") && admins.length <= 1) {
            throw keyError(409, 119, "This is the tenant's last admin key.");
          }
          await m.revoke(keyId, revokedBy, reason);
        });
      },
    };
    /**
     * People's device keys (`dk_…`), for the device authorization flow: one customer, one micro-app, never wider than
     * that app's functions, with the key policies and the cap of `tenantKeys`. `check` runs every rule and writes
     * nothing (at approval); `mint` runs them again and creates the key (when the device polls).
     */
    const deviceKeys = {
      check: async (
        appId: string,
        tenantId: string,
        draft: DeviceKeyDraft,
        userId: string,
      ): Promise<{ scopes: string[]; metadata: Record<string, unknown> }> => {
        needManager();
        const tenant = await getTenant(tenantId);
        if (!tenant) throw keyError(404, 101, "Tenant not found.");
        if (tenant.status === "suspended") throw keyError(403, 119, "This tenant is suspended.");
        const member = await membership(tenantId, userId);
        if (!member) throw keyError(403, 119, "You are not a member of this tenant.");
        const app = MICRO_APPS.get(draft.app);
        const allowed = deviceScopesOf(app);
        if (!app || !allowed.length) {
          throw keyError(400, 142, "app: a declared micro-app with Cloud Code functions.");
        }
        let scopes = allowed;
        if (draft.scopes !== undefined) {
          if (
            !Array.isArray(draft.scopes) || !draft.scopes.length || draft.scopes.length > 50 ||
            draft.scopes.some((sc) => typeof sc !== "string")
          ) {
            throw keyError(400, 142, "scopes: a non-empty list of scopes.");
          }
          scopes = [...new Set(draft.scopes as string[])];
          const unknown = unknownScope(scopes);
          if (unknown !== undefined) {
            throw keyError(400, 142, `Unknown scope ${JSON.stringify(unknown)}.`);
          }
          // Only the app's own functions: never *, keys:*, tenant:admin, data or another app's functions.
          const wider = scopes.find((sc) => !hasScope(allowed as ApiKeyScope[], sc as ApiKeyScope));
          if (wider) throw keyError(403, 119, `You cannot grant ${wider} to a device.`);
        }
        const metadata: Record<string, unknown> = {
          device: { projects: [...draft.projects], environments: [...draft.environments] },
        };
        const role = member.role ?? "member";
        let roles: string[] = [];
        const resolve = deps.traits?.["authentication"]?.resolveUserRoles;
        if (typeof resolve === "function") {
          roles = await Promise.resolve(resolve(userId)).then(
            (r: unknown) => Array.isArray(r) ? r.map(String) : [],
            () => [],
          );
        }
        const creator: ZenithPrincipal = {
          kind: "user",
          userId,
          roles,
          tenantId,
          tenantRole: role,
          tenantRoleRaw: role,
        };
        for (const policy of keyPolicies) {
          const why = await policy(creator, { tenantId, name: draft.name, scopes, metadata });
          if (typeof why === "string" && why) throw keyError(403, 119, why);
        }
        await keyLeft(appId, tenantId);
        return { scopes, metadata };
      },
      mint: async (appId: string, tenantId: string, draft: DeviceKeyDraft, userId: string) => {
        const m = needManager();
        const create = async () => {
          const { scopes, metadata } = await deviceKeys.check(appId, tenantId, draft, userId);
          return await m.create({
            appId,
            prefix: "dk",
            env: "live",
            kind: "device",
            scopes: scopes as ApiKeyScope[],
            name: `${draft.name} (${draft.platform})`,
            createdBy: `user:${userId}`,
            expiresIn: draft.expiresAt,
            metadata,
            tenantId,
            ownerId: userId,
            device: { name: draft.name, platform: draft.platform },
            app: draft.app,
          });
        };
        try {
          const created =
            await (await keyLimit(tenantId) === undefined ? create() : keyTurn(tenantId, create));
          return { key: created.plaintext, record: created.record };
        } catch (e) {
          // A refusal of ours, or of the turn (409), keeps its status; the manager's are about the draft.
          if (typeof (e as { status?: number }).status === "number" || e instanceof ZenithError) {
            throw e;
          }
          throw keyError(400, 142, (e as Error).message);
        }
      },
      /** The user's device keys in this app, every customer, revoked and expired ones included. */
      listOwned: async (appId: string, userId: string) =>
        (await needManager().listByApp(appId)).filter((k) =>
          k.kind === "device" && k.ownerId === userId
        ),
      /** Revokes the user's own active device key `keyId`; anyone else's, or an unknown one, is 404. */
      revokeOwned: async (appId: string, userId: string, keyId: string, reason: string) => {
        const m = needManager();
        const target = (await deviceKeys.listOwned(appId, userId)).find((k) => k.id === keyId);
        if (!target || target.revokedAt) throw keyError(404, 101, "Key not found.");
        await m.revoke(keyId, `user:${userId}`, reason);
        return target;
      },
    };
    /** The refusal a key route answers with, from a keyError (anything else is rethrown). */
    const keyRefusal = (e: unknown): Response => {
      const err = e as { status?: number; code?: number; message?: string };
      if (typeof err?.status !== "number" || typeof err.code !== "number") throw e;
      return refuse(err.status, err.code, err.message ?? "");
    };

    /**
     * A member left: LiveQuery (realtime piece, read at call time: it composes after this one) closes the member's
     * sockets in this customer. A `_TenantMember` delete goes through the fan-out, so every replica hears it.
     */
    const memberLeft = (tenantId: string, userId: string, objectId?: string) => {
      const lq = deps.traits["liveQuery"] as
        | { publish?: (op: string, c: string, o: unknown) => Promise<void> }
        | undefined;
      if (typeof lq?.publish !== "function") return;
      void lq.publish("delete", MEMBER_CLASS, {
        objectId: objectId ?? `${tenantId}:${userId}`,
        tenantId,
        userId,
      }).catch((e) => console.error("[ZenithTenant] LiveQuery member removal failed:", e));
    };

    /** Members of a customer holding an owner-like role (micro-apps' `ownerRoles`), counted without a cap. */
    const ownerCount = async (tenantId: string): Promise<number> => {
      let n = 0;
      for (const role of ownerRoles()) {
        n += typeof db.count === "function"
          ? await db.count(MEMBER_CLASS, { tenantId, role })
          : (await db.find(MEMBER_CLASS, { tenantId, role })).length;
      }
      return n;
    };
    /** Whether `row` is the customer's last member holding an owner-like role (micro-apps' `ownerRoles`). */
    const isLastOwner = async (tenantId: string, row: { role?: string }) =>
      ownerRoles().has(row.role ?? "member") && await ownerCount(tenantId) <= 1;

    /** A role from a body: absent is `member`; anything else must be a role name. */
    const roleOf = (v: unknown): string => {
      if (v === undefined || v === null) return "member";
      if (typeof v !== "string" || !MEMBER_ROLE.test(v)) {
        throw keyError(400, 142, "role: letters, digits, - and _ (1 to 64).");
      }
      return v;
    };

    /** Whether the customer has a seat left, by its licenses; one that has more people than that keeps them. */
    const seatLeft = async (tenantId: string) => {
      const limit = await memberLimit(tenantId);
      if (limit !== undefined && await db.count(MEMBER_CLASS, { tenantId }) >= limit) {
        throw keyError(403, 119, `This tenant's licenses allow ${limit} members.`);
      }
      return limit;
    };
    /** Adds a member, one at a time when there is a limit: two at once cannot take the last seat. */
    const join = async (tenantId: string, add: () => Promise<unknown>) => {
      if (await seatLeft(tenantId) === undefined) return await add();
      const busy = "This tenant's members are being changed right now. Try again.";
      return await inTurn(db, `members\0${tenantId}`, busy, async () => {
        await seatLeft(tenantId);
        return await add();
      });
    };

    const pendingOf = async (tenantId: string) =>
      (await db.find(INVITATION_CLASS, { tenantId, status: "pending" }) as Record<string, any>[])
        .filter((i) => Date.parse(i.expiresAt) > Date.now());
    /**
     * Whether `tenantId` may send one more invitation this hour: counted in the database (every replica's, whatever
     * their status since), after a fast check of this replica's own. Nothing is counted for a refused request: a slot
     * is the invitation row itself.
     */
    const sent = new Map<string, number[]>();
    const underRate = async (tenantId: string): Promise<boolean> => {
      const since = Date.now() - 60 * 60_000;
      const list = (sent.get(tenantId) ?? []).filter((t) => t > since);
      sent.set(tenantId, list);
      if (list.length >= INVITATIONS_PER_HOUR) return false;
      const recent = await db.count(INVITATION_CLASS, {
        tenantId,
        createdAt: { $gte: new Date(since).toISOString() },
      });
      return recent < INVITATIONS_PER_HOUR;
    };
    const countSent = (tenantId: string) => sent.get(tenantId)?.push(Date.now());
    /** An invitation as its customer's admin sees it. */
    const invitationView = (i: Record<string, any>) => ({
      invitationId: i.objectId,
      email: i.email,
      role: i.role,
      expiresAt: i.expiresAt,
      invitedBy: i.invitedBy,
      ...(i.createdAt ? { createdAt: i.createdAt } : {}),
    });

    /**
     * A customer's own members, for `/t/:tenantId/members`: always scoped to `tenantId`, so a customer never reads or
     * changes another's rows. Refusals carry their HTTP status and Parse code (keyError).
     */
    const tenantMembers = {
      /** Members; `username` and `email` only of those who joined by accepting an invitation (they consented). */
      list: async (tenantId: string) =>
        (await traitApi.listMembers(tenantId)).map((m: Record<string, any>) => {
          if (m.accepted === true) return m;
          const { username: _u, email: _e, ...rest } = m;
          return rest;
        }),
      /**
       * Invites `email` with `role`: answered the same whether an account has that email or not, and whether it is
       * already a member (the invitation then simply cannot be used). A new invitation to the same email replaces
       * the pending one.
       */
      invite: async (
        tenantId: string,
        draft: { email?: unknown; role?: unknown },
        invitedBy: string,
      ) => {
        if (!(await getTenant(tenantId))) throw keyError(404, 101, "Tenant not found.");
        const email = emailOf(draft.email);
        if (!email) throw keyError(400, 142, "email: an email address.");
        const role = roleOf(draft.role);
        await seatLeft(tenantId);
        const pending = await pendingOf(tenantId);
        const same = pending.filter((i) => i.email === email);
        if (pending.length - same.length >= MAX_PENDING_INVITATIONS) {
          throw keyError(429, 155, `At most ${MAX_PENDING_INVITATIONS} pending invitations.`);
        }
        if (!(await underRate(tenantId))) {
          throw keyError(429, 155, `At most ${INVITATIONS_PER_HOUR} invitations per hour.`);
        }
        for (const old of same) {
          await db.update(INVITATION_CLASS, { objectId: old.objectId }, { status: "replaced" });
        }
        const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();
        const row = await db.create(INVITATION_CLASS, {
          tenantId,
          email,
          role,
          status: "pending",
          invitedBy,
          expiresAt,
        });
        countSent(tenantId);
        return { invitationId: String(row.objectId), role, expiresAt };
      },
      invitations: async (tenantId: string) => (await pendingOf(tenantId)).map(invitationView),
      revokeInvitation: async (tenantId: string, invitationId: string) => {
        const inv = await db.findOne(INVITATION_CLASS, {
          objectId: invitationId,
          tenantId,
          status: "pending",
        });
        if (!inv) throw keyError(404, 101, "Invitation not found.");
        await db.update(INVITATION_CLASS, { objectId: invitationId }, { status: "revoked" });
        return { email: String(inv.email) };
      },
      /** The master key only (operator tooling): adds an existing user without an invitation. */
      add: async (tenantId: string, draft: { userId?: unknown; role?: unknown }) => {
        if (!(await getTenant(tenantId))) throw keyError(404, 101, "Tenant not found.");
        if (typeof draft.userId !== "string" || !USER_ID.test(draft.userId)) {
          throw keyError(400, 142, "userId: a user's objectId.");
        }
        const role = roleOf(draft.role);
        const user = await db.read("_User", draft.userId).catch(() => null);
        if (!user?.objectId) throw keyError(404, 101, "User not found.");
        const userId = String(user.objectId);
        if (await membership(tenantId, userId)) {
          throw keyError(409, 137, "This user is already a member.");
        }
        await join(tenantId, () => db.create(MEMBER_CLASS, { tenantId, userId, role }));
        return { userId, role };
      },
      /** Changes a role; the last owner stays, checked again after the write (two demotions at once). */
      setRole: async (tenantId: string, userId: string, rawRole: unknown) => {
        if (rawRole === undefined || rawRole === null) {
          throw keyError(400, 142, "role is required.");
        }
        const role = roleOf(rawRole);
        const row = await membership(tenantId, userId);
        if (!row) throw keyError(404, 101, "Member not found.");
        const from = row.role ?? "member";
        const demotes = ownerRoles().has(from) && !ownerRoles().has(role);
        if (demotes && await isLastOwner(tenantId, row)) {
          throw keyError(409, 119, "This is the tenant's last owner.");
        }
        await db.update(MEMBER_CLASS, { tenantId, userId }, { role });
        if (demotes && await ownerCount(tenantId) < 1) {
          await db.update(MEMBER_CLASS, { tenantId, userId }, { role: from });
          throw keyError(409, 119, "This is the tenant's last owner.");
        }
        return { userId, role, from };
      },
      /** Removes a member; the last owner stays, checked again after the delete (two removals at once). */
      remove: async (tenantId: string, userId: string) => {
        const row = await db.findOne(MEMBER_CLASS, { tenantId, userId }) as
          | Record<string, any>
          | null;
        if (!row) throw keyError(404, 101, "Member not found.");
        if (await isLastOwner(tenantId, row)) {
          throw keyError(409, 119, "This is the tenant's last owner.");
        }
        await db.delete(MEMBER_CLASS, { tenantId, userId });
        if (ownerRoles().has(row.role ?? "member") && await ownerCount(tenantId) < 1) {
          const { objectId: _o, createdAt: _c, updatedAt: _u, ...back } = row;
          await db.create(MEMBER_CLASS, back);
          throw keyError(409, 119, "This is the tenant's last owner.");
        }
        memberLeft(tenantId, userId, row.objectId);
        return { role: row.role ?? "member" };
      },
    };

    /**
     * A user's own invitations (`/zen/tenant-invitations`): those sent to its email, only once that email is
     * verified, so an account that merely claims an address never sees nor takes its seats.
     */
    const myInvitations = {
      /** The user's email, when verified; undefined otherwise. */
      verifiedEmail: async (userId: string): Promise<string | undefined> => {
        const u = await db.read("_User", userId).catch(() => null) as Record<string, any> | null;
        if (!u || u.emailVerified !== true) return undefined;
        return emailOf(u.email);
      },
      list: async (userId: string) => {
        const email = await myInvitations.verifiedEmail(userId);
        if (!email) return { results: [], emailVerified: false };
        const rows = (await db.find(INVITATION_CLASS, { email, status: "pending" }) as Record<
          string,
          any
        >[]).filter((i) => Date.parse(i.expiresAt) > Date.now());
        const results = [];
        for (const i of rows) {
          const t = await getTenant(i.tenantId);
          if (!t || t.status === "suspended") continue;
          results.push({
            invitationId: i.objectId,
            tenantId: i.tenantId,
            tenantName: t.name,
            role: i.role,
            expiresAt: i.expiresAt,
          });
        }
        return { results, emailVerified: true };
      },
      /** The pending invitation `id` addressed to the user, or the refusal (404 for anyone else's). */
      mine: async (userId: string, id: string) => {
        const inv = await db.read(INVITATION_CLASS, id).catch(() => null) as
          | Record<string, any>
          | null;
        const u = await db.read("_User", userId).catch(() => null) as Record<string, any> | null;
        const email = emailOf(u?.email);
        if (
          !inv || inv.status !== "pending" || !(Date.parse(inv.expiresAt) > Date.now()) ||
          !email || email !== inv.email
        ) {
          throw keyError(404, 101, "Invitation not found or expired.");
        }
        // The invitation goes to an address: only someone who proved they own it may take the seat.
        if (u?.emailVerified !== true) {
          throw keyError(403, 119, "Verify your email first (POST /verificationEmailRequest).");
        }
        return inv;
      },
      accept: async (userId: string, id: string) => {
        const inv = await myInvitations.mine(userId, id);
        const t = await getTenant(inv.tenantId);
        if (!t) throw keyError(404, 101, "Tenant not found.");
        if (t.status === "suspended") throw keyError(403, 119, "This tenant is suspended.");
        // Whoever sent it must still be able to: a key revoked since takes its invitations with it.
        const by = String(inv.invitedBy ?? "");
        if (by.startsWith("key:")) {
          const m = manager();
          const ok = m && typeof m.isActive === "function"
            ? await m.isActive(by.slice(4)).catch(() => false)
            : false;
          if (!ok) {
            await db.update(INVITATION_CLASS, { objectId: id }, { status: "revoked" });
            throw keyError(403, 119, "This invitation is no longer valid: ask for a new one.");
          }
        }
        // Claimed once: two accepts at the same time cannot both take it. The claim comes before the
        // membership check so the loser of that race always gets the same answer (404, already used)
        // instead of 409 or 404 depending on whether the winner had written its member row yet.
        const done = {
          status: "accepted",
          acceptedBy: userId,
          acceptedAt: new Date().toISOString(),
        };
        let claimed: unknown;
        try {
          claimed = await db.updateIf(INVITATION_CLASS, id, { status: "pending" }, done);
        } catch (e) {
          // A database without conditional updates: the plain write (the race is then possible).
          if (!/no conditional updates/.test(String((e as Error)?.message))) throw e;
          claimed = await db.update(INVITATION_CLASS, { objectId: id }, done);
        }
        if (!claimed) throw keyError(404, 101, "Invitation not found or expired.");
        // Already a member (from an earlier invitation or added directly): the invitation stays pending.
        if (await membership(inv.tenantId, userId)) {
          await db.update(INVITATION_CLASS, { objectId: id }, { status: "pending" });
          throw keyError(409, 137, "You are already a member of this tenant.");
        }
        try {
          await join(inv.tenantId, () =>
            db.create(MEMBER_CLASS, {
              tenantId: inv.tenantId,
              userId,
              role: inv.role ?? "member",
              accepted: true,
              invitationId: id,
            }));
        } catch (e) {
          await db.update(INVITATION_CLASS, { objectId: id }, { status: "pending" });
          throw e;
        }
        return { tenantId: inv.tenantId, tenantName: t.name, role: inv.role ?? "member" };
      },
      decline: async (userId: string, id: string) => {
        const inv = await myInvitations.mine(userId, id);
        await db.update(INVITATION_CLASS, { objectId: id }, { status: "declined" });
        return { tenantId: inv.tenantId };
      },
    };

    /** One JSON line per change (or refusal) of a customer's members (`event.dataset: zenith.tenant`). */
    const auditMember = (
      ctx: any,
      req: Request,
      action: string,
      outcome: "success" | "failure",
      extra: Record<string, unknown> = {},
    ) =>
      console.log(JSON.stringify({
        "@timestamp": new Date().toISOString(),
        "log.level": outcome === "success" ? "info" : "warn",
        "event.kind": "event",
        "event.category": "iam",
        "event.action": `tenant.member.${action}`,
        "event.dataset": "zenith.tenant",
        "event.outcome": outcome,
        "tenant.id": ctx.params?.tenantId ?? null,
        "zenith.actor": ctx.actor ?? null, // core/router.ts actorOf: public identifiers only
        "http.request.method": req.method,
        "client.ip": ctx.clientIp ?? null,
        ...extra,
      }));

    const checkName = (name: unknown) => {
      if (typeof name !== "string" || !name.trim() || name.length > 200) {
        throw Object.assign(new Error("name: a text of 1 to 200 characters."), { code: 142 });
      }
    };

    const traitApi = {
      getTenant,
      /** What each of these customers is called: `{ acme: "Aceros" }`, without the ones that no longer exist. */
      names: async (ids: readonly string[]): Promise<Record<string, string>> => {
        const wanted = [...new Set(ids)];
        const out: Record<string, string> = {};
        for (let i = 0; i < wanted.length; i += 500) {
          const some = wanted.slice(i, i + 500);
          const rows = await db.find(TENANT_CLASS, { tenantId: { $in: some } }, { limit: 500 });
          for (const r of rows) out[r.tenantId] = r.name ?? r.tenantId;
        }
        return out;
      },
      isMember: async (tenantId: string, userId: string) => !!(await membership(tenantId, userId)),
      /** The user's role in a customer (`member` by default), or null if not a member. */
      memberRole: async (tenantId: string, userId: string) => {
        const m = await membership(tenantId, userId);
        return m ? m.role ?? "member" : null;
      },
      /**
       * An account deleted in engine-auth (the purge sync, traits/auth/purge-sync.ts): its memberships end in every
       * customer, a last owner's too (the account is gone), and its sockets there close on every replica; the
       * invitations it sent that are still pending are revoked. Invitations addressed to its e-mail stay: they are
       * for whoever owns the address. Idempotent.
       */
      forgetUser: async (userId: string) => {
        const rows = await db.find(MEMBER_CLASS, { userId }) as Record<string, any>[];
        for (const r of rows) {
          await db.delete(MEMBER_CLASS, { tenantId: r.tenantId, userId });
          memberLeft(String(r.tenantId), userId, r.objectId);
        }
        const sent = await db.find(INVITATION_CLASS, {
          invitedBy: `user:${userId}`,
          status: "pending",
        }) as Record<string, any>[];
        for (const i of sent) {
          await db.update(INVITATION_CLASS, { objectId: i.objectId }, { status: "revoked" });
        }
        return { memberships: rows.length, invitations: sent.length };
      },
      /** Indexes of `_Tenant` and `_TenantMember`, once the database is connected (core/lifecycle.ts). */
      startBackground: () =>
        ensureIndexes(db, "tenant", [
          [TENANT_CLASS, { tenantId: 1 }, { unique: true }],
          [MEMBER_CLASS, { tenantId: 1, userId: 1 }, { unique: true }],
          [MEMBER_CLASS, { tenantId: 1, role: 1 }],
          [MEMBER_CLASS, { userId: 1 }],
          [INVITATION_CLASS, { tenantId: 1, status: 1 }],
          [INVITATION_CLASS, { email: 1, status: 1 }],
        ]),
      /** Creates a customer; its id is lowercase letters, digits, `-` and `_`. */
      createTenant: async (t: Partial<Tenant> & { tenantId: string; name: string }) => {
        if (!TENANT_ID.test(t.tenantId)) {
          throw Object.assign(new Error("tenantId: letters, digits, - and _ (1 to 64)."), {
            code: 142,
          });
        }
        checkName(t.name);
        if (await db.findOne(TENANT_CLASS, { tenantId: t.tenantId })) {
          throw Object.assign(new Error("A tenant with this id exists."), { code: 137 });
        }
        // A shredded customer's id stays burnt: its keys would never be created again.
        const fe = deps.traits["field-encryption"];
        if (typeof fe?.isTenantShredded === "function" && await fe.isTenantShredded(t.tenantId)) {
          throw Object.assign(
            new Error("This tenant id belonged to a deleted tenant whose keys were shredded."),
            { code: 137 },
          );
        }
        const tenant: Tenant = {
          tenantId: t.tenantId,
          name: t.name,
          status: t.status === "suspended" ? "suspended" : "active",
          ...(t.oauth ? { oauth: t.oauth } : {}),
          metadata: t.metadata ?? {},
          createdAt: new Date().toISOString(),
        };
        await db.create(TENANT_CLASS, tenant);
        cache.delete(t.tenantId);
        return tenant;
      },
      updateTenant: async (tenantId: string, patch: Partial<Omit<Tenant, "tenantId">>) => {
        const allowed: Record<string, unknown> = {};
        if (patch.name !== undefined) checkName(patch.name);
        for (const k of ["name", "status", "oauth", "metadata"] as const) {
          if (patch[k] !== undefined) allowed[k] = patch[k];
        }
        await db.update(TENANT_CLASS, { tenantId }, allowed);
        cache.delete(tenantId);
        return await getTenant(tenantId);
      },
      /**
       * Deletes a customer: shreds its data keys first when the fieldEncryption piece is on (a failure stops the
       * deletion), revokes its API keys, and deletes its members (their LiveQuery sockets close), invitations and
       * `_Tenant` row. Audited (`tenant.delete`).
       *
       * With `eraseData` it first suspends the customer (so nothing new is written) and deletes its objects in the
       * tenant-scoped classes, its files and its CMS content; if that fails it stops there, suspended, and can be repeated.
       * Without it those objects stay: `remaining` says how many and in which classes.
       */
      deleteTenant: async (
        appId: string,
        tenantId: string,
        by: { actor?: string; clientIp?: string; eraseData?: boolean } = {},
      ) => {
        const entry = (outcome: "success" | "failure", extra: Record<string, unknown>) =>
          console.log(JSON.stringify({
            "@timestamp": new Date().toISOString(),
            "log.level": outcome === "success" ? "info" : "warn",
            "event.kind": "event",
            "event.category": "iam",
            "event.action": "tenant.delete",
            "event.dataset": "zenith.tenant",
            "event.outcome": outcome,
            "tenant.id": tenantId,
            "zenith.actor": by.actor ?? null,
            "client.ip": by.clientIp ?? null,
            ...extra,
          }));
        if (!(await getTenant(tenantId))) {
          throw Object.assign(new Error("Tenant not found."), { code: 101, status: 404 });
        }
        const erased: Record<string, number> = {};
        if (by.eraseData) {
          await db.update(TENANT_CLASS, { tenantId }, { status: "suspended" });
          cache.delete(tenantId);
          try {
            await eraseObjects(tenantId, erased);
          } catch (e) {
            entry("failure", { reason: "erase_failed", "zenith.objects_erased": erased });
            throw e;
          }
        }
        let shred: { deleted: number; keyring: string; keyringImmediate?: false } | null = null;
        const fe = deps.traits["field-encryption"];
        if (typeof fe?.shred === "function") {
          try {
            const r = await fe.shred({ tenantId }, by);
            shred = {
              deleted: r.deleted,
              keyring: r.keyring,
              ...(r.keyringImmediate === false ? { keyringImmediate: false as const } : {}),
            };
          } catch (e) {
            entry("failure", { reason: "shred_failed" });
            throw e;
          }
        }
        let keysRevoked = 0;
        const m = manager();
        if (m) {
          for (const k of await ownKeys(appId, tenantId)) {
            if (!active(k)) continue;
            await m.revoke(k.id, by.actor ?? "master", "tenant deleted");
            keysRevoked++;
          }
        }
        let members = 0;
        for (let round = 0; round < 1000; round++) {
          const rows = await db.find(MEMBER_CLASS, { tenantId }, { limit: 1000 }) as Array<
            { objectId?: string; userId?: string }
          >;
          if (!rows.length) break;
          for (const r of rows) {
            if (r.objectId) await db.delete(MEMBER_CLASS, r.objectId);
            if (r.userId) memberLeft(tenantId, r.userId, r.objectId);
            members++;
          }
        }
        for (let round = 0; round < 1000; round++) {
          const rows = await db.find(INVITATION_CLASS, { tenantId }, { limit: 1000 }) as Array<
            { objectId?: string }
          >;
          if (!rows.length) break;
          for (const r of rows) if (r.objectId) await db.delete(INVITATION_CLASS, r.objectId);
        }
        // What they had been given ends too: an id that nobody has must not keep an active license.
        await deps.traits["licenses"]?.endTenant?.(tenantId, by.actor ?? "master");
        // Their calls end, and their media server goes with their keys: a credential, whatever is kept of their data.
        await deps.traits["media-sfu"]?.eraseTenant?.(tenantId, by.eraseData === true);
        // The key of their AI service too, for the same reason.
        await deps.traits["ai"]?.tenants?.remove(tenantId);
        // Again: another replica may have let a write through until it saw the customer suspended.
        if (by.eraseData) await eraseObjects(tenantId, erased);
        // The key of its bucket, after what was in it.
        await deps.traits["storage"]?.tenants?.forget(tenantId);
        const remaining = by.eraseData ? {} : await countObjects(tenantId);
        await db.delete(TENANT_CLASS, { tenantId });
        cache.delete(tenantId);
        entry("success", {
          ...(by.eraseData ? { "zenith.objects_erased": erased } : {}),
          "zenith.keys_revoked": keysRevoked,
          "zenith.members_removed": members,
          ...(shred
            ? {
              "zenith.keys_shredded": shred.deleted,
              "zenith.keyring": shred.keyring,
              ...(shred.keyringImmediate === false ? { "zenith.keyring_immediate": false } : {}),
            }
            : {}),
        });
        return { tenantId, deleted: true, keysRevoked, members, shred, erased, remaining };
      },
      listTenants: async () =>
        (await db.find(TENANT_CLASS, {}, { limit: 1000, order: "tenantId" })).map(strip),
      /** A page of the customers, by id or name when `q` comes, with how many there are when asked. */
      pageTenants: async (query: URLSearchParams) => {
        const { limit, skip } = clientPaging(query.get("limit") ?? 1000, query.get("skip") ?? 0);
        const status = query.get("status");
        const where: Record<string, unknown> = {
          ...(status ? { status } : {}),
          ...textSearch(query.get("q"), ["tenantId", "name"]),
        };
        const found = limit
          ? await db.find(TENANT_CLASS, where, { limit, skip, order: "tenantId" })
          : [];
        return {
          results: found.map(strip),
          ...(query.get("count") === "1" ? { count: await db.count(TENANT_CLASS, where) } : {}),
        };
      },
      addMember: async (tenantId: string, userId: string, role = "member") => {
        const write = () =>
          db.upsert(MEMBER_CLASS, { tenantId, userId }, { tenantId, userId, role });
        // It also changes the role of somebody who is in already.
        await (await membership(tenantId, userId) ? write() : join(tenantId, write));
      },
      /** Removes a member; its LiveQuery sockets in this customer close, on every replica (the fan-out). */
      removeMember: async (tenantId: string, userId: string) => {
        const row = await db.findOne(MEMBER_CLASS, { tenantId, userId }) as
          | { objectId?: string }
          | null;
        await db.delete(MEMBER_CLASS, { tenantId, userId });
        memberLeft(tenantId, userId, row?.objectId);
      },
      /** A customer's members, with the username and email of each `_User` that still exists. */
      listMembers: async (tenantId: string, page: { limit?: number; skip?: number } = {}) => {
        const { limit = 1000, skip = 0 } = page;
        const rows = limit
          ? await db.find(MEMBER_CLASS, { tenantId }, { limit, skip, order: "userId" })
          : [];
        return await Promise.all(rows.map(async (m: any) => {
          const u = await db.read("_User", m.userId).catch(() => null);
          return {
            userId: m.userId,
            role: m.role ?? "member",
            ...(m.accepted === true ? { accepted: true } : {}),
            ...(m.createdAt ? { createdAt: m.createdAt } : {}),
            ...(u ? { username: u.username ?? null, email: u.email ?? null } : { missing: true }),
          };
        }));
      },
      /** The OAuth principal of a customer's token (for pieces that read it themselves). */
      oauthPrincipal,
      /** A micro-app's veto over customers' new keys (licenses piece, `Zen.Apps.define({ keyPolicy })`). */
      addKeyPolicy: (p: KeyPolicy) => keyPolicies.push(p),
      /** Where the cap on a customer's members comes from (licenses piece: the largest `maxMembers`). */
      setMemberLimit: (fn: (tenantId: string) => Promise<number | undefined>) => {
        memberLimit = fn;
      },
      /** Where the cap on a customer's active keys comes from (licenses piece: the largest `maxKeys`). */
      setKeyLimit: (fn: (tenantId: string) => Promise<number | undefined>) => {
        keyLimit = fn;
      },
      /** The public URL of the server, for resource URLs behind a proxy (the boot sets it). */
      configure: (
        opts: { publicServerURL?: string; fetch?: typeof fetch },
      ) => {
        publicServerURL = opts.publicServerURL;
        // How the identity providers' keys are fetched (tests).
        if (opts.fetch) oidc = new OidcVerifier(opts.fetch);
      },
      resourceUrl: (req: Request, path: string) => resourceUrl(req, path, publicServerURL),
      /** Customers' own keys for Cloud Code (`Zen.Keys`), with the rules of `/t/:tenantId/keys`. */
      keys: tenantKeys,
      /** Customers' own members, with the rules of `/t/:tenantId/members`. */
      members: tenantMembers,
      /** People's device keys, for the device authorization flow (traits/auth/device-authorization.ts). */
      deviceKeys,
      /** A user's own invitations, with the rules of `/zen/tenant-invitations`. */
      invitations: myInvitations,
    };

    const body = async (req: Request) => {
      try {
        return (await req.json()) ?? {};
      } catch (_e) {
        return {};
      }
    };
    const fail = (e: unknown) => {
      const err = e as { code?: number; message?: string };
      const code = err.code ?? 141;
      return refuse(code === 137 ? 409 : 400, code, err.message ?? "Failed.");
    };
    const tidParam = { name: "tenantId", in: "path", required: true, schema: { type: "string" } };
    const uidParam = { name: "userId", in: "path", required: true, schema: { type: "string" } };

    const iidParam = {
      name: "invitationId",
      in: "path",
      required: true,
      schema: { type: "string" },
    };
    const actorOf = (ctx: any) =>
      ctx.apiKey ? `key:${ctx.apiKey.id}` : ctx.adminUserId // Of the operator's team (traits/admin).
        ? `user:${ctx.adminUserId}`
        : isMaster(ctx)
        ? "master"
        : "unknown";

    /**
     * `/t/:tenantId/members` and `/t/:tenantId/invitations`: a customer's admin (its key with scope `tenant:admin`,
     * or the master key) manages its own members. Every read, write and refusal is audited; another customer's key
     * is refused by the gate and here.
     */
    const memberRoutes = () => {
      /**
       * Runs `fn` for the customer's admin; the refusal otherwise. `fn` returns the response and what the audit line
       * adds (the target, the role, the email's hash); a refusal it throws is audited with what it had set in `ex`.
       */
      const guarded = (
        action: string,
        fn: (req: Request, ctx: any, ex: Record<string, unknown>) => Promise<Response>,
      ) =>
      async (req: Request, ctx: any): Promise<Response> => {
        const ex: Record<string, unknown> = ctx.params?.userId
          ? { "user.target.id": ctx.params.userId }
          : {};
        const no = keyAdmin(ctx, ctx.params.tenantId);
        if (no) {
          auditMember(ctx, req, action, "failure", { ...ex, reason: "not_tenant_admin" });
          return no;
        }
        if (ctx.params?.userId !== undefined && !USER_ID.test(ctx.params.userId)) {
          auditMember(ctx, req, action, "failure", { ...ex, reason: "not_found" });
          return refuse(404, 101, "Member not found.");
        }
        try {
          const res = await fn(req, ctx, ex);
          auditMember(ctx, req, action, "success", ex);
          return res;
        } catch (e) {
          const err = e as { status?: number; code?: number; message?: string };
          if (typeof err?.status === "number") {
            auditMember(ctx, req, action, "failure", { ...ex, reason: err.message });
          }
          return keyRefusal(e);
        }
      };
      return [
        {
          method: "GET" as const,
          path: "/t/:tenantId/members",
          readOnly: false,
          access: "public" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Lista los miembros de un cliente",
            description:
              "Con una key del cliente con scope tenant:admin. userId y role; username y email solo de quienes entraron aceptando una invitación.",
            parameters: [tidParam],
          },
          handler: guarded(
            "list",
            async (_req, ctx) => json({ results: await tenantMembers.list(ctx.params.tenantId) }),
          ),
        },
        {
          method: "POST" as const,
          path: "/t/:tenantId/members",
          access: "public" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Invita a alguien a un cliente",
            description:
              "Con una key del cliente con scope tenant:admin: email y role (member por defecto). Responde 202 con la invitación, exista o no una cuenta con ese email; el usuario la acepta con su sesión en /zen/tenant-invitations. Con la master key, userId añade a un usuario directamente.",
            parameters: [tidParam],
          },
          handler: async (req: Request, ctx: any) => {
            const b = await body(req);
            // The master key may still add an existing user directly (operator tooling).
            if (isMaster(ctx) && b.userId !== undefined && b.userId !== null) {
              return await guarded("add", async (_r, c, ex) => {
                ex["user.target.id"] = typeof b.userId === "string" ? b.userId : null;
                const added = await tenantMembers.add(c.params.tenantId, b);
                ex["zenith.role"] = added.role;
                return json(added, 201);
              })(req, ctx);
            }
            return await guarded("invite", async (_r, c, ex) => {
              // The email only as its hash, also when it is refused (even malformed).
              const raw = typeof b.email === "string" ? (emailOf(b.email) ?? b.email.trim()) : "";
              const hash = raw ? await emailHash(auditKey, raw) : undefined;
              if (hash) ex["zenith.email_hmac"] = hash;
              if (typeof b.role === "string") ex["zenith.role"] = b.role;
              if (b.userId !== undefined && b.userId !== null) {
                ex["user.target.id"] = typeof b.userId === "string" ? b.userId : null;
                throw keyError(
                  400,
                  142,
                  "Invite by email: a customer cannot add a user by itself.",
                );
              }
              const inv = await tenantMembers.invite(c.params.tenantId, b, actorOf(c));
              ex["zenith.invitation.id"] = inv.invitationId;
              return json(inv, 202);
            })(req, ctx);
          },
        },
        {
          method: "GET" as const,
          path: "/t/:tenantId/invitations",
          readOnly: false,
          access: "public" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Lista las invitaciones pendientes de un cliente",
            description:
              "Con una key del cliente con scope tenant:admin. invitationId, email, role, expiresAt e invitedBy.",
            parameters: [tidParam],
          },
          handler: guarded(
            "invitations",
            async (_req, ctx) =>
              json({ results: await tenantMembers.invitations(ctx.params.tenantId) }),
          ),
        },
        {
          method: "DELETE" as const,
          path: "/t/:tenantId/invitations/:invitationId",
          access: "public" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Revoca una invitación de un cliente",
            description: "Con una key del cliente con scope tenant:admin.",
            parameters: [tidParam, iidParam],
          },
          handler: guarded("revoke_invitation", async (_req, ctx, ex) => {
            ex["zenith.invitation.id"] = ctx.params.invitationId;
            const r = await tenantMembers.revokeInvitation(
              ctx.params.tenantId,
              String(ctx.params.invitationId),
            );
            const hash = await emailHash(auditKey, r.email);
            if (hash) ex["zenith.email_hmac"] = hash;
            return json({ ok: true });
          }),
        },
        {
          method: "PUT" as const,
          path: "/t/:tenantId/members/:userId",
          access: "public" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Cambia el rol de un miembro de un cliente",
            description:
              "Con una key del cliente con scope tenant:admin. role. El último miembro con un rol de ownerRoles no deja de serlo (409).",
            parameters: [tidParam, uidParam],
          },
          handler: guarded("role", async (req, ctx, ex) => {
            const b = await body(req);
            if (typeof b.role === "string") ex["zenith.role.to"] = b.role;
            const changed = await tenantMembers.setRole(
              ctx.params.tenantId,
              ctx.params.userId,
              b.role,
            );
            ex["zenith.role.from"] = changed.from;
            return json({ userId: changed.userId, role: changed.role });
          }),
        },
        {
          method: "DELETE" as const,
          path: "/t/:tenantId/members/:userId",
          access: "public" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Quita un miembro de un cliente",
            description:
              "Con una key del cliente con scope tenant:admin. Cierra sus conexiones de LiveQuery en ese cliente. El último miembro con un rol de ownerRoles no se puede quitar (409).",
            parameters: [tidParam, uidParam],
          },
          handler: guarded("remove", async (_req, ctx, ex) => {
            const r = await tenantMembers.remove(ctx.params.tenantId, ctx.params.userId);
            ex["zenith.role"] = r.role;
            return json({ ok: true });
          }),
        },
        ...invitationRoutes(),
      ];
    };

    /** One JSON line per answer to a user's own invitation (`tenant.invitation.<accept|decline>`). */
    const auditInvitation = (
      ctx: any,
      action: string,
      outcome: "success" | "failure",
      extra: Record<string, unknown>,
    ) =>
      console.log(JSON.stringify({
        "@timestamp": new Date().toISOString(),
        "log.level": outcome === "success" ? "info" : "warn",
        "event.kind": "event",
        "event.category": "iam",
        "event.action": `tenant.invitation.${action}`,
        "event.dataset": "zenith.tenant",
        "event.outcome": outcome,
        "user.id": ctx.auth?.userId ?? null,
        "client.ip": ctx.clientIp ?? null,
        ...extra,
      }));

    /** `/zen/tenant-invitations`: a signed-in user's own invitations (never an API key's). */
    const invitationRoutes = () => {
      const answer = (action: "accept" | "decline") => async (_req: Request, ctx: any) => {
        const id = String(ctx.params.invitationId ?? "");
        const ex: Record<string, unknown> = { "zenith.invitation.id": id };
        try {
          if (!USER_ID.test(id)) throw keyError(404, 101, "Invitation not found or expired.");
          const r = action === "accept"
            ? await myInvitations.accept(ctx.auth.userId, id)
            : await myInvitations.decline(ctx.auth.userId, id);
          auditInvitation(ctx, action, "success", { ...ex, "tenant.id": r.tenantId });
          return json(r);
        } catch (e) {
          const err = e as { status?: number; message?: string };
          if (typeof err?.status === "number") {
            auditInvitation(ctx, action, "failure", { ...ex, reason: err.message });
          }
          return keyRefusal(e);
        }
      };
      return [
        {
          method: "GET" as const,
          path: "/zen/tenant-invitations",
          readOnly: false,
          access: "user" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Lista mis invitaciones a clientes",
            description:
              "Las invitaciones pendientes al email del usuario, solo si lo tiene verificado (emailVerified: false si no).",
          },
          handler: async (_req: Request, ctx: any) =>
            json(await myInvitations.list(ctx.auth.userId)),
        },
        {
          method: "POST" as const,
          path: "/zen/tenant-invitations/:invitationId/accept",
          access: "user" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Acepta una invitación a un cliente",
            description:
              "Con la sesión del usuario invitado y su email verificado e igual al invitado. 404 si no es suya o caducó.",
            parameters: [iidParam],
          },
          handler: answer("accept"),
        },
        {
          method: "POST" as const,
          path: "/zen/tenant-invitations/:invitationId/decline",
          access: "user" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Rechaza una invitación a un cliente",
            parameters: [iidParam],
          },
          handler: answer("decline"),
        },
      ];
    };

    const tenant_routes = [
      {
        method: "POST" as const,
        path: "/tenants",
        _openapi: {
          tag: "Tenant",
          summary: "Crea un cliente",
          description: "tenantId, name, y opcionalmente status, oauth y metadata (ADR-022).",
        },
        handler: async (req: Request) => {
          const b = await body(req);
          try {
            return json(await traitApi.createTenant(b), 201);
          } catch (e) {
            return fail(e);
          }
        },
      },
      {
        method: "GET" as const,
        path: "/tenants",
        readOnly: true,
        _openapi: {
          tag: "Tenant",
          summary: "Lista los clientes",
          parameters: [
            {
              name: "q",
              in: "query",
              schema: { type: "string", description: "Busca en el id y el nombre" },
            },
            { name: "status", in: "query", schema: { type: "string" } },
            ...PAGE_PARAMS,
          ],
        },
        handler: async (req: Request) =>
          json(await traitApi.pageTenants(new URL(req.url).searchParams)),
      },
      {
        method: "GET" as const,
        path: "/tenants/:tenantId",
        readOnly: true,
        _openapi: { tag: "Tenant", summary: "Lee un cliente", parameters: [tidParam] },
        handler: async (_req: Request, ctx: any) => {
          const t = await getTenant(ctx.params.tenantId);
          return t ? json(t) : refuse(404, 101, "Tenant not found.");
        },
      },
      {
        method: "PUT" as const,
        path: "/tenants/:tenantId",
        _openapi: {
          tag: "Tenant",
          summary: "Cambia un cliente",
          description: "name, status (active o suspended), oauth y metadata.",
          parameters: [tidParam],
        },
        handler: async (req: Request, ctx: any) => {
          if (!(await getTenant(ctx.params.tenantId))) return refuse(404, 101, "Tenant not found.");
          const b = await body(req);
          if (b.status !== undefined && !["active", "suspended"].includes(b.status)) {
            return refuse(400, 142, "status: active or suspended.");
          }
          try {
            return json(await traitApi.updateTenant(ctx.params.tenantId, b));
          } catch (e) {
            return fail(e);
          }
        },
      },
      {
        method: "DELETE" as const,
        path: "/tenants/:tenantId",
        _openapi: {
          tag: "Tenant",
          summary: "Borra un cliente",
          description:
            "Irreversible. Con la pieza fieldEncryption destruye antes sus claves de datos (RGPD art. 17); después revoca sus keys y borra sus miembros, invitaciones y su registro. Con eraseData=true borra también sus objetos de las clases tenantScoped, sus archivos y su contenido del CMS; sin él quedan, con los campos sensibles a null, y remaining dice cuántos.",
          parameters: [tidParam, {
            name: "eraseData",
            in: "query",
            required: false,
            description: "true para borrar también sus datos.",
            schema: { type: "boolean" },
          }],
        },
        handler: async (req: Request, ctx: any) => {
          const erase = new URL(req.url).searchParams.get("eraseData");
          if (erase !== null && erase !== "true" && erase !== "false") {
            return refuse(400, 142, "eraseData: true or false.");
          }
          try {
            return json(
              await traitApi.deleteTenant(ctx.appId, ctx.params.tenantId, {
                eraseData: erase === "true",
                ...(typeof ctx.actor === "string" ? { actor: ctx.actor } : {}),
                ...(typeof ctx.clientIp === "string" ? { clientIp: ctx.clientIp } : {}),
              }),
            );
          } catch (e) {
            const err = e as { status?: number; code?: number; message?: string };
            if (err?.status === 404) return refuse(404, 101, "Tenant not found.");
            // A refusal of the shred (a ZenithError) as it is; anything else, generic, detail to the log.
            return errRes(e);
          }
        },
      },
      {
        method: "GET" as const,
        path: "/tenants/:tenantId/members",
        readOnly: true,
        _openapi: {
          tag: "Tenant",
          summary: "Lista los usuarios de un cliente",
          description:
            "userId, role y, si el usuario existe, username y email (missing: true si ya no existe).",
          parameters: [tidParam, ...PAGE_PARAMS],
        },
        handler: async (req: Request, ctx: any) => {
          const { tenantId } = ctx.params;
          if (!(await getTenant(tenantId))) return refuse(404, 101, "Tenant not found.");
          const q = new URL(req.url).searchParams;
          const page = clientPaging(q.get("limit") ?? 1000, q.get("skip") ?? 0);
          return json({
            results: await traitApi.listMembers(tenantId, page),
            ...(q.get("count") === "1"
              ? { count: await db.count(MEMBER_CLASS, { tenantId }) }
              : {}),
          });
        },
      },
      {
        method: "POST" as const,
        path: "/tenants/:tenantId/members",
        _openapi: {
          tag: "Tenant",
          summary: "Añade un usuario a un cliente",
          description: "userId y role.",
          parameters: [tidParam],
        },
        handler: async (req: Request, ctx: any) => {
          const b = await body(req);
          if (typeof b.userId !== "string" || !b.userId) {
            return refuse(400, 142, "userId is required.");
          }
          if (!(await getTenant(ctx.params.tenantId))) return refuse(404, 101, "Tenant not found.");
          try {
            await traitApi.addMember(ctx.params.tenantId, b.userId, String(b.role ?? "member"));
          } catch (e) {
            return keyRefusal(e);
          }
          return json({ ok: true }, 201);
        },
      },
      {
        method: "DELETE" as const,
        path: "/tenants/:tenantId/members/:userId",
        _openapi: {
          tag: "Tenant",
          summary: "Quita un usuario de un cliente",
          parameters: [tidParam, {
            name: "userId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: async (_req: Request, ctx: any) => {
          await traitApi.removeMember(ctx.params.tenantId, ctx.params.userId);
          return json({ ok: true });
        },
      },
      {
        method: "GET" as const,
        path: "/t/:tenantId/keys",
        readOnly: false,
        access: "public" as const,
        _openapi: {
          tag: "Tenant",
          summary: "Lista las API keys de un cliente",
          description:
            "Con una key del cliente con scope tenant:admin. Incluye las claves de dispositivo de sus miembros (kind: device, ownerId, device, app). Nunca devuelve el hash.",
          parameters: [tidParam],
        },
        handler: async (_req: Request, ctx: any) => {
          const no = keyAdmin(ctx, ctx.params.tenantId);
          if (no) return no;
          try {
            return json({ results: await tenantKeys.list(ctx.appId, ctx.params.tenantId) });
          } catch (e) {
            return keyRefusal(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/t/:tenantId/keys",
        access: "public" as const,
        _openapi: {
          tag: "Tenant",
          summary: "Crea una API key del cliente",
          description:
            "name, scopes (dentro de los de quien la crea, nunca *), metadata y expiresIn. La clave en claro se devuelve una sola vez.",
          parameters: [tidParam],
        },
        handler: async (req: Request, ctx: any) => {
          const tenantId = ctx.params.tenantId;
          const no = keyAdmin(ctx, tenantId);
          if (no) return no;
          try {
            const created = await tenantKeys.create(ctx.appId, tenantId, await body(req), {
              principal: ctx.principal ?? { kind: "master" },
              scopes: isMaster(ctx) ? ["*"] : ctx.apiKey.scopes,
              createdBy: ctx.apiKey ? `key:${ctx.apiKey.id}` : "master",
            });
            return json(created, 201);
          } catch (e) {
            return keyRefusal(e);
          }
        },
      },
      {
        method: "DELETE" as const,
        path: "/t/:tenantId/keys/:keyId",
        access: "public" as const,
        _openapi: {
          tag: "Tenant",
          summary: "Revoca una API key del cliente",
          description:
            "Efecto inmediato; también una clave de dispositivo de un miembro. La última key con tenant:admin no se puede revocar (409).",
          parameters: [tidParam, {
            name: "keyId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: async (_req: Request, ctx: any) => {
          const { tenantId, keyId } = ctx.params;
          const no = keyAdmin(ctx, tenantId);
          if (no) return no;
          try {
            await tenantKeys.revoke(
              ctx.appId,
              tenantId,
              keyId,
              ctx.apiKey ? `key:${ctx.apiKey.id}` : "master",
              "revoked by tenant",
            );
          } catch (e) {
            return keyRefusal(e);
          }
          return json({ ok: true });
        },
      },
      ...memberRoutes(),
    ];

    const oauth = object({
      issuer: "string! El proveedor de identidad del cliente",
      audience: "string",
      scopes: "string[]",
      claims: object({ teams: "string", roles: "string" }),
    });
    const tenant = { status: oneOf(["active", "suspended"]), oauth, metadata: "object" };
    describeBodies(tenant_routes, {
      "POST /tenants": object({ tenantId: "string!", name: "string!", ...tenant }),
      "PUT /tenants/:tenantId": object({ name: "string", ...tenant }),
      "POST /tenants/:tenantId/members": object({ userId: "string!", role: "string" }),
      "POST /t/:tenantId/members": object({
        email: "string A quién se invita",
        userId: "string Con la master key, sin invitación",
        role: "string",
      }),
      "PUT /t/:tenantId/members/:userId": object({ role: "string!" }),
      "POST /t/:tenantId/keys": object({
        name: "string!",
        scopes: "string[]",
        metadata: "object",
        expiresIn: "string 90d, 24h… o una fecha ISO",
      }),
      "POST /zen/tenant-invitations/:invitationId/accept": null,
      "POST /zen/tenant-invitations/:invitationId/decline": null,
    });

    const customer = object({
      tenantId: "string!",
      name: "string!",
      status: oneOf(["active", "suspended"]),
      oauth,
      metadata: "object",
      createdAt: "date",
    });
    const members = results(object({
      userId: "string!",
      role: "string!",
      accepted: "boolean",
      createdAt: "date",
      username: "string?",
      email: "string?",
      missing: "boolean La cuenta ya no existe",
    }));
    const joined = object({ userId: "string!", role: "string!" });
    const ok = object({ ok: "boolean!" });
    describeAnswers(tenant_routes, {
      "POST /tenants": { 201: customer },
      "GET /tenants": results(customer, { count: "integer Con count=1" }),
      "GET /tenants/:tenantId": customer,
      "PUT /tenants/:tenantId": customer,
      "DELETE /tenants/:tenantId": object({
        tenantId: "string!",
        deleted: "boolean!",
        keysRevoked: "integer!",
        members: "integer!",
        shred: { type: ["object", "null"], description: "Lo que borró el cifrado de campos" },
        erased: "object Objetos borrados de cada clase",
        remaining: "object Los que quedan por borrar, de cada clase",
      }),
      "GET /tenants/:tenantId/members": members,
      "POST /tenants/:tenantId/members": { 201: ok },
      "DELETE /tenants/:tenantId/members/:userId": ok,
      "GET /t/:tenantId/keys": results(apiKeyRecord),
      "POST /t/:tenantId/keys": {
        201: object({ key: "string! Solo se devuelve esta vez", record: apiKeyRecord }, {
          required: ["record"],
        }),
      },
      "DELETE /t/:tenantId/keys/:keyId": ok,
      "GET /t/:tenantId/members": members,
      "POST /t/:tenantId/members": {
        201: joined,
        202: object({ invitationId: "string!", role: "string!", expiresAt: "date!" }),
      },
      "PUT /t/:tenantId/members/:userId": joined,
      "DELETE /t/:tenantId/members/:userId": ok,
      "GET /t/:tenantId/invitations": results(object({
        invitationId: "string!",
        email: "string!",
        role: "string!",
        expiresAt: "date!",
        invitedBy: "string?",
        createdAt: "date",
      })),
      "DELETE /t/:tenantId/invitations/:invitationId": ok,
      "GET /zen/tenant-invitations": results(
        object({
          invitationId: "string!",
          tenantId: "string!",
          tenantName: "string?",
          role: "string!",
          expiresAt: "date!",
        }),
        { emailVerified: "boolean" },
      ),
      "POST /zen/tenant-invitations/:invitationId/accept": object({
        tenantId: "string!",
        tenantName: "string?",
        role: "string!",
      }),
      "POST /zen/tenant-invitations/:invitationId/decline": object({ tenantId: "string!" }),
    });

    return {
      "tenant-routes": tenant_routes,
      "tenant": traitApi,
      "tenantManager": traitApi,
      "tenant-gate": gate,
    };
  },
});
