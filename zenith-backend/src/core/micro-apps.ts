/**
 * @module @zenith/core/micro-apps
 *
 * The process's micro-apps (ADR-022): what `Zen.Apps.define` declares. Cloud Code may declare them before or
 * after the engine boots, so the registry lives here and the licenses piece reads it live. Without that piece a
 * declaration has no effect: nothing is gated.
 */
import { AppMap } from "./app-scope.ts";
import type { KeyPolicy } from "../traits/tenant/tenant.trait.ts";

/**
 * Limits of a plan or a license. A number caps; `null` is "no limit", said on purpose (an unlimited license, or a
 * plan override that lifts a cap); absent is no limit as well, except for `maxKeys` and `maxMembers`, where only a
 * `null` lifts the cap other licenses of the customer set. Other fields are the micro-app's own.
 */
export interface LicenseLimits {
  /** Monthly request quota; past it, 429 until the next month. */
  requestsPerMonth?: number | null;
  /** Requests per minute. */
  requestsPerMinute?: number | null;
  /** Requests per second (burst) of the customer in the app. */
  requestsPerSecond?: number | null;
  /** Most active API keys the customer may hold. */
  maxKeys?: number | null;
  /** Most people the customer may have. */
  maxMembers?: number | null;
  /** Limits of the micro-app's own (`maxRecords`, `maxBytes`…). */
  [field: string]: unknown;
}

/** How a panel shows and validates one limit of a micro-app (`limitsSchema`). */
export interface LimitSpec {
  /** `integer` (the default) or `number`. A limit is a cap: anything else is the app's own setting. */
  type?: "integer" | "number";
  /** Its name in the panel, in the operator's language. */
  label: string;
  /** What it counts, shown under the field. */
  description?: string;
  /** Unit shown next to the value: `requests`, `MB`… */
  unit?: string;
  /** Smallest value; 0 by default. */
  min?: number;
}

/** The limits Zenith itself enforces, for every micro-app: quotas in metering, keys and members in the tenant piece. */
export const BUILTIN_LIMITS: Readonly<Record<string, LimitSpec>> = Object.freeze({
  requestsPerMonth: {
    label: "Peticiones al mes",
    description: "Cuota mensual; al pasarla, 429 hasta el mes siguiente.",
    unit: "peticiones",
  },
  requestsPerMinute: { label: "Peticiones por minuto", unit: "peticiones" },
  requestsPerSecond: {
    label: "Peticiones por segundo",
    description: "Ráfaga por segundo del cliente en la app.",
    unit: "peticiones",
  },
  maxKeys: { label: "Claves activas", description: "Las API keys activas del cliente." },
  maxMembers: { label: "Personas", description: "Las que el cliente puede tener como miembros." },
});

/** A micro-app's limits as a panel shows them: Zenith's own, then the app's (`limitsSchema`). */
export function limitsSchemaOf(app: MicroApp | undefined): Record<string, LimitSpec> {
  return { ...BUILTIN_LIMITS, ...(app?.limitsSchema ?? {}) };
}

/**
 * A micro-app, as `Zen.Apps.define` declares it (ADR-022): its functions and routes, its plans and
 * limits, and the policies the licenses and tenant pieces apply to it.
 */
export interface MicroApp {
  /** Lowercase letters, digits, `-` and `_`. */
  id: string;
  /** Display name. */
  name?: string;
  /** Its Cloud Code functions: a name prefix (`"memory_"`) or the exact names. */
  functions?: string | string[];
  /** Path prefixes of its routes (`/memory/`). */
  routes?: string[];
  /**
   * Classes the app owns, by exact name (`["Board", "Card"]`): a session limited to the app (ADR-022) may subscribe
   * to them in LiveQuery. Never a server class (`_User`…); one class belongs to one app.
   */
  classes?: string[];
  /** Plans by name, with their limits. An operator can override them (`PUT /plans/:app/:plan`). */
  plans?: Record<string, LicenseLimits>;
  /**
   * The app's own numeric limits (`maxRecords`, `maxBytes`…), so a panel can offer them: name → {@link LimitSpec}.
   * Zenith's own ({@link BUILTIN_LIMITS}) are always there.
   */
  limitsSchema?: Record<string, LimitSpec>;
  /** Veto over a customer's new keys (tenant.trait.ts, KeyPolicy). */
  keyPolicy?: KeyPolicy;
  /**
   * How the customer's roles (`_TenantMember.role`) read in this app: `{ owner: "org_admin", member: "member" }`.
   * In a request of the app, `request.principal.tenantRole` arrives translated and `tenantRoleRaw` keeps the
   * stored one; a role not listed passes unchanged. Needs the licenses piece, which tells the app of a request.
   */
  tenantRoles?: Record<string, string>;
  /**
   * Stored roles (`_TenantMember.role`) a customer must always keep one member in, such as `["owner"]`: the members
   * routes (`/t/:tenantId/members`) refuse to remove or demote the last member holding one of them (409).
   */
  ownerRoles?: string[];
}

/** The owner-like roles every declared micro-app protects (`ownerRoles`), together. */
export function ownerRoles(): Set<string> {
  const out = new Set<string>();
  for (const app of MICRO_APPS.values()) for (const r of app.ownerRoles ?? []) out.add(r);
  return out;
}

/** The micro-app whose `functions` (a prefix or the exact names) claim the Cloud Code function `name`, if any. */
export function appOfFunction(name: string): MicroApp | undefined {
  for (const app of MICRO_APPS.values()) {
    const f = app.functions;
    if (typeof f === "string" ? name.startsWith(f) : Array.isArray(f) && f.includes(name)) {
      return app;
    }
  }
  return undefined;
}

/** The micro-app whose `classes` claim `className`, if any. */
export function appOfClass(className: string): MicroApp | undefined {
  for (const app of MICRO_APPS.values()) {
    if (app.classes?.includes(className)) return app;
  }
  return undefined;
}

/**
 * Whether `path` is under the route prefix `prefix`, on a segment boundary: `/memory` and `/memory/` hold
 * `/memory/x`, never `/memoryx` (a prefix `/mem` does not claim `/memory/…`).
 */
export function pathUnder(path: string, prefix: string): boolean {
  const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return path === base || path.startsWith(`${base}/`);
}

/** The micro-app whose `routes` (path prefixes, by whole segments) claim `path`, if any. */
export function appOfPath(path: string): MicroApp | undefined {
  for (const app of MICRO_APPS.values()) {
    if (app.routes?.some((p) => pathUnder(path, p))) return app;
  }
  return undefined;
}

/** Whether two route prefixes can claim the same path (one holds the other, by whole segments). */
const routesOverlap = (a: string, b: string) => pathUnder(a, b) || pathUnder(b, a);

/**
 * Whether two `functions` declarations can claim the same function name: two prefixes where one starts the other,
 * a prefix that starts a listed name, or a name listed by both.
 */
function functionsOverlap(a: MicroApp["functions"], b: MicroApp["functions"]): boolean {
  if (a === undefined || b === undefined) return false;
  const names = (x: string | string[]) => typeof x === "string" ? [] : x;
  if (typeof a === "string" && typeof b === "string") return a.startsWith(b) || b.startsWith(a);
  if (typeof a === "string") return names(b).some((n) => n.startsWith(a));
  if (typeof b === "string") return names(a).some((n) => n.startsWith(b));
  return a.some((n) => b.includes(n));
}

/** A user's role in a customer as `app` names it: its `tenantRoles` entry, or the role itself. */
export function translateTenantRole(app: MicroApp | undefined, role: string): string {
  const map = app?.tenantRoles;
  return map && Object.hasOwn(map, role) ? map[role] : role;
}

const APP_ID = /^[a-z0-9][a-z0-9_-]{0,62}$/;
/** A class an app may own: a Parse class name that is not a server class (no leading `_`). */
const APP_CLASS = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** A limit's name: an identifier (`maxRecords`). */
export const LIMIT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** Every declared micro-app, by id. */
export const MICRO_APPS: Map<string, MicroApp> = new AppMap<string, MicroApp>();

/** `Zen.Apps`: declares the micro-apps this server sells. */
export const ZenApps: {
  define(app: MicroApp): MicroApp;
  get(id: string): MicroApp | undefined;
  list(): MicroApp[];
} = {
  /** Declares (or replaces) a micro-app. */
  define(app: MicroApp): MicroApp {
    if (!APP_ID.test(app?.id ?? "")) {
      throw new Error(
        `Zen.Apps.define: id ${JSON.stringify(app?.id)}: lowercase letters, digits, - and _.`,
      );
    }
    if (typeof app.functions === "string" && !app.functions) {
      throw new Error(
        `Zen.Apps.define(${app.id}): an empty function prefix would claim every function.`,
      );
    }
    if (
      app.functions !== undefined && typeof app.functions !== "string" &&
      (!Array.isArray(app.functions) || app.functions.some((f) => typeof f !== "string" || !f))
    ) {
      throw new Error(
        `Zen.Apps.define(${app.id}): functions is a name prefix or a list of function names.`,
      );
    }
    // One function, one micro-app: the app a function runs as (and the events it may emit) is never ambiguous.
    for (const other of MICRO_APPS.values()) {
      if (other.id !== app.id && functionsOverlap(app.functions, other.functions)) {
        throw new Error(
          `Zen.Apps.define(${app.id}): its functions overlap those of ${other.id}; one function belongs to one app.`,
        );
      }
    }
    if (app.routes?.some((r) => typeof r !== "string" || !r.startsWith("/") || r === "/")) {
      throw new Error(
        `Zen.Apps.define(${app.id}): routes are path prefixes like "/memory/", never "/".`,
      );
    }
    // One path, one micro-app: its license, its quotas and the events its routes emit.
    for (const other of MICRO_APPS.values()) {
      if (other.id === app.id) continue;
      const clash = (app.routes ?? []).find((r) =>
        (other.routes ?? []).some((o) => routesOverlap(r, o))
      );
      if (clash) {
        throw new Error(
          `Zen.Apps.define(${app.id}): its route ${clash} overlaps the routes of ${other.id}; one path belongs to one app.`,
        );
      }
    }
    if (app.classes !== undefined) {
      const c = app.classes;
      if (!Array.isArray(c) || c.some((x) => typeof x !== "string" || !APP_CLASS.test(x))) {
        throw new Error(
          `Zen.Apps.define(${app.id}): classes is a list of class names, never a server class (_User…).`,
        );
      }
      // One class, one micro-app: whose scoped sessions may follow it is never ambiguous.
      for (const other of MICRO_APPS.values()) {
        const clash = other.id !== app.id && c.find((x) => other.classes?.includes(x));
        if (clash) {
          throw new Error(
            `Zen.Apps.define(${app.id}): the class ${clash} belongs to ${other.id}; one class belongs to one app.`,
          );
        }
      }
      app = { ...app, classes: [...new Set(c)] };
    }
    if (app.tenantRoles !== undefined) {
      const m = app.tenantRoles;
      if (
        !m || typeof m !== "object" || Array.isArray(m) ||
        Object.entries(m).some(([k, v]) => !k || typeof v !== "string" || !v)
      ) {
        throw new Error(
          `Zen.Apps.define(${app.id}): tenantRoles maps role names to non-empty role names.`,
        );
      }
      // A plain copy: no prototype keys (constructor, __proto__) can match a role.
      app = { ...app, tenantRoles: Object.assign(Object.create(null), m) };
    }
    if (app.ownerRoles !== undefined) {
      const r = app.ownerRoles;
      if (!Array.isArray(r) || r.some((x) => typeof x !== "string" || !x)) {
        throw new Error(
          `Zen.Apps.define(${app.id}): ownerRoles is a list of non-empty role names.`,
        );
      }
      app = { ...app, ownerRoles: [...r] };
    }
    if (app.limitsSchema !== undefined) {
      const m = app.limitsSchema;
      const bad = !m || typeof m !== "object" || Array.isArray(m)
        ? "(the schema)"
        : Object.entries(m).find(([k, v]) =>
          !LIMIT_KEY.test(k) || !v || typeof v.label !== "string" || !v.label ||
          (v.type !== undefined && v.type !== "integer" && v.type !== "number") ||
          (v.min !== undefined && typeof v.min !== "number")
        )?.[0];
      if (bad) {
        throw new Error(
          `Zen.Apps.define(${app.id}): limitsSchema ${bad}: a name and { label, type?: "integer" | "number", min? }.`,
        );
      }
      app = { ...app, limitsSchema: Object.assign(Object.create(null), m) };
    }
    MICRO_APPS.set(app.id, app);
    return app;
  },
  get: (id: string): MicroApp | undefined => MICRO_APPS.get(id),
  list: (): MicroApp[] => [...MICRO_APPS.values()],
};
