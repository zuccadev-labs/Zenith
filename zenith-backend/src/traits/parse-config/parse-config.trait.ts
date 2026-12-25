/**
 * Parse Config and server info, as Parse Server serves them.
 *
 * - **`GET /config`** (public, like Parse): the app's parameters, `{params}`. Parameters marked master-only are left
 *   out unless the caller holds the master key, which also gets `masterKeyOnly`.
 * - **`PUT /config`** (master): `{params, masterKeyOnly?}`. Each parameter is set, or removed with
 *   `{"__op": "Delete"}`; the others are kept. Answers `{result: true}`.
 * - **`GET /serverInfo`** (master): the server version and which features it has, in Parse's shape.
 *
 * The parameters live in one `_GlobalConfig` object (`objectId` "params"). Each replica keeps them for 5 s, so a change
 * reaches every replica within that time; the replica that changes them sees it at once. Cloud Code reads them
 * with `Zen.Config.get()`.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { wireJson } from "../../core/trait-utils.ts";
import { ZENITH_VERSION } from "../../version.ts";

export const CONFIG_CLASS = "_GlobalConfig";
/** The one object that holds the config (the id `Zen.Config.save` has always used). */
const CONFIG_ID = "params";
const CACHE_MS = 5_000;
/** Upper bound of the stored parameters, as JSON. */
export const MAX_CONFIG_BYTES = 128 * 1024;
const PARAM_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;

/** The parameters of the Parse Config: name to any JSON value. */
export type ParseConfigParams = Record<string, unknown>;
type Params = ParseConfigParams;

/** The stored Parse Config (`GET /config`): the parameters and which of them only the master key reads. */
export interface ParseConfig {
  /** Parameter values by name. */
  params: ParseConfigParams;
  /** Names of the parameters hidden from non-master reads. */
  masterKeyOnly: Record<string, true>;
}

const json = (body: unknown, status = 200) =>
  new Response(wireJson(body), { status, headers: { "content-type": "application/json" } });
const invalid = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_JSON, msg, 400);

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const isDelete = (v: unknown) => isObject(v) && v.__op === "Delete";

/** A stored value may not carry Mongo operators or dotted keys at any depth. */
function checkValue(v: unknown, depth = 0): void {
  if (depth > 32) throw invalid("A config value is nested too deeply.");
  if (Array.isArray(v)) { for (const x of v) checkValue(x, depth + 1); }
  else if (isObject(v)) {
    for (const [k, x] of Object.entries(v)) {
      if (k.startsWith("$") || k.includes(".")) {
        throw invalid(`Invalid key inside a config value: ${JSON.stringify(k)}.`);
      }
      checkValue(x, depth + 1);
    }
  }
}

/** The config after applying a `PUT /config` body to `current`. Throws 107 on a malformed body. */
export function applyConfigUpdate(current: ParseConfig, body: unknown): ParseConfig {
  if (!isObject(body) || !isObject(body.params)) {
    throw invalid('The body must be {"params": {...}, "masterKeyOnly": {...}}.');
  }
  if (body.masterKeyOnly !== undefined && !isObject(body.masterKeyOnly)) {
    throw invalid("masterKeyOnly must be an object of booleans.");
  }
  const params: Params = { ...current.params };
  const masterKeyOnly: Record<string, true> = { ...current.masterKeyOnly };
  for (const [k, v] of Object.entries(body.params)) {
    if (!PARAM_NAME.test(k)) throw invalid(`Invalid config parameter name: ${JSON.stringify(k)}.`);
    if (isDelete(v)) {
      delete params[k];
      delete masterKeyOnly[k];
      continue;
    }
    checkValue(v);
    params[k] = v;
  }
  for (const [k, v] of Object.entries(body.masterKeyOnly ?? {})) {
    if (typeof v !== "boolean") throw invalid("masterKeyOnly must be an object of booleans.");
    if (!Object.hasOwn(params, k)) continue;
    if (v) masterKeyOnly[k] = true;
    else delete masterKeyOnly[k];
  }
  const out = { params, masterKeyOnly };
  if (new TextEncoder().encode(JSON.stringify(out)).length > MAX_CONFIG_BYTES) {
    throw new ZenithError(
      ZenithErrorCode.OBJECT_TOO_LARGE,
      `The config may take at most ${MAX_CONFIG_BYTES} bytes.`,
      413,
    );
  }
  return out;
}

/** What a caller reads of the config: master-only parameters only with the master key. */
export function visibleConfig(c: ParseConfig, master: boolean, readOnly = false) {
  if (master && !readOnly) return { params: c.params, masterKeyOnly: c.masterKeyOnly };
  return {
    params: Object.fromEntries(Object.entries(c.params).filter(([k]) => !c.masterKeyOnly[k])),
    // Read-only master access learns which parameters are master-only, not their values: they may be secrets.
    ...(master ? { masterKeyOnly: c.masterKeyOnly } : {}),
  };
}

/**
 * @barrits-trait ZenithParseConfig
 * @barrits-summary ZenithParseConfig
 * @barrits-provides parse-config, parse-config-routes
 * @barrits-consumes db
 * @barrits-tags uses:cloudHooks, uses:push
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ParseConfigTrait = createTraitDescriptor({
  name: "ZenithParseConfig",
  provides: ["parse-config", "parse-config-routes"],
  consumes: ["db"],
  tags: ["uses:cloudHooks", "uses:push"],
  runtimes: ["deno"],
  summary: "Parse Config (/config) and /serverInfo, as Parse Server serves them.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    let cached: { at: number; value: ParseConfig } | null = null;

    const load = async (): Promise<ParseConfig> => {
      if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
      const row = await db.read(CONFIG_CLASS, CONFIG_ID);
      const value: ParseConfig = {
        params: isObject(row?.params) ? row.params : {},
        masterKeyOnly: isObject(row?.masterKeyOnly)
          ? row.masterKeyOnly as Record<string, true>
          : {},
      };
      cached = { at: Date.now(), value };
      return value;
    };

    const api = {
      /** The whole config, master-only parameters included (Cloud Code runs with the server's access). */
      get: load,
      /** Applies a `PUT /config` body. */
      update: async (body: unknown): Promise<ParseConfig> => {
        cached = null;
        const next = applyConfigUpdate(await load(), body);
        await db.upsert(CONFIG_CLASS, { objectId: CONFIG_ID }, {
          params: next.params,
          masterKeyOnly: next.masterKeyOnly,
          updatedAt: new Date().toISOString(),
        });
        cached = { at: Date.now(), value: next };
        return next;
      },
      /** Parse's `/serverInfo`: what this server has, from the pieces that are on. */
      serverInfo: () => {
        const hooks = !!deps.traits["cloudHooks"];
        const push = !!deps.traits["push"];
        const crud = (on: boolean) => ({ create: on, read: on, update: on, delete: on });
        return {
          parseServerVersion: ZENITH_VERSION,
          server: "zenith",
          features: {
            globalConfig: crud(true),
            hooks: crud(hooks),
            cloudCode: { jobs: true },
            logs: { level: false, size: false, order: false, until: false, from: false },
            push: {
              immediatePush: push,
              scheduledPush: false,
              storedPushData: false,
              pushAudiences: false,
              localization: false,
            },
            schemas: {
              addField: true,
              removeField: true,
              addClass: true,
              removeClass: true,
              clearAllDataFromClass: true,
              exportClass: false,
              editClassLevelPermissions: true,
              editPointerPermissions: false,
            },
          },
        };
      },
    };

    // deno-lint-ignore no-explicit-any
    const isMaster = (ctx: any) => ctx?.master === true;

    const routes = [
      {
        method: "GET" as const,
        path: "/config",
        readOnly: true,
        access: "public" as const,
        _openapi: {
          tag: "Config",
          summary: "Lee los parámetros de la app (Parse Config)",
          description: "Los parámetros solo de master no salen sin la master key.",
        },
        // deno-lint-ignore no-explicit-any
        handler: async (_req: Request, ctx: any) =>
          json(visibleConfig(await load(), isMaster(ctx), ctx?.readOnly === true)),
      },
      {
        method: "PUT" as const,
        path: "/config",
        _openapi: {
          tag: "Config",
          summary: "Cambia parámetros de la app",
          description:
            'Cada parámetro se pone o se borra con {"__op": "Delete"}; los demás se quedan.',
        },
        handler: async (req: Request) => {
          const body = await req.json().catch(() => {
            throw invalid("The body must be JSON.");
          });
          await api.update(body);
          return json({ result: true });
        },
      },
      {
        method: "GET" as const,
        path: "/serverInfo",
        readOnly: true,
        _openapi: { tag: "Config", summary: "Versión y funciones del servidor, como en Parse" },
        handler: () => json(api.serverInfo()),
      },
    ];

    return { "parse-config": api, "parse-config-routes": routes };
  },
});
