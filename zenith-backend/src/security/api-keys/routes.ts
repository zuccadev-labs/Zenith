/**
 * @module @zenith/security/api-keys/routes
 *
 * Where an app's API keys live and how they are managed over HTTP.
 *
 * - `apiKeyStoreFor(config)`: MongoDB when the app runs on MongoDB (keys survive restarts and are
 *   shared by every instance), otherwise in memory. MongoDB connects on first use.
 * - `apiKeyRoutes(...)`: GET/POST /zen/api-keys, POST /zen/api-keys/:id/revoke and /rotate. A key of
 *   another app answers 404, as if it did not exist: the store can be shared by several apps.
 * - **Who manages keys** (ADR-015, ADR-024): the master key, or an API key that names `keys:manage` (or
 *   `keys:*`) in its scopes. Scope `*` alone is refused (403), as before. A `keys:manage` key follows the rules
 *   of an unrestricted key (policy.ts: `sk`, an allowlist that is not "everywhere", 90 days at most), and
 *   only works on what it minted:
 *   - it lists itself and the keys it minted, and revokes or rotates only those (any other answers 404);
 *   - a key it mints has scopes within its own, never `*`, `keys:*` or `keys:manage` (delegation stops at
 *     one level), no tenant, an allowlist inside its own, a rate no higher and an expiry no later than its own;
 *   - revoking it revokes what it minted (manager.ts), so a stolen manager leaves nothing behind;
 *   - every change, and every refusal of a key, is in the audit log (audit.ts).
 *   Keys follow the access policy of policy.ts.
 */
import {
  describeAnswers,
  describeBodies,
  object,
  oneOf,
  results,
} from "../../core/openapi-body.ts";
import type { ApiKeyManager, ApiKeyStore } from "./manager.ts";
import { parseExpiresIn } from "./manager.ts";
import { InMemoryStore, MongoDBStore } from "./store.ts";
import {
  DEFAULT_RATE_LIMITS,
  DEFAULT_SCOPES,
  grantsKeyManagement,
  hasScope,
  KEYS_MANAGE_SCOPE,
  managesKeys,
  unknownScope,
} from "./scopes.ts";
import { allowlistWithin, ApiKeyPolicyError } from "./policy.ts";
import { audit } from "./audit.ts";
import type { ApiKeyEnv, ApiKeyPrefix, ApiKeyRecord, ApiKeyScope } from "./types.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";

/** Connects on the first call; a failed connection is retried on the next one. */
export function lazyStore(store: ApiKeyStore & { init(): Promise<void> }): ApiKeyStore {
  let ready: Promise<void> | null = null;
  const init = () => (ready ??= store.init().catch((e) => {
    ready = null;
    throw e;
  }));
  type Method = Exclude<keyof ApiKeyStore, "upgradeHash">;
  const call = <K extends Method>(k: K) => async (...a: Parameters<ApiKeyStore[K]>) => {
    await init();
    return await (store[k] as (...x: unknown[]) => unknown)(...a);
  };
  return {
    get: call("get"),
    listByApp: call("listByApp"),
    put: call("put"),
    update: call("update"),
    delete: call("delete"),
    ...(store.upgradeHash
      ? {
        upgradeHash: async (id: string, from: string, to: string) => {
          await init();
          await store.upgradeHash!(id, from, to);
        },
      }
      : {}),
  } as ApiKeyStore;
}

export function apiKeyStoreFor(
  config: { databaseURI?: string },
  warn: (m: string) => void = console.warn,
): ApiKeyStore {
  const uri = config.databaseURI ?? "";
  if (/^mongodb(\+srv)?:\/\//.test(uri)) return lazyStore(new MongoDBStore({ uri }));
  warn("[api-keys] No MongoDB: API keys live in memory and are lost on restart.");
  return new InMemoryStore();
}

const PREFIXES: ApiKeyPrefix[] = ["sk", "pk", "rk"];
const ENVS: ApiKeyEnv[] = ["live", "test"];
/** Active keys one `keys:manage` key may have minted at once. */
export const MAX_MINTED_KEYS = 100;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bad = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_JSON, msg, 400);
const forbidden = (msg: string) => new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, msg, 403);
const bodyOf = async (req: Request) => {
  try {
    return (await req.json()) ?? {};
  } catch (_e) {
    throw bad("Invalid JSON body.");
  }
};
const active = (k: { revokedAt?: string; expiresAt?: string }) =>
  !k.revokedAt && !(k.expiresAt && new Date(k.expiresAt) <= new Date());

/** Who manages keys in this request: the master key, or a `keys:manage` key (its stored record). */
type Manager =
  | { kind: "master"; operator?: string }
  | { kind: "key"; rec: Omit<ApiKeyRecord, "hash">; clientIp?: string };

/** With the name of who used the master access, when the caller said it ({@link operatorOf}). */
const masterId = (operator?: string) => (operator ? `master:${operator}` : "master");
const actorId = (m: Manager) => (m.kind === "master" ? masterId(m.operator) : `key:${m.rec.id}`);
/** `createdBy` of what a manager mints: revoking the manager revokes these (manager.ts, revokeMinted). */
const mintedBy = (
  m: Manager,
) => (m.kind === "master" ? masterId(m.operator) : `manager:${m.rec.id}`);

/**
 * `Zen-Operator` (percent-encoded): the person behind a request with master access, as a dashboard knows them. It is
 * only a name for `createdBy` and the audit log: no permission depends on it, and without master access it
 * is ignored.
 */
function operatorOf(req: Request): string | undefined {
  const raw = req.headers.get("zen-operator");
  if (!raw) return undefined;
  let name = "";
  try {
    name = decodeURIComponent(raw).trim();
  } catch { /* refused below */ }
  // deno-lint-ignore no-control-regex
  if (!name || name.length > 100 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(name)) {
    throw bad("Zen-Operator: a percent-encoded name of 1 to 100 characters.");
  }
  return name;
}

/** Metadata fields only the server writes (manager.ts, rotate); a client never sets them. */
export const INTERNAL_METADATA = ["rotatedFrom"] as const;

/**
 * What a client's metadata becomes. The master's is kept, without internal fields. A `keys:manage` key's goes under
 * `minted`, so a micro-app reading `principal.metadata` never takes a manager's free text for the operator's.
 */
export function clientMetadata(
  m: { kind: "master" | "key" },
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const clean = { ...raw };
  for (const k of INTERNAL_METADATA) delete clean[k];
  return m.kind === "master" ? clean : { minted: clean };
}

/** Routes to mount (`user` with scope `keys:manage`: the handlers decide who manages, see the module doc). */
export function apiKeyRoutes(appId: string, manager: ApiKeyManager, store: ApiKeyStore) {
  /** A refusal of a manager key, audited; the master's refusals are plain 400s. */
  const refuse = (m: Manager, action: string, reason: string): never => {
    if (m.kind === "key") {
      audit.manageDenied(actorId(m), action, reason, m.clientIp).catch(() => {});
    }
    throw forbidden(reason);
  };

  /** The manager behind the request, or a 403 (audited when it is an API key). */
  // deno-lint-ignore no-explicit-any
  const managerOf = async (req: Request, ctx: any, action: string): Promise<Manager> => {
    if (ctx?.apiKey) {
      const id = String(ctx.apiKey.id);
      const clientIp = ctx.clientIp;
      const deny = (reason: string): never => {
        audit.manageDenied(`key:${id}`, action, reason, clientIp).catch(() => {});
        throw forbidden(reason);
      };
      // Scope * alone never manages keys (ADR-015): keys:manage must be named.
      if (!managesKeys(ctx.apiKey.scopes ?? [])) {
        deny(`API keys need the scope ${KEYS_MANAGE_SCOPE} to manage API keys.`);
      }
      const rec = await store.get(id);
      if (!rec || rec.appId !== appId) deny("This API key cannot manage this app's keys.");
      // Fail closed on records that predate the policy: a manager always expires and has an allowlist.
      if (rec!.tenantId) deny("A tenant's key cannot manage the app's keys.");
      if (!rec!.expiresAt || !rec!.allowedIps?.length) {
        deny("This key lacks the expiry or allowedIps a key manager needs.");
      }
      // Defense in depth (verify already refuses these): a revoked or expired manager manages nothing.
      const now = Date.now();
      if (rec!.revokedAt) deny("This key is revoked.");
      // Its effective end: its expiry, or the end of its rotation grace if that comes first. What it mints and
      // every grace it grants are bounded by this.
      const ends = [rec!.expiresAt!, rec!.rotationExpiresAt].filter((d): d is string => !!d)
        .map((d) => new Date(d).getTime());
      const until = Math.min(...ends);
      if (!(until > now)) deny("This key has expired.");
      const { hash: _h, ...safe } = rec!;
      return { kind: "key", rec: { ...safe, expiresAt: new Date(until).toISOString() }, clientIp };
    }
    if (ctx?.masterKey === true) return { kind: "master", operator: operatorOf(req) };
    throw forbidden(
      `Managing API keys needs the master key or an API key with ${KEYS_MANAGE_SCOPE}.`,
    );
  };

  const ownedBy = (m: Manager, rec: { id: string; createdBy: string }, self: boolean) =>
    m.kind === "master" || rec.createdBy === mintedBy(m) || (self && rec.id === m.rec.id);

  /** A key of this app this manager may act on; anything else is 404, as if it did not exist. */
  const owned = async (m: Manager, id: unknown, self: boolean) => {
    const rec = typeof id === "string" && id ? await store.get(id) : null;
    if (!rec || rec.appId !== appId || !ownedBy(m, rec, self)) {
      throw ZenithErrors.notFound("ApiKey", String(id));
    }
    return rec;
  };

  /** The limits a manager key puts on a key it mints; returns the fields to create it with. */
  const mintLimits = async (
    m: Manager & { kind: "key" },
    // deno-lint-ignore no-explicit-any
    b: any,
    prefix: ApiKeyPrefix,
    scopes: ApiKeyScope[],
  ) => {
    const r = m.rec;
    if (b.tenantId !== undefined) {
      refuse(
        m,
        "create",
        "An API key cannot create a tenant's keys: use /t/:tenantId/keys or Zen.Keys.",
      );
    }
    for (const s of scopes) {
      if (grantsKeyManagement(s)) refuse(m, "create", `An API key cannot grant ${s}.`);
      if (!hasScope(r.scopes, s)) refuse(m, "create", `You cannot grant ${s}.`);
    }
    let expiresAt: string;
    try {
      expiresAt = parseExpiresIn(typeof b.expiresIn === "string" ? b.expiresIn : null) ??
        r.expiresAt!;
    } catch (e) {
      throw bad((e as Error).message);
    }
    if (!(new Date(expiresAt).getTime() <= new Date(r.expiresAt!).getTime())) {
      refuse(m, "create", `A key you create cannot outlive yours (${r.expiresAt}).`);
    }
    const allowedIps: string[] = b.allowedIps?.length ? b.allowedIps : r.allowedIps!;
    if (!allowlistWithin(allowedIps, r.allowedIps!)) {
      refuse(m, "create", "allowedIps must lie inside your own allowedIps.");
    }
    const ownRate = r.rateLimit.requestsPerMinute;
    if (b.requestsPerMinute !== undefined && b.requestsPerMinute > ownRate) {
      refuse(m, "create", `requestsPerMinute: at most yours (${ownRate}).`);
    }
    const minted = (await store.listByApp(appId)).filter((k) =>
      k.createdBy === mintedBy(m) && active(k)
    );
    if (minted.length >= MAX_MINTED_KEYS) {
      refuse(m, "create", `A key manager may have ${MAX_MINTED_KEYS} active keys at most.`);
    }
    return {
      expiresIn: expiresAt,
      allowedIps,
      requestsPerMinute: b.requestsPerMinute ?? Math.min(DEFAULT_RATE_LIMITS[prefix], ownRate),
    };
  };

  const routes = [
    {
      method: "GET" as const,
      path: "/zen/api-keys",
      _openapi: {
        tag: "API Keys",
        summary: "Lista las API keys de la app",
        description:
          "Solo sus hashes. Con la master key, todas; con una key con keys:manage, ella misma y las que creó.",
      },
      // deno-lint-ignore no-explicit-any
      handler: async (req: Request, ctx: any) => {
        const m = await managerOf(req, ctx, "list");
        const all = await manager.listByApp(appId);
        return json({ results: all.filter((k) => ownedBy(m, k, true)) });
      },
    },
    {
      method: "POST" as const,
      path: "/zen/api-keys",
      _openapi: {
        tag: "API Keys",
        summary: "Crea una API key",
        description:
          "La clave en claro se devuelve una sola vez. Los scopes * y keys:manage piden allowedIps y un expiresIn de 90 días como máximo (ADR-015, ADR-024). Con tenantId, la key es de ese cliente y no admite * (ADR-022). Una key con keys:manage crea keys dentro de sus scopes, de su lista de IP y de su caducidad, nunca *, keys:* ni keys:manage.",
      },
      // deno-lint-ignore no-explicit-any
      handler: async (req: Request, ctx: any) => {
        const m = await managerOf(req, ctx, "create");
        const b = await bodyOf(req);
        const prefix = (b.prefix ?? "sk") as ApiKeyPrefix;
        const env = (b.env ?? "live") as ApiKeyEnv;
        if (!PREFIXES.includes(prefix)) throw bad("prefix must be sk, pk or rk.");
        if (!ENVS.includes(env)) throw bad("env must be live or test.");
        if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 100) {
          throw bad("name: 1 to 100 characters.");
        }
        const scopes = (b.scopes ?? DEFAULT_SCOPES[prefix]) as ApiKeyScope[];
        if (
          !Array.isArray(scopes) || scopes.length === 0 || scopes.some((s) => typeof s !== "string")
        ) throw bad("scopes: a non-empty list.");
        const unknown = unknownScope(scopes);
        if (unknown !== undefined) {
          throw new ZenithError(
            ZenithErrorCode.VALIDATION_ERROR,
            `Unknown scope ${JSON.stringify(unknown)}.`,
            400,
          );
        }
        if (
          b.requestsPerMinute !== undefined &&
          !(Number.isInteger(b.requestsPerMinute) && b.requestsPerMinute > 0)
        ) {
          throw bad("requestsPerMinute: a positive integer.");
        }
        if (
          b.allowedIps !== undefined &&
          (!Array.isArray(b.allowedIps) || b.allowedIps.some((e: unknown) => typeof e !== "string"))
        ) {
          throw bad("allowedIps: a list of IP addresses or CIDR ranges.");
        }
        // A key of a customer (ADR-022): its requests are that customer's, and it never has master access.
        if (b.tenantId !== undefined && m.kind === "master") {
          if (
            typeof b.tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(b.tenantId)
          ) {
            throw bad("tenantId: letters, digits, - and _ (1 to 64).");
          }
          if (scopes.includes("*")) throw bad("A tenant's key cannot have scope *.");
          if (managesKeys(scopes)) {
            throw bad("A tenant's key cannot have keys:manage (its admin uses tenant:admin).");
          }
        }
        if (
          b.metadata !== undefined &&
          (typeof b.metadata !== "object" || b.metadata === null || Array.isArray(b.metadata))
        ) throw bad("metadata: an object.");
        const limits = m.kind === "key" ? await mintLimits(m, b, prefix, scopes) : {
          expiresIn: typeof b.expiresIn === "string" ? b.expiresIn : undefined,
          requestsPerMinute: b.requestsPerMinute,
          allowedIps: b.allowedIps,
        };
        const created = await manager.create({
          appId,
          prefix,
          env,
          scopes,
          ...(b.tenantId && m.kind === "master" ? { tenantId: b.tenantId } : {}),
          ...(b.metadata ? { metadata: clientMetadata(m, b.metadata) } : {}),
          name: b.name.trim(),
          createdBy: mintedBy(m),
          ...limits,
        });
        // The cap, race-safe across requests and replicas: counted again once the key exists. Parallel creations
        // past the cap each see the others and undo their own key (they may all undo; none slips through).
        if (m.kind === "key") {
          const mine = (await store.listByApp(appId)).filter((k) =>
            k.createdBy === mintedBy(m) && active(k)
          );
          if (mine.length > MAX_MINTED_KEYS) {
            await manager.revoke(created.record.id, actorId(m), "over the minted-keys cap");
            refuse(m, "create", `A key manager may have ${MAX_MINTED_KEYS} active keys at most.`);
          }
        }
        await audit.created(created.record as ApiKeyRecord, actorId(m)).catch(() => {});
        // The plaintext is shown once; only its hash is stored.
        return json({ key: created.plaintext, record: created.record }, 201);
      },
    },
    {
      method: "POST" as const,
      path: "/zen/api-keys/:id/revoke",
      _openapi: {
        tag: "API Keys",
        summary: "Revoca una API key",
        description:
          "Revoca también las keys que ella creó con keys:manage. Una key con keys:manage revoca solo las suyas o a sí misma.",
      },
      // deno-lint-ignore no-explicit-any
      handler: async (req: Request, ctx: any) => {
        const m = await managerOf(req, ctx, "revoke");
        const rec = await owned(m, ctx.params?.id, true);
        const b = await bodyOf(req);
        const reason = typeof b.reason === "string" ? b.reason.slice(0, 500) : "";
        await manager.revoke(rec.id, actorId(m), reason);
        await audit.revoked(rec, actorId(m), reason).catch(() => {});
        return json({ id: rec.id, revoked: true });
      },
    },
    {
      method: "POST" as const,
      path: "/zen/api-keys/:id/rotate",
      _openapi: {
        tag: "API Keys",
        summary: "Rota una API key con un periodo de gracia",
        description:
          "Una key con keys:manage rota solo las que creó, nunca a sí misma, y la nueva no caduca después que ella.",
      },
      // deno-lint-ignore no-explicit-any
      handler: async (req: Request, ctx: any) => {
        const m = await managerOf(req, ctx, "rotate");
        // A manager never rotates itself: that would renew its own lifetime.
        const rec = await owned(m, ctx.params?.id, false);
        const b = await bodyOf(req);
        const hours = b.graceHours === undefined ? 24 : Number(b.graceHours);
        if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 30) {
          throw bad("graceHours: 0 to 720.");
        }
        const rotated = await manager.rotate(rec.id, {
          createdBy: mintedBy(m),
          gracePeriodMs: hours * 3_600_000,
          ...(m.kind === "key" ? { maxExpiresAt: m.rec.expiresAt } : {}),
        }).catch((e) => {
          throw e instanceof ApiKeyPolicyError ? e : bad((e as Error).message);
        });
        await audit.rotated(rec.id, rotated.record.id, actorId(m)).catch(() => {});
        return json({ key: rotated.plaintext, record: rotated.record, previous: rec.id }, 201);
      },
    },
  ];

  describeBodies(routes, {
    "POST /zen/api-keys": object({
      name: "string!",
      prefix: oneOf(PREFIXES),
      env: oneOf(ENVS),
      scopes: "string[] Sin ellos, los de su prefix",
      tenantId: "string El cliente dueño de la key; solo con la master key",
      metadata: "object",
      expiresIn: "string 90d, 24h… o una fecha ISO",
      requestsPerMinute: "integer",
      allowedIps: "string[] Direcciones IP o rangos CIDR",
    }),
    "POST /zen/api-keys/:id/revoke": object({ reason: "string" }),
    "POST /zen/api-keys/:id/rotate": object({
      graceHours: {
        type: "number",
        minimum: 0,
        maximum: 720,
        default: 24,
        description: "Horas en las que la key anterior sigue valiendo",
      },
    }),
  });

  const created = {
    key: "string! Solo se devuelve esta vez",
    record: apiKeyRecord,
  };
  describeAnswers(routes, {
    "GET /zen/api-keys": results(apiKeyRecord),
    "POST /zen/api-keys": { 201: object(created, { required: ["record"] }) },
    "POST /zen/api-keys/:id/revoke": object({ id: "string!", revoked: "boolean!" }),
    "POST /zen/api-keys/:id/rotate": {
      201: object({ ...created, previous: "string! El id de la key anterior" }, {
        required: ["record"],
      }),
    },
  });
  return routes.map((r) => ({
    ...r,
    access: "user" as const,
    scope: KEYS_MANAGE_SCOPE as ApiKeyScope,
    // deno-lint-ignore no-explicit-any
    handler: async (req: Request, ctx: any) => {
      try {
        return await r.handler(req, ctx);
      } catch (e) {
        if (e instanceof ApiKeyPolicyError) throw bad(e.message);
        throw e;
      }
    },
  }));
}

/** A key as the routes answer it: its record without the hash. */
export const apiKeyRecord = object({
  id: "string!",
  prefix: "string!",
  env: oneOf(ENVS),
  appId: "string!",
  scopes: "string[]!",
  name: "string!",
  createdAt: "date!",
  createdBy: "string!",
  lastUsedAt: "date",
  expiresAt: "date",
  revokedAt: "date",
  revokedBy: "string",
  revokedReason: "string",
  rotatedFrom: "string",
  rotationExpiresAt: "date",
  allowedIps: "string[]",
  rateLimit: object({ requestsPerMinute: "integer" }),
  metadata: "object",
  tenantId: "string El cliente dueño de la key",
  kind: "string",
  ownerId: "string De una clave de dispositivo, el usuario",
  device: object({ name: "string", platform: "string" }),
  app: "string",
});

/**
 * The /zen/api-keys routes without handlers, for the OpenAPI spec. Same list as `apiKeyRoutes`, so
 * the spec cannot document a route the server does not mount (the handlers are never called).
 */
export function apiKeyRouteSpecs(): Array<
  {
    method: string;
    path: string;
    access: "user";
    scope: ApiKeyScope;
    _openapi: Record<string, unknown>;
  }
> {
  return apiKeyRoutes("", null as never, null as never).map(({ handler: _h, ...spec }) => spec);
}
