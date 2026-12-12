/**
 * Licenses of micro-apps per customer (ADR-022): "customer X may use Memory on plan starter until June".
 *
 * - **A micro-app** is declared once (`Zen.Apps.define`, or `licenses.defineApp`): its id, the Cloud Code
 *   functions and route prefixes that belong to it, its plans with their limits, and optionally a `keyPolicy` for
 *   customers' own keys.
 * - **A license** is a `_License`: customer, app, plan, limits that override the plan field by field, status
 *   (`active`, `suspended`, `revoked`) and validity (`startsAt`, `expiresAt`).
 * - **The gate** (`licenses-gate`, order 100) runs before every function and route of a micro-app: without an
 *   active, current license of the request's customer it answers 403 (code 119, `license required: <app>`). Master
 *   access passes. It leaves `ctx.microApp` and `ctx.license` (plan and effective limits) for metering and Cloud
 *   Code (`request.license`), and translates the user's `principal.tenantRole` with the app's `tenantRoles`
 *   (the stored role stays in `principal.tenantRoleRaw`).
 * - **Quotas:** with the metering piece on, `requestsPerMonth` and `requestsPerMinute` of the license are enforced
 *   there. Other limits (`maxRecords`, `maxBytes`…) are the micro-app's to apply, reading `request.license`.
 * - **Keys:** a customer's cap on active keys is the largest `maxKeys` of its active licenses.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ensureIndexes, type GateContext, type RequestGate } from "../../core/gates.ts";
import type { KeyPolicy } from "../tenant/tenant.trait.ts";
import {
  type LicenseLimits,
  MICRO_APPS,
  type MicroApp,
  pathUnder,
  translateTenantRole,
  ZenApps,
} from "../../core/micro-apps.ts";
export type { LicenseLimits, MicroApp };

export const LICENSE_CLASS = "_License";

export interface License {
  objectId?: string;
  tenantId: string;
  app: string;
  plan: string;
  limits?: LicenseLimits;
  status: "active" | "suspended" | "revoked";
  startsAt?: string;
  expiresAt?: string;
  createdAt?: string;
}

/** What a request of a licensed micro-app sees (`ctx.license`, `request.license`). */
export interface EffectiveLicense {
  app: string;
  plan: string;
  status: License["status"];
  limits: LicenseLimits;
  expiresAt?: string;
}

const CACHE_MS = 30_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, code: number, error: string) => json({ code, error }, status);

/** Whether a license is in force now. */
export function inForce(l: License, now = Date.now()): boolean {
  if (l.status !== "active") return false;
  if (l.startsAt && new Date(l.startsAt).getTime() > now) return false;
  if (l.expiresAt && new Date(l.expiresAt).getTime() <= now) return false;
  return true;
}

/**
 * @barrits-trait ZenithLicenses
 * @barrits-summary ZenithLicenses
 * @barrits-provides licenses, licenses-gate, licenses-routes
 * @barrits-consumes db
 * @barrits-tags uses:tenant, uses:metering
 * @barrits-state apps
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const LicensesTrait = createTraitDescriptor({
  name: "ZenithLicenses",
  provides: ["licenses", "licenses-gate", "licenses-routes"],
  consumes: ["db"],
  // Customers come from keys that belong to one (core) or from multiTenant when it is on.
  tags: ["uses:tenant", "uses:metering"],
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

    /** The license in force of a customer for an app, or null. */
    const current = async (tenantId: string, app: string): Promise<License | null> => {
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

    const effective = (l: License): EffectiveLicense => ({
      app: l.app,
      plan: l.plan,
      status: l.status,
      limits: { ...(apps.get(l.app)?.plans?.[l.plan] ?? {}), ...(l.limits ?? {}) },
      ...(l.expiresAt ? { expiresAt: l.expiresAt } : {}),
    });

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
        if (!license) return refuse(403, 119, `license required: ${app.id}`);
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
    // A customer's cap on active keys: the largest maxKeys of its licenses in force.
    tenant?.setKeyLimit?.(async (tenantId: string) => {
      let max: number | undefined;
      for (const id of apps.keys()) {
        const l = await current(tenantId, id);
        const v = l ? effective(l).limits.maxKeys : undefined;
        if (typeof v === "number") max = Math.max(max ?? 0, v);
      }
      return max;
    });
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
      if (b.limits !== undefined && (typeof b.limits !== "object" || Array.isArray(b.limits))) {
        return "limits: an object.";
      }
      return null;
    };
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
      listApps: () => [...apps.values()].map(({ keyPolicy: _k, ...a }) => a),
      current,
      effective,
      appOfFunction,
      invalidate: () => cache.clear(),
      /** Indexes of `_License`, once the database is connected (core/lifecycle.ts). */
      startBackground: () =>
        ensureIndexes(db, "licenses", [[LICENSE_CLASS, { tenantId: 1, app: 1 }]]),
      /** The gate's check for a function run outside the router (mcp): the refusal, or nothing. */
      check: (g: GateContext) => gate.before!(g),
    };

    const idParam = { name: "id", in: "path", required: true, schema: { type: "string" } };
    const routes = [
      {
        method: "GET" as const,
        path: "/licenses/apps",
        _openapi: { tag: "Licenses", summary: "Lista las micro-apps declaradas y sus planes" },
        handler: () => json({ results: api.listApps() }),
      },
      {
        method: "GET" as const,
        path: "/licenses",
        _openapi: {
          tag: "Licenses",
          summary: "Lista las licencias",
          parameters: [
            { name: "tenantId", in: "query", schema: { type: "string" } },
            { name: "app", in: "query", schema: { type: "string" } },
          ],
        },
        handler: async (req: Request) => {
          const q = new URL(req.url).searchParams;
          const where: Record<string, unknown> = {};
          for (const k of ["tenantId", "app"]) if (q.get(k)) where[k] = q.get(k);
          return json({
            results: (await db.find(LICENSE_CLASS, where, { limit: 1000 })).map(strip),
          });
        },
      },
      {
        method: "POST" as const,
        path: "/licenses",
        _openapi: {
          tag: "Licenses",
          summary: "Crea una licencia",
          description: "tenantId, app, plan, y opcionalmente limits, status, startsAt y expiresAt.",
        },
        handler: async (req: Request) => {
          const b = await body(req);
          const why = validate(b);
          if (why) return refuse(400, 142, why);
          if (tenant && !(await tenant.getTenant(b.tenantId))) {
            return refuse(404, 101, "Tenant not found.");
          }
          const license: License = {
            tenantId: b.tenantId,
            app: b.app,
            plan: b.plan,
            limits: b.limits ?? {},
            status: b.status ?? "active",
            ...(b.startsAt ? { startsAt: new Date(b.startsAt).toISOString() } : {}),
            ...(b.expiresAt ? { expiresAt: new Date(b.expiresAt).toISOString() } : {}),
            createdAt: new Date().toISOString(),
          };
          const created = await db.create(LICENSE_CLASS, license);
          cache.delete(`${b.tenantId}\0${b.app}`);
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
            "plan, limits, status (active, suspended, revoked), startsAt y expiresAt. Efecto en 30 s como mucho.",
          parameters: [idParam],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const existing = strip(await db.read(LICENSE_CLASS, ctx.params.id));
          if (!existing) return refuse(404, 101, "License not found.");
          const b = await body(req);
          delete b.tenantId;
          delete b.app;
          const why = validate(b, true);
          if (why) return refuse(400, 142, why);
          const patch: Record<string, unknown> = {};
          for (const k of ["plan", "limits", "status"]) if (b[k] !== undefined) patch[k] = b[k];
          for (const k of ["startsAt", "expiresAt"]) {
            if (b[k] !== undefined) patch[k] = b[k] === null ? null : new Date(b[k]).toISOString();
          }
          await db.update(LICENSE_CLASS, ctx.params.id, patch);
          cache.delete(`${existing.tenantId}\0${existing.app}`);
          return json(strip(await db.read(LICENSE_CLASS, ctx.params.id)));
        },
      },
      {
        method: "GET" as const,
        path: "/t/:tenantId/licenses",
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

    return { licenses: api, "licenses-gate": gate, "licenses-routes": routes };
  },
});
