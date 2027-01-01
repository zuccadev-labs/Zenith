/**
 * Parse Config and server info, as Parse Server serves them.
 *
 * - **`GET /config`** (public, like Parse): the app's parameters, `{params}`. Parameters marked master-only are left
 *   out unless the caller holds the master key, which also gets `masterKeyOnly`.
 * - **`PUT /config`** (master): `{params, masterKeyOnly?}`. Each parameter is set, or removed with
 *   `{"__op": "Delete"}`; the others are kept. Answers `{result: true}`.
 * - **`GET /serverInfo`** (master): the server version and features in Parse's shape, and Zenith's own (server-info.ts).
 * - **`GET /security`** (master, with `security.enableCheck`): Parse's security report (security-check.ts).
 *
 * The parameters live in one `_GlobalConfig` object (`objectId` "params"). Each replica keeps them for 5 s, so a change
 * reaches every replica within that time; the replica that changes them sees it at once. Cloud Code reads them
 * with `Zen.Config.get()`.
 *
 * `PUT /config` runs the `beforeSave` and `afterSave` of `_Config`, as Parse Server does: `object` is what is sent (and
 * after saving, all the parameters), `original` what there was. beforeSave refuses by throwing; what it changes in
 * `object` is not stored. `Zen.Config.save` runs neither: it is the app's own code.
 */
import { describeAnswers, describeBodies, free, listOf, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { FALLBACK_ROUTES_CAPABILITY } from "../../core/route-collection.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { wireJson } from "../../core/trait-utils.ts";
import type { RuntimeFeatures } from "../../core/runtime-features.ts";
import type { ZenithConfig } from "../../core/types.ts";
import { runRegistryTrigger } from "../cloud/registry-triggers.ts";
import { clientContext, requestInfo } from "../cloud/request-info.ts";
import { type CallLimiter, triggerFailure } from "../cloud/validator.ts";
import { type SecurityReport, securityReport } from "./security-check.ts";
import { serverInfo, type ServerSettings } from "./server-info.ts";

export const CONFIG_CLASS = "_GlobalConfig";
/** The one object that holds the config (the id `Zen.Config.save` has always used). */
const CONFIG_ID = "params";
/** The name its triggers go by, `Parse.Cloud.beforeSave(Parse.Config, …)`: Parse Server's. */
const CONFIG_TRIGGER = "_Config";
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
 * @barrits-provides parse-config, parse-config-routes, fallback-routes
 * @barrits-consumes db
 * @barrits-tags uses:runtime-features
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ParseConfigTrait = createTraitDescriptor({
  name: "ZenithParseConfig",
  provides: ["parse-config", "parse-config-routes", FALLBACK_ROUTES_CAPABILITY],
  consumes: ["db"],
  tags: ["uses:runtime-features"],
  runtimes: ["deno"],
  summary: "Parse Config (/config) and /serverInfo, as Parse Server serves them.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const features = deps.traits["runtime-features"] as RuntimeFeatures | undefined;
    let settings: ServerSettings | undefined;
    let app: { config: ZenithConfig; production: boolean } | undefined;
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
      /** The settings `/serverInfo` shows; createZenithApp calls it at boot. */
      configure: (next: ServerSettings, config = {} as ZenithConfig) => {
        settings = next;
        app = { config, production: next.production };
      },
      /** The report of `GET /security` (security-check.ts); 119 unless `security.enableCheck` is on. */
      securityReport: async (): Promise<SecurityReport> => {
        if (!app?.config.security?.enableCheck) {
          throw new ZenithError(
            ZenithErrorCode.OPERATION_FORBIDDEN,
            "Security check is not enabled: set security.enableCheck.",
            403,
          );
        }
        const keys = deps.traits["api-key-manager"]?.() ?? null;
        return securityReport({
          ...app,
          env: (name) => Deno.env.get(name),
          schemas: await deps.traits["schema"].loadSchemas(),
          apiKeys: keys ? await keys.listByApp(app.config.appId) : null,
        });
      },
      /** `security.enableCheckLog`: what fails, to the log, once the server is up. */
      startBackground: async () => {
        const wanted = app?.config.security;
        if (!wanted?.enableCheck || !wanted.enableCheckLog) return;
        const { groups } = await api.securityReport();
        for (const c of groups.flatMap((g) => g.checks)) {
          if (c.state === "fail") {
            console.warn(`[Security] ${c.title}: ${c.warning} ${c.solution}`);
          }
        }
      },
      /** The answer of `GET /serverInfo` (server-info.ts). */
      serverInfo: (o: { readOnly?: boolean } = {}) =>
        serverInfo({
          pieces: features?.pieces() ?? [],
          settings,
          readOnly: o.readOnly === true,
          securityCheck: app?.config.security?.enableCheck === true,
        }),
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
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const body = await req.json().catch(() => {
            throw invalid("The body must be JSON.");
          });
          const before = await load();
          // A body that cannot be stored reaches no trigger.
          applyConfigUpdate(before, body);
          const info = requestInfo(req, ctx);
          const request = {
            ...info,
            context: clientContext(info.context),
            master: true,
            ...(Object.keys(before.params).length ? { original: before.params } : {}),
          };
          const limiter = deps.traits["ratelimit"] as CallLimiter | undefined;
          try {
            await runRegistryTrigger("beforeSave", CONFIG_TRIGGER, {
              ...request,
              object: structuredClone(body.params),
            }, limiter);
          } catch (e) {
            throw triggerFailure(e);
          }
          const { params } = await api.update(body);
          // Already saved: a failing afterSave is logged, not returned, as for the objects.
          await runRegistryTrigger("afterSave", CONFIG_TRIGGER, { ...request, object: params })
            .catch((e) => console.error(`[Cloud:afterSave:${CONFIG_TRIGGER}]`, e?.message ?? e));
          return json({ result: true });
        },
      },
      {
        method: "GET" as const,
        path: "/serverInfo",
        readOnly: true,
        _openapi: {
          tag: "Config",
          summary: "Versión y funciones del servidor, como en Parse",
          description: "Además, en `zenith`: las piezas, los ajustes y los límites en vigor.",
        },
        // deno-lint-ignore no-explicit-any
        handler: (_req: Request, ctx: any) => json(api.serverInfo({ readOnly: ctx?.readOnly })),
      },
      {
        method: "GET" as const,
        path: "/security",
        // Names of settings, classes and fields, never a value.
        readOnly: true,
        _openapi: {
          tag: "Config",
          summary: "Informe de seguridad del servidor, como en Parse",
          description:
            "{ report: { version, state, groups: [{ name, state, checks }] } }. Hay que encenderlo con security.enableCheck.",
        },
        handler: async () => json({ report: await api.securityReport() }),
      },
    ];

    describeBodies(routes, {
      "PUT /config": object({
        params: free('Cada parámetro con su valor nuevo, o {"__op": "Delete"}'),
        masterKeyOnly: {
          type: "object",
          additionalProperties: { type: "boolean" },
          description: "Los parámetros que solo ve la master key",
        },
      }, { required: ["params"] }),
    });

    describeAnswers(routes, {
      "GET /config": object({
        params: free("Cada parámetro con su valor"),
        masterKeyOnly: {
          type: "object",
          additionalProperties: { type: "boolean" },
          description: "Con la master key: los parámetros que solo ve ella",
        },
      }, { required: ["params"] }),
      "PUT /config": object({ result: "boolean!" }),
      "GET /serverInfo": object({
        parseServerVersion: "string!",
        server: "string!",
        features: "object! Lo que pregunta Parse Dashboard",
        zenith: object({
          version: "string!",
          deno: "string",
          readOnly: "boolean",
          production: "boolean",
          allowClientClassCreation: "boolean",
          masterKeyOverHttp: "boolean",
          liveQueryClasses: "string[]",
          users: "boolean",
          limits: { type: "object", additionalProperties: { type: "integer" } },
          pieces: listOf(object({
            id: "string!",
            group: "string!",
            summary: "string",
            required: "boolean",
            loaded: "boolean",
            enabled: "boolean",
          })),
        }, { additionalProperties: true }),
      }),
      "GET /security": object({
        report: object({
          version: "string!",
          state: "string!",
          groups: listOf(object({
            name: "string!",
            state: "string!",
            checks: listOf(
              object({ title: "string", state: "string" }, { additionalProperties: true }),
            ),
          })),
        }),
      }, { required: ["report"] }),
    });

    // Last of all: the events piece has `POST /events/emit`, and an app may have routes of its own there.
    const fallback = [
      {
        method: "POST" as const,
        path: "/events/:eventName",
        access: "public" as const,
        _openapi: {
          tag: "Config",
          summary:
            "Parse.Analytics: responde {} y no guarda nada, como Parse Server sin adaptador de analítica",
        },
        handler: () => json({}),
      },
    ];
    describeBodies(fallback, {
      "POST /events/:eventName": free("dimensions y at, que nadie lee"),
    });
    describeAnswers(fallback, { "POST /events/:eventName": object({}) });

    return {
      "parse-config": api,
      "parse-config-routes": routes,
      [FALLBACK_ROUTES_CAPABILITY]: fallback,
    };
  },
});
