/**
 * @module @zenith/core/micro-apps
 *
 * The process's micro-apps (ADR-022): what `Zen.Apps.define` declares. Cloud Code may declare them before or
 * after the engine boots, so the registry lives here and the licenses piece reads it live. Without that piece a
 * declaration has no effect: nothing is gated.
 */
import type { KeyPolicy } from "../traits/tenant/tenant.trait.ts";

/** Limits of a plan or a license. Absent = no limit. Other fields are the micro-app's own. */
export interface LicenseLimits {
  requestsPerMonth?: number;
  requestsPerMinute?: number;
  maxKeys?: number;
  [field: string]: unknown;
}

export interface MicroApp {
  /** Lowercase letters, digits, `-` and `_`. */
  id: string;
  name?: string;
  /** Its Cloud Code functions: a name prefix (`"memory_"`) or the exact names. */
  functions?: string | string[];
  /** Path prefixes of its routes (`/memory/`). */
  routes?: string[];
  /** Plans by name, with their limits. */
  plans?: Record<string, LicenseLimits>;
  /** Veto over a customer's new keys (tenant.trait.ts, KeyPolicy). */
  keyPolicy?: KeyPolicy;
}

const APP_ID = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** Every declared micro-app, by id. */
export const MICRO_APPS = new Map<string, MicroApp>();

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
    if (app.routes?.some((r) => typeof r !== "string" || !r.startsWith("/") || r === "/")) {
      throw new Error(
        `Zen.Apps.define(${app.id}): routes are path prefixes like "/memory/", never "/".`,
      );
    }
    MICRO_APPS.set(app.id, app);
    return app;
  },
  get: (id: string): MicroApp | undefined => MICRO_APPS.get(id),
  list: (): MicroApp[] => [...MICRO_APPS.values()],
};
