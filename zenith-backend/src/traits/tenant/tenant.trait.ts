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
 * - **Customers' own members:** `/t/:tenantId/members`, for the same keys: list, add (an existing user, by userId or
 *   email), change a role, remove. The last member holding a micro-app's `ownerRoles` stays. Every change and every
 *   refusal is audited (`zenith.tenant`), and a removed member's LiveQuery sockets in that customer close.
 * - **The operator** (`superadmin` from `_Role`) acts in a customer it is not a member of only when it asks, with
 *   `Zen-Tenant-Id` and `Zen-Act-As-Operator: 1`: its principal says `operator: true` (no `tenantRole`), the
 *   customer's licences still apply, and every such request is audited (`zenith.tenant`).
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ensureIndexes, type GateContext, type RequestGate } from "../../core/gates.ts";
import type { ZenithPrincipal } from "../../core/types.ts";
import { claimList, OidcVerifier } from "../../security/oidc-jwt.ts";
import { grantsKeyManagement, hasScope, unknownScope } from "../../security/api-keys/scopes.ts";
import { SUPERADMIN } from "../../security/permissions.ts";
import type { ApiKeyManager } from "../../security/api-keys/manager.ts";
import type { ApiKeyScope } from "../../security/api-keys/types.ts";
import { ownerRoles } from "../../core/micro-apps.ts";

export const TENANT_CLASS = "_Tenant";
export const MEMBER_CLASS = "_TenantMember";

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

export interface Tenant {
  tenantId: string;
  name: string;
  status: "active" | "suspended";
  oauth?: TenantOAuth;
  metadata?: Record<string, unknown>;
  createdAt?: string;
}

/** What a customer admin asks for when creating a key, as a micro-app's `keyPolicy` sees it. */
export interface KeyRequest {
  tenantId: string;
  name: string;
  scopes: string[];
  metadata: Record<string, unknown>;
}

/** A micro-app's veto over a customer's new key: a text refuses it with that reason. */
export type KeyPolicy = (
  creator: ZenithPrincipal,
  requested: KeyRequest,
) => string | void | undefined | Promise<string | void | undefined>;

/** Letters, digits, `-` and `_`: a slug or a Parse objectId. */
const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** A member's role: letters, digits, `-` and `_`, 1 to 64. */
const MEMBER_ROLE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** A `_User` objectId as a path or body value. */
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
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

/** The resource URL of a customer's path, from `publicServerURL` when set (behind a proxy), else the request. */
export function resourceUrl(req: Request, path: string, publicServerURL?: string): string {
  const base = (publicServerURL || new URL(req.url).origin).replace(/\/+$/, "");
  return base + path;
}

/**
 * @barrits-trait ZenithTenant
 * @barrits-summary ZenithTenant
 * @barrits-provides tenant-routes, tenant, tenantManager, tenant-gate
 * @barrits-consumes db
 * @barrits-tags uses:api-key-manager
 * @barrits-state tenants
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const TenantTrait = createTraitDescriptor({
  name: "ZenithTenant",
  provides: ["tenant-routes", "tenant", "tenantManager", "tenant-gate"],
  consumes: ["db"],
  tags: ["uses:api-key-manager"],
  state: ["tenants"],
  runtimes: ["deno"],
  summary:
    "Customers of a shared Zenith: who each request belongs to (API key, membership or the customer's OAuth), suspension, and customers' own API keys.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const cache = new Map<string, { tenant: Tenant | null; at: number }>();
    const keyPolicies: KeyPolicy[] = [];
    let keyLimit: (tenantId: string) => Promise<number | undefined> = () =>
      Promise.resolve(undefined);
    let publicServerURL: string | undefined;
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
        sub: String(r.claims.sub ?? ""),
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
        const limit = await keyLimit(tenantId);
        if (
          limit !== undefined && (await ownKeys(appId, tenantId)).filter(active).length >= limit
        ) {
          throw keyError(403, 119, `This tenant's licenses allow ${limit} active keys.`);
        }
        try {
          const created = await m.create({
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
          return { key: created.plaintext, record: created.record };
        } catch (e) {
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
        const keys = (await ownKeys(appId, tenantId)).filter(active);
        const target = keys.find((k) => k.id === keyId);
        if (!target) throw keyError(404, 101, "Key not found.");
        const admins = keys.filter((k) => hasScope(k.scopes, "tenant:admin"));
        if (hasScope(target.scopes, "tenant:admin") && admins.length <= 1) {
          throw keyError(409, 119, "This is the tenant's last admin key.");
        }
        await m.revoke(keyId, revokedBy, reason);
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

    /** Whether `row` is the customer's last member holding an owner-like role (micro-apps' `ownerRoles`). */
    const isLastOwner = async (tenantId: string, row: { role?: string }) => {
      const owners = ownerRoles();
      if (!owners.has(row.role ?? "member")) return false;
      const rows = await db.find(MEMBER_CLASS, { tenantId }, { limit: 1000 }) as {
        role?: string;
      }[];
      return rows.filter((r) => owners.has(r.role ?? "member")).length <= 1;
    };

    /** A role from a body: absent is `member`; anything else must be a role name. */
    const roleOf = (v: unknown): string => {
      if (v === undefined || v === null) return "member";
      if (typeof v !== "string" || !MEMBER_ROLE.test(v)) {
        throw keyError(400, 142, "role: letters, digits, - and _ (1 to 64).");
      }
      return v;
    };

    /**
     * A customer's own members, for `/t/:tenantId/members`: always scoped to `tenantId`, so a customer never reads or
     * changes another's rows. Refusals carry their HTTP status and Parse code (keyError).
     */
    const tenantMembers = {
      list: async (tenantId: string) => await traitApi.listMembers(tenantId),
      add: async (
        tenantId: string,
        draft: { userId?: unknown; email?: unknown; role?: unknown },
      ) => {
        if (!(await getTenant(tenantId))) throw keyError(404, 101, "Tenant not found.");
        const byId = draft.userId !== undefined && draft.userId !== null;
        const byEmail = draft.email !== undefined && draft.email !== null;
        if (byId === byEmail) throw keyError(400, 142, "Send userId or email (one of them).");
        const role = roleOf(draft.role);
        let user: { objectId?: string } | null = null;
        if (byId) {
          if (typeof draft.userId !== "string" || !USER_ID.test(draft.userId)) {
            throw keyError(400, 142, "userId: a user's objectId.");
          }
          user = await db.read("_User", draft.userId).catch(() => null);
        } else {
          const email = typeof draft.email === "string" ? draft.email.trim().toLowerCase() : "";
          if (!email || email.length > 254 || !email.includes("@")) {
            throw keyError(400, 142, "email: an email address.");
          }
          user = await db.findOne("_User", { email }).catch(() => null);
        }
        if (!user?.objectId) throw keyError(404, 101, "User not found.");
        const userId = String(user.objectId);
        if (await membership(tenantId, userId)) {
          throw keyError(409, 137, "This user is already a member.");
        }
        await db.create(MEMBER_CLASS, { tenantId, userId, role });
        return { userId, role };
      },
      setRole: async (tenantId: string, userId: string, rawRole: unknown) => {
        if (rawRole === undefined || rawRole === null) {
          throw keyError(400, 142, "role is required.");
        }
        const role = roleOf(rawRole);
        const row = await membership(tenantId, userId);
        if (!row) throw keyError(404, 101, "Member not found.");
        if (!ownerRoles().has(role) && await isLastOwner(tenantId, row)) {
          throw keyError(409, 119, "This is the tenant's last owner.");
        }
        await db.update(MEMBER_CLASS, { tenantId, userId }, { role });
        return { userId, role };
      },
      remove: async (tenantId: string, userId: string) => {
        const row = await membership(tenantId, userId);
        if (!row) throw keyError(404, 101, "Member not found.");
        if (await isLastOwner(tenantId, row)) {
          throw keyError(409, 119, "This is the tenant's last owner.");
        }
        await traitApi.removeMember(tenantId, userId);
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
        "zenith.actor": ctx.apiKey ? `key:${ctx.apiKey.id}` : isMaster(ctx) ? "master" : null,
        "http.request.method": req.method,
        "client.ip": ctx.clientIp ?? null,
        ...extra,
      }));

    const traitApi = {
      getTenant,
      isMember: async (tenantId: string, userId: string) => !!(await membership(tenantId, userId)),
      /** The user's role in a customer (`member` by default), or null if not a member. */
      memberRole: async (tenantId: string, userId: string) => {
        const m = await membership(tenantId, userId);
        return m ? m.role ?? "member" : null;
      },
      /** Indexes of `_Tenant` and `_TenantMember`, once the database is connected (core/lifecycle.ts). */
      startBackground: () =>
        ensureIndexes(db, "tenant", [
          [TENANT_CLASS, { tenantId: 1 }, { unique: true }],
          [MEMBER_CLASS, { tenantId: 1, userId: 1 }, { unique: true }],
        ]),
      /** Creates a customer; its id is lowercase letters, digits, `-` and `_`. */
      createTenant: async (t: Partial<Tenant> & { tenantId: string; name: string }) => {
        if (!TENANT_ID.test(t.tenantId)) {
          throw Object.assign(new Error("tenantId: letters, digits, - and _ (1 to 64)."), {
            code: 142,
          });
        }
        if (await db.findOne(TENANT_CLASS, { tenantId: t.tenantId })) {
          throw Object.assign(new Error("A tenant with this id exists."), { code: 137 });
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
        for (const k of ["name", "status", "oauth", "metadata"] as const) {
          if (patch[k] !== undefined) allowed[k] = patch[k];
        }
        await db.update(TENANT_CLASS, { tenantId }, allowed);
        cache.delete(tenantId);
        return await getTenant(tenantId);
      },
      listTenants: async () =>
        (await db.find(TENANT_CLASS, {}, { limit: 1000, order: "tenantId" })).map(strip),
      addMember: async (tenantId: string, userId: string, role = "member") => {
        await db.upsert(MEMBER_CLASS, { tenantId, userId }, { tenantId, userId, role });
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
      listMembers: async (tenantId: string) => {
        const rows = await db.find(MEMBER_CLASS, { tenantId }, { limit: 1000 });
        return await Promise.all(rows.map(async (m: any) => {
          const u = await db.read("_User", m.userId).catch(() => null);
          return {
            userId: m.userId,
            role: m.role ?? "member",
            ...(m.createdAt ? { createdAt: m.createdAt } : {}),
            ...(u ? { username: u.username ?? null, email: u.email ?? null } : { missing: true }),
          };
        }));
      },
      /** The OAuth principal of a customer's token (for pieces that read it themselves). */
      oauthPrincipal,
      /** A micro-app's veto over customers' new keys (licenses piece, `Zen.Apps.define({ keyPolicy })`). */
      addKeyPolicy: (p: KeyPolicy) => keyPolicies.push(p),
      /** Where the cap on a customer's active keys comes from (licenses piece: the largest `maxKeys`). */
      setKeyLimit: (fn: (tenantId: string) => Promise<number | undefined>) => {
        keyLimit = fn;
      },
      /** The public URL of the server, for resource URLs behind a proxy (the boot sets it). */
      configure: (opts: { publicServerURL?: string; fetch?: typeof fetch }) => {
        publicServerURL = opts.publicServerURL;
        // How the identity providers' keys are fetched (tests).
        if (opts.fetch) oidc = new OidcVerifier(opts.fetch);
      },
      resourceUrl: (req: Request, path: string) => resourceUrl(req, path, publicServerURL),
      /** Customers' own keys for Cloud Code (`Zen.Keys`), with the rules of `/t/:tenantId/keys`. */
      keys: tenantKeys,
      /** Customers' own members, with the rules of `/t/:tenantId/members`. */
      members: tenantMembers,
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

    /**
     * `/t/:tenantId/members`: a customer's admin (its key with scope `tenant:admin`, or the master key) manages its
     * own members. Every write and every refusal is audited; another customer's key is refused by the gate and here.
     */
    const memberRoutes = () => {
      /** Runs `fn` for the customer's admin; the refusal (audited) otherwise. */
      const guarded = (
        action: string,
        fn: (req: Request, ctx: any) => Promise<Response>,
        audit = true,
      ) =>
      async (req: Request, ctx: any): Promise<Response> => {
        const target = () => ctx.params?.userId ? { "user.target.id": ctx.params.userId } : {};
        const no = keyAdmin(ctx, ctx.params.tenantId);
        if (no) {
          auditMember(ctx, req, action, "failure", { ...target(), reason: "not_tenant_admin" });
          return no;
        }
        if (ctx.params?.userId !== undefined && !USER_ID.test(ctx.params.userId)) {
          return refuse(404, 101, "Member not found.");
        }
        try {
          const res = await fn(req, ctx);
          if (audit) auditMember(ctx, req, action, "success", target());
          return res;
        } catch (e) {
          const err = e as { status?: number; code?: number; message?: string };
          if (typeof err?.status === "number") {
            auditMember(ctx, req, action, "failure", { ...target(), reason: err.message });
          }
          return keyRefusal(e);
        }
      };
      return [
        {
          method: "GET" as const,
          path: "/t/:tenantId/members",
          access: "public" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Lista los miembros de un cliente",
            description:
              "Con una key del cliente con scope tenant:admin. userId, role y, si el usuario existe, username y email.",
            parameters: [tidParam],
          },
          handler: guarded(
            "list",
            async (_req, ctx) => json({ results: await tenantMembers.list(ctx.params.tenantId) }),
            false,
          ),
        },
        {
          method: "POST" as const,
          path: "/t/:tenantId/members",
          access: "public" as const,
          _openapi: {
            tag: "Tenant",
            summary: "Añade un usuario existente a un cliente",
            description:
              "Con una key del cliente con scope tenant:admin. userId o email (uno de los dos) y role (member por defecto). 404 si el usuario no existe, 409 si ya es miembro.",
            parameters: [tidParam],
          },
          handler: guarded("add", async (req, ctx) => {
            const added = await tenantMembers.add(ctx.params.tenantId, await body(req));
            ctx.params = { ...ctx.params, userId: added.userId };
            return json(added, 201);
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
          handler: guarded("role", async (req, ctx) => {
            const b = await body(req);
            return json(
              await tenantMembers.setRole(ctx.params.tenantId, ctx.params.userId, b.role),
            );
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
          handler: guarded("remove", async (_req, ctx) => {
            await tenantMembers.remove(ctx.params.tenantId, ctx.params.userId);
            return json({ ok: true });
          }),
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
        _openapi: { tag: "Tenant", summary: "Lista los clientes" },
        handler: async () => json({ results: await traitApi.listTenants() }),
      },
      {
        method: "GET" as const,
        path: "/tenants/:tenantId",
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
          return json(await traitApi.updateTenant(ctx.params.tenantId, b));
        },
      },
      {
        method: "GET" as const,
        path: "/tenants/:tenantId/members",
        _openapi: {
          tag: "Tenant",
          summary: "Lista los usuarios de un cliente",
          description:
            "userId, role y, si el usuario existe, username y email (missing: true si ya no existe). Hasta 1000.",
          parameters: [tidParam],
        },
        handler: async (_req: Request, ctx: any) => {
          if (!(await getTenant(ctx.params.tenantId))) return refuse(404, 101, "Tenant not found.");
          return json({ results: await traitApi.listMembers(ctx.params.tenantId) });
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
          await traitApi.addMember(ctx.params.tenantId, b.userId, String(b.role ?? "member"));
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
        access: "public" as const,
        _openapi: {
          tag: "Tenant",
          summary: "Lista las API keys de un cliente",
          description: "Con una key del cliente con scope tenant:admin. Nunca devuelve el hash.",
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
            "Efecto inmediato. La última key con tenant:admin no se puede revocar (409).",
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

    return {
      "tenant-routes": tenant_routes,
      "tenant": traitApi,
      "tenantManager": traitApi,
      "tenant-gate": gate,
    };
  },
});
