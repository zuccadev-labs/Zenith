/**
 * Licenses of micro-apps per customer (ADR-022): "customer X may use Memory on plan starter until June".
 *
 * - **A micro-app** is declared once (`Zen.Apps.define`, or `licenses.defineApp`): its id, the Cloud Code
 *   functions and route prefixes that belong to it, its plans with their limits, and optionally a `keyPolicy` for
 *   customers' own keys.
 * - **A license** is a `_License`: customer, app, plan, limits that override the plan field by field, status
 *   (`active`, `suspended`, `revoked`) and validity (`startsAt`, `expiresAt`).
 * - **One per customer and app**, revoked ones aside: a second one is refused (409). A database from before may hold
 *   several, and any of them lets the customer in, so revoking or suspending one does it to all of them.
 * - **The gate** (`licenses-gate`, order 100) runs before every function and route of a micro-app: without an
 *   active, current license of the request's customer it answers 403 (code 119, `license required: <app>`). Master
 *   access passes. It leaves `ctx.microApp` and `ctx.license` (plan and effective limits) for metering and Cloud
 *   Code (`request.license`), and translates the user's `principal.tenantRole` with the app's `tenantRoles`
 *   (the stored role stays in `principal.tenantRoleRaw`).
 * - **Quotas:** with the metering piece on, `requestsPerMonth`, `requestsPerMinute` and `requestsPerSecond` of the
 *   license are enforced there. Other limits (`maxRecords`, `maxBytes`…) are the micro-app's to apply, reading
 *   `request.license`.
 * - **Keys:** a customer's cap on active keys is the largest `maxKeys` of its active licenses; a license in force
 *   whose `maxKeys` is `null` (unlimited) lifts it.
 * - **Members:** `maxMembers`, by the same rule. Who is already in stays when the cap goes down.
 * - **Grace** (`graceDays`): a license keeps working that many days after `expiresAt`; meanwhile the app reads
 *   `graceUntil` in it.
 * - **Paid by subscription** (`subscriptionId`, with the billing piece): `expiresAt` follows what is paid. A renewal
 *   that is not collected takes it back to the last day paid, where the grace starts. The plan does not change.
 * - **Plan overrides** (`_PlanOverride`, `PUT /plans/:app/:plan`): the operator changes a declared plan's limits
 *   without a deploy, field by field: a number replaces the plan's, `null` lifts the cap, an absent field inherits
 *   the declaration. Effective limits: the declared plan, then the override, then the license's own `limits`.
 * - **Unlimited licenses** (`unlimited: true`): every numeric limit of the app reads `null`. Usage is still
 *   recorded, and the engine's per-customer safety cap (metering, `ZENITH_TENANT_SAFETY_RPS`) still applies.
 * - **Caches:** a license and the overrides are read at most every 30 s per process, and a write clears this
 *   process's copy at once. With an external cache (`REDIS_URI`), a write also bumps a generation there that every
 *   replica checks every 2 s, so the others follow within that.
 */
import {
  describeAnswers,
  describeBodies,
  mapOf,
  object,
  oneOf,
  results,
} from "../../core/openapi-body.ts";
import type { OpenApiSchema } from "../../core/openapi-generator.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { clientPaging, PAGE_PARAMS } from "../rest/crud.guard.ts";
import { ensureIndexes, type GateContext, type RequestGate } from "../../core/gates.ts";
import type { KeyPolicy } from "../tenant/tenant.trait.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { inTurn } from "../../security/inbound-replay.ts";
import { FINAL_STATUSES } from "../billing/billing.trait.ts";
import {
  type LicenseLimits,
  LIMIT_KEY,
  type LimitSpec,
  limitsSchemaOf,
  MICRO_APPS,
  type MicroApp,
  pathUnder,
  translateTenantRole,
  ZenApps,
} from "../../core/micro-apps.ts";
export type { LicenseLimits, MicroApp };

export const LICENSE_CLASS = "_License";
/** An operator's change to a declared plan: `{ app, plan, limits, updatedBy }`. */
export const PLAN_OVERRIDE_CLASS = "_PlanOverride";

/** The shared-cache key whose value changes on every write of a license or a plan (cross-replica invalidation). */
export const LICENSES_GENERATION_KEY = "zenith:licenses:generation";

/** A plan override: per limit, a number, or `null` for no limit. */
export interface PlanOverride {
  objectId?: string;
  app: string;
  plan: string;
  limits: Record<string, number | null>;
  updatedAt?: string;
  updatedBy?: string;
}

/** A customer's license of a micro-app (`_License`): its plan, its own limits and its status. */
export interface License {
  /** The record's objectId. */
  objectId?: string;
  /** The customer (tenant) the license belongs to. */
  tenantId: string;
  /** The micro-app id. */
  app: string;
  /** The plan name, one of the micro-app's `plans`. */
  plan: string;
  /** Limits of this license, over the plan's. */
  limits?: LicenseLimits;
  /** Every numeric limit lifted (`null`). Usage is still recorded; the engine's safety cap still applies. */
  unlimited?: boolean;
  /** Only an `active` license lets requests through. */
  status: "active" | "suspended" | "revoked";
  /** When the license starts (ISO 8601); before it, it does not count. */
  startsAt?: string;
  /** When the license ends (ISO 8601); absent means it does not. */
  expiresAt?: string;
  /** Days it keeps working after `expiresAt`. */
  graceDays?: number | null;
  /** The subscription that pays for it: `expiresAt` follows it. */
  subscriptionId?: string | null;
  /** When the record was created. */
  createdAt?: string;
}

/** What a request of a licensed micro-app sees (`ctx.license`, `request.license`). */
export interface EffectiveLicense {
  /** The micro-app id. */
  app: string;
  /** The plan name. */
  plan: string;
  /** The license status. */
  status: License["status"];
  /** The effective limits: the plan's, then the license's own. */
  limits: LicenseLimits;
  /** Present, and true, on an unlimited license. */
  unlimited?: true;
  /** When the license ends (ISO 8601), if it does. */
  expiresAt?: string;
  /** Present once `expiresAt` has passed and the license is in its days of grace: when it stops working. */
  graceUntil?: string;
}

/** Who asks `Zen.Licenses.set` for a change, and whether a lift is allowed. */
export interface SetOptions {
  /** Who asks (a user id, a job…): audited. */
  by: string;
  /** The calling function, audited. */
  fn?: string;
  /** Lifting a cap (unlimited, null, a number above every declared plan) is refused without it. */
  allowLift?: boolean;
}

/** What `Zen.Licenses.set` changes in a customer's license of an app. */
export interface LicensePatch {
  plan?: string;
  limits?: LicenseLimits;
  unlimited?: boolean;
  status?: License["status"];
  startsAt?: string | null;
  expiresAt?: string | null;
  graceDays?: number | null;
  /** The subscription that pays for it, or null to stop following one. */
  subscriptionId?: string | null;
}

const CACHE_MS = 30_000;
/** How often a replica checks the shared generation, with an external cache. */
const GENERATION_CHECK_MS = 2_000;

/** What a change writes as it comes. */
const FIELDS = [
  "plan",
  "limits",
  "status",
  "unlimited",
  "graceDays",
  "subscriptionId",
] as const;

/** Above this, a limit no plan names is a lift (plans:manage), not a number to move. */
export const UNDECLARED_LIMIT_CEILING = 1_000_000_000;

/** A feature flag (`feature_<id>`): always the app's own key, never a cap, kept by an unlimited license. */
export const FEATURE_KEY = /^feature_[A-Za-z0-9]+$/;

/** A limit that caps something: Zenith's, the app's schema, `max*`/`requests*`, or a number in a declared plan. */
export function isCapKey(app: MicroApp | undefined, key: string): boolean {
  if (FEATURE_KEY.test(key) || key.startsWith("feature_")) return false;
  if (Object.hasOwn(limitsSchemaOf(app), key)) return true;
  if (/^(max|requests)[A-Z0-9_]/.test(key)) return true;
  return Object.values(app?.plans ?? {}).some((p) => typeof p?.[key] === "number");
}

/** Whether a key is something the app declares: a feature flag, in its schema or in one of its plans. */
function declaredKey(app: MicroApp | undefined, key: string): boolean {
  if (FEATURE_KEY.test(key)) return true;
  if (Object.hasOwn(limitsSchemaOf(app), key)) return true;
  return Object.values(app?.plans ?? {}).some((p) => !!p && Object.hasOwn(p, key));
}

/** What a plan of the app gives `key`, when it is a number; else the ceiling (no plan caps it). */
function planTop(app: MicroApp | undefined, plan: string | undefined, key: string): number {
  const p = plan && app?.plans && Object.hasOwn(app.plans, plan) ? app.plans[plan] : undefined;
  const v = p?.[key];
  return typeof v === "number" ? v : UNDECLARED_LIMIT_CEILING;
}

/**
 * Whether a license change lifts a cap. Only `plans:manage` may (admin.trait.ts), or `Zen.Licenses.set` with
 * `allowLift`. A lift is:
 *
 * - `unlimited: true` on a license that is not unlimited;
 * - a limit set to `null` that the license did not already have as `null`;
 * - a number above what the TARGET plan (`plan` of the change, else the license's) gives that limit, or above
 *   {@link UNDECLARED_LIMIT_CEILING} when that plan does not cap it. A number the license already had may stay only if
 *   the plan does not change: a downgrade that keeps numbers above the new plan is a lift.
 *
 * The limits checked are the ones the license ends with: the change's `limits` (they replace the license's), else
 * the license's. A revoked or expired license that the change brings back (status or dates) keeps nothing lifted:
 * everything it ends with counts as new. A feature flag (`feature_*`) is never a lift, whatever its value.
 *
 * Exported from the package so an engine that writes `_License` itself applies the same rule.
 *
 * @example
 * import { grantsUnlimited } from "@zuccadev-labs/zenith";
 * if (grantsUnlimited(change, current, Zen.Apps.get(app)) && !isSuperadmin) throw new Zen.Error(119, "plans:manage");
 */
export function grantsUnlimited(
  b: unknown,
  existing?: Partial<License> | null,
  app?: MicroApp,
  now: number = Date.now(),
): boolean {
  if (!b || typeof b !== "object") return false;
  const body = b as Record<string, unknown> & {
    unlimited?: unknown;
    limits?: unknown;
    plan?: unknown;
  };
  const appDef = app ?? (typeof body.app === "string" ? MICRO_APPS.get(body.app) : undefined) ??
    (existing?.app ? MICRO_APPS.get(existing.app) : undefined);
  const dead = !!existing && (existing.status === "revoked" ||
    endOf(existing) <= now);
  const revives = dead &&
    ["status", "startsAt", "expiresAt", "graceDays", "subscriptionId"].some((k) =>
      body[k] !== undefined
    );
  const had = revives ? null : existing;
  const plan = typeof body.plan === "string" ? body.plan : existing?.plan;
  const samePlan = !!existing && plan === existing.plan;
  const unlimitedAfter = body.unlimited !== undefined
    ? body.unlimited === true
    : !!existing?.unlimited;
  if (unlimitedAfter && !had?.unlimited) return true;
  const limits = body.limits && typeof body.limits === "object"
    ? body.limits as Record<string, unknown>
    : (existing?.limits ?? {});
  return Object.entries(limits).some(([k, v]) => {
    // A feature flag is never a cap, so never a lift, whatever its value (null included).
    if (FEATURE_KEY.test(k) || k.startsWith("feature_")) return false;
    if (v === null) return had?.limits?.[k] !== null;
    if (typeof v !== "number" || !isCapKey(appDef, k)) return false;
    if (v <= planTop(appDef, plan, k)) return false;
    const before = samePlan ? had?.limits?.[k] : undefined;
    return !(before === null || (typeof before === "number" && v <= before));
  });
}

/** Why a limit's value is wrong for its spec, or null: a non-negative number (an integer unless said), or null. */
function limitProblem(key: string, v: unknown, spec?: LimitSpec): string | null {
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    return `limits.${key}: a number, or null for no limit.`;
  }
  if (v < (spec?.min ?? 0)) return `limits.${key}: at least ${spec?.min ?? 0}.`;
  if ((spec?.type ?? "integer") === "integer" && !Number.isInteger(v)) {
    return `limits.${key}: a whole number.`;
  }
  return null;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** The refusal of a second license of an app for the same customer. */
const secondLicense = (had: License) =>
  new ZenithError(
    ZenithErrorCode.DUPLICATE_VALUE,
    `This customer already has a license of ${had.app} (${had.objectId}, ${had.status}): change that one.`,
    409,
  );
const refuse = (status: number, code: number, error: string) => json({ code, error }, status);

const DAY_MS = 24 * 3600_000;
/** The longest grace: past it, a license that is not paid is a gift. */
const MAX_GRACE_DAYS = 90;
/** When a license stops working: its end and its days of grace. */
const endOf = (l: Partial<License>): number =>
  l.expiresAt ? new Date(l.expiresAt).getTime() + (l.graceDays ?? 0) * DAY_MS : Infinity;

/** Until when a subscription is paid, by its mirror; undefined when the mirror does not say. */
function paidUntil(s: Record<string, unknown>, license: Partial<License>): string | undefined {
  const at = (v: unknown) => typeof v === "string" ? v : undefined;
  if (s.status === "active" || s.status === "trialing") return at(s.currentPeriodEnd);
  // Being collected, or never paid: until the period that is not paid started.
  if (!FINAL_STATUSES.includes(String(s.status))) return at(s.currentPeriodStart);
  const ended = at(s.endedAt) ?? new Date().toISOString();
  return license.expiresAt && license.expiresAt < ended ? license.expiresAt : ended;
}

/** Whether a license is in force now. */
export function inForce(l: License, now = Date.now()): boolean {
  if (l.status !== "active") return false;
  if (l.startsAt && new Date(l.startsAt).getTime() > now) return false;
  return endOf(l) > now;
}

/**
 * @barrits-trait ZenithLicenses
 * @barrits-summary ZenithLicenses
 * @barrits-provides licenses, licenses-gate, licenses-routes
 * @barrits-consumes db
 * @barrits-tags uses:tenant, uses:metering, uses:cache, uses:billing
 * @barrits-state apps
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const LicensesTrait = createTraitDescriptor({
  name: "ZenithLicenses",
  provides: ["licenses", "licenses-gate", "licenses-routes"],
  consumes: ["db"],
  // Customers come from keys that belong to one (core) or from multiTenant when it is on.
  tags: ["uses:tenant", "uses:metering", "uses:cache", "uses:billing"],
  state: ["apps"],
  runtimes: ["deno"],
  summary:
    "Licenses of micro-apps per customer: plans, limits, validity, suspension; enforced before every function and route of a licensed app.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const tenant = deps.traits["tenant"];
    const apps = MICRO_APPS;
    const cache = new Map<string, { license: License | null; at: number }>();

    const appOfFunction = (name: string): MicroApp | undefined => {
      for (const app of apps.values()) {
        const f = app.functions;
        if (typeof f === "string" ? name.startsWith(f) : Array.isArray(f) && f.includes(name)) {
          return app;
        }
      }
      return undefined;
    };
    const appOfPath = (pathname: string): MicroApp | undefined => {
      for (const app of apps.values()) {
        if (app.routes?.some((p) => pathUnder(pathname, p))) return app;
      }
      return undefined;
    };
    /** The micro-app a request belongs to, if any. */
    const appOf = (g: GateContext): MicroApp | undefined => {
      // An inbound route names its app (core/inbound.ts). An app nobody declared has no license to grant.
      if (g.route.app) return apps.get(g.route.app);
      return g.functionName
        ? appOfFunction(g.functionName)
        : appOfPath(new URL(g.req.url).pathname);
    };

    const strip = (d: Record<string, unknown> | null) => {
      if (!d) return null;
      const { ACL: _a, updatedAt: _u, ...rest } = d;
      return rest as unknown as License;
    };

    // ── Overrides of plans, and the shared generation that tells replicas to drop what they hold.
    let overrides = new Map<string, PlanOverride>();
    let overridesAt = -Infinity;
    let generation: unknown = null;
    let generationAt = -Infinity;
    // deno-lint-ignore no-explicit-any
    const shared = (): any => {
      const c = deps.traits["cache"];
      return c?.adapter ? c : null;
    };
    /** With an external cache: drops this process's copies when another replica wrote (checked every 2 s). */
    const followGeneration = async () => {
      const c = shared();
      if (!c || Date.now() - generationAt < GENERATION_CHECK_MS) return;
      generationAt = Date.now();
      try {
        const g = await c.get(LICENSES_GENERATION_KEY);
        if (g !== generation) {
          generation = g;
          cache.clear();
          overridesAt = -Infinity;
        }
      } catch (_e) {
        // Unreachable: the 30 s expiry still bounds what this process serves.
      }
    };
    const bumpGeneration = async () => {
      const c = shared();
      if (!c) return;
      try {
        generation = crypto.randomUUID();
        await c.set(LICENSES_GENERATION_KEY, generation, { ttlMs: 30 * 24 * 3600_000 });
      } catch (e) {
        console.warn(`[licenses] could not tell other replicas: ${(e as Error).message}`);
      }
    };
    const loadOverrides = async () => {
      await followGeneration();
      if (Date.now() - overridesAt < CACHE_MS) return overrides;
      const rows = await db.find(PLAN_OVERRIDE_CLASS, {}, { limit: 10_000 }) as PlanOverride[];
      overrides = new Map(rows.map((o) => [`${o.app}\0${o.plan}`, o]));
      overridesAt = Date.now();
      return overrides;
    };
    /** Whether `app` declares `plan` (own keys only: never `constructor` and friends). */
    const hasPlan = (app: string, plan: string) => {
      const p = apps.get(app)?.plans;
      return !!p && Object.hasOwn(p, plan);
    };
    /** A plan's limits now: as declared, then the operator's override (`null` lifts a cap). */
    const planLimits = (app: string, plan: string): LicenseLimits => ({
      ...(hasPlan(app, plan) ? apps.get(app)!.plans![plan] : {}),
      ...(overrides.get(`${app}\0${plan}`)?.limits ?? {}),
    });
    /** Every declared plan of an app, with the overrides applied. */
    const plans = async (app: string): Promise<Record<string, LicenseLimits>> => {
      await loadOverrides();
      const out: Record<string, LicenseLimits> = {};
      for (const plan of Object.keys(apps.get(app)?.plans ?? {})) out[plan] = planLimits(app, plan);
      return out;
    };

    /** The license in force of a customer for an app, or null. */
    const current = async (tenantId: string, app: string): Promise<License | null> => {
      // effective() reads the overrides this keeps fresh.
      await loadOverrides();
      const key = `${tenantId}\0${app}`;
      const hit = cache.get(key);
      let license: License | null;
      if (hit && Date.now() - hit.at < CACHE_MS) license = hit.license;
      else {
        const rows = (await db.find(LICENSE_CLASS, { tenantId, app }, { limit: 50 })).map(
          strip,
        ) as License[];
        license = rows.find((l) => inForce(l)) ?? rows.find((l) => l.status === "active") ?? null;
        cache.set(key, { license, at: Date.now() });
      }
      return license && inForce(license) ? license : null;
    };

    /**
     * Plan, override, then the license's own limits. An unlimited license reads every cap as null (Zenith's, the
     * app's `limitsSchema`, `max*`/`requests*` and any number a plan gives), never a `feature_*` flag (a flag of 1
     * grants a feature) nor the app's other keys.
     */
    const effective = (l: License): EffectiveLicense => {
      const limits: LicenseLimits = { ...planLimits(l.app, l.plan), ...(l.limits ?? {}) };
      if (l.unlimited) {
        const app = apps.get(l.app);
        for (const k of new Set([...Object.keys(limitsSchemaOf(app)), ...Object.keys(limits)])) {
          if (isCapKey(app, k)) limits[k] = null;
        }
      }
      return {
        app: l.app,
        plan: l.plan,
        status: l.status,
        limits,
        ...(l.unlimited ? { unlimited: true as const } : {}),
        ...(l.expiresAt ? { expiresAt: l.expiresAt } : {}),
        ...(l.expiresAt && new Date(l.expiresAt).getTime() <= Date.now()
          ? { graceUntil: new Date(endOf(l)).toISOString() }
          : {}),
      };
    };

    // deno-lint-ignore no-explicit-any
    const isMaster = (ctx: any) =>
      ctx.master === true || ctx.masterKey === true || (ctx.apiKey?.scopes ?? []).includes("*");

    const gate: RequestGate = {
      order: 100,
      async before(g) {
        const app = appOf(g);
        if (!app) return;
        g.ctx.microApp = app.id;
        // The customer's role as this app names it (tenantRoles). The tenant gate (order 10) already set the raw one.
        const p = g.ctx.principal;
        if (app.tenantRoles && p?.kind === "user" && typeof p.tenantRole === "string") {
          const raw = p.tenantRoleRaw ?? p.tenantRole;
          g.ctx.principal = {
            ...p,
            tenantRole: translateTenantRole(app, raw),
            tenantRoleRaw: raw,
          };
        }
        if (isMaster(g.ctx)) return;
        const tenantId = g.ctx.tenantId;
        const license = tenantId ? await current(tenantId, app.id) : null;
        if (!license) {
          return json({
            code: 119,
            error: `license required: ${app.id}`,
            reason: "license_required",
          }, 403);
        }
        g.ctx.license = effective(license);
      },
    };

    // Metering enforces the license's request quotas.
    const metering = deps.traits["metering"];
    metering?.setQuotaPolicy?.(
      async (q: { tenantId: string; microApp?: string; metric: string }) => {
        if (!q.microApp) return undefined;
        const l = await current(q.tenantId, q.microApp);
        const v = l ? effective(l).limits[q.metric] : undefined;
        return typeof v === "number" ? v : undefined;
      },
    );
    // A customer's cap on active keys or members: the largest of its licenses in force. One that lifts it (null: an
    // unlimited license, or an override) lifts it for the customer; a license whose plan says nothing adds no cap.
    const capOf = (key: "maxKeys" | "maxMembers") => async (tenantId: string) => {
      let max: number | undefined;
      for (const id of apps.keys()) {
        const l = await current(tenantId, id);
        const v = l ? effective(l).limits[key] : undefined;
        if (v === null) return undefined;
        if (typeof v === "number") max = Math.max(max ?? 0, v);
      }
      return max;
    };
    tenant?.setKeyLimit?.(capOf("maxKeys"));
    tenant?.setMemberLimit?.(capOf("maxMembers"));
    tenant?.addKeyPolicy?.(
      async (creator: Parameters<KeyPolicy>[0], req: Parameters<KeyPolicy>[1]) => {
        for (const app of apps.values()) {
          if (!app.keyPolicy) continue;
          const why = await app.keyPolicy(creator, req);
          if (typeof why === "string" && why) return why;
        }
        return undefined;
      },
    );

    const validate = (b: Record<string, unknown>, partial = false): string | null => {
      if (!partial || b.tenantId !== undefined) {
        if (typeof b.tenantId !== "string" || !b.tenantId) return "tenantId is required.";
      }
      if (!partial || b.app !== undefined) {
        if (typeof b.app !== "string" || !apps.has(b.app)) return "app: a declared micro-app.";
      }
      if (!partial || b.plan !== undefined) {
        if (typeof b.plan !== "string" || !b.plan) return "plan is required.";
        // A declared plan (own keys only): an unknown one would have no caps at all. An app that declares no plans
        // has no caps to escape, so any name is a label there.
        const declares = Object.keys(apps.get(String(b.app))?.plans ?? {}).length > 0;
        if (typeof b.app === "string" && declares && !hasPlan(b.app, b.plan)) {
          return `plan: one of ${b.app}'s declared plans (${
            Object.keys(apps.get(b.app)?.plans ?? {}).join(", ")
          }).`;
        }
      }
      if (
        b.status !== undefined && !["active", "suspended", "revoked"].includes(String(b.status))
      ) {
        return "status: active, suspended or revoked.";
      }
      for (const k of ["startsAt", "expiresAt"]) {
        if (b[k] !== undefined && b[k] !== null && isNaN(Date.parse(String(b[k])))) {
          return `${k}: an ISO date.`;
        }
      }
      if (b.limits !== undefined) {
        if (!b.limits || typeof b.limits !== "object" || Array.isArray(b.limits)) {
          return "limits: an object.";
        }
        // A cap (Zenith's, the schema's, max*/requests*, or a number in a plan): a finite number or null. Anything
        // else only if the app declares it: an app reads a non-number as no limit.
        const app = apps.get(String(b.app ?? ""));
        const schema = limitsSchemaOf(app);
        for (const [k, v] of Object.entries(b.limits as Record<string, unknown>)) {
          if (!LIMIT_KEY.test(k)) return `limits.${k}: not a limit name.`;
          if (FEATURE_KEY.test(k)) {
            if (
              v !== null && typeof v !== "boolean" && (typeof v !== "number" || !Number.isFinite(v))
            ) {
              return `limits.${k}: a feature flag: a number (1 grants, 0 removes), true or false.`;
            }
            continue;
          }
          if (v === null || isCapKey(app, k)) {
            const why = limitProblem(k, v, schema[k]);
            if (why) return why;
          } else if (!declaredKey(app, k)) {
            return `limits.${k}: not a limit of ${b.app}.`;
          }
        }
      }
      const g = b.graceDays;
      if (
        g !== undefined && g !== null &&
        (!Number.isInteger(g) || Number(g) < 0 || Number(g) > MAX_GRACE_DAYS)
      ) return `graceDays: a whole number, ${MAX_GRACE_DAYS} at most.`;
      if (b.unlimited !== undefined && typeof b.unlimited !== "boolean") {
        return "unlimited: true or false.";
      }
      return null;
    };
    const billing = deps.traits["billing"];
    /** What following a subscription changes in a license that `b` changes, or why it cannot. */
    const following = async (
      b: Record<string, unknown>,
      existing?: License | null,
    ): Promise<{ why?: string; expiresAt?: string }> => {
      const id = b.subscriptionId === undefined ? existing?.subscriptionId : b.subscriptionId;
      if (id === undefined || id === null) return {};
      if (b.expiresAt !== undefined) {
        return { why: "expiresAt: it follows the subscription that pays for the license." };
      }
      if (b.subscriptionId === undefined) return {};
      const s = typeof id === "string" && id ? await billing?.subscription?.(id) : null;
      if (!s) return { why: "subscriptionId: one of the app's subscriptions." };
      if (FINAL_STATUSES.includes(s.status)) return { why: "subscriptionId: it is over." };
      return { expiresAt: paidUntil(s, {}) };
    };

    /** One line of the admin audit (event.dataset zenith.admin), as admin.trait.ts writes them. */
    const audit = (action: string, fields: Record<string, unknown>) =>
      console.log(JSON.stringify({
        "@timestamp": new Date().toISOString(),
        "log.level": "info",
        "event.kind": "event",
        "event.category": "configuration",
        "event.dataset": "zenith.admin",
        "event.action": action,
        ...fields,
      }));
    // deno-lint-ignore no-explicit-any
    const actorOf = (ctx: any) => ctx?.adminUserId ?? ctx?.auth?.userId ?? "master";

    /**
     * Active licenses on an app's plan, counted by the database: who a plan change reaches. It may include some that
     * have not started or have expired; a customer has one license per app.
     */
    const affected = async (app: string, plan: string): Promise<number> =>
      typeof db.count === "function"
        ? await db.count(LICENSE_CLASS, { app, plan, status: "active" })
        : (await db.find(LICENSE_CLASS, { app, plan, status: "active" }, { limit: 10_000 }))
          .length;
    /** What an audit line shows of a license: never more than these fields. */
    const shown = (l: Partial<License> | null | undefined) =>
      l
        ? {
          plan: l.plan ?? null,
          limits: l.limits ?? {},
          unlimited: !!l.unlimited,
          status: l.status ?? null,
          startsAt: l.startsAt ?? null,
          expiresAt: l.expiresAt ?? null,
          graceDays: l.graceDays ?? null,
          subscriptionId: l.subscriptionId ?? null,
        }
        : null;

    /** One change at a time to the licenses of a customer for an app, on any replica. */
    const alone = <T>(tenantId: string, app: string, fn: () => Promise<T>): Promise<T> =>
      inTurn(
        db,
        `licenses\0${tenantId}\0${app}`,
        "This customer's license is being changed right now. Try again.",
        fn,
      );
    /** The licenses of a customer for an app that are not revoked. */
    const standing = async (tenantId: string, app: string): Promise<License[]> =>
      (await db.find(
        LICENSE_CLASS,
        { tenantId, app, status: { $ne: "revoked" } },
        { limit: 1000 },
      )).map(strip) as License[];
    /** Withdraws the customer's other licenses of the app: any of them in force would keep the access. */
    const withdrawOthers = async (l: License, status: License["status"], by: string) => {
      for (const other of await standing(l.tenantId, l.app)) {
        if (other.objectId === l.objectId || other.status === status) continue;
        await db.update(LICENSE_CLASS, other.objectId, { status });
        audit("licenses.update", {
          "user.id": by,
          "zenith.license": { id: other.objectId, tenantId: l.tenantId, app: l.app },
          "zenith.before": shown(other),
          "zenith.after": { ...shown(other), status },
        });
      }
    };

    const forget = async (tenantId?: string, app?: string) => {
      if (tenantId && app) cache.delete(`${tenantId}\0${app}`);
      else if (tenantId) {
        for (const k of cache.keys()) if (k.startsWith(`${tenantId}\0`)) cache.delete(k);
      } else {
        cache.clear();
        overridesAt = -Infinity;
      }
      await bumpGeneration();
    };

    /** A plan as the operator sees it: declared, override, resolved, and who holds it. */
    const planView = async (app: string, plan: string) => {
      await loadOverrides();
      return {
        app,
        plan,
        declared: hasPlan(app, plan) ? apps.get(app)!.plans![plan] : {},
        override: overrides.get(`${app}\0${plan}`)?.limits ?? null,
        limits: planLimits(app, plan),
        affected: await affected(app, plan),
      };
    };
    /** Why a plan override is wrong, or null: a declared plan, and the app's limits as numbers or null. */
    const overrideProblem = (app: string, plan: string, limits: unknown): string | null => {
      const a = apps.get(app);
      if (!a || !hasPlan(app, plan)) return `plan: one of ${app}'s declared plans.`;
      if (!limits || typeof limits !== "object" || Array.isArray(limits)) {
        return "limits: an object.";
      }
      const schema = limitsSchemaOf(a);
      for (const [k, v] of Object.entries(limits as Record<string, unknown>)) {
        if (!Object.hasOwn(schema, k)) {
          return `limits.${k}: not a limit of ${app} (${Object.keys(schema).join(", ")}).`;
        }
        const why = limitProblem(k, v, schema[k]);
        if (why) return why;
      }
      return null;
    };
    /** Sets (or, with no field, removes) a plan's override; the plan before and after. */
    const setPlan = async (
      app: string,
      plan: string,
      limits: Record<string, number | null> | null,
      by: string,
    ) => {
      const before = await planView(app, plan);
      const row = await db.findOne(PLAN_OVERRIDE_CLASS, { app, plan });
      if (!limits || !Object.keys(limits).length) {
        if (row) await db.delete(PLAN_OVERRIDE_CLASS, row.objectId);
      } else {
        const data = { app, plan, limits, updatedBy: by };
        if (row) await db.update(PLAN_OVERRIDE_CLASS, row.objectId, data);
        else await db.create(PLAN_OVERRIDE_CLASS, data);
      }
      await forget();
      const after = await planView(app, plan);
      audit(limits && Object.keys(limits).length ? "plans.set" : "plans.reset", {
        "user.id": by,
        "zenith.plan": { app, plan },
        "zenith.before": before.override,
        "zenith.after": after.override,
        "zenith.affected": after.affected,
      });
      return { ...after, before: before.override };
    };

    /**
     * Creates or changes a customer's license of an app (the one in force, else the newest); the license as stored.
     * Suspending or revoking reaches every license the customer has of the app. `by` is who asked
     * (audited, with `fn`, the calling function); lifting a cap needs `allowLift`, as `plans:manage` does in `/admin`.
     */
    const set = (tenantId: string, app: string, patch: LicensePatch, opts: SetOptions) =>
      alone(tenantId, app, () => setAlone(tenantId, app, patch, opts)).then(async (out) => {
        // It may have changed while it was being linked.
        if (patch.subscriptionId) await follow(patch.subscriptionId);
        return out;
      });
    const setAlone = async (
      tenantId: string,
      app: string,
      patch: LicensePatch,
      opts: SetOptions,
    ) => {
      if (!opts || typeof opts.by !== "string" || !opts.by) {
        throw new Error(
          "Zen.Licenses.set: { by } is required: who asks for the change, for the audit.",
        );
      }
      const why = validate({ ...patch, tenantId, app }, true);
      if (why) throw new Error(`Zen.Licenses.set: ${why}`);
      const rows = (await db.find(LICENSE_CLASS, { tenantId, app }, { limit: 50 })).map(
        strip,
      ) as License[];
      rows.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
      const existing = rows.find((l) => inForce(l)) ??
        rows.find((l) => l.status !== "revoked") ?? rows[0];
      if (!opts.allowLift && grantsUnlimited(patch, existing ?? null, apps.get(app))) {
        throw new Error(
          "Zen.Licenses.set: this lifts a cap (unlimited, null, or above every declared plan): pass { allowLift: true } after checking who asks.",
        );
      }
      const paid = await following({ ...patch }, existing);
      if (paid.why) throw new Error(`Zen.Licenses.set: ${paid.why}`);
      if (paid.expiresAt) patch = { ...patch, expiresAt: paid.expiresAt };
      const dates = (k: "startsAt" | "expiresAt") =>
        patch[k] === undefined
          ? {}
          : { [k]: patch[k] === null ? null : new Date(patch[k]!).toISOString() };
      let out: License;
      if (existing?.objectId) {
        const changes: Record<string, unknown> = { ...dates("startsAt"), ...dates("expiresAt") };
        for (const k of FIELDS) {
          if (patch[k] !== undefined) changes[k] = patch[k];
        }
        await db.update(LICENSE_CLASS, existing.objectId, changes);
        out = strip(await db.read(LICENSE_CLASS, existing.objectId))!;
        if (patch.status && patch.status !== "active") {
          await withdrawOthers(out, patch.status, opts.by);
        }
      } else {
        if (!patch.plan) throw new Error("Zen.Licenses.set: plan is required for a new license.");
        const license: License = {
          tenantId,
          app,
          plan: patch.plan,
          limits: patch.limits ?? {},
          ...(patch.unlimited ? { unlimited: true } : {}),
          status: patch.status ?? "active",
          ...(patch.startsAt ? { startsAt: new Date(patch.startsAt).toISOString() } : {}),
          ...(patch.expiresAt ? { expiresAt: new Date(patch.expiresAt).toISOString() } : {}),
          ...(patch.graceDays ? { graceDays: patch.graceDays } : {}),
          ...(patch.subscriptionId ? { subscriptionId: patch.subscriptionId } : {}),
          createdAt: new Date().toISOString(),
        };
        const created = await db.create(LICENSE_CLASS, license);
        out = { ...license, objectId: created?.objectId };
      }
      audit("licenses.set", {
        "user.id": opts.by,
        "zenith.function": opts.fn ?? null,
        "zenith.license": { id: out.objectId, tenantId, app },
        "zenith.before": shown(existing),
        "zenith.after": shown(out),
      });
      await forget(tenantId, app);
      return out;
    };
    /** A subscription changed: the licenses it pays for end where what is paid does. */
    const follow = async (subscriptionId: string) => {
      const paidBy = { subscriptionId, status: { $ne: "revoked" } };
      for (const { tenantId, app } of await db.find(LICENSE_CLASS, paidBy, { limit: 1000 })) {
        await alone(tenantId, app, async () => {
          // Both read inside the turn: of two events at once, the last one to write has seen the newest.
          const s = await billing.subscription(subscriptionId);
          for (const l of await standing(tenantId, app)) {
            const expiresAt = l.subscriptionId === subscriptionId && s && paidUntil(s, l);
            if (!expiresAt || expiresAt === l.expiresAt) continue;
            await db.update(LICENSE_CLASS, l.objectId, { expiresAt });
            audit("licenses.renew", {
              "user.id": "billing",
              "zenith.license": { id: l.objectId, tenantId, app },
              "zenith.before": shown(l),
              "zenith.after": shown({ ...l, expiresAt }),
            });
          }
        });
        await forget(tenantId, app);
      }
    };
    billing?.onSubscription?.(follow);
    const body = async (req: Request) => {
      try {
        return (await req.json()) ?? {};
      } catch (_e) {
        return {};
      }
    };

    const api = {
      /** Declares a micro-app (Zen.Apps.define). Declaring the same id again replaces it. */
      defineApp: (app: MicroApp) => ZenApps.define(app),
      /** The declared apps, with their limits schema and their plans as they read now (overrides applied). */
      listApps: async () => {
        await loadOverrides();
        return [...apps.values()].map(({ keyPolicy: _k, ...a }) => {
          const resolved: Record<string, LicenseLimits> = {};
          const changed: Record<string, Record<string, number | null>> = {};
          for (const plan of Object.keys(a.plans ?? {})) {
            resolved[plan] = planLimits(a.id, plan);
            const o = overrides.get(`${a.id}\0${plan}`);
            if (o) changed[plan] = o.limits;
          }
          return {
            ...a,
            limitsSchema: limitsSchemaOf(a),
            plans: resolved,
            declaredPlans: a.plans ?? {},
            overrides: changed,
          };
        });
      },
      current,
      effective,
      plans,
      planView,
      setPlan,
      set,
      appOfFunction,
      /** A customer was deleted: its licenses are kept, revoked. */
      endTenant: async (tenantId: string, by: string) => {
        for (;;) {
          const rows = await db.find(
            LICENSE_CLASS,
            { tenantId, status: { $ne: "revoked" } },
            { limit: 200 },
          );
          if (!rows.length) break;
          for (const l of rows) {
            await db.update(LICENSE_CLASS, l.objectId, { status: "revoked" });
            audit("licenses.update", {
              "user.id": by,
              "zenith.license": { id: l.objectId, tenantId, app: l.app },
              "zenith.before": shown(l as License),
              "zenith.after": { ...shown(l as License), status: "revoked" },
            });
          }
        }
        await forget(tenantId);
      },
      /** A license by id, as stored, or null. */
      byId: async (id: string): Promise<License | null> =>
        strip(await db.read(LICENSE_CLASS, id).catch(() => null)),
      /** Drops cached licenses (one customer's, one license, or all and the plans), here and, with REDIS_URI, in every replica. */
      invalidate: (tenantId?: string, app?: string) => forget(tenantId, app),
      /** Indexes of `_License` and `_PlanOverride`, once the database is connected (core/lifecycle.ts). */
      startBackground: () =>
        ensureIndexes(db, "licenses", [
          [LICENSE_CLASS, { tenantId: 1, app: 1 }],
          [LICENSE_CLASS, { app: 1, plan: 1, status: 1 }],
          [LICENSE_CLASS, { subscriptionId: 1 }],
          [PLAN_OVERRIDE_CLASS, { app: 1, plan: 1 }],
        ]),
      /** The gate's check for a function run outside the router (mcp): the refusal, or nothing. */
      check: (g: GateContext) => gate.before!(g),
    };

    const idParam = { name: "id", in: "path", required: true, schema: { type: "string" } };
    const appParam = { name: "app", in: "path", required: true, schema: { type: "string" } };
    const planParam = { name: "plan", in: "path", required: true, schema: { type: "string" } };
    const routes = [
      {
        method: "GET" as const,
        path: "/licenses/apps",
        readOnly: true,
        _openapi: {
          tag: "Licenses",
          summary: "Lista las micro-apps declaradas y sus planes",
          description:
            "Con limitsSchema (los límites que se pueden fijar), plans (con los cambios del operador), declaredPlans y overrides.",
        },
        handler: async () => json({ results: await api.listApps() }),
      },
      {
        method: "GET" as const,
        path: "/plans/:app/:plan",
        readOnly: true,
        _openapi: {
          tag: "Licenses",
          summary: "Lee un plan: declarado, cambio del operador, efectivo y clientes afectados",
          parameters: [appParam, planParam],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (_req: Request, ctx: any) => {
          const { app, plan } = ctx.params;
          if (!hasPlan(app, plan)) return refuse(404, 101, "Plan not found.");
          return json(await planView(app, plan));
        },
      },
      {
        method: "PUT" as const,
        path: "/plans/:app/:plan",
        _openapi: {
          tag: "Licenses",
          summary: "Cambia los límites de un plan",
          description:
            "{ limits }: por límite, un número o null (sin límite); el que falta hereda lo declarado. Sustituye el cambio anterior entero y alcanza a todos los clientes del plan en 30 s como mucho.",
          parameters: [appParam, planParam],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const { app, plan } = ctx.params;
          const b = await body(req);
          if (!hasPlan(app, plan)) return refuse(404, 101, "Plan not found.");
          const why = overrideProblem(app, plan, b.limits);
          if (why) return refuse(400, 142, why);
          return json(await setPlan(app, plan, b.limits, actorOf(ctx)));
        },
      },
      {
        method: "DELETE" as const,
        path: "/plans/:app/:plan",
        _openapi: {
          tag: "Licenses",
          summary: "Devuelve un plan a lo declarado",
          parameters: [appParam, planParam],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (_req: Request, ctx: any) => {
          const { app, plan } = ctx.params;
          if (!hasPlan(app, plan)) return refuse(404, 101, "Plan not found.");
          return json(await setPlan(app, plan, null, actorOf(ctx)));
        },
      },
      {
        method: "GET" as const,
        path: "/licenses",
        readOnly: true,
        _openapi: {
          tag: "Licenses",
          summary: "Lista las licencias",
          parameters: [
            { name: "tenantId", in: "query", schema: { type: "string" } },
            { name: "app", in: "query", schema: { type: "string" } },
            { name: "status", in: "query", schema: { type: "string" } },
            ...PAGE_PARAMS,
          ],
        },
        handler: async (req: Request) => {
          const q = new URL(req.url).searchParams;
          const where: Record<string, unknown> = {};
          for (const k of ["tenantId", "app", "status"]) if (q.get(k)) where[k] = q.get(k);
          const { limit, skip } = clientPaging(q.get("limit") ?? 1000, q.get("skip") ?? 0);
          const found = limit
            ? await db.find(LICENSE_CLASS, where, { limit, skip, order: "tenantId,app" })
            : [];
          return json({
            results: found.map(strip),
            names: await tenant?.names?.(found.map((l: License) => l.tenantId)) ?? {},
            ...(q.get("count") === "1" ? { count: await db.count(LICENSE_CLASS, where) } : {}),
          });
        },
      },
      {
        method: "POST" as const,
        path: "/licenses",
        _openapi: {
          tag: "Licenses",
          summary: "Crea una licencia",
          description:
            "tenantId, app, plan, y opcionalmente limits (un número o null por límite), unlimited, status, startsAt, expiresAt, graceDays (días que sigue valiendo después de caducar) y subscriptionId (la suscripción que la paga: expiresAt sigue lo cobrado). Una por cliente y aplicación: si ya tiene una sin revocar, 409.",
        },
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const b = await body(req);
          const why = validate(b);
          if (why) return refuse(400, 142, why);
          if (tenant && !(await tenant.getTenant(b.tenantId))) {
            return refuse(404, 101, "Tenant not found.");
          }
          const paid = await following(b);
          if (paid.why) return refuse(400, 142, paid.why);
          const expiresAt = paid.expiresAt ?? b.expiresAt;
          const license: License = {
            tenantId: b.tenantId,
            app: b.app,
            plan: b.plan,
            limits: b.limits ?? {},
            ...(b.unlimited === true ? { unlimited: true } : {}),
            status: b.status ?? "active",
            ...(b.startsAt ? { startsAt: new Date(b.startsAt).toISOString() } : {}),
            ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
            ...(b.graceDays ? { graceDays: b.graceDays } : {}),
            ...(b.subscriptionId ? { subscriptionId: b.subscriptionId } : {}),
            createdAt: new Date().toISOString(),
          };
          const created = await alone(b.tenantId, b.app, async () => {
            const [had] = await standing(b.tenantId, b.app);
            if (had && license.status !== "revoked") throw secondLicense(had);
            return await db.create(LICENSE_CLASS, license);
          });
          audit(license.unlimited ? "licenses.unlimited" : "licenses.create", {
            "user.id": actorOf(ctx),
            "zenith.license": { id: created?.objectId, tenantId: b.tenantId, app: b.app },
            "zenith.before": null,
            "zenith.after": shown(license),
          });
          await forget(b.tenantId, b.app);
          if (license.subscriptionId) await follow(license.subscriptionId);
          return json({ ...license, objectId: created?.objectId }, 201);
        },
      },
      {
        method: "PUT" as const,
        path: "/licenses/:id",
        _openapi: {
          tag: "Licenses",
          summary: "Cambia una licencia",
          description:
            "plan, limits, unlimited, status (active, suspended, revoked), startsAt, expiresAt, graceDays y subscriptionId. Con una suscripción, expiresAt no se cambia a mano. Suspender o revocar alcanza a todas las del cliente para esa aplicación. Efecto en 30 s como mucho.",
          parameters: [idParam],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const existing = strip(await db.read(LICENSE_CLASS, ctx.params.id));
          if (!existing) return refuse(404, 101, "License not found.");
          const b = await body(req);
          delete b.tenantId;
          const why = validate({ ...b, app: existing.app }, true);
          delete b.app;
          if (why) return refuse(400, 142, why);
          const paid = await following(b, existing);
          if (paid.why) return refuse(400, 142, paid.why);
          const patch: Record<string, unknown> = {};
          for (const k of FIELDS) {
            if (b[k] !== undefined) patch[k] = b[k];
          }
          for (const k of ["startsAt", "expiresAt"]) {
            if (b[k] !== undefined) patch[k] = b[k] === null ? null : new Date(b[k]).toISOString();
          }
          if (paid.expiresAt) patch.expiresAt = paid.expiresAt;
          await alone(existing.tenantId, existing.app, async () => {
            if (patch.status && patch.status !== "revoked" && existing.status === "revoked") {
              const [had] = await standing(existing.tenantId, existing.app);
              if (had && had.objectId !== existing.objectId) throw secondLicense(had);
            }
            await db.update(LICENSE_CLASS, ctx.params.id, patch);
            if (patch.status === "suspended" || patch.status === "revoked") {
              await withdrawOthers(existing, patch.status, actorOf(ctx));
            }
          });
          if (typeof b.subscriptionId === "string") await follow(b.subscriptionId);
          const after = strip(await db.read(LICENSE_CLASS, ctx.params.id));
          const flipped = b.unlimited !== undefined && b.unlimited !== !!existing.unlimited;
          audit(
            flipped ? (b.unlimited ? "licenses.unlimited" : "licenses.limited") : "licenses.update",
            {
              "user.id": actorOf(ctx),
              "zenith.license": {
                id: ctx.params.id,
                tenantId: existing.tenantId,
                app: existing.app,
              },
              "zenith.before": shown(existing),
              "zenith.after": shown(after),
            },
          );
          await forget(existing.tenantId, existing.app);
          return json(after);
        },
      },
      {
        method: "GET" as const,
        path: "/t/:tenantId/licenses",
        readOnly: false,
        access: "public" as const,
        _openapi: {
          tag: "Licenses",
          summary: "Licencias de un cliente",
          description:
            "Las suyas, con el plan y los límites efectivos. Con una key, un miembro o un token del cliente.",
          parameters: [{
            name: "tenantId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (_req: Request, ctx: any) => {
          const tenantId = ctx.params.tenantId;
          // The tenant gate already checked that the caller belongs to this customer.
          if (ctx.tenantId !== tenantId && !isMaster(ctx)) {
            return refuse(
              ctx.principal ? 403 : 401,
              ctx.principal ? 119 : 209,
              "This tenant's credential is required.",
            );
          }
          const out = [];
          for (const id of apps.keys()) {
            const l = await current(tenantId, id);
            if (l) out.push(effective(l));
          }
          return json({ results: out });
        },
      },
    ];

    const limits = {
      type: "object" as const,
      additionalProperties: {
        type: ["number" as const, "string" as const, "boolean" as const, "null" as const],
      },
      description: "Cada límite con su número (null lo quita) y los ajustes propios de la app",
    };
    const when = {
      type: ["string" as const, "null" as const],
      format: "date-time",
      description: "null la quita",
    };
    const license = {
      limits,
      unlimited: "boolean",
      status: oneOf(["active", "suspended", "revoked"]),
      startsAt: when,
      expiresAt: when,
      graceDays: "integer? Días que sigue valiendo después de expiresAt (90 como mucho)",
      subscriptionId: "string? La suscripción que la paga; null deja de seguirla",
    };
    describeBodies(routes, {
      "PUT /plans/:app/:plan": object({ limits }, { required: ["limits"] }),
      "POST /licenses": object({
        tenantId: "string!",
        app: "string!",
        plan: "string!",
        ...license,
      }),
      "PUT /licenses/:id": object({ plan: "string", ...license }),
    });

    const granted = object({
      objectId: "string!",
      tenantId: "string!",
      app: "string!",
      plan: "string!",
      ...license,
      createdAt: "date",
    });
    const ownLimits: OpenApiSchema = { ...limits, type: ["object", "null"] };
    const plan = {
      app: "string!",
      plan: "string!",
      declared: ownLimits,
      override: ownLimits,
      limits,
      affected: "integer! Licencias activas con este plan",
    };
    const changed = object({ ...plan, before: ownLimits });
    describeAnswers(routes, {
      "GET /licenses/apps": results(object({
        id: "string!",
        functions: "any",
        limitsSchema: "object",
        plans: "object Los límites que valen en cada plan",
        declaredPlans: "object Los que declara la aplicación",
        overrides: "object Los cambiados con PUT /plans/:app/:plan",
      }, { additionalProperties: true })),
      "GET /plans/:app/:plan": object(plan),
      "PUT /plans/:app/:plan": changed,
      "DELETE /plans/:app/:plan": changed,
      "GET /licenses": results(granted, {
        names: mapOf({ type: "string" }, "El nombre de cada cliente"),
        count: "integer Con count=1",
      }),
      "POST /licenses": { 201: granted },
      "PUT /licenses/:id": granted,
      "GET /t/:tenantId/licenses": results(object({
        app: "string!",
        plan: "string!",
        status: "string!",
        limits,
        unlimited: "boolean",
        expiresAt: "date",
        graceUntil: "date Pasada la caducidad: hasta cuándo sigue valiendo",
      })),
    });

    return { licenses: api, "licenses-gate": gate, "licenses-routes": routes };
  },
});
