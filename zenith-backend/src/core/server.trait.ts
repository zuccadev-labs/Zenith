/**
 * Core Zenith server: builds the HTTP handler from all traits, initializes API keys, rate limiting, CORS, and app ID validation.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  applyCORS,
  applyRateLimit,
  buildDynamicRouter,
  createRequestHandler,
  extractContext,
  resolveAuthentication,
  validateAppId,
} from "./mod.ts";
import { hstsEnabled, productionMode, staticMasterKeyEnabled } from "./pipeline.ts";
import { resolveMaxBodyBytes } from "./body-limit.ts";
import { fromParseJsBody, MAX_BASE64_UPLOAD_BYTES } from "./parse-js-body.ts";
import { errRes } from "./trait-utils.ts";
import type { ZenithConfig } from "./types.ts";
import { ApiKeyManager } from "../security/api-keys/manager.ts";
import { apiKeyRoutes, apiKeyStoreFor } from "../security/api-keys/routes.ts";
import { PerKeyRateLimiter } from "../security/api-keys/middleware.ts";
import { type RateLimitStore, requestsPerMinute } from "../security/rate-limit-store.ts";
import { bootstrapApiKey } from "../security/api-keys/bootstrap.ts";
import { InternalTokenReplayCache, signInternalToken } from "../security/internal-token.ts";
import { claimDelivery, type DeliveryDb } from "../security/inbound-replay.ts";

/** The app's `readOnlyMasterKey`, if any. One equal to the master key would silently not be read-only: it throws. */
function checkedReadOnlyKey(config: ZenithConfig): string | undefined {
  const key = config.readOnlyMasterKey;
  if (key === undefined) return undefined;
  if (typeof key !== "string" || !key.trim()) {
    throw new Error("readOnlyMasterKey: a non-empty string, or leave it out.");
  }
  if (key === config.masterKey) throw new Error("readOnlyMasterKey must differ from masterKey.");
  return key;
}

type Dispatch = (req: Request, ctx: any) => Promise<Response>;

/**
 * Usage metering around the router's dispatch (`billing-metering`, traits/billing/metering.ts, composed with
 * `features.saas`): each request of a signed-in user counts one `api_requests` and its response size in
 * `bandwidth_bytes` (the Content-Length, or 1 KB for a 200 without one), per app and user. With a quota policy
 * installed, a user whose window has reached its `api_requests` limit gets 429 (code 155) before the route runs.
 * Metering never fails a request: if the check itself fails, the request goes on.
 */
export function withUsageMetering(
  dispatch: Dispatch,
  billing: () => any,
  appId: string,
): Dispatch {
  return async (req, ctx) => {
    const meter = billing();
    const userId: string | undefined = ctx?.auth?.userId;
    if (!meter || !userId) return await dispatch(req, ctx);
    const usage = { appId };
    if (typeof meter.checkQuota === "function") {
      const quota = await Promise.resolve(meter.checkQuota(appId, userId, "api_requests"))
        .catch(() => null);
      if (quota && quota.allowed === false) {
        return new Response(
          JSON.stringify({ code: 155, error: "Usage quota exceeded for api_requests." }),
          { status: 429, headers: { "content-type": "application/json" } },
        );
      }
    }
    const response = await dispatch(req, ctx);
    try {
      meter.consumeQuota(userId, "api_requests", 1, usage).catch(() => {});
      const bytes = parseInt(response.headers.get("Content-Length") ?? "", 10);
      if (!isNaN(bytes)) {
        meter.consumeQuota(userId, "bandwidth_bytes", bytes, usage).catch(() => {});
      } else if (response.status === 200) {
        meter.consumeQuota(userId, "bandwidth_bytes", 1024, usage).catch(() => {});
      }
    } catch (_e) { /* noop: metering never blocks the response */ }
    return response;
  };
}

/**
 * @barrits-trait ZenithCoreServer
 * @barrits-summary ZenithCoreServer
 * @barrits-provides getHandler, initKeys, mintInternalToken, api-key-manager
 * @barrits-consumes authentication, ratelimit, telemetry
 * @barrits-tags uses:billing-metering
 * @barrits-state serverInstance
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const ServerTrait = createTraitDescriptor({
  name: "ZenithCoreServer",
  provides: ["getHandler", "initKeys", "mintInternalToken", "api-key-manager"],
  consumes: ["authentication", "ratelimit", "telemetry"],
  tags: ["uses:billing-metering"],
  state: ["serverInstance"],
  runtimes: ["deno"],
  create: (deps: Record<string, unknown>) => {
    let _publicKey = "";
    let _privateKey = "";
    /** Public keys being rotated out: tokens signed with them (by their kid) still verify. */
    let _previousKeys: string[] = [];
    let _appId: string | undefined;
    // [H-2/H-3 mitigation] API key manager + rate limiter, one per app. The store depends on the
    // app's database (MongoDB when available), so it is built with the first handler.
    let apiKeys: { manager: ApiKeyManager; store: ReturnType<typeof apiKeyStoreFor> } | null = null;
    // Per-key limits count in the ratelimit trait's store (memory, or MongoDB shared by every replica): the
    // same store as the per-IP limit, chosen at boot (mod.ts, `rateLimit.store`).
    const perKeyRateLimiter = new PerKeyRateLimiter(() =>
      ((deps as { traits?: Record<string, { store?: RateLimitStore }> }).traits?.["ratelimit"])
        ?.store
    );
    return {
      /** The app's API key manager once the handler is built (null before): customers' own keys use it (ADR-022). */
      "api-key-manager": () => apiKeys?.manager ?? null,
      // Empty keys turn Zen-Internal-Token off: the boot passes them empty in production without Vault
      // (internalTokenPolicy in src/security/internal-token.ts).
      initKeys: (privateKey: string, publicKey: string, previousPublicKeys: string[] = []) => {
        _privateKey = privateKey;
        _publicKey = publicKey;
        _previousKeys = publicKey ? previousPublicKeys.filter(Boolean) : [];
      },
      /**
       * A `Zen-Internal-Token` for this app, signed with its key: master access for `sub`, `ttlSec` ≤ 300; with
       * `readonly`, only to read, and without secrets.
       */
      mintInternalToken: (opts: { sub: string; ttlSec?: number; readonly?: boolean }) => {
        if (!_privateKey) {
          throw new Error(
            "Zen-Internal-Token is off on this server (production without Vault; see ZENITH_INTERNAL_TOKEN_KEYSTORE).",
          );
        }
        if (!_appId) {
          throw new Error("Zen-Internal-Token: build the handler before minting tokens.");
        }
        return signInternalToken(_privateKey, { ...opts, appId: _appId });
      },
      getHandler: (config: ZenithConfig) => {
        _appId = config.appId;
        // barrits hands every composed capability, live, under `traits`.
        const caps = (deps as any).traits as Record<string, any>;
        const obs = caps["telemetry"];
        obs?.log?.(`[ZenithServer] Building handler for App ID: ${config.appId}`);

        // 1. Construir el Router con dependencias inyectadas (Auto-descubrimiento)
        if (!apiKeys) {
          const store = apiKeyStoreFor(config as { databaseURI?: string }, (m) => obs?.warn?.(m));
          apiKeys = { store, manager: new ApiKeyManager(store) };
        }
        const apiKeyManager = apiKeys.manager;
        // The API key routes go before Cloud Code's own routes (Zen.API.defineRoute), which come last.
        const maxBodyBytes = resolveMaxBodyBytes(
          config.maxBodyBytes,
          Deno.env.get("ZENITH_MAX_BODY_BYTES"),
        );
        const router = buildDynamicRouter(
          deps,
          apiKeyRoutes(config.appId, apiKeys.manager, apiKeys.store),
          { maxBodyBytes },
        );

        // 2. Bootstrap: si la app no tiene keys, crear una sk_live (solo dev)
        //    Esto se hace sincrónicamente antes de armar el pipeline para que
        //    el operador pueda usar la key inmediatamente.
        bootstrapApiKey(apiKeyManager, {
          appId: config.appId,
          appName: (config as any).appName,
        }).catch((err) => {
          obs?.warn?.(`[ZenithServer] Bootstrap key creation failed: ${err.message}`);
        });

        const rateLimit = applyRateLimit(
          caps["ratelimit"],
          requestsPerMinute(config.rateLimit?.requestsPerMinute),
          caps["cells"]?.grantOf,
        );
        const authenticate = resolveAuthentication(caps["authentication"]);

        const oneTimeTokens = ["on", "true", "1"].includes(
          (Deno.env.get("ZENITH_INTERNAL_TOKEN_ONE_TIME") ?? "").toLowerCase(),
        );
        // 3. Definir el Pipeline Funcional (con API key auth + master key fallback)
        const pipeline = [
          extractContext({
            configMasterKey: config.masterKey as string,
            readOnlyMasterKey: checkedReadOnlyKey(config),
            publicKeyStr: _publicKey ? [_publicKey, ..._previousKeys] : "",
            internalTokenReplay: oneTimeTokens ? new InternalTokenReplayCache() : undefined,
            claimInternalToken: oneTimeTokens
              ? async (jti, ttlSeconds) =>
                !!await claimDelivery(caps["db"] as DeliveryDb, "internal.token", jti, {
                  ttlSeconds,
                })
              : undefined,
            trustedProxies: (config as any).trustedProxies ?? [],
            apiKeyManager,
            rateLimiter: perKeyRateLimiter,
            audit: true,
            appId: config.appId,
            staticMasterKey: staticMasterKeyEnabled(
              config.masterKeyOverHttp,
              Deno.env.get("ZENITH_MASTER_KEY_HTTP"),
              productionMode(),
            ),
            // Failed API key attempts count per address in the ratelimit trait's store (`keyfail:<ip>`).
            failureStore: () =>
              ((deps as { traits?: Record<string, { store?: RateLimitStore }> }).traits
                ?.["ratelimit"])
                ?.store,
            onMasterKey: () => caps["metric-registry"]?.increment("zenith_master_key_usage_total"),
            onApiKey: (env) =>
              caps["metric-registry"]?.increment("zenith_api_key_requests_total", { env }),
            onInternalToken: (outcome) =>
              caps["metric-registry"]?.increment("zenith_internal_token_total", { outcome }),
          }),
          applyCORS("*"),
          validateAppId(config.appId, (req) => {
            const url = new URL(req.url);
            return router.appIdOptional(req.method, url.pathname);
          }),
          authenticate,
          rateLimit,
        ];

        // 3. Crear el Request Handler con Telemetría Global
        const rawDispatch = router.dispatch();
        // GraphQL's sign-in, files, functions and classes are the REST routes themselves: their requests come back
        // here with the caller already resolved, and count in the per-address limit of the route they go to.
        caps["graphql"]?.connect?.({
          dispatch: async (req: Request, ctx: any) =>
            await rawDispatch(req, await rateLimit(req, ctx)),
          authenticate,
          maxBodyBytes,
        });

        const metered = withUsageMetering(
          rawDispatch,
          () => caps["billing-metering"],
          config.appId,
        );

        // Before, metering ran only inside the tracing span, so without a `withSpan` nothing was counted.
        const tracedDispatch = async (req: Request, ctx: any) => {
          const url = new URL(req.url);
          const currentObs = caps["telemetry"];
          if (currentObs?.withSpan) {
            return await currentObs.withSpan(`HTTP ${req.method} ${url.pathname}`, {
              "http.method": req.method,
              "http.url": url.pathname,
            }, () => metered(req, ctx));
          }
          return await metered(req, ctx);
        };

        const handler = createRequestHandler(pipeline, tracedDispatch, "*", {
          hsts: hstsEnabled(config.hsts, Deno.env.get("ZENITH_HSTS")),
          trustedProxies: (config as any).trustedProxies ?? [],
        }, (pathname) => caps["storage"]?.optionsHeaders?.(pathname) ?? {});
        // HTTP metrics (http_requests_total, http_request_duration_seconds) around everything, so the 401
        // and 429 the pipeline answers count too. Before, the middleware existed but nothing called it: the
        // availability SLO, the latency panels and the error alerts had no data.
        const httpMetrics = caps["observability"]?.middleware;
        const served = httpMetrics
          ? (req: Request) =>
            httpMetrics(
              req,
              () => handler(req),
              (m: string, p: string) => router.routeOf(m, p),
            ) as Promise<
              Response
            >
          : handler;
        // The Parse JS SDK sends its credentials and method in the body (parse-js-body.ts): it becomes the request
        // the other SDKs send before anything else reads it. A base64 file it posts may be as large as files.maxBytes.
        return async (req: Request) => {
          // An inbound route (a webhook) needs its body as it came and under its own limit: never rewritten.
          if (router.isInbound(req.method, new URL(req.url).pathname)) return await served(req);
          let parsed: Request;
          try {
            parsed = await fromParseJsBody(
              req,
              maxBodyBytes,
              // Decoded in memory: a larger file goes as bytes, which stream.
              Math.min(caps["storage"]?.uploadPolicy?.()?.maxBytes ?? 0, MAX_BASE64_UPLOAD_BYTES),
            );
          } catch (e) {
            return errRes(e);
          }
          return await served(parsed);
        };
      },
    };
  },
});
