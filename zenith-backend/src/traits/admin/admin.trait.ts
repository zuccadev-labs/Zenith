/**
 * @module @zenith/traits/admin
 *
 * Administration for the operator's own people, from a browser session (ADR-023). The tenant, license and metering
 * routes are master-only, and in production the master key never crosses the network; a dashboard signed in as a
 * user could not manage anything. This piece republishes a fixed list of those routes under `/admin/…` for users
 * holding the admin role:
 *
 * - **Who.** A user session whose roles include `admin.role` (`superadmin` by default). API keys are refused (the
 *   routes are `user` without a scope), so a leaked key never reaches them. Role membership is `_Role`, which only
 *   the master key writes.
 * - **From where.** `admin.allowedIps`, when set, limits the callers' addresses (the pipeline's client address, so
 *   behind `trustedProxies` the real client).
 * - **What.** Only the routes in {@link ADMIN_ROUTES}: customers and their members, licenses and the micro-app
 *   catalogue, usage, and reading users. Not schemas, API keys, hooks, config, Cloud Code or shell. Each call runs
 *   the original route's handler with master rights, so the rules stay in one place.
 * - **Audit.** Every call is a JSON line (`event.dataset: zenith.admin`) with the user, the route and the outcome.
 *
 * Each target piece must be on: a route whose piece is off answers 404.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { ipAllowed } from "../../core/net.ts";

export interface AdminConfig {
  /** The `_Role` name that opens `/admin/…`. Default `superadmin`. */
  readonly role?: string;
  /** IP addresses or CIDR ranges allowed to call `/admin/…`. Default: any. */
  readonly allowedIps?: string[];
}

type Method = "GET" | "POST" | "PUT" | "DELETE";
type Target = { capability: string; method: Method; path: string; params?: Record<string, string> };

/** `/admin/…` route → the master-only route it runs. */
export const ADMIN_ROUTES: Array<
  { method: Method; path: string; target: Target; summary: string }
> = [
  {
    method: "GET",
    path: "/admin/tenants",
    summary: "Lista los clientes",
    target: { capability: "tenant-routes", method: "GET", path: "/tenants" },
  },
  {
    method: "POST",
    path: "/admin/tenants",
    summary: "Crea un cliente",
    target: { capability: "tenant-routes", method: "POST", path: "/tenants" },
  },
  {
    method: "GET",
    path: "/admin/tenants/:tenantId",
    summary: "Lee un cliente",
    target: { capability: "tenant-routes", method: "GET", path: "/tenants/:tenantId" },
  },
  {
    method: "PUT",
    path: "/admin/tenants/:tenantId",
    summary: "Cambia o suspende un cliente",
    target: { capability: "tenant-routes", method: "PUT", path: "/tenants/:tenantId" },
  },
  {
    method: "GET",
    path: "/admin/tenants/:tenantId/members",
    summary: "Lista los usuarios de un cliente",
    target: { capability: "tenant-routes", method: "GET", path: "/tenants/:tenantId/members" },
  },
  {
    method: "POST",
    path: "/admin/tenants/:tenantId/members",
    summary: "Añade un usuario a un cliente",
    target: { capability: "tenant-routes", method: "POST", path: "/tenants/:tenantId/members" },
  },
  {
    method: "DELETE",
    path: "/admin/tenants/:tenantId/members/:userId",
    summary: "Quita un usuario de un cliente",
    target: {
      capability: "tenant-routes",
      method: "DELETE",
      path: "/tenants/:tenantId/members/:userId",
    },
  },
  {
    method: "GET",
    path: "/admin/licenses/apps",
    summary: "Lista las micro-apps y sus planes",
    target: { capability: "licenses-routes", method: "GET", path: "/licenses/apps" },
  },
  {
    method: "GET",
    path: "/admin/licenses",
    summary: "Lista las licencias",
    target: { capability: "licenses-routes", method: "GET", path: "/licenses" },
  },
  {
    method: "POST",
    path: "/admin/licenses",
    summary: "Da una licencia",
    target: { capability: "licenses-routes", method: "POST", path: "/licenses" },
  },
  {
    method: "PUT",
    path: "/admin/licenses/:id",
    summary: "Cambia, suspende o revoca una licencia",
    target: { capability: "licenses-routes", method: "PUT", path: "/licenses/:id" },
  },
  {
    method: "GET",
    path: "/admin/usage",
    summary: "Consumo por cliente y micro-app",
    target: { capability: "metering-routes", method: "GET", path: "/metering/usage" },
  },
  {
    method: "GET",
    path: "/admin/usage.csv",
    summary: "Consumo en CSV, para facturar",
    target: { capability: "metering-routes", method: "GET", path: "/metering/usage.csv" },
  },
  {
    method: "GET",
    path: "/admin/users",
    summary: "Lista y busca usuarios",
    target: {
      capability: "crud-routes",
      method: "GET",
      path: "/classes/:className",
      params: { className: "_User" },
    },
  },
  {
    method: "GET",
    path: "/admin/users/:objectId",
    summary: "Lee un usuario",
    target: {
      capability: "crud-routes",
      method: "GET",
      path: "/classes/:className/:objectId",
      params: { className: "_User" },
    },
  },
];

/** Fields of a `_User` the dashboard never needs. */
const HIDDEN_USER_FIELDS = ["sessionToken", "authData", "_hashed_password"];

const deny = (status: number, code: number, msg: string) => new ZenithError(code, msg, status);

export const AdminTrait = createTraitDescriptor({
  name: "ZenithAdmin",
  provides: ["admin", "admin-routes"],
  consumes: [],
  tags: ["uses:multiTenant", "uses:licenses", "uses:metering"],
  summary:
    "Administración de clientes, licencias y consumo para usuarios con el rol de administrador (ADR-023)",
  create: (deps: Record<string, any>) => {
    let role = "superadmin";
    let allowedIps: string[] = [];

    const audit = (fields: Record<string, unknown>) =>
      console.log(JSON.stringify({
        "@timestamp": new Date().toISOString(),
        "log.level": "info",
        "event.kind": "event",
        "event.category": "iam",
        "event.dataset": "zenith.admin",
        ...fields,
      }));

    const check = (ctx: any) => {
      const userId: string | undefined = ctx?.auth?.userId;
      if (!userId || ctx?.apiKey) {
        throw deny(401, ZenithErrorCode.SESSION_MISSING, "Sign in as an administrator.");
      }
      const roles: string[] = (ctx.auth.roles ?? []).map(String);
      if (!roles.includes(role)) {
        throw deny(403, ZenithErrorCode.OPERATION_FORBIDDEN, `The ${role} role is required.`);
      }
      if (allowedIps.length && !ipAllowed(ctx.clientIp, allowedIps)) {
        throw deny(
          403,
          ZenithErrorCode.OPERATION_FORBIDDEN,
          "Administration is not allowed from this address.",
        );
      }
      return userId;
    };

    const stripUser = (u: Record<string, unknown>) => {
      for (const k of HIDDEN_USER_FIELDS) delete u[k];
      return u;
    };

    const routes = ADMIN_ROUTES.map((r) => ({
      method: r.method,
      path: r.path,
      access: "user" as const,
      _openapi: {
        tag: "Admin",
        summary: r.summary,
        description:
          `Para usuarios con el rol de administrador (admin.role); ejecuta ${r.target.method} ${r.target.path}.`,
      },
      handler: async (req: Request, ctx: any) => {
        let userId: string | undefined;
        try {
          userId = check(ctx);
        } catch (e) {
          audit({
            "event.action": "admin.denied",
            "event.outcome": "failure",
            "user.id": ctx?.auth?.userId ?? null,
            "client.ip": ctx?.clientIp ?? null,
            "url.path": r.path,
            "http.request.method": r.method,
          });
          throw e;
        }
        const list = deps.traits?.[r.target.capability] as any[] | undefined;
        const target = Array.isArray(list)
          ? list.find((x) => x.method === r.target.method && x.path === r.target.path)
          : undefined;
        if (!target) {
          throw deny(404, ZenithErrorCode.SCRIPT_FAILED, `The piece behind ${r.path} is off.`);
        }
        const res: Response = await target.handler(req, {
          ...ctx,
          masterKey: true,
          adminUserId: userId,
          params: { ...(ctx?.params ?? {}), ...(r.target.params ?? {}) },
        });
        audit({
          "event.action": `admin.${r.method.toLowerCase()}`,
          "event.outcome": res.status < 400 ? "success" : "failure",
          "user.id": userId,
          "client.ip": ctx?.clientIp ?? null,
          "url.path": new URL(req.url).pathname,
          "http.request.method": r.method,
          "http.response.status_code": res.status,
        });
        if (r.target.capability !== "crud-routes" || !res.ok) return res;
        // Users: what the master key reads, without credentials.
        const body = await res.json();
        if (Array.isArray(body.results)) body.results = body.results.map(stripUser);
        else stripUser(body);
        const headers = new Headers(res.headers);
        headers.delete("content-length");
        return new Response(JSON.stringify(body), { status: res.status, headers });
      },
    }));

    return {
      admin: {
        configure: (c: AdminConfig = {}) => {
          if (c.role !== undefined && (typeof c.role !== "string" || !c.role.trim())) {
            throw new Error("admin.role: a role name.");
          }
          role = c.role?.trim() ?? "superadmin";
          allowedIps = [...(c.allowedIps ?? [])];
        },
        role: () => role,
      },
      "admin-routes": routes,
    };
  },
});
