/**
 * @module @zenith/traits/admin
 *
 * Administration for the operator's own people, from a browser session (ADR-023). The tenant, license and metering
 * routes are master-only, and in production the master key never crosses the network; a dashboard signed in as a
 * user could not manage anything. This piece republishes a fixed list of those routes under `/admin/…`, and manages
 * roles and their permissions:
 *
 * - **Who.** A user session (API keys are refused: the routes are `user` without a scope) holding the permission
 *   each route needs (RBAC, security/permissions.ts): `tenants:read`/`tenants:manage`, `licenses:read`/
 *   `licenses:manage`, `plans:manage`, `usage:read`, `users:read`/`users:manage` (a user's engine-auth sessions),
 *   `accounts:manage` (making, blocking and deleting accounts),
 *   `roles:read`/`roles:manage`. `superadmin` holds them all, and so does `admin.role` if it is set to another
 *   role. `plans:manage` (no base role but superadmin
 *   holds it) changes plans and is also what a license body that lifts a limit needs (`unlimited: true`, or a limit
 *   set to `null`): `licenses:manage` only moves numbers.
 * - **From where.** `admin.allowedIps`, when set, limits the callers' addresses (the pipeline's client address, so
 *   behind `trustedProxies` the real client).
 * - **What.** Only the routes in {@link ADMIN_ROUTES} (customers, their members and their own AI service, licenses and
 *   the micro-app catalogue, usage, the people's accounts and sessions) and `/admin/roles`. Not schemas, API keys, hooks,
 *   config, Cloud Code or shell.
 *   Each republished call runs the original route's handler with master rights, so the rules stay in one place.
 * - **Roles.** Base roles and custom ones, each a list of permissions. Nobody creates, edits or hands out a role
 *   with permissions they lack, and `superadmin` (and `admin.role`) is never managed here: only the master key
 *   names those. What a role takes from the ones it is listed in counts too, and the last person who can manage
 *   roles stays (admin-people.ts).
 * - **Catalogue and computers.** With the apps and devices pieces on, `/admin/apps…` (`apps:read`/`apps:publish`)
 *   and `/admin/devices…` (`devices:read`/`devices:manage`) run those pieces' own Cloud Code functions with master
 *   rights and the caller as the user; a piece that is off answers 404.
 * - **Customers and subscriptions.** Erasing a customer and the billing piece's subscriptions (admin-customers.ts).
 * - **CRM and ERP.** `/admin/crm…` (`crm:read`/`crm:manage`) and `/admin/erp…` (`erp:read`/`erp:manage`, and
 *   `employees:read`/`employees:manage` for payroll) are the operator's own business (admin-business.ts).
 * - **Towards the people.** Automations and workflows, push campaigns, the blog and the forum, and the workspaces
 *   (admin-engage.ts).
 * - **Operation.** The state of the server, its traffic, its jobs and its log (admin-operate.ts).
 * - **Sessions and accounts.** Whoever closes somebody's sessions, blocks or deletes their account holds at least the
 *   permissions that person does; and nobody blocks or deletes their own from here.
 * - **Audit.** Every call is a JSON line (`event.dataset: zenith.admin`) with the user, the route and the outcome. With
 *   the compliance piece, the changes also stay in `_AuditLog`, signed, and `/admin/audit` (`audit:read`) reads them.
 *
 * Each target piece must be on: a route whose piece is off answers 404.
 */
import {
  describeAnswers,
  describeBodies,
  listOf,
  mapOf,
  object,
  oneOf,
  results,
} from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { jsonRes } from "../../core/trait-utils.ts";
import { ipAllowed } from "../../core/net.ts";
import {
  can,
  covers,
  permissionCatalogue,
  SUPERADMIN,
  validPermissions,
} from "../../security/permissions.ts";
import { permissionsFor } from "../rbac/rbac.trait.ts";
import { RUNTIME_FEATURES_CAPABILITY, type RuntimeFeatures } from "../../core/runtime-features.ts";
import { textSearch } from "../rest/crud.guard.ts";
import { businessRoutes } from "./admin-business.ts";
import { customerRoutes } from "./admin-customers.ts";
import { engageRoutes } from "./admin-engage.ts";
import { operateRoutes } from "./admin-operate.ts";
import {
  everythingNames,
  type Outcome,
  peopleIn,
  type RoleGraph,
  roleGraph,
  rolesOf,
  someoneManages,
  teamTrace,
  trail,
} from "./admin-people.ts";
import { grantsUnlimited } from "../licenses/licenses.trait.ts";

export interface AdminConfig {
  /** A `_Role` whose holders get every permission in `/admin`, besides `superadmin`. Default `superadmin`. */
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
    method: "PUT",
    path: "/admin/tenants/:tenantId/members/:userId",
    summary: "Cambia el rol de un usuario en un cliente",
    target: { capability: "tenant-routes", method: "PUT", path: "/t/:tenantId/members/:userId" },
  },
  {
    method: "GET",
    path: "/admin/tenants/:tenantId/invitations",
    summary: "Lista las invitaciones pendientes de un cliente",
    target: { capability: "tenant-routes", method: "GET", path: "/t/:tenantId/invitations" },
  },
  {
    method: "POST",
    path: "/admin/tenants/:tenantId/invitations",
    summary: "Invita a alguien a un cliente por su email",
    target: { capability: "tenant-routes", method: "POST", path: "/t/:tenantId/members" },
  },
  {
    method: "DELETE",
    path: "/admin/tenants/:tenantId/invitations/:invitationId",
    summary: "Revoca una invitación de un cliente",
    target: {
      capability: "tenant-routes",
      method: "DELETE",
      path: "/t/:tenantId/invitations/:invitationId",
    },
  },
  {
    method: "GET",
    path: "/admin/ai/services",
    summary: "Lista los servicios de IA que puede tener un cliente",
    target: { capability: "ai-routes", method: "GET", path: "/ai/tenants/services" },
  },
  {
    method: "GET",
    path: "/admin/tenants/:tenantId/ai",
    summary: "Lee el servicio de IA de un cliente, sin su clave",
    target: { capability: "ai-routes", method: "GET", path: "/ai/tenants/:tenantId/connection" },
  },
  {
    method: "PUT",
    path: "/admin/tenants/:tenantId/ai",
    summary: "Guarda el servicio de IA de un cliente",
    target: { capability: "ai-routes", method: "PUT", path: "/ai/tenants/:tenantId/connection" },
  },
  {
    method: "DELETE",
    path: "/admin/tenants/:tenantId/ai",
    summary: "Quita el servicio de IA de un cliente y su clave",
    target: { capability: "ai-routes", method: "DELETE", path: "/ai/tenants/:tenantId/connection" },
  },
  {
    method: "GET",
    path: "/admin/tenants/:tenantId/bucket",
    summary: "Lee el bucket propio de un cliente, sin su clave",
    target: {
      capability: "storage-routes",
      method: "GET",
      path: "/zen/files/tenants/:tenantId/bucket",
    },
  },
  {
    method: "PUT",
    path: "/admin/tenants/:tenantId/bucket",
    summary: "Guarda el bucket propio de un cliente",
    target: {
      capability: "storage-routes",
      method: "PUT",
      path: "/zen/files/tenants/:tenantId/bucket",
    },
  },
  {
    method: "DELETE",
    path: "/admin/tenants/:tenantId/bucket",
    summary: "Quita el bucket propio de un cliente y su clave",
    target: {
      capability: "storage-routes",
      method: "DELETE",
      path: "/zen/files/tenants/:tenantId/bucket",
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
    path: "/admin/plans/:app/:plan",
    summary: "Lee un plan: declarado, cambio del operador, efectivo y clientes afectados",
    target: { capability: "licenses-routes", method: "GET", path: "/plans/:app/:plan" },
  },
  {
    method: "PUT",
    path: "/admin/plans/:app/:plan",
    summary: "Cambia los límites de un plan",
    target: { capability: "licenses-routes", method: "PUT", path: "/plans/:app/:plan" },
  },
  {
    method: "DELETE",
    path: "/admin/plans/:app/:plan",
    summary: "Devuelve un plan a lo declarado",
    target: { capability: "licenses-routes", method: "DELETE", path: "/plans/:app/:plan" },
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
    summary: "Lista los usuarios, y con q los busca por su nombre o su email",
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
  {
    method: "POST",
    path: "/admin/users",
    summary: "Crea la cuenta de otra persona y le manda el enlace para su contraseña",
    target: { capability: "user-routes", method: "POST", path: "/account/users" },
  },
  {
    method: "DELETE",
    path: "/admin/users/:objectId",
    summary: "Borra una cuenta y lo que Zenith guarda de ella",
    target: { capability: "user-routes", method: "DELETE", path: "/account/users/:objectId" },
  },
  {
    method: "GET",
    path: "/admin/users/:objectId/account",
    summary: "Si la cuenta está bloqueada, con qué se creó y si confirmó su correo",
    target: { capability: "user-routes", method: "GET", path: "/account/users/:objectId" },
  },
  {
    method: "PUT",
    path: "/admin/users/:objectId/account",
    summary: "Bloquea o desbloquea una cuenta",
    target: { capability: "user-routes", method: "PUT", path: "/account/users/:objectId" },
  },
  {
    method: "POST",
    path: "/admin/users/:objectId/invite",
    summary: "Manda otra vez el enlace para elegir la contraseña",
    target: { capability: "user-routes", method: "POST", path: "/account/users/:objectId/invite" },
  },
  {
    method: "GET",
    path: "/admin/users/:objectId/sessions",
    summary: "Sesiones abiertas de un usuario",
    target: { capability: "user-routes", method: "GET", path: "/account/users/:objectId/sessions" },
  },
  {
    method: "POST",
    path: "/admin/users/:objectId/sessions/revoke",
    summary: "Cierra todas las sesiones de un usuario",
    target: {
      capability: "user-routes",
      method: "POST",
      path: "/account/users/:objectId/sessions/revoke",
    },
  },
  {
    method: "DELETE",
    path: "/admin/users/:objectId/sessions/:sid",
    summary: "Cierra una sesión de un usuario",
    target: {
      capability: "user-routes",
      method: "DELETE",
      path: "/account/users/:objectId/sessions/:sid",
    },
  },
];

/** Fields of a `_User` the dashboard never needs. */
const HIDDEN_USER_FIELDS = ["sessionToken", "authData", "_hashed_password"];
const ROLE_NAME = /^[a-z][a-z0-9_-]{1,63}$/;

const deny = (status: number, code: number, msg: string) => new ZenithError(code, msg, status);

const USER_ORDERS = ["username", "email", "createdAt", "updatedAt"];
/**
 * What of a request for users reaches the master's query: a text to look for, the page and the order. A `where`, an
 * `include` or a list of `keys` would let whoever reads users ask about fields and classes they may not read.
 */
function usersRequest(req: Request): Request {
  const url = new URL(req.url);
  const asked = url.searchParams;
  for (const name of ["where", "include", "keys", "excludeKeys"]) {
    if (asked.has(name)) {
      throw deny(400, ZenithErrorCode.VALIDATION_ERROR, `${name} is not taken here: use q.`);
    }
  }
  const order = asked.get("order") ?? undefined;
  if (order !== undefined && !USER_ORDERS.includes(order.replace(/^-/, ""))) {
    throw deny(400, ZenithErrorCode.VALIDATION_ERROR, `order: ${USER_ORDERS.join(", ")}.`);
  }
  const query = new URLSearchParams();
  for (const name of ["limit", "skip", "count", "order"]) {
    const value = asked.get(name);
    if (value !== null) query.set(name, value);
  }
  const found = textSearch(asked.get("q"), ["username", "email"]);
  if (Object.keys(found).length) query.set("where", JSON.stringify(found));
  url.search = query.toString();
  return new Request(url, { method: "GET", headers: req.headers });
}

/** The permission a republished route needs. */
export function permissionOf(r: (typeof ADMIN_ROUTES)[number]): string {
  const read = r.method === "GET";
  switch (r.target.capability) {
    case "tenant-routes":
    case "ai-routes": // only a customer's own service
    case "storage-routes": // only a customer's own bucket
      return read ? "tenants:read" : "tenants:manage";
    case "licenses-routes":
      if (read) return "licenses:read";
      return r.target.path.startsWith("/plans/") ? "plans:manage" : "licenses:manage";
    case "metering-routes":
      return "usage:read";
    case "user-routes":
      if (read) return "users:read";
      return r.target.path.includes("/sessions") ? "users:manage" : "accounts:manage";
    default:
      return "users:read";
  }
}

export const AdminTrait = createTraitDescriptor({
  name: "ZenithAdmin",
  provides: ["admin", "admin-routes"],
  consumes: [],
  tags: [
    "uses:multiTenant",
    "uses:licenses",
    "uses:metering",
    "uses:rbac",
    "uses:apps",
    "uses:devices",
    "uses:crm",
    "uses:erp",
    "uses:billing",
    "uses:ai",
    "uses:files",
    "uses:automation",
    "uses:workflow",
    "uses:push",
    "uses:blog",
    "uses:forum",
    "uses:workspace",
    "uses:observability",
    "uses:queue",
    "uses:cloud",
  ],
  summary:
    "Administración de clientes, licencias, consumo, usuarios y roles con permisos (RBAC, ADR-023)",
  create: (deps: Record<string, any>) => {
    let role = SUPERADMIN;
    let allowedIps: string[] = [];

    /** Whether the piece that gives `capability` is there and on: a piece can be turned off without a restart. */
    const isOn = (capability: string): boolean => {
      if (!deps.traits?.[capability]) return false;
      const features = deps.traits[RUNTIME_FEATURES_CAPABILITY] as RuntimeFeatures | undefined;
      const id = features?.featureOf(capability);
      return !id || features!.isEnabled(id);
    };
    /** The pieces that are on and have routes: what asking for one of their routes would tell anyone. */
    const piecesOn = (): string[] => {
      const features = deps.traits?.[RUNTIME_FEATURES_CAPABILITY] as RuntimeFeatures | undefined;
      const ids = new Set<string>();
      for (const capability of Object.keys(deps.traits ?? {})) {
        if (!capability.includes("routes") || !Array.isArray(deps.traits[capability])) continue;
        const id = features?.featureOf(capability);
        if (id && deps.traits[capability].length && features!.isEnabled(id)) ids.add(id);
      }
      // They have Cloud Code functions instead of routes, and `/admin` has routes for them.
      for (const [capability, id] of [["apps-catalog", "apps"], ["devices", "devices"]]) {
        if (isOn(capability)) ids.add(id);
      }
      return [...ids].sort();
    };

    const audit = (fields: Record<string, unknown>) =>
      console.log(JSON.stringify({
        "@timestamp": new Date().toISOString(),
        "log.level": "info",
        "event.kind": "event",
        "event.category": "iam",
        "event.dataset": "zenith.admin",
        ...fields,
      }));

    /** Leaves what somebody of the team changed, or tried to, in the audit trail, if its piece is on. */
    const trace = async (
      ctx: any,
      method: string,
      path: string,
      outcome: Outcome,
      status: number,
      made?: unknown,
    ) => {
      if (method === "GET" || !isOn("compliance")) return;
      // Somebody without any permission is not of the team: their attempts are in the log, not in the database.
      if (
        outcome === "denied" && (ctx?.apiKey || !ctx?.auth?.userId || !(await heldBy(ctx)).length)
      ) {
        return;
      }
      await teamTrace(deps.traits.compliance, { ctx, method, path, outcome, status, made });
    };
    const statusOf = (e: unknown): number => e instanceof ZenithError ? e.httpStatus : 500;
    /** A 403 is also what a role above one's own, or a limit, answers. */
    const refusal = (status: number): Outcome => status === 403 ? "denied" : "failure";
    const heldBy = async (ctx: any): Promise<string[]> => {
      const roles: string[] = (ctx?.auth?.roles ?? []).map(String);
      return roles.includes(role) ? ["*"] : await permissionsFor(deps.traits ?? {}, roles);
    };

    /** A user session (never an API key) from an allowed address that holds `wanted`; its permissions. */
    const check = async (ctx: any, wanted: string): Promise<{ userId: string; held: string[] }> => {
      const userId: string | undefined = ctx?.auth?.userId;
      if (!userId || ctx?.apiKey) {
        throw deny(401, ZenithErrorCode.SESSION_MISSING, "Sign in as an administrator.");
      }
      if (allowedIps.length && !ipAllowed(ctx.clientIp, allowedIps)) {
        throw deny(
          403,
          ZenithErrorCode.OPERATION_FORBIDDEN,
          "Administration is not allowed from this address.",
        );
      }
      const held = await heldBy(ctx);
      if (!can(held, wanted)) {
        throw deny(
          403,
          ZenithErrorCode.OPERATION_FORBIDDEN,
          `The permission ${wanted} is required.`,
        );
      }
      return { userId, held };
    };

    const stripUser = (u: Record<string, unknown>) => {
      for (const k of HIDDEN_USER_FIELDS) delete u[k];
      return u;
    };
    const auditBase = (ctx: any, req: Request, method: string) => ({
      "client.ip": ctx?.clientIp ?? null,
      "url.path": new URL(req.url).pathname,
      "http.request.method": method,
    });

    const routes = ADMIN_ROUTES.map((r) => ({
      method: r.method,
      path: r.path,
      // Administration goes by the permissions of a signed-in user.
      readOnly: false,
      access: "user" as const,
      _openapi: {
        tag: "Admin",
        summary: r.summary,
        sameAs: `${r.target.method} ${r.target.path}`,
        description: `Con el permiso ${
          permissionOf(r)
        } (RBAC); ejecuta ${r.target.method} ${r.target.path}.`,
      },
      handler: async (req: Request, ctx: any) => {
        let userId: string;
        try {
          const { userId: who, held } = await check(ctx, permissionOf(r));
          userId = who;
          // Closing the sessions of somebody who may do more, or blocking them, would leave them out of the way.
          if (
            r.target.capability === "user-routes" && r.method !== "GET" && ctx?.params?.objectId
          ) {
            if (ctx.params.objectId === userId && permissionOf(r) === "accounts:manage") {
              throw deny(
                403,
                ZenithErrorCode.OPERATION_FORBIDDEN,
                "Nobody blocks or deletes their own account from here.",
              );
            }
            const g = await roleGraph(deps.traits["db"], everythingNames(role));
            const theirs = await rolesOf(deps.traits["db"], g, String(ctx?.params?.objectId));
            if (!covers(held, theirs.flatMap(g.permissionsOf))) {
              throw deny(
                403,
                ZenithErrorCode.OPERATION_FORBIDDEN,
                "This person has permissions you do not hold.",
              );
            }
          }
          // An unlimited license, or a limit lifted with null, is plans:manage's, not licenses:manage's.
          if (
            r.target.capability === "licenses-routes" && r.method !== "GET" &&
            r.target.path.startsWith("/licenses") && !can(held, "plans:manage") &&
            grantsUnlimited(
              await req.clone().json().catch(() => null),
              ctx?.params?.id ? await deps.traits?.licenses?.byId?.(ctx.params.id) : null,
            )
          ) {
            throw deny(
              403,
              ZenithErrorCode.OPERATION_FORBIDDEN,
              "The permission plans:manage is required to lift a limit (unlimited or null).",
            );
          }
        } catch (e) {
          audit({
            "event.action": "admin.denied",
            "event.outcome": "failure",
            "user.id": ctx?.auth?.userId ?? null,
            ...auditBase(ctx, req, r.method),
          });
          await trace(ctx, r.method, r.path, "denied", statusOf(e));
          throw e;
        }
        const list = isOn(r.target.capability) ? deps.traits[r.target.capability] : undefined;
        const target = Array.isArray(list)
          ? list.find((x: any) => x.method === r.target.method && x.path === r.target.path)
          : undefined;
        if (!target) {
          throw deny(404, ZenithErrorCode.SCRIPT_FAILED, `The piece behind ${r.path} is off.`);
        }
        const asked = r.target.capability === "crud-routes" ? usersRequest(req) : req;
        let res: Response;
        try {
          res = await target.handler(asked, {
            ...ctx,
            masterKey: true,
            adminUserId: userId,
            params: { ...(ctx?.params ?? {}), ...(r.target.params ?? {}) },
          });
        } catch (e) {
          await trace(ctx, r.method, r.path, refusal(statusOf(e)), statusOf(e));
          throw e;
        }
        await trace(
          ctx,
          r.method,
          r.path,
          res.ok ? "success" : refusal(res.status),
          res.status,
          r.method === "POST" && res.ok ? await res.clone().json().catch(() => null) : null,
        );
        audit({
          "event.action": `admin.${r.method.toLowerCase()}`,
          "event.outcome": res.status < 400 ? "success" : "failure",
          "user.id": userId,
          ...auditBase(ctx, req, r.method),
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

    // ── Roles: through the /classes routes with master rights, so the role caches refresh as for any other write.
    const crud = async (
      ctx: any,
      method: string,
      path: string,
      params: Record<string, string>,
      query = "",
      body?: unknown,
    ) => {
      const list = deps.traits?.["crud-routes"] as any[] | undefined;
      const target = list?.find((x) => x.method === method && x.path === path);
      if (!target) throw deny(404, ZenithErrorCode.SCRIPT_FAILED, "The rest piece is off.");
      const concrete = path.replace(/:(\w+)/g, (_m, k) => encodeURIComponent(params[k]));
      const res: Response = await target.handler(
        new Request(`http://admin.internal${concrete}${query}`, {
          method,
          headers: { "content-type": "application/json" },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        { ...ctx, masterKey: true, params },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw deny(res.status, json.code ?? ZenithErrorCode.SCRIPT_FAILED, json.error ?? "Failed.");
      }
      return json;
    };
    const q = (where: unknown, extra = "") =>
      `?where=${encodeURIComponent(JSON.stringify(where))}${extra}`;
    const roleDoc = async (ctx: any, name: string) =>
      (await crud(ctx, "GET", "/classes/:className", { className: "_Role" }, q({ name }))).results
        ?.[0] ?? null;
    const person = (u: any) => ({
      objectId: u.objectId,
      username: u.username ?? null,
      email: u.email ?? null,
    });
    const inRole = (r: any) => ({
      $relatedTo: {
        object: { __type: "Pointer", className: "_Role", objectId: r.objectId },
        key: "users",
      },
    });
    const membersOf = async (ctx: any, roleId: string) =>
      ((await crud(
        ctx,
        "GET",
        "/classes/:className",
        { className: "_User" },
        q(inRole({ objectId: roleId }), "&limit=1000"),
      )).results ?? []).map(person);
    const invalid = (msg: string) => deny(400, ZenithErrorCode.VALIDATION_ERROR, msg);
    const notSuper = (name: string) => {
      if (name === SUPERADMIN || name === role) {
        throw deny(
          403,
          ZenithErrorCode.OPERATION_FORBIDDEN,
          `Role "${name}" is managed with the master key only.`,
        );
      }
    };
    const graph = (): Promise<RoleGraph> => roleGraph(deps.traits["db"], everythingNames(role));
    /** Refuses to leave nobody who manages roles; `undo` puts back what was already written. */
    const keepSomeone = async (r: any, undo?: () => Promise<unknown>, without?: string) => {
      // One that does not give it leaves nobody out.
      if (!can((await graph()).permissionsOf(r), "roles:manage")) return;
      if (await someoneManages(deps.traits["db"], everythingNames(role), without)) return;
      await undo?.();
      throw deny(
        409,
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "Nobody would be left to manage the roles: give that permission to somebody else first.",
      );
    };
    /**
     * An existing role the caller may act on: not superadmin, and with no permission the caller lacks, the ones it takes
     * from other roles included.
     */
    const manageable = async (ctx: any, held: string[], name: unknown) => {
      const n = typeof name === "string" ? name : "";
      notSuper(n);
      const r = await roleDoc(ctx, n);
      if (!r) throw deny(404, ZenithErrorCode.OBJECT_NOT_FOUND, `Role "${n}" not found.`);
      if (!covers(held, (await graph()).permissionsOf(r))) {
        throw deny(
          403,
          ZenithErrorCode.OPERATION_FORBIDDEN,
          `Role "${n}" has permissions you do not hold.`,
        );
      }
      return r;
    };
    const permsOrFail = (list: unknown) => {
      try {
        return validPermissions(list);
      } catch (e) {
        throw invalid((e as Error).message);
      }
    };
    const onlyHeld = (held: string[], permissions: string[]) => {
      if (!covers(held, permissions)) {
        throw deny(
          403,
          ZenithErrorCode.OPERATION_FORBIDDEN,
          "You can only give permissions you hold.",
        );
      }
    };
    const userRef = (userId: string) => ({
      __type: "Pointer",
      className: "_User",
      objectId: userId,
    });
    const told = (r: any) => ({
      name: r.name,
      description: r.description ?? "",
      permissions: r.permissions ?? [],
      base: r.base === true,
    });
    /** A role, all it gives, and whether the caller may change it. */
    const brief = (r: any, g: RoleGraph, held: string[]) => {
      const effective = g.permissionsOf(r);
      return {
        ...told(r),
        effective,
        manageable: can(held, "roles:manage") && !everythingNames(role).includes(r.name) &&
          covers(held, effective),
      };
    };
    const view = async (ctx: any, r: any) => ({
      ...told(r),
      users: await membersOf(ctx, r.objectId),
    });
    const guarded = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      summary: string,
      wanted: string,
      run: (req: Request, ctx: any, held: string[]) => Promise<unknown>,
      status = 200,
      detail = "superadmin nunca.",
    ) => ({
      method,
      path,
      readOnly: false,
      access: "user" as const,
      _openapi: {
        tag: "Admin",
        summary,
        description: `Con el permiso ${wanted} (RBAC). ${detail}`,
      },
      handler: async (req: Request, ctx: any) => {
        let who: { userId: string; held: string[] };
        try {
          who = await check(ctx, wanted);
        } catch (e) {
          audit({
            "event.action": "admin.denied",
            "event.outcome": "failure",
            "user.id": ctx?.auth?.userId ?? null,
            ...auditBase(ctx, req, method),
          });
          await trace(ctx, method, path, "denied", statusOf(e));
          throw e;
        }
        const action = `admin.${method.toLowerCase()}`;
        try {
          const out = await run(req, ctx, who.held);
          audit({
            "event.action": action,
            "event.outcome": "success",
            "user.id": who.userId,
            ...auditBase(ctx, req, method),
            // What was made: its path does not say it.
            ...(method === "POST" && typeof (out as any)?.objectId === "string"
              ? { "zenith.object.id": (out as any).objectId }
              : {}),
          });
          await trace(ctx, method, path, "success", status, out);
          return jsonRes(out, status);
        } catch (e) {
          audit({
            "event.action": action,
            "event.outcome": "failure",
            "user.id": who.userId,
            ...auditBase(ctx, req, method),
          });
          await trace(ctx, method, path, refusal(statusOf(e)), statusOf(e));
          throw e;
        }
      },
    });

    // The caller's own effective permissions, so a dashboard knows what to show: any signed-in user (never an API
    // key), from an allowed address; no particular permission is needed.
    const meRoute = {
      method: "GET" as const,
      path: "/admin/me",
      readOnly: false,
      access: "user" as const,
      _openapi: {
        tag: "Admin",
        summary: "Quién soy: mis roles y mis permisos efectivos",
        description:
          'Para cualquier sesión de usuario (nunca una API key); superadmin → ["*"]. pieces: las piezas encendidas que tienen rutas.',
      },
      handler: async (_req: Request, ctx: any) => {
        const userId: string | undefined = ctx?.auth?.userId;
        if (!userId || ctx?.apiKey) throw deny(401, ZenithErrorCode.SESSION_MISSING, "Sign in.");
        if (allowedIps.length && !ipAllowed(ctx.clientIp, allowedIps)) {
          throw deny(
            403,
            ZenithErrorCode.OPERATION_FORBIDDEN,
            "Administration is not allowed from this address.",
          );
        }
        const roles: string[] = (ctx.auth.roles ?? []).map(String);
        const permissions = await heldBy(ctx);
        const user = await crud(ctx, "GET", "/classes/:className/:objectId", {
          className: "_User",
          objectId: userId,
        })
          .catch(() => ({}));
        return Response.json({
          userId,
          username: user.username ?? null,
          email: user.email ?? null,
          roles,
          permissions,
          pieces: piecesOn(),
        });
      },
    };

    const roleRoutes = [
      guarded(
        "GET",
        "/admin/roles",
        "Lista los roles, sus permisos y sus usuarios",
        "roles:read",
        async (req, ctx, held) => {
          const g = await graph();
          const all = g.roles.sort((a, b) => String(a.name).localeCompare(String(b.name)));
          const roles = [];
          for (const r of all) {
            roles.push(
              query(req).get("users") === "0"
                ? { ...brief(r, g, held), people: await peopleIn(deps.traits["db"], r) }
                : await view(ctx, r),
            );
          }
          return { roles, permissions: permissionCatalogue() };
        },
        200,
        "superadmin nunca se gestiona. Con users=0, cuánta gente tiene cada rol (people), qué da en total (effective) y si puedes cambiarlo (manageable), en lugar de su gente.",
      ),
      guarded(
        "GET",
        "/admin/roles/:role/users",
        "Quién tiene un rol, por páginas",
        "roles:read",
        async (req, ctx) => {
          const r = await roleDoc(ctx, String(ctx?.params?.role));
          if (!r) throw deny(404, ZenithErrorCode.OBJECT_NOT_FOUND, "Role not found.");
          const s = query(req);
          const asked = new URLSearchParams({
            where: JSON.stringify({
              ...textSearch(s.get("q"), ["username", "email"]),
              ...inRole(r),
            }),
            limit: String(intOf(s.get("limit"), 25, 1, 100)),
            skip: String(intOf(s.get("skip"), 0, 0, 1_000_000)),
            order: "username",
            ...(s.get("count") === "1" ? { count: "1" } : {}),
          });
          const found = await crud(
            ctx,
            "GET",
            "/classes/:className",
            { className: "_User" },
            `?${asked}`,
          );
          return { ...found, results: found.results.map(person) };
        },
        200,
        "q (nombre o email), limit (100 como mucho), skip y count=1. Solo quien lo tiene directamente, no por otro rol.",
      ),
      guarded(
        "GET",
        "/admin/users/:userId/roles",
        "Los roles de una persona y lo que puede hacer con ellos",
        "roles:read",
        async (_req, ctx, held) => {
          const g = await graph();
          const own = await rolesOf(deps.traits["db"], g, String(ctx?.params?.userId));
          return {
            results: own.map((r) => brief(r, g, held)),
            permissions: [...new Set(own.flatMap(g.permissionsOf))].sort(),
          };
        },
        200,
        "permissions: todo lo que le dan, también por los roles de los que hereda.",
      ),
      guarded(
        "POST",
        "/admin/roles",
        "Crea un rol personalizado",
        "roles:manage",
        async (req, ctx, held) => {
          const b = await req.json().catch(() => ({}));
          if (typeof b.name !== "string" || !ROLE_NAME.test(b.name)) {
            throw invalid("name: 2-64 characters, lowercase letters, digits, - and _.");
          }
          notSuper(b.name);
          if (await roleDoc(ctx, b.name)) {
            throw deny(400, ZenithErrorCode.DUPLICATE_VALUE, `Role "${b.name}" exists.`);
          }
          const permissions = permsOrFail(b.permissions ?? []);
          onlyHeld(held, permissions);
          await crud(ctx, "POST", "/classes/:className", { className: "_Role" }, "", {
            name: b.name,
            ACL: {},
            permissions,
            description: typeof b.description === "string" ? b.description.slice(0, 300) : "",
            base: false,
          });
          return await view(ctx, await roleDoc(ctx, b.name));
        },
        201,
      ),
      guarded(
        "PUT",
        "/admin/roles/:role",
        "Cambia los permisos o la descripción de un rol",
        "roles:manage",
        async (req, ctx, held) => {
          const r = await manageable(ctx, held, ctx?.params?.role);
          const b = await req.json().catch(() => ({}));
          const patch: Record<string, unknown> = {};
          if (b.permissions !== undefined) {
            patch.permissions = permsOrFail(b.permissions);
            onlyHeld(held, patch.permissions as string[]);
          }
          if (typeof b.description === "string") patch.description = b.description.slice(0, 300);
          await crud(
            ctx,
            "PUT",
            "/classes/:className/:objectId",
            { className: "_Role", objectId: r.objectId },
            "",
            patch,
          );
          if (patch.permissions) {
            await keepSomeone(r, () =>
              crud(
                ctx,
                "PUT",
                "/classes/:className/:objectId",
                { className: "_Role", objectId: r.objectId },
                "",
                { permissions: r.permissions ?? [] },
              ));
          }
          return await view(ctx, await roleDoc(ctx, r.name));
        },
      ),
      guarded(
        "DELETE",
        "/admin/roles/:role",
        "Borra un rol personalizado",
        "roles:manage",
        async (_req, ctx, held) => {
          const r = await manageable(ctx, held, ctx?.params?.role);
          if (r.base === true) throw invalid("Base roles cannot be deleted.");
          // shortcut: asked before and not after, since a deleted role is not put back; two that delete the last two
          // roles of administrators in the same instant would pass. The master key gives superadmin again.
          await keepSomeone(r, undefined, r.objectId);
          await crud(ctx, "DELETE", "/classes/:className/:objectId", {
            className: "_Role",
            objectId: r.objectId,
          });
          return { ok: true, role: r.name };
        },
      ),
      guarded(
        "POST",
        "/admin/roles/:role/users",
        "Da un rol a un usuario",
        "roles:manage",
        async (req, ctx, held) => {
          const r = await manageable(ctx, held, ctx?.params?.role);
          const body = await req.json().catch(() => ({}));
          if (typeof body.userId !== "string" || !body.userId) {
            throw invalid(
              "userId is required.",
            );
          }
          await crud(ctx, "GET", "/classes/:className/:objectId", {
            className: "_User",
            objectId: body.userId,
          });
          await crud(
            ctx,
            "PUT",
            "/classes/:className/:objectId",
            { className: "_Role", objectId: r.objectId },
            "",
            {
              users: { __op: "AddRelation", objects: [userRef(body.userId)] },
            },
          );
          return { ok: true, role: r.name, userId: body.userId };
        },
        201,
      ),
      guarded(
        "DELETE",
        "/admin/roles/:role/users/:userId",
        "Quita un rol a un usuario",
        "roles:manage",
        async (_req, ctx, held) => {
          const r = await manageable(ctx, held, ctx?.params?.role);
          await crud(
            ctx,
            "PUT",
            "/classes/:className/:objectId",
            { className: "_Role", objectId: r.objectId },
            "",
            {
              users: { __op: "RemoveRelation", objects: [userRef(String(ctx.params.userId))] },
            },
          );
          await keepSomeone(r, () =>
            crud(
              ctx,
              "PUT",
              "/classes/:className/:objectId",
              { className: "_Role", objectId: r.objectId },
              "",
              { users: { __op: "AddRelation", objects: [userRef(String(ctx.params.userId))] } },
            ));
          return { ok: true, role: r.name, userId: ctx.params.userId };
        },
      ),
    ];

    // ── The apps catalogue and the computers (apps and devices pieces): their own Cloud Code functions run with
    // master rights and the caller as the user, so the rules stay in those pieces; the permission is checked here.
    const piece = (cap: string, id: string) => {
      if (!isOn(cap) || !deps.traits?.["cloud"]) {
        throw deny(404, ZenithErrorCode.SCRIPT_FAILED, `The ${id} piece is off.`);
      }
    };
    const fn = (ctx: any, name: string, params: Record<string, unknown>) =>
      deps.traits["cloud"].run(name, params, {
        master: true,
        user: { objectId: ctx.auth.userId },
        auth: ctx.auth,
        ip: ctx.clientIp,
      }) as Promise<any>;
    const query = (req: Request) => new URL(req.url).searchParams;
    const intOf = (v: string | null, dflt: number, min: number, max: number) =>
      Math.min(Math.max(Number.parseInt(v ?? "", 10) || dflt, min), max);
    const bodyOf = async (req: Request) => {
      const b = await req.json().catch(() => null);
      if (!b || typeof b !== "object" || Array.isArray(b)) throw invalid("A JSON object body.");
      return b as Record<string, unknown>;
    };
    const catalogueDetail = "Ejecuta las funciones de la pieza apps con la sesión del que llama.";
    const devicesDetail = "Ejecuta la pieza devices sobre los equipos de todos los usuarios.";

    const appRoutes = [
      guarded(
        "GET",
        "/admin/apps",
        "Lista las apps del catálogo con sus releases",
        "apps:read",
        async (req, ctx) => {
          piece("apps-catalog", "apps");
          const s = query(req);
          const list = await fn(ctx, "listApps", {
            ...(s.get("q") ? { q: s.get("q") } : {}),
            ...(s.get("kind") ? { kind: s.get("kind") } : {}),
            page: intOf(s.get("page"), 1, 1, 100000),
            pageSize: intOf(s.get("pageSize"), 50, 1, 100),
          });
          const releases = intOf(s.get("releases"), 20, 0, 100);
          const results = [];
          for (const app of list.results) {
            const r = releases
              ? await fn(ctx, "listAppReleases", { appId: app.appId, pageSize: releases })
              : { results: [], total: 0 };
            results.push({ ...app, releases: r.results, releasesTotal: r.total });
          }
          return { results, total: list.total };
        },
        200,
        catalogueDetail,
      ),
      guarded(
        "POST",
        "/admin/apps",
        "Crea una app en el catálogo",
        "apps:publish",
        async (req, ctx) => {
          piece("apps-catalog", "apps");
          return await fn(ctx, "createApp", await bodyOf(req));
        },
        201,
        catalogueDetail,
      ),
      guarded(
        "PUT",
        "/admin/apps",
        "Cambia una app del catálogo (appId en el cuerpo)",
        "apps:publish",
        async (req, ctx) => {
          piece("apps-catalog", "apps");
          return await fn(ctx, "updateApp", await bodyOf(req));
        },
        200,
        catalogueDetail,
      ),
      guarded(
        "POST",
        "/admin/apps/releases",
        "Crea una release (borrador, o publicada con publish: true)",
        "apps:publish",
        async (req, ctx) => {
          piece("apps-catalog", "apps");
          return await fn(ctx, "createAppRelease", await bodyOf(req));
        },
        201,
        catalogueDetail,
      ),
      guarded(
        "PUT",
        "/admin/apps/releases/:releaseId",
        "Publica una release y cambia su despliegue, versión mínima o notas",
        "apps:publish",
        async (req, ctx) => {
          piece("apps-catalog", "apps");
          const b = await bodyOf(req);
          return await fn(ctx, "publishAppRelease", { ...b, releaseId: ctx.params.releaseId });
        },
        200,
        catalogueDetail,
      ),
      guarded(
        "DELETE",
        "/admin/apps/releases/:releaseId",
        "Retira una release (yank: no se borra)",
        "apps:publish",
        async (req, ctx) => {
          piece("apps-catalog", "apps");
          const reason = query(req).get("reason");
          return await fn(ctx, "yankAppRelease", {
            releaseId: ctx.params.releaseId,
            ...(reason ? { reason } : {}),
          });
        },
        200,
        catalogueDetail,
      ),
    ];

    const deviceRoutes = [
      guarded(
        "GET",
        "/admin/devices",
        "Lista los equipos de todos los usuarios, por cliente, usuario o app",
        "devices:read",
        async (req) => {
          piece("devices", "devices");
          const s = query(req);
          let owners: string[] | undefined;
          const tenantId = s.get("tenantId");
          if (tenantId) {
            const tm = deps.traits?.["tenantManager"];
            if (!tm) {
              throw deny(404, ZenithErrorCode.SCRIPT_FAILED, "The multiTenant piece is off.");
            }
            owners = (await tm.listMembers(tenantId)).map((m: any) => String(m.userId));
          }
          const userId = s.get("userId");
          if (userId) owners = owners ? owners.filter((o) => o === userId) : [userId];
          const pageSize = intOf(s.get("pageSize"), 50, 1, 200);
          const pageNo = intOf(s.get("page"), 1, 1, 100000);
          return await deps.traits["devices"].list({
            owners,
            ...(s.get("appId") ? { appId: s.get("appId")! } : {}),
            includeRevoked: s.get("includeRevoked") === "true",
            skip: (pageNo - 1) * pageSize,
            limit: pageSize,
          });
        },
        200,
        devicesDetail,
      ),
      guarded(
        "POST",
        "/admin/devices/:deviceObjectId/update",
        "Manda a un equipo una orden de actualización de una app",
        "devices:manage",
        async (req, ctx) => {
          piece("devices", "devices");
          const b = await bodyOf(req);
          const { deviceObjectIds: _d, allDevices: _a, userId: _u, ...rest } = b;
          return await fn(ctx, "requestAppUpdate", {
            ...rest,
            deviceObjectIds: [String(ctx.params.deviceObjectId)],
          });
        },
        201,
        devicesDetail,
      ),
    ];

    const auditRoutes = [
      guarded(
        "GET",
        "/admin/audit",
        "Qué ha hecho el equipo por /admin, con la comprobación de cada firma",
        "audit:read",
        async (req) => {
          if (!isOn("compliance")) {
            throw deny(404, ZenithErrorCode.SCRIPT_FAILED, "The compliance piece is off.");
          }
          const s = query(req);
          const filter: Record<string, unknown> = {
            limit: intOf(s.get("limit"), 25, 1, 100),
            skip: intOf(s.get("skip"), 0, 0, 1_000_000),
          };
          for (const name of ["actor", "resource", "outcome", "from", "to"]) {
            if (s.get(name)) filter[name] = s.get(name);
          }
          return await trail(
            deps.traits["db"],
            deps.traits["compliance"],
            filter,
            s.get("count") === "1",
          );
        },
        200,
        "actor, resource, outcome (success, failure o denied), from, to, limit (100 como mucho), skip y count=1. check: valid, altered (alguien cambió la entrada, o AUDIT_SIGNING_KEY es otra) o unknown (sin AUDIT_SIGNING_KEY no se puede comprobar lo que firmó otro proceso). Con count=1, missing dice cuántas entradas se han borrado de todo el registro.",
      ),
    ];

    const customers = customerRoutes({ traits: () => deps.traits ?? {}, piece, guarded });
    const engage = engageRoutes({ traits: () => deps.traits ?? {}, piece, membersOf, guarded });
    const operate = operateRoutes({ traits: () => deps.traits ?? {}, piece, guarded });
    const business = businessRoutes({ traits: () => deps.traits ?? {}, piece, membersOf, guarded });

    const channel = oneOf(["stable", "beta"]);
    const app = {
      kind: "string",
      description: "string",
      repository: "string Una URL https://",
      channels: listOf(channel),
      tags: "string[]",
    };
    const rollout = {
      rolloutPercent: { type: "integer" as const, minimum: 0, maximum: 100 },
      minVersion: "string",
      notes: "string",
    };
    describeBodies([...roleRoutes, ...appRoutes, ...deviceRoutes], {
      "POST /admin/roles": object({
        name: "string!",
        description: "string",
        permissions: "string[]",
      }),
      "PUT /admin/roles/:role": object({ description: "string", permissions: "string[]" }),
      "POST /admin/roles/:role/users": object({ userId: "string!" }),
      "POST /admin/apps": object({ appId: "string!", name: "string!", ...app }, {
        required: ["kind"],
      }),
      "PUT /admin/apps": object({ appId: "string!", name: "string", ...app, active: "boolean" }),
      "POST /admin/apps/releases": object({
        appId: "string!",
        version: "string! 1.2.3",
        platform: "string! linux-x64, o any",
        channel,
        artifactUrl: "string! https:// o una referencia OCI",
        sha256: "string!",
        size: "integer",
        signature: "string",
        signingKeyId: "string",
        publish: "boolean",
        ...rollout,
      }),
      "PUT /admin/apps/releases/:releaseId": object(rollout),
      "POST /admin/devices/:deviceObjectId/update": object({
        appId: "string!",
        channel,
        version: "string",
        releaseId: "string",
      }),
    });

    const roleView = object({
      name: "string!",
      description: "string!",
      permissions: "string[]!",
      base: "boolean! No se borra",
      users: listOf(object({ objectId: "string!", username: "string?!", email: "string?!" })),
    }, { required: ["users"] });
    const briefView = {
      name: "string!",
      description: "string!",
      permissions: "string[]!",
      base: "boolean! No se borra",
      effective: "string[]! Lo que da en total, con lo que hereda",
      manageable: "boolean! Si quien pregunta puede cambiarlo y darlo",
    };
    const done = object({ ok: "boolean!", role: "string!", userId: "string" });
    const appView = {
      objectId: "string!",
      appId: "string!",
      name: "string!",
      kind: "string!",
      description: "string!",
      repository: "string!",
      channels: listOf(channel),
      active: "boolean!",
      tags: "string[]!",
      createdBy: "string?!",
      createdAt: "date",
      updatedAt: "date",
    };
    const release = object({
      releaseId: "string!",
      appId: "string!",
      version: "string!",
      platform: "string!",
      channel,
      artifactUrl: "string!",
      artifactKind: "string!",
      sha256: "string!",
      size: "integer?!",
      signature: "string?!",
      signingKeyId: "string?!",
      notes: "string?!",
      status: "string!",
      yanked: "boolean!",
      rolloutPercent: "integer!",
      minVersion: "string?!",
      publishedAt: "date?!",
      publishedBy: "string?!",
      yankedBy: "string?!",
      createdBy: "string?!",
      createdAt: "date",
    });
    const deviceView = object({
      objectId: "string!",
      deviceId: "string!",
      name: "string!",
      platform: "string!",
      arch: "string!",
      osVersion: "string?!",
      hostname: "string?!",
      agent: "string?!",
      surface: "string!",
      apps: listOf(object({ appId: "string!", version: "string", channel: "string" })),
      status: "string!",
      statusMessage: "string?!",
      online: "boolean!",
      lastSeenAt: "date?!",
      revoked: "boolean!",
      createdAt: "date",
      owner: object({ userId: "string!", username: "string?!", email: "string?!" }),
      installedVersion: "string Con appId: la que tiene",
      channel,
    }, { required: ["apps", "owner"] });
    describeAnswers([meRoute, ...roleRoutes, ...auditRoutes, ...appRoutes, ...deviceRoutes], {
      "GET /admin/roles/:role/users": results(
        object({ objectId: "string!", username: "string?!", email: "string?!" }),
        { count: "integer" },
      ),
      "GET /admin/users/:userId/roles": results(object(briefView), { permissions: "string[]!" }),
      "GET /admin/audit": results(
        object({
          objectId: "string!",
          actor: "string! El userId",
          action: "string! El método y la ruta",
          resource: "string!",
          resourceId: "string!",
          timestamp: "date!",
          ipAddress: "string",
          metadata: "object",
          check: oneOf(["valid", "altered", "unknown"]),
        }, { required: ["check"] }),
        {
          count: "integer",
          missing: "integer Entradas borradas de todo el registro (con count=1)",
          names: mapOf({ type: ["string", "null"] }, "El nombre de cada persona que sale"),
        },
      ),
      "GET /admin/me": object({
        userId: "string!",
        username: "string?!",
        email: "string?!",
        roles: "string[]!",
        permissions: "string[]!",
      }),
      "GET /admin/roles": object({
        roles: listOf({
          anyOf: [roleView, object({ ...briefView, people: "integer! Con users=0" })],
        }),
        permissions: listOf(
          object({ name: "string!", description: "string!" }),
          "Todos los que un rol puede tener",
        ),
      }, { required: ["roles", "permissions"] }),
      "POST /admin/roles": { 201: roleView },
      "PUT /admin/roles/:role": roleView,
      "DELETE /admin/roles/:role": done,
      "POST /admin/roles/:role/users": { 201: done },
      "DELETE /admin/roles/:role/users/:userId": done,
      "GET /admin/apps": results(
        object({ ...appView, releases: listOf(release), releasesTotal: "integer!" }),
        { total: "integer!" },
      ),
      "POST /admin/apps": { 201: object({ app: object(appView) }, { required: ["app"] }) },
      "PUT /admin/apps": object({ app: object(appView) }, { required: ["app"] }),
      "POST /admin/apps/releases": {
        201: object({ success: "boolean!", release }, { required: ["release"] }),
      },
      "PUT /admin/apps/releases/:releaseId": object({ release }, { required: ["release"] }),
      "DELETE /admin/apps/releases/:releaseId": object({ release }, { required: ["release"] }),
      "GET /admin/devices": results(deviceView, { total: "integer!" }),
      "POST /admin/devices/:deviceObjectId/update": {
        201: object({
          batchId: "string?! null si el equipo está revocado",
          targeted: "integer!",
          superseded: "integer! Órdenes anteriores que se cancelan",
          commands: listOf(object({
            objectId: "string!",
            batchId: "string?!",
            deviceObjectId: "string?!",
            deviceName: "string?!",
            appId: "string!",
            channel,
            status: "string!",
            progress: "number!",
            message: "string?!",
            error: "string?!",
            note: "string?!",
            targetVersion: "string?!",
            installedVersion: "string?!",
            deliveredRelease: "any",
            attempts: "integer!",
            createdAt: "date",
            deliveredAt: "date?!",
            finishedAt: "date?!",
          })),
        }, { required: ["commands"] }),
      },
    });

    return {
      admin: {
        configure: (c: AdminConfig = {}) => {
          if (c.role !== undefined && (typeof c.role !== "string" || !c.role.trim())) {
            throw new Error("admin.role: a role name.");
          }
          role = c.role?.trim() ?? SUPERADMIN;
          allowedIps = [...(c.allowedIps ?? [])];
        },
        role: () => role,
      },
      "admin-routes": [
        ...routes,
        meRoute,
        ...roleRoutes,
        ...auditRoutes,
        ...appRoutes,
        ...deviceRoutes,
        ...customers,
        ...business,
        ...engage,
        ...operate,
      ],
    };
  },
});
