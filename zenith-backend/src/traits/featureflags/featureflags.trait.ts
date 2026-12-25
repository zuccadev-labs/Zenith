/**
 * Feature flags of the app, stored and changed at runtime: on or off, for everybody, for some people or for a
 * percentage of them.
 *
 * Each flag is a `_FeatureFlag` record. One that is on is on for the people in its `targeting` (user ids, `_Role`s,
 * segments, beta testers) and, of everybody else, for `rolloutPercentage` of them. Who falls in that percentage comes
 * from a hash of the flag and the user (or the installation, without a session): the same person always gets the
 * same answer, and raising the percentage only adds people.
 *
 * - `GET`, `POST`, `PUT` and `DELETE /zen/flags` (master) manage them.
 * - `GET /flags` (public) answers the caller's `{flags: {name: boolean}}`, only of the flags marked `clientVisible`:
 *   neither the rules nor the names of the rest go out.
 * - `Zen.Flags` reads them all in Cloud Code.
 *
 * Every replica keeps the flags for 5 s, as the Parse Config; the one that changes them sees it at once.
 */
import {
  describeAnswers,
  describeBodies,
  empty,
  object,
  results,
  ruled,
} from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { sha256 } from "../../core/crypto.ts";
import { ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import { roleResolverFor } from "../../security/roles.ts";
import { DEFAULT_BETA_ROLE } from "../apps/apps.trait.ts";

export const FLAG_CLASS = "_FeatureFlag";
const CACHE_MS = 5_000;
const MAX_FLAGS = 1000;
const NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/** Who gets a flag whatever its percentage: anyone who meets one of these. */
export interface FlagTargeting {
  /** User ids. */
  users?: string[];
  /** `_Role` names, inherited ones included. */
  roles?: string[];
  /** Segments of the segmentation piece. */
  segments?: string[];
  /** The people on the beta channel of the apps: holders of `apps.betaRole`. */
  beta?: boolean;
}

/** A flag as it is stored. */
export interface FeatureFlag {
  objectId: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Of the people outside `targeting`, the percentage that gets it (two decimals). */
  rolloutPercentage: number;
  targeting: FlagTargeting;
  /** Whether `GET /flags` answers it. */
  clientVisible: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Who a flag is asked for. */
export interface FlagSubject {
  userId?: string;
  /** For someone without a session. */
  installationId?: string;
}

/** Why a flag is on or off for someone. */
export type FlagReason = "off" | "everyone" | "target" | "rollout" | "not-included" | "unknown";

/** Where someone falls in a flag's rollout, from 0 to 99.99: always the same place. */
export async function rolloutBucket(flag: string, id: string): Promise<number> {
  const h = await sha256(`${flag}\n${id}`);
  return (((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0) % 10_000 / 100;
}

/** Subscription plan of a project; selects its {@link PlanLimits} and gates feature flags. */
export type Plan = "free" | "starter" | "pro" | "enterprise";

/** Quotas and feature switches of a {@link Plan}. A numeric limit of `-1` means unlimited. */
export interface PlanLimits {
  /** Maximum API requests per day. */
  requestsPerDay: number;
  /** Maximum file storage, in megabytes. */
  storageMb: number;
  /** Maximum push notifications sent per month. */
  pushNotificationsPerMonth: number;
  /** Maximum number of deployed cloud functions. */
  cloudFunctions: number;
  /** Maximum database operations per second. */
  databaseOpsPerSecond: number;
  /** Maximum number of custom domains. */
  customDomains: number;
  /** Maximum number of team members (`-1` for unlimited). */
  seats: number;
  /** Plan-level switches for optional capabilities such as `graphql`, `vault`, `mfa` or `audit`. */
  features: Record<string, boolean>;
}

/** Built-in limits of every {@link Plan}, used by `getLimits` and `checkLimit`. */
export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  free: {
    requestsPerDay: 10000,
    storageMb: 100,
    pushNotificationsPerMonth: 1000,
    cloudFunctions: 5,
    databaseOpsPerSecond: 50,
    customDomains: 0,
    seats: 1,
    features: { graphql: false, vault: false, mfa: true, audit: false },
  },
  starter: {
    requestsPerDay: 100000,
    storageMb: 1024,
    pushNotificationsPerMonth: 10000,
    cloudFunctions: 20,
    databaseOpsPerSecond: 200,
    customDomains: 1,
    seats: 5,
    features: { graphql: true, vault: false, mfa: true, audit: false },
  },
  pro: {
    requestsPerDay: 1000000,
    storageMb: 10240,
    pushNotificationsPerMonth: 100000,
    cloudFunctions: 100,
    databaseOpsPerSecond: 1000,
    customDomains: 5,
    seats: 25,
    features: { graphql: true, vault: true, mfa: true, audit: true },
  },
  enterprise: {
    requestsPerDay: 100000000,
    storageMb: 1048576,
    pushNotificationsPerMonth: 10000000,
    cloudFunctions: 10000,
    databaseOpsPerSecond: 10000,
    customDomains: 100,
    seats: -1,
    features: {
      graphql: true,
      vault: true,
      mfa: true,
      audit: true,
      mTLS: true,
      sso: true,
      sla: true,
    },
  },
};

/**
 * The fixed list from before flags were stored. Nothing in the engine reads it.
 *
 * @deprecated The app's flags are in `/zen/flags` and `Zen.Flags`.
 *
 * Built-in feature flags keyed by flag name: whether each is enabled, the percentage of users it
 * is rolled out to, the plans allowed to use it and a human-readable description. Unknown flags
 * evaluate to disabled.
 */
export const FEATURE_FLAGS: Record<
  string,
  { enabled: boolean; rolloutPercentage: number; allowedPlans: Plan[]; description: string }
> = {
  saas_billing: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["starter", "pro", "enterprise"],
    description: "Enable SaaS billing layer (Stripe integration)",
  },
  ecommerce_search: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable e-commerce search (OpenSearch integration)",
  },
  gdpr_segmentation: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable GDPR/LGPD segmentation layer",
  },
  event_streaming: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable Kafka event streaming",
  },
  e2ee_media: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable end-to-end encrypted media",
  },
  vectordb: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable Vector DB for RAG/semantic search",
  },
  iot: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable IoT layer (MQTT + device registry + SenML)",
  },
  agents: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable agent orchestrator (ReAct loop + tools)",
  },
  timeseries: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable TimeSeries (ScyllaDB + Grafana)",
  },
  workflow: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable workflow engine (iPaaS)",
  },
  multi_tenant: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable multi-tenant RLS",
  },
  compliance: {
    enabled: true,
    rolloutPercentage: 100,
    allowedPlans: ["pro", "enterprise"],
    description: "Enable compliance (GDPR/SOC2 + audit trail)",
  },
};

/**
 * Barrits trait providing `featureflags` / `featureFlagManager`: the app's stored flags (`evaluate`, `evaluateAll`,
 * `list`, `create`, `update`, `remove`), and the plan limits (`getLimits`, `checkLimit`, {@link PLAN_LIMITS}).
 *
 * @barrits-trait ZenithFeatureFlags
 * @barrits-summary ZenithFeatureFlags
 * @barrits-provides featureflags, featureFlagManager, featureflags-routes
 * @barrits-consumes db
 * @barrits-tags uses:segmentation, uses:apps-catalog
 * @barrits-state overrides
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const FeatureFlagsTrait = createTraitDescriptor({
  name: "ZenithFeatureFlags",
  provides: ["featureflags", "featureFlagManager", "featureflags-routes"],
  consumes: ["db"],
  // Optional: segments to target, and the role of the beta channel.
  tags: ["uses:segmentation", "uses:apps-catalog"],
  state: ["overrides"],
  runtimes: ["deno"],
  summary:
    "Feature flags stored per app: on and off, a percentage that is stable per user, and targeting by user, role, segment or beta channel.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    /** The `db` capability as the role reader takes it (security/roles.ts). */
    const roleDb = {
      find: (c: string, q: { where?: Record<string, unknown>; limit?: number }) =>
        db.find(c, q.where ?? {}, { limit: q.limit }),
    };
    const betaRole = (): string => deps.traits["apps-catalog"]?.betaRole?.() ?? DEFAULT_BETA_ROLE;

    // ── Evaluation ────────────────────────────────────────────────────────────

    let cached: { flags: Promise<Map<string, FeatureFlag>>; until: number } | undefined;
    const flags = (): Promise<Map<string, FeatureFlag>> => {
      if (!cached || cached.until <= Date.now()) {
        const entry = {
          flags: (db.find(FLAG_CLASS, {}, { order: "name", limit: MAX_FLAGS }) as Promise<
            FeatureFlag[]
          >).then((rows) => new Map(rows.map((f) => [f.name, f]))),
          until: Date.now() + CACHE_MS,
        };
        // A failed read is not kept: the next question tries again.
        entry.flags.catch(() => {
          if (cached === entry) cached = undefined;
        });
        cached = entry;
      }
      return cached.flags;
    };

    /** Answers about one person, asking each thing about them once. */
    const about = (who: FlagSubject) => {
      let held: Promise<string[]> | undefined;
      const inSegment = new Map<string, Promise<boolean>>();
      const rolesOf = () => held ??= roleResolverFor(roleDb).rolesOf(who.userId!);
      const segment = (name: string) => {
        let answer = inSegment.get(name);
        if (!answer) {
          answer = (async () => {
            try {
              return await deps.traits["segmentation"]?.isMember?.(name, who.userId) === true;
            } catch (e) {
              // Deleted since: nobody is in it.
              if ((e as { code?: unknown }).code === ZenithErrorCode.OBJECT_NOT_FOUND) return false;
              throw e;
            }
          })();
          inSegment.set(name, answer);
        }
        return answer;
      };
      const targeted = async (t: FlagTargeting): Promise<boolean> => {
        if (!who.userId) return false;
        if (t.users?.includes(who.userId)) return true;
        const wanted = [...(t.roles ?? []), ...(t.beta ? [betaRole()] : [])];
        if (wanted.length && (await rolesOf()).some((r) => wanted.includes(r))) return true;
        for (const name of t.segments ?? []) if (await segment(name)) return true;
        return false;
      };
      return async (f: FeatureFlag): Promise<{ enabled: boolean; reason: FlagReason }> => {
        if (!f.enabled) return { enabled: false, reason: "off" };
        if (f.rolloutPercentage >= 100) return { enabled: true, reason: "everyone" };
        if (await targeted(f.targeting ?? {})) return { enabled: true, reason: "target" };
        const id = who.userId ?? who.installationId;
        const included = f.rolloutPercentage > 0 && !!id &&
          await rolloutBucket(f.name, id) < f.rolloutPercentage;
        return included
          ? { enabled: true, reason: "rollout" }
          : { enabled: false, reason: "not-included" };
      };
    };

    // ── Definitions ───────────────────────────────────────────────────────────

    const RULES: FieldRules = {
      description: { type: "string", max: 1000 },
      enabled: { type: "boolean" },
      rolloutPercentage: { type: "number", min: 0, max: 100 },
      targeting: { type: "json" },
      clientVisible: { type: "boolean" },
    };
    const list = { type: "strings", max: 1000, maxLength: 128 } as const;
    const TARGETING: FieldRules = {
      users: list,
      roles: list,
      segments: list,
      beta: { type: "boolean" },
    };

    /** The fields a body may set, checked. */
    function fieldsOf(body: unknown): Partial<FeatureFlag> {
      const f = pickFields(body, RULES) as Partial<FeatureFlag>;
      if (f.rolloutPercentage !== undefined) {
        f.rolloutPercentage = Math.round(f.rolloutPercentage * 100) / 100;
      }
      if (f.targeting !== undefined) {
        f.targeting = pickFields(f.targeting ?? {}, TARGETING);
        if (f.targeting.segments?.length && !deps.traits["segmentation"]) {
          throw ZenithErrors.validationFailed(
            "targeting.segments: the segmentation piece is not on in this server.",
          );
        }
      }
      return f;
    }
    const aims = (t: FlagTargeting | undefined) =>
      !!t && !!(t.users?.length || t.roles?.length || t.segments?.length || t.beta);

    const find = async (name: string): Promise<FeatureFlag> => {
      const f = await db.findOne(FLAG_CLASS, { name });
      if (!f) throw ZenithErrors.notFound("FeatureFlag", name);
      return f;
    };
    const view = (f: FeatureFlag) => ({
      objectId: f.objectId,
      name: f.name,
      description: f.description,
      enabled: f.enabled,
      rolloutPercentage: f.rolloutPercentage,
      targeting: f.targeting,
      clientVisible: f.clientVisible,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
    });

    const traitApi: any = {
      /** Whether the flag `name` is on for `who`, and why. A flag that does not exist is off. */
      evaluate: async (
        name: string,
        who: FlagSubject = {},
      ): Promise<{ enabled: boolean; reason: FlagReason }> => {
        const f = (await flags()).get(name);
        return f ? await about(who)(f) : { enabled: false, reason: "unknown" };
      },
      /** Every flag for `who`, by name; with `clientVisible`, only those a client may see. */
      evaluateAll: async (
        who: FlagSubject = {},
        only: { clientVisible?: boolean } = {},
      ): Promise<Record<string, boolean>> => {
        const answer = about(who);
        const out: Record<string, boolean> = {};
        for (const f of (await flags()).values()) {
          if (only.clientVisible && !f.clientVisible) continue;
          out[f.name] = (await answer(f)).enabled;
        }
        return out;
      },
      list: async () =>
        (await db.find(FLAG_CLASS, {}, { order: "name", limit: MAX_FLAGS })).map(view),
      get: async (name: string) => view(await find(name)),
      create: async (body: Record<string, unknown>) => {
        const { name, ...rest } = body;
        if (typeof name !== "string" || !NAME.test(name)) {
          throw ZenithErrors.validationFailed("name: 1 to 128 letters, digits, _, . or -.");
        }
        const f = fieldsOf(rest);
        if (await db.findOne(FLAG_CLASS, { name })) throw ZenithErrors.duplicate("name", name);
        if (await db.count(FLAG_CLASS) >= MAX_FLAGS) {
          throw ZenithErrors.validationFailed(`${MAX_FLAGS} flags at most.`);
        }
        try {
          return view(
            await db.create(FLAG_CLASS, {
              description: "",
              enabled: false,
              // With someone to aim at, only them; otherwise everybody.
              rolloutPercentage: aims(f.targeting) ? 0 : 100,
              targeting: {},
              clientVisible: false,
              ...f,
              name,
            }),
          );
        } catch (e) {
          if ((e as { code?: unknown }).code === 11000) throw ZenithErrors.duplicate("name", name);
          throw e;
        } finally {
          cached = undefined;
        }
      },
      update: async (name: string, body: Record<string, unknown>) => {
        const f = fieldsOf(body);
        const { objectId } = await find(name);
        try {
          return view(
            await db.update(FLAG_CLASS, { objectId }, {
              ...f,
              updatedAt: new Date().toISOString(),
            }),
          );
        } finally {
          cached = undefined;
        }
      },
      remove: async (name: string) => {
        const { objectId } = await find(name);
        await db.delete(FLAG_CLASS, { objectId });
        cached = undefined;
      },
      startBackground: () =>
        ensureIndexes(db, "featureflags", [[FLAG_CLASS, { name: 1 }, { unique: true }]]),

      // ── Before flags were stored ──────────────────────────────────────────────

      overrides: new Map<string, boolean>(),
      /** @deprecated Reads the fixed {@link FEATURE_FLAGS}, not the app's flags: use `evaluate`. */
      isEnabled: (flag: string, context: { userId?: string; plan?: Plan } = {}): boolean => {
        if (traitApi.overrides.has(flag)) return traitApi.overrides.get(flag)!;
        const def = FEATURE_FLAGS[flag];
        return !!def?.enabled && (!context.plan || def.allowedPlans.includes(context.plan));
      },
      /** @deprecated In this process only: use `update`. */
      setOverride: (flag: string, enabled: boolean) => {
        traitApi.overrides.set(flag, enabled);
      },
      /** @deprecated */
      clearOverride: (flag: string) => {
        traitApi.overrides.delete(flag);
      },

      getLimits: (plan: Plan) => PLAN_LIMITS[plan],

      checkLimit: (plan: Plan, metric: keyof PlanLimits, currentValue: number): boolean => {
        const limits = PLAN_LIMITS[plan];
        const limit = limits[metric];
        if (typeof limit === "number") return limit === -1 || currentValue < limit;
        return true;
      },
    };

    // ── Routes ────────────────────────────────────────────────────────────────

    const route = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      summary: string,
      description: string,
      handler: (req: Request, name: string, ctx: any) => Promise<Response>,
      access: "master" | "public" = "master",
    ) => ({
      method,
      path,
      access,
      readOnly: method === "GET",
      _openapi: { summary, description, tags: ["Flags"] },
      handler: async (req: Request, ctx: any) => {
        try {
          return await handler(req, ctx?.params?.name ?? "", ctx);
        } catch (e) {
          return errRes(e);
        }
      },
    });
    const FIELDS =
      "description, enabled, rolloutPercentage (0 a 100), targeting { users, roles, segments, beta } y clientVisible";
    const flag_routes = [
      route(
        "GET",
        "/flags",
        "Los interruptores de función de quien llama",
        "{ flags: { nombre: true | false } }, según la sesión o, sin ella, la instalación (X-Parse-Installation-Id). Solo los marcados con clientVisible; nunca sus reglas.",
        async (_req, _name, ctx) => {
          const res = jsonRes({
            flags: await traitApi.evaluateAll({
              userId: ctx?.user?.objectId ?? ctx?.auth?.userId,
              installationId: ctx?.installationId,
            }, { clientVisible: true }),
          });
          res.headers.set("cache-control", "private, no-store");
          return res;
        },
        "public",
      ),
      route(
        "GET",
        "/zen/flags",
        "Lista los interruptores de función",
        "{ results }, por nombre, con sus reglas.",
        async () => jsonRes({ results: await traitApi.list() }),
      ),
      route(
        "POST",
        "/zen/flags",
        "Crea un interruptor de función",
        `Cuerpo: name y, opcionales, ${FIELDS}. Nace apagado si no dices otra cosa. Un nombre que ya existe responde 409 (137).`,
        async (req) => jsonRes(await traitApi.create(await jsonObject(req)), 201),
      ),
      route(
        "GET",
        "/zen/flags/:name",
        "Lee un interruptor de función",
        "Con sus reglas.",
        async (_req, name) => jsonRes(await traitApi.get(name)),
      ),
      route(
        "PUT",
        "/zen/flags/:name",
        "Cambia un interruptor de función",
        `Solo los campos que llegan: ${FIELDS}. targeting se sustituye entero.`,
        async (req, name) => jsonRes(await traitApi.update(name, await jsonObject(req))),
      ),
      route(
        "DELETE",
        "/zen/flags/:name",
        "Borra un interruptor de función",
        "Uno que no existe está apagado para todos.",
        async (_req, name) => {
          await traitApi.remove(name);
          return jsonRes({});
        },
      ),
      route(
        "GET",
        "/zen/flags/:name/evaluate",
        "Prueba un interruptor con una persona",
        "Con ?userId= o ?installationId=. Responde { name, enabled, reason }: off, everyone, target, rollout o not-included.",
        async (req, name) => {
          const q = new URL(req.url).searchParams;
          await find(name);
          return jsonRes({
            name,
            ...await traitApi.evaluate(name, {
              userId: q.get("userId") || undefined,
              installationId: q.get("installationId") || undefined,
            }),
          });
        },
      ),
    ];

    describeBodies(flag_routes, {
      "POST /zen/flags": ruled(RULES, [], { name: "string!", targeting: ruled(TARGETING) }),
      "PUT /zen/flags/:name": ruled(RULES, [], { targeting: ruled(TARGETING) }),
    });

    const flag = object({
      objectId: "string!",
      name: "string!",
      description: "string",
      enabled: "boolean!",
      rolloutPercentage: "number",
      targeting: ruled(TARGETING),
      clientVisible: "boolean",
      createdAt: "date",
      updatedAt: "date",
    });
    describeAnswers(flag_routes, {
      "GET /flags": object({
        flags: { type: "object", additionalProperties: { type: "boolean" } },
      }, { required: ["flags"] }),
      "GET /zen/flags": results(flag),
      "POST /zen/flags": { 201: flag },
      "GET /zen/flags/:name": flag,
      "PUT /zen/flags/:name": flag,
      "DELETE /zen/flags/:name": empty,
      "GET /zen/flags/:name/evaluate": object({
        name: "string!",
        enabled: "boolean!",
        reason: "string!",
      }),
    });

    return {
      "featureflags": traitApi,
      "featureFlagManager": traitApi,
      "featureflags-routes": flag_routes,
    };
  },
});
