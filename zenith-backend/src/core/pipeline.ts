/**
 * @module @zenith/core/pipeline
 * Pipeline funcional de requests — reemplaza la cadena de middlewares de Express.
 *
 * Cada paso del pipeline es una función pura que recibe un contexto inmutable
 * y retorna un nuevo contexto transformado o lanza un ZenithError.
 *
 * Inspirado en composePipeline de @zuccadev-labs/barrits pero especializado
 * para el ciclo de vida de una request HTTP en Zenith.
 */

import { currentApp } from "./app-scope.ts";
import { asRequest, zenithContext } from "./context.ts";
import { inProcess } from "./in-process.ts";
import { keepSessionToken } from "./session-token.ts";
import type { ZenithRequestContext } from "./types.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "./errors.ts";
import type { ApiKeyManager } from "../security/api-keys/manager.ts";
import {
  extractAndVerifyKey,
  PerKeyRateLimiter,
  presentsApiKey,
} from "../security/api-keys/middleware.ts";
import { timingSafeEqualString } from "./crypto.ts";
import {
  INTERNAL_TOKEN_CLOCK_SKEW_SEC,
  type InternalTokenReplayCache,
  type InternalTokenResult,
  verifyInternalToken,
} from "../security/internal-token.ts";
import { audit } from "../security/api-keys/audit.ts";
import { ipAllowed, limitAddressOf, parseCidr } from "./net.ts";
import {
  auditInternalGrantUsed,
  auditMasterKeyRefused,
  auditMasterKeyUsed,
  auditScopedGrantUsed,
  auditSuppressedRefusals,
  type MasterAuditRequest,
  MasterRefusalLimiter,
} from "../security/master-audit.ts";
import { DEFAULT_REQUESTS_PER_MINUTE, type RateLimitStore } from "../security/rate-limit-store.ts";

// ─── Tipos del Pipeline ────────────────────────────────────────────────────────

export type PipelineStep = (
  req: Request,
  ctx: ZenithRequestContext,
) => Promise<ZenithRequestContext>;

export type RouteHandler = (
  req: Request,
  ctx: ZenithRequestContext,
) => Promise<Response>;

/**
 * Opciones para `extractContext`.
 *
 * El sistema de API Keys estilo Stripe (Phase 0.D) es el método de auth
 * preferido. El master key estática sigue siendo válida SOLO para:
 *   - Compat con SDK Parse-Server legacy
 *   - Operaciones de bootstrap (migración de datos, etc.)
 *   - Requests desde localhost (donde se asume un operador/admin)
 *
 * Orden de prioridad:
 *   1. JWT Zen-Internal-Token (firma RSA + claims) — si está, master key válido
 *   2. API key (Bearer / X-API-Key / Zen-Api-Key / X-Parse-REST-API-Key)
 *      — si está y es válida, setea ctx.apiKey, NO masterKey
 *   3. Master key estática — solo desde localhost, comparación en tiempo constante
 */
export interface ExtractContextOpts {
  configMasterKey: string;
  /** Parse's `readOnlyMasterKey`: accepted where the master key is, for read-only master access. */
  readOnlyMasterKey?: string;
  /** The app's public key for Zen-Internal-Token, or its keys: the current one first, then any being rotated out. */
  publicKeyStr?: string | readonly string[];
  /** With it, each Zen-Internal-Token works once (`jti`, security/internal-token.ts). */
  internalTokenReplay?: InternalTokenReplayCache;
  /** Records an accepted `jti` for every replica; false when one of them already took it. */
  claimInternalToken?: (jti: string, ttlSeconds: number) => Promise<boolean>;
  trustedProxies?: string[];
  /** Manager de API keys. Si no se provee, se cae directamente a master key. */
  apiKeyManager?: ApiKeyManager;
  /** Rate limiter por key. Si no se provee, se crea uno in-memory. */
  rateLimiter?: PerKeyRateLimiter;
  /** Si true, emite audit log en cada request (default: true) */
  audit?: boolean;
  /**
   * The app this pipeline serves. A key issued for another app is rejected (`wrong_app`): the
   * store can be shared by every app, and the Application-Id header is chosen by the caller.
   */
  appId?: string;
  /**
   * Called each time the static master key is accepted (`zenith_master_key_usage_total`): it should be
   * rare, and the ZenithMasterKeyUsed alert watches it.
   */
  onMasterKey?: () => void;
  /** Called for each request authenticated by an API key, with the key's environment (live/test). */
  onApiKey?: (env: string) => void;
  /** Called for each `Zen-Internal-Token` seen (`zenith_internal_token_total{outcome}`). */
  onInternalToken?: (outcome: "accepted" | "rejected") => void;
  /**
   * Whether the static master key is accepted at all over HTTP (default `true`, and then only from a loopback
   * socket without proxy headers). `false` leaves Zen-Internal-Token and API keys as the only master access:
   * see {@link staticMasterKeyEnabled}.
   */
  staticMasterKey?: boolean;
  /**
   * Where failed API key attempts count per client address (`keyfail:<ip>`, one-minute window). An address over
   * {@link MAX_KEY_FAILURES_PER_MINUTE} gets 429 before any key is verified. Without it, failures are not counted.
   */
  failureStore?: () => RateLimitStore | undefined;
  /**
   * Limits the `master_key.refused` lines, per reason (security/master-audit.ts). Default: one per pipeline,
   * 10 lines a minute for each reason.
   */
  masterRefusals?: MasterRefusalLimiter;
}

/**
 * Headers a reverse proxy adds to say who the client is. A request that carries any of them came through a proxy,
 * so its socket address is the proxy's, not the client's.
 */
export const PROXY_HEADERS = [
  "x-forwarded-for",
  "forwarded",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
] as const;

/** Failed API key attempts allowed per client address and minute before keys are no longer verified (429). */
export const MAX_KEY_FAILURES_PER_MINUTE = 20;

/** Production mode, the boot's rule: `--mode=production` or ZENITH_MODE=production. */
export function productionMode(): boolean {
  return Deno.args.includes("--mode=production") || Deno.env.get("ZENITH_MODE") === "production";
}

/**
 * Whether the static master key is accepted over HTTP (always from the server's own machine only):
 * `ZENITH_MASTER_KEY_HTTP` (`on`/`off`) wins over the `masterKeyOverHttp` setting. Without either, it is on in
 * development and off in production: a production server answers master access only to Zen-Internal-Token or an
 * API key with scope `*`, and the static key is a break-glass switch the operator turns on for a moment (the
 * first API key) and off again. Off, the master key is never accepted by the HTTP API.
 */
export function staticMasterKeyEnabled(
  configured: boolean | undefined,
  env?: string,
  production = false,
): boolean {
  const v = env?.trim().toLowerCase();
  if (v === "off" || v === "false" || v === "0") return false;
  if (v === "on" || v === "true" || v === "1") return true;
  return configured ?? !production;
}

/**
 * Whether the multi-app server logs one line per request (method, path and Application ID; never the query string
 * or headers). `ZENITH_REQUEST_LOG` (`on`/`off`) decides; without it, on in development and off in production.
 */
export function requestLogEnabled(
  env: string | undefined = Deno.env.get("ZENITH_REQUEST_LOG"),
  production: boolean = productionMode(),
): boolean {
  const v = env?.trim().toLowerCase();
  if (v === "off" || v === "false" || v === "0") return false;
  if (v === "on" || v === "true" || v === "1") return true;
  return !production;
}

/**
 * Boot warnings about how the server reads client addresses. In production with `trustedProxies` empty, a reverse
 * proxy in front makes every client share the proxy's address: the per-IP limits count them all together and the
 * API key IP lists see the proxy. The static master key is never at stake (a proxy header is never local).
 */
export function proxyBootWarnings(
  config: { trustedProxies?: string[]; masterKeyOverHttp?: boolean },
  production: boolean,
  env: string | undefined = Deno.env.get("ZENITH_MASTER_KEY_HTTP"),
): string[] {
  const out = (config.trustedProxies ?? []).filter((p) => !parseCidr(p)).map((p) =>
    `[ZenithBoot] trustedProxies: ${
      JSON.stringify(p)
    } is not an address nor a range (10.0.0.0/16) and is ignored.`
  );
  if (!production) return out;
  if (!config.trustedProxies?.length) {
    out.push(
      "[ZenithBoot] trustedProxies is empty: client addresses come from the socket. Behind a reverse proxy, list " +
        "its address in trustedProxies, or every client shares the proxy's per-IP rate limit and API key IP lists " +
        "see the proxy.",
    );
  }
  if (staticMasterKeyEnabled(config.masterKeyOverHttp, env, true)) {
    out.push(
      "[ZenithBoot] The static master key is turned on over HTTP from this machine (ZENITH_MASTER_KEY_HTTP / " +
        "masterKeyOverHttp). Turn it off again once your API keys exist, and use Zen-Internal-Token or an API key.",
    );
  }
  return out;
}

/** One ECS line per `Zen-Internal-Token` seen, accepted or not: master access over the network is audited. */
function auditInternalToken(
  result: { ok: true; claims: { sub: string; exp: number } } | { ok: false; reason: string },
  clientIp: string,
  enabled: boolean,
): void {
  if (!enabled) return;
  const line = JSON.stringify({
    "@timestamp": new Date().toISOString(),
    "log.level": result.ok ? "info" : "warn",
    "event.kind": "event",
    "event.category": "authentication",
    "event.action": result.ok ? "internal_token.accepted" : "internal_token.rejected",
    "event.dataset": "zenith.internal_token",
    "event.outcome": result.ok ? "success" : "failure",
    "client.ip": clientIp,
    ...(result.ok
      ? { "actor.id": result.claims.sub, "token.expires": result.claims.exp }
      : { "reason": result.reason }),
    "message": result.ok
      ? `Zen-Internal-Token accepted for ${result.claims.sub}`
      : `Zen-Internal-Token rejected: ${result.reason}`,
  });
  if (result.ok) console.log(line);
  else console.warn(line);
}

// ─── Pasos Estándar del Pipeline ──────────────────────────────────────────────

/**
 * Paso 1: Extrae el contexto base desde los headers modernos de Zenith.
 *
 * [SecOps H-02] La IP del cliente se lee del socket TCP real (`req.__socketAddr`),
 * que es inyectado por el handler de Deno.serve. X-Forwarded-For solo se confía
 * si la petición proviene de una IP en `trustedProxies`.
 *
 * [SecOps H-03] `Zen-Internal-Token`: JWT RS256 con alg fijo, `sub`, `iat`, `exp`, `aud` (el appId) e `iss`
 * obligatorios, vida máxima de 5 minutos, `kid` entre las claves aceptadas y, opcionalmente, `jti` de un solo uso
 * (src/security/internal-token.ts). Uno inválido es 401.
 *
 * [SecOps H-2/H-3 mitigado] API keys estilo Stripe son el método de auth
 * preferido. Si se provee `apiKeyManager` y la request trae una key válida,
 * `ctx.apiKey` se setea y `ctx.masterKey` queda undefined. La master key
 * estática solo se usa como fallback para localhost.
 */
export function extractContext(
  optsOrConfigMasterKey: string | ExtractContextOpts,
  legacyPublicKey?: string,
  legacyTrustedProxies: string[] = [],
): PipelineStep {
  // Compat: aceptar signature vieja (string, string, string[]) o nueva (objeto)
  const opts: ExtractContextOpts = typeof optsOrConfigMasterKey === "string"
    ? {
      configMasterKey: optsOrConfigMasterKey,
      publicKeyStr: legacyPublicKey,
      trustedProxies: legacyTrustedProxies,
    }
    : optsOrConfigMasterKey;
  const {
    configMasterKey,
    readOnlyMasterKey,
    publicKeyStr,
    trustedProxies: proxies = [],
    apiKeyManager,
    rateLimiter,
    audit: doAudit = true,
    appId: expectedAppId,
    staticMasterKey = true,
    failureStore,
  } = opts;
  const rateLimiterInstance = rateLimiter ?? new PerKeyRateLimiter();
  // Refused master keys are logged at most MASTER_REFUSALS_PER_WINDOW times a minute for each reason
  // (security/master-audit.ts).
  const masterRefusals = opts.masterRefusals ?? new MasterRefusalLimiter();

  return async (
    req: Request,
    _ctx: ZenithRequestContext,
  ): Promise<ZenithRequestContext> => {
    const headers = req.headers;
    const url = new URL(req.url);

    // ── Resolución Segura de IP del Cliente (H-02) ────────────────────────────
    // La IP real viene del socket TCP, inyectada por Deno.serve como __socketAddr.
    // NO confiamos en X-Forwarded-For a menos que la petición llegue de un proxy
    // cuya IP esté en trustedProxies (ej. Nginx, Cloudflare, AWS ALB).
    // Unknown address (a server that did not pass it) is "unknown", never local: before, it became
    // 0.0.0.0, which counted as localhost, so the master key worked from anywhere.
    const socketIp: string = (req as any).__socketAddr?.hostname ?? "unknown";
    let resolvedClientIp = socketIp;

    let forwardedAddress = false;
    if (proxies.length > 0 && ipAllowed(socketIp, proxies)) {
      // Only behind a trusted proxy. X-Forwarded-For is "client-supplied…, hop, hop": proxies append, so
      // the leftmost entries are whatever the client sent. Walk from the right and take the first address
      // that is not one of our proxies. Before, the leftmost entry won, so `X-Forwarded-For: 127.0.0.1`
      // through an appending proxy made the client local.
      const hops = (headers.get("X-Forwarded-For") ?? "").split(",").map((h) => h.trim())
        .filter(Boolean);
      let client: string | undefined;
      for (let i = hops.length - 1; i >= 0; i--) {
        client = hops[i];
        if (!ipAllowed(hops[i], proxies)) break;
      }
      client ??= headers.get("CF-Connecting-IP")?.trim() || undefined;
      if (client) {
        resolvedClientIp = client;
        forwardedAddress = true;
      }
    }

    // Local means the socket itself is loopback and nothing says the request was relayed. A forwarded address
    // never counts as local, and neither does a loopback socket carrying a proxy header: a reverse proxy on the
    // same host (Nginx, Caddy, a service-mesh sidecar) connects from 127.0.0.1 for every client of the Internet.
    // Before, with `trustedProxies` empty, such a request counted as local and the master key worked from anywhere.
    const viaProxy = PROXY_HEADERS.some((h) => headers.has(h));
    const isLocalhost = !forwardedAddress && !viaProxy &&
      (resolvedClientIp === "127.0.0.1" || resolvedClientIp === "::1" ||
        resolvedClientIp === "::ffff:127.0.0.1");
    // Whether that address tells clients apart: a request relayed by a proxy that is not trusted carries the
    // proxy's address (every client behind it shares it). Per-client limits read it (engine-auth.ts limitAddress).
    const clientIpSource = socketIp === "unknown"
      ? "unknown"
      : forwardedAddress
      ? "forwarded"
      : viaProxy
      ? "relayed"
      : "socket";
    // What the zenith.master audit lines say about the request: method, path without its query, address.
    // Refusals dropped in a window that has closed are counted now, on any request: no timer is needed.
    if (doAudit) auditSuppressedRefusals(masterRefusals);
    const auditedRequest = (): MasterAuditRequest => ({
      method: req.method,
      path: url.pathname,
      clientIp: resolvedClientIp,
      clientIpSource,
      appId: expectedAppId,
    });

    // The app's own Cloud Code asking for the master key (`useMasterKey` of the Parse SDK), as `Zen.DB` does.
    let isMasterKeyValid = inProcess(req)?.master === true;
    // Master access that only reads (security/read-only.ts): it only ever narrows isMasterKeyValid.
    let readOnly = false;
    let credentialCheck: Awaited<ReturnType<typeof extractAndVerifyKey>> | null = null;

    // ── Zen-Internal-Token: master access over the network (src/security/internal-token.ts) ────────
    // A token that is present and does not verify is a 401, never a silent fall back to anonymous: the
    // caller meant to be master and must learn it is not. Before, the options form dropped the public key
    // (it was destructured as `_pubKey` and the legacy positional parameter was read), so no token was ever
    // accepted.
    const internalToken = headers.get("Zen-Internal-Token");
    if (internalToken) {
      let result: InternalTokenResult | { ok: false; reason: "disabled" } =
        publicKeyStr && publicKeyStr.length
          ? verifyInternalToken(internalToken, publicKeyStr, {
            appId: expectedAppId,
            replay: opts.internalTokenReplay,
          })
          : { ok: false as const, reason: "disabled" as const };
      if (result.ok && opts.claimInternalToken) {
        const { jti, exp } = result.claims;
        const left = exp - Math.floor(Date.now() / 1000) + INTERNAL_TOKEN_CLOCK_SKEW_SEC + 1;
        // Without the database it throws: a token that may have been used is not accepted.
        if (!await opts.claimInternalToken(jti!, Math.max(1, left))) {
          result = { ok: false, reason: "replayed" };
        }
      }
      auditInternalToken(result, resolvedClientIp, doAudit);
      opts.onInternalToken?.(result.ok ? "accepted" : "rejected");
      if (!result.ok) {
        throw ZenithErrors.unauthorized(
          result.reason === "disabled"
            ? "Zen-Internal-Token is not enabled on this server."
            : "Invalid Zen-Internal-Token.",
        );
      }
      isMasterKeyValid = true;
      const claimed: unknown = result.claims.readonly;
      readOnly = claimed !== undefined && claimed !== false;
      if (doAudit) auditInternalGrantUsed(auditedRequest(), result.claims);
    }

    // ── API Key Authentication (Stripe-style) — método preferido ────────────
    // [H-2/H-3 mitigation] Si hay un apiKeyManager configurado, intentar
    // autenticar primero con API key. Si es válida, setea ctx.apiKey y
    // concede acceso. NO se requiere master key.
    if (apiKeyManager) {
      // Failed key attempts count per address. Over the limit, no key from that address is verified until the
      // minute ends: a key-shaped value costs a store lookup (and an Argon2id verification for a key issued before
      // SHA-256), so a flood of guesses must stop before that work. A store that fails never refuses requests.
      const failures = presentsApiKey(headers) ? failureStore?.() : undefined;
      const failureKey = `keyfail:${resolvedClientIp}`;
      if (failures) {
        const seen = await failures.peek(failureKey, 60_000).catch(() => 0);
        if (seen >= MAX_KEY_FAILURES_PER_MINUTE) throw ZenithErrors.rateLimited();
      }
      credentialCheck = await extractAndVerifyKey(
        headers,
        apiKeyManager,
        rateLimiterInstance,
        { resolveClientIp: () => resolvedClientIp, audit: doAudit },
      );
      if (
        expectedAppId && credentialCheck?.record && !credentialCheck.reason &&
        credentialCheck.record.appId !== expectedAppId
      ) {
        credentialCheck = { ...credentialCheck, reason: "wrong_app" };
        if (doAudit) {
          await audit.rejected("wrong_app", credentialCheck.record!.id, resolvedClientIp);
        }
      }
      // A valid key over its per-minute quota is a 429, like the per-IP limit. Before, the request went on as
      // anonymous and a `user` route answered as if the credential were missing.
      if (credentialCheck?.reason === "rate_limited") throw ZenithErrors.rateLimited();
      // A Zenith API key that does not verify (unknown, wrong secret, revoked, expired, outside its IP list, of
      // another app) is a 401, like a broken Zen-Internal-Token: the caller meant to use it and must learn it
      // failed. Before, it was dropped and the request went on as the session's user, or anonymous. The refusal
      // is audited (key.rejected) by extractAndVerifyKey. A value that is not shaped like our keys (the REST API
      // key a Parse SDK sends in X-Parse-REST-API-Key) is not a credential of ours and is ignored.
      if (credentialCheck?.reason && credentialCheck.presented) {
        await failures?.hit(failureKey, 60_000).catch(() => 0);
        // A device key whose secret matched but whose time is up: the device must run the device flow again.
        if (credentialCheck.reason === "device_key_expired") throw ZenithErrors.deviceKeyExpired();
        throw ZenithErrors.apiKeyInvalid();
      }
    }

    // ── Legacy Static MasterKey (Restringida a red interna / Localhost) ────────
    // [H-02] Ahora usamos resolvedClientIp (IP real del socket), no X-Forwarded-For.
    // [H-3 mitigation] Si ya se autenticó vía API key, NO se considera master key.
    // Solo aplica si la API key falló o no estaba presente.
    const providedMasterKey = headers.get("Zen-Master-Key") ?? headers.get("X-Parse-Master-Key");
    const authenticatedByApiKey = !!(credentialCheck?.record && !credentialCheck.reason);
    if (authenticatedByApiKey) opts.onApiKey?.(String(credentialCheck!.record!.env ?? "unknown"));
    if (!isMasterKeyValid && !authenticatedByApiKey && providedMasterKey) {
      // Every refusal is a zenith.master line (rate-limited); the presented value is never written.
      if (!staticMasterKey) {
        if (doAudit) auditMasterKeyRefused(auditedRequest(), "http_off", masterRefusals);
      } else if (!isLocalhost) {
        if (doAudit) {
          // proxy_headers only when the request did reach us from this machine or a trusted proxy: a remote client
          // that adds a proxy header must not choose its own reason.
          const loopbackSocket = socketIp === "127.0.0.1" || socketIp === "::1" ||
            socketIp === "::ffff:127.0.0.1";
          auditMasterKeyRefused(
            auditedRequest(),
            forwardedAddress || (viaProxy && loopbackSocket) ? "proxy_headers" : "not_loopback",
            masterRefusals,
          );
        }
      } else {
        // Tiempo constante, también respecto a la longitud (core/crypto.ts).
        isMasterKeyValid = await timingSafeEqualString(providedMasterKey, configMasterKey);
        if (
          !isMasterKeyValid && readOnlyMasterKey &&
          await timingSafeEqualString(providedMasterKey, readOnlyMasterKey)
        ) {
          isMasterKeyValid = readOnly = true;
        }
        if (isMasterKeyValid) {
          opts.onMasterKey?.();
          if (doAudit) auditMasterKeyUsed(auditedRequest(), readOnly);
        } else if (doAudit) {
          auditMasterKeyRefused(auditedRequest(), "wrong_value", masterRefusals);
        }
      }
    }

    // The request's customer (ADR-022). A key that belongs to one fixes it, and a header naming another is
    // refused; otherwise only master access may name one. A signed-in user's is checked by the multiTenant piece.
    const requestedTenantId = headers.get("Zen-Tenant-Id")?.trim() || undefined;
    const keyTenant = authenticatedByApiKey ? credentialCheck?.record?.tenantId : undefined;
    if (keyTenant && requestedTenantId && requestedTenantId !== keyTenant) {
      throw new ZenithError(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "This API key belongs to another tenant.",
        403,
      );
    }
    const masterAccess = isMasterKeyValid ||
      (authenticatedByApiKey &&
        (credentialCheck?.scopes ?? credentialCheck?.record?.scopes ?? []).includes("*"));
    const tenantId = keyTenant ?? (masterAccess ? requestedTenantId : undefined);
    // A key with scope `*` is master access too (core/router.ts isMaster): one zenith.master line per request, like
    // the static key and the internal token, with the key's public id.
    if (doAudit && masterAccess && !isMasterKeyValid && authenticatedByApiKey) {
      const grantedRecord = credentialCheck!.record!;
      auditScopedGrantUsed(auditedRequest(), {
        id: grantedRecord.id,
        env: String(grantedRecord.env ?? ""),
      });
    }

    const own = inProcess(req);
    return {
      // Cloud Code calls for whoever called it. Never an address that gives access: it has no say in the master key.
      clientIp: own ? own.client?.ip ?? "" : resolvedClientIp,
      clientIpSource: own?.client?.source ?? clientIpSource,
      // An API key names its app, as a Stripe key does: a client that sends only `Authorization` (an MCP client)
      // needs no app header. The key was already checked to be of this app.
      appId: headers.get("Zen-Application-Id") ?? headers.get("X-Parse-Application-Id") ??
        url.searchParams.get("appId") ??
        (authenticatedByApiKey ? credentialCheck?.record?.appId : undefined) ?? "",
      masterKey: isMasterKeyValid ? true : undefined,
      ...(readOnly ? { readOnly: true as const } : {}),
      apiKey: authenticatedByApiKey && credentialCheck?.record
        ? {
          id: credentialCheck.record.id,
          prefix: credentialCheck.record.prefix,
          env: credentialCheck.record.env,
          appId: credentialCheck.record.appId,
          name: credentialCheck.record.name,
          scopes: credentialCheck.scopes ?? credentialCheck.record.scopes,
          rateLimit: credentialCheck.record.rateLimit,
          ...(credentialCheck.record.tenantId ? { tenantId: credentialCheck.record.tenantId } : {}),
          metadata: credentialCheck.record.metadata ?? {},
          ...(credentialCheck.record.kind === "device"
            ? {
              kind: "device" as const,
              ownerId: credentialCheck.record.ownerId,
              app: credentialCheck.record.app,
              device: credentialCheck.record.device,
              expiresAt: credentialCheck.record.expiresAt,
            }
            : {}),
        }
        : undefined,
      // Solo marcamos `apiKeyRejected` si la request NO se autenticó por API key
      // (incluyendo el caso "no se proveyó key"). Si autenticó OK, queda undefined.
      apiKeyRejected: !authenticatedByApiKey
        ? (apiKeyManager ? (credentialCheck?.reason ?? "no_key_provided") : undefined)
        : undefined,
      sessionToken: headers.get("Zen-Session-Token") ?? headers.get("X-Parse-Session-Token") ??
        undefined,
      clientVersion: headers.get("Zen-Client-Version") ?? headers.get("X-Parse-Client-Version") ??
        undefined,
      installationId: headers.get("Zen-Installation-Id") ??
        headers.get("X-Parse-Installation-Id") ?? undefined,
      tenantId,
      requestedTenantId,
      workspaceId: headers.get("Zen-Workspace-Id") ?? undefined,
      javascriptKey: headers.get("Zen-JavaScript-Key") ?? headers.get("X-Parse-JavaScript-Key") ??
        undefined,
      clientKey: headers.get("Zen-Client-Key") ?? headers.get("X-Parse-Client-Key") ?? undefined,
    };
  };
}

/**
 * Helper para extraer el token de sesión de los headers o del contexto base.
 */
export function extractSessionToken(req: Request, ctx: ZenithRequestContext): string | undefined {
  const authHeader = req.headers.get("Authorization")?.replace("Bearer ", "");
  return authHeader || ctx.sessionToken;
}

/**
 * Paso 2: CORS — Adjunta los headers de control de acceso.
 * Equivalente a `allowCrossDomain` de Parse Server.
 */
export function applyCORS(_allowedOrigin = "*"): PipelineStep {
  return async (_req: Request, ctx: ZenithRequestContext) => ctx;
}

/** Request headers a browser may send: the Zen-* names and their Parse spellings. */
export const CORS_ALLOW_HEADERS = [
  "Content-Type",
  "Authorization",
  "Zen-Application-Id",
  "Zen-Master-Key",
  "Zen-Session-Token",
  "Zen-Api-Key",
  "X-API-Key",
  "Zen-Tenant-Id",
  "Zen-File-Data",
  "Zen-Act-As-Operator",
  "Zen-Workspace-Id",
  "Zen-Client-Version",
  "Zen-Installation-Id",
  "Zen-JavaScript-Key",
  "Zen-Client-Key",
  "X-Parse-Application-Id",
  "X-Parse-Master-Key",
  "X-Parse-Session-Token",
  "X-Parse-REST-API-Key",
  "X-Parse-JavaScript-Key",
  "X-Parse-Client-Key",
  "X-Parse-Installation-Id",
  "X-Parse-Client-Version",
  "Zen-Captcha-Token",
  "Zen-Session-Mode",
  "Zen-Session-Proof",
  "Zen-Include",
  // Resumable uploads (tus 1.0.0, traits/storage/resumable.ts).
  "Tus-Resumable",
  "Upload-Length",
  "Upload-Offset",
  "Upload-Metadata",
  "X-HTTP-Method-Override",
  "Zen-Request-Id",
  "X-Parse-Request-Id",
  "Zen-If-Updated-At",
  "Zen-Cloud-Context",
  "X-Parse-Cloud-Context",
].join(", ");

/** Response headers a browser on another origin may read (it sees only the CORS-safelisted ones otherwise). */
export const CORS_EXPOSE_HEADERS = [
  "Zen-Job-Status-Id",
  "X-Parse-Job-Status-Id",
  "X-Parse-Push-Status-Id",
  "Zen-Max-Records",
  "Retry-After",
  "Location",
  "Tus-Resumable",
  "Tus-Version",
  "Tus-Extension",
  "Tus-Max-Size",
  "Upload-Length",
  "Upload-Offset",
  "Upload-Metadata",
  "Upload-Expires",
  "Zen-File-Name",
  "Zen-File-Url",
].join(", ");

/** Origins each app answers with credentials (cookie sessions, `engineAuth.cookieSessions.origins`). */
const credentialedOrigins = new Map<string, ReadonlySet<string>>();

/** Sets the origins CORS answers with credentials: their own origin instead of `*`, and `Vary: Origin`. */
export function setCredentialedOrigins(origins: Iterable<string>): void {
  credentialedOrigins.set(currentApp() ?? "", new Set(origins));
}

/**
 * CORS headers for `req`: `*` without credentials, as always; for an origin listed in {@link setCredentialedOrigins},
 * that origin with `Access-Control-Allow-Credentials: true`, so its cookie session can send the refresh cookie.
 * `Vary: Origin` whenever some origin is listed (the answer depends on it).
 */
export function corsHeadersFor(req: Request, allowedOrigin = "*"): Record<string, string> {
  const h = getCORSHeaders(allowedOrigin);
  // Before an app is chosen (a preflight of a path with several), an origin of any of them.
  const app = currentApp();
  const lists = app
    ? [credentialedOrigins.get(app) ?? credentialedOrigins.get("")]
    : [...credentialedOrigins.values()];
  if (!lists.some((list) => list?.size)) return h;
  h["Vary"] = "Origin";
  const origin = req.headers.get("origin");
  if (origin && lists.some((list) => list?.has(origin))) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Credentials"] = "true";
  }
  return h;
}

export function getCORSHeaders(allowedOrigin = "*"): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    "Access-Control-Expose-Headers": CORS_EXPOSE_HEADERS,
  };
}

/**
 * Paso 3: Valida que el appId sea correcto para esta instancia.
 */
export function validateAppId(
  validAppId: string,
  /** Routes that serve clients which cannot send the app header (MCP, RFC 9728 metadata): they get this app. */
  appIdOptional: (req: Request) => boolean = () => false,
): PipelineStep {
  return async (req: Request, ctx: ZenithRequestContext) => {
    if (!ctx.appId && appIdOptional(req)) return { ...ctx, appId: validAppId };

    // WebSocket upgrade — appId is in query string (browsers can't set custom headers).
    // extractContext already reads url.searchParams.get("appId"), so ctx.appId is set.
    // No need to bypass — just let the normal check run with query-param appId.
    if (ctx.appId !== validAppId) {
      throw ZenithErrors.unauthorized(
        `Invalid Application ID: ${ctx.appId}`,
      );
    }
    return ctx;
  };
}

/**
 * Paso 4: Resuelve la autenticación.
 * Verifica el sessionToken contra el trait de autenticación e inyecta `ctx.auth`.
 * Esto es vital para que el ACLTrait (Row-Level Security) funcione.
 */
export function resolveAuthentication(authService: any): PipelineStep {
  return async (req: Request, ctx: ZenithRequestContext) => {
    // A device key is its device, never the person who owns it: a session sent along is not resolved.
    if (ctx.apiKey?.kind === "device") return ctx;
    const token = extractSessionToken(req, ctx);
    if (!token) return ctx;

    let payload: any;
    try {
      // `await`: verifySession is asynchronous (engine-auth sessions); a sync result passes through.
      payload = await authService?.verifySession?.(token);
    } catch (e) {
      // It could not be checked right now: not a dead session. Signing out goes on without it.
      if (
        e instanceof ZenithError && e.httpStatus === 503 &&
        !new URL(req.url).pathname.endsWith("/logout")
      ) throw e;
      // Token inválido o expirado. Se ignora, quedando como 'anónimo'.
      // Si el ACL exige auth, fallará luego.
      return ctx;
    }
    if (!payload || !payload.sub) return ctx;
    const userId = payload.sub as string;

    // The user's `_Role` roles, inherited ones included (security/roles.ts), once per request. A failure to read
    // them fails the request (503) instead of going on without them: before, the hook existed but nothing
    // implemented it, and a silent "no roles" would hide why a role-protected object went missing.
    let roles: string[] = (payload.roles || []).map(String);
    if (typeof authService?.resolveUserRoles === "function") {
      let inherited: string[];
      try {
        inherited = await authService.resolveUserRoles(userId);
      } catch (e) {
        console.error("[pipeline] resolving the user's roles failed:", e);
        throw new ZenithError(
          ZenithErrorCode.CONNECTION_FAILED,
          "The user's roles could not be read right now. Try again.",
          503,
        );
      }
      roles = Array.from(new Set([...roles, ...(inherited ?? []).map(String)]));
    }

    const auth = {
      userId,
      roles,
      groups: payload.groups ?? [],
      scope: payload.scope,
      clientId: payload.clientId,
      sessionId: payload.sessionId,
      actor: payload.actor,
      via: payload.via,
      // A session limited to one micro-app (a handoff with `app`): the session-scope gate enforces it.
      ...(typeof payload.app === "string" && payload.app ? { app: payload.app } : {}),
      // The sign-in passed a second factor: the MFA policy gate reads it (traits/auth/mfa-policy.ts).
      ...(payload.mfa === true ? { mfa: true } : {}),
      // When the user last proved who they are (ms): Zen.Auth.requireRecentAuth reads it.
      ...(typeof payload.authTime === "number" && Number.isFinite(payload.authTime)
        ? { authTime: payload.authTime }
        : {}),
    };
    keepSessionToken(auth, token);
    return { ...ctx, auth };
  };
}

/** What the per-IP limit needs from the ratelimit trait (traits/security/ratelimit.trait.ts). */
export interface IpRateLimiter {
  limit(key: string, max: number, windowMs: number): Promise<{ allowed: boolean }>;
}

/** A store as an {@link IpRateLimiter}: for tests and callers without the trait. */
export function storeLimiter(store: RateLimitStore): IpRateLimiter {
  return {
    limit: async (key, max, windowMs) => ({ allowed: (await store.hit(key, windowMs)) <= max }),
  };
}

/**
 * Paso 5: Rate Limiting.
 * Verifica que el cliente (IP) no haya excedido la cuota de peticiones.
 * Esto es infraestructura pura del core — el usuario nunca lo ve.
 * Endpoints sensibles como /login y /users tienen cuotas más estrictas.
 *
 * A request authenticated by an API key is governed by that key's own limit (checked in extractContext), not by
 * the per-IP one: before, a key allowed more than 100 a minute could not pass 100 from one address. The count
 * lives where the ratelimit trait keeps it (memory, or MongoDB shared by every replica).
 */
/** The request carries the IoT trait's shared MQTT secret (`Zen-MQTT-Secret`, `ZENITH_IOT_MQTT_SECRET`). */
async function isMqttBroker(req: Request): Promise<boolean> {
  const secret = Deno.env.get("ZENITH_IOT_MQTT_SECRET");
  const given = req.headers.get("zen-mqtt-secret");
  return !!secret && !!given && await timingSafeEqualString(given, secret);
}

/** The path of `_User`, where a `POST` of anyone but the master key is a sign-up, as `POST /users`. */
export const SIGN_UP_CLASS_PATH = "/classes/_User";

/** The sign-in paths that share the strict per-IP limit (`auth:<ip>`, 10 a minute) with `POST /users`. */
const AUTH_PATHS: ReadonlySet<string> = new Set([
  "/login",
  "/login/mfa",
  "/login/mfa/webauthn/options",
  "/login/passkey",
  "/login/passkey/options",
  "/verifyPassword",
]);

/** The path of the public files the `cdn` piece serves (traits/cdn/cdn.trait.ts). */
export const CDN_FILES_PATH = "/cdn/files/";

/** The webhooks of a media server (traits/media/sfu.trait.ts), and how many are taken from one address. */
const MEDIA_WEBHOOK_PATH = /^(\/t\/[A-Za-z0-9_-]{1,64})?\/sfu\/webhook$/;
export const MEDIA_WEBHOOKS_PER_MINUTE = 6_000;

/**
 * The request comes from the operator's CDN: it carries `Zen-CDN-Secret` (`ZENITH_CDN_ORIGIN_SECRET`), which the CDN
 * adds to what it asks the origin.
 */
async function isCdn(req: Request): Promise<boolean> {
  const secret = Deno.env.get("ZENITH_CDN_ORIGIN_SECRET");
  const given = req.headers.get("zen-cdn-secret");
  return !!secret && !!given && await timingSafeEqualString(given, secret);
}

export function applyRateLimit(
  rateLimiter: IpRateLimiter | undefined,
  perMinute: number = DEFAULT_REQUESTS_PER_MINUTE,
  cellGrant?: (req: Request) => Promise<unknown>,
): PipelineStep {
  // Sign-in and sign-up: fixed, against brute force.
  const AUTH_MAX = 10;
  const WINDOW_MS = 60_000; // 1 minuto

  return async (req: Request, ctx: ZenithRequestContext) => {
    // Master Key bypasses rate limiting
    if (ctx.masterKey) return ctx;
    if (!rateLimiter?.limit) throw ZenithErrors.internal("rate limiter unavailable");

    const url = new URL(req.url);
    // [H-02] The address resolved by extractContext (socket, or X-Forwarded-For only behind a
    // trusted proxy). Reading the header here would let any client pick its own bucket.
    const identifier = limitAddressOf(ctx.clientIp ?? "unknown");

    // Endpoints de autenticación: cuota estricta contra fuerza bruta
    // Passwordless and passkey second-factor sign-ins count with log-in (POST /users with authData is a sign-in too).
    const isSensitive = AUTH_PATHS.has(url.pathname) ||
      (req.method === "POST" && (url.pathname === "/users" || url.pathname === SIGN_UP_CLASS_PATH));
    // An API key has its own limit, except on log-in and sign-up: a publishable key (pk_) ships in every
    // client, so it must not lift the per-address limit against brute force.
    if (ctx.apiKey && !isSensitive) return ctx;
    // What Cloud Code asks of its own app was counted with the request that runs it, but a sign-in counts for its client.
    const own = inProcess(req);
    if (own && !(isSensitive && own.client?.ip)) return ctx;
    // EMQX calls /iot/mqtt/* from one address for every device of the fleet: with the shared secret, the per-device
    // failure limit of the IoT trait governs those calls, not the per-IP one (a fleet reconnecting would get 429).
    if (url.pathname.startsWith("/iot/mqtt/") && await isMqttBroker(req)) return ctx;
    // A CDN asks for every visitor's files from a few addresses: with its secret, public files are not limited.
    if (url.pathname.startsWith(CDN_FILES_PATH) && await isCdn(req)) return ctx;
    // The cells on workerd call back from one address for every user: a valid grant (cells/grant.ts) is not limited here.
    if (
      cellGrant && /^\/zen\/cells\/bindings(\/stream)?$/.test(url.pathname) &&
      await cellGrant(req).then(() => true, () => false)
    ) return ctx;
    // A media server tells of every person and track of every call from one address, with each notice signed.
    const isMediaServer = req.method === "POST" && MEDIA_WEBHOOK_PATH.test(url.pathname);
    const limit = isSensitive
      ? AUTH_MAX
      : isMediaServer
      ? Math.max(perMinute, MEDIA_WEBHOOKS_PER_MINUTE)
      : perMinute;
    const bucket = `${isSensitive ? "auth" : isMediaServer ? "media" : "api"}:${identifier}`;

    const r = await rateLimiter.limit(bucket, limit, WINDOW_MS);
    if (!r.allowed) throw ZenithErrors.rateLimited();
    return ctx;
  };
}

// ─── Security headers ─────────────────────────────────────────────────────────

/**
 * The policy every API response carries unless the route sets its own: nothing loads, nothing frames it, and a
 * document opened from it (an HTML or SVG file someone uploaded) runs in a sandbox, without the API's origin.
 */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox";

/** Types a browser shows inline from `GET /files/:filename`; anything else is served as a download. */
export const INLINE_FILE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

export interface SecurityHeaderOpts {
  /**
   * `Strict-Transport-Security` on responses to HTTPS requests: on by default (one year, subdomains included);
   * `false` leaves it to the proxy in front. `ZENITH_HSTS=off` turns it off.
   */
  hsts?: boolean;
  /**
   * Proxies whose `X-Forwarded-Proto: https` counts (the same list as the pipeline's). Behind a proxy that ends TLS
   * the request reaches Zenith as `http:`, so without it HSTS was never sent there.
   */
  trustedProxies?: string[];
}

/** Whether `req` came over HTTPS: its own URL, or a trusted proxy in front that says so. */
export function viaHttps(req: Request, trustedProxies: string[] = []): boolean {
  if (new URL(req.url).protocol === "https:") return true;
  const socketIp: string | undefined = (req as { __socketAddr?: { hostname?: string } })
    .__socketAddr
    ?.hostname;
  if (!ipAllowed(socketIp, trustedProxies)) return false;
  // A chain of proxies writes "https, http": the first entry is what the client used.
  const proto = (req.headers.get("X-Forwarded-Proto") ?? "").split(",")[0].trim().toLowerCase();
  return proto === "https";
}

/** Whether HSTS is on: `ZENITH_HSTS` (`on`/`off`) wins over the setting, which defaults to on. */
export function hstsEnabled(configured: boolean | undefined, env?: string): boolean {
  const v = env?.trim().toLowerCase();
  if (v === "off" || v === "false" || v === "0") return false;
  if (v === "on" || v === "true" || v === "1") return true;
  return configured !== false;
}

/** What a response says when its route does not: errors and per-user answers never stay in a cache in between. */
export const DEFAULT_CACHE_CONTROL = "private, no-store";

/** Whether `Cache-Control` lets a shared cache (a CDN, a proxy) keep the response. */
const sharedCacheable = (headers: Headers) =>
  /(^|[\s,])(public|s-maxage)\b/i.test(headers.get("cache-control") ?? "");

/**
 * Adds the security headers to `headers` (those a route already set are kept): `X-Content-Type-Options: nosniff`,
 * `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, {@link API_CSP}, HSTS over HTTPS,
 * {@link DEFAULT_CACHE_CONTROL}, and `Content-Disposition: attachment` for a file from `GET /files/:filename` that
 * is not an image. A response that sets a cookie is never left cacheable, whatever its route says.
 */
export function applySecurityHeaders(
  req: Request,
  headers: Headers,
  opts: SecurityHeaderOpts = {},
): void {
  const setDefault = (k: string, v: string) => {
    if (!headers.has(k)) headers.set(k, v);
  };
  setDefault("X-Content-Type-Options", "nosniff");
  setDefault("Referrer-Policy", "no-referrer");
  setDefault("X-Frame-Options", "DENY");
  setDefault("Content-Security-Policy", API_CSP);
  setDefault("Cache-Control", DEFAULT_CACHE_CONTROL);
  if (headers.has("set-cookie") && sharedCacheable(headers)) {
    headers.set("Cache-Control", DEFAULT_CACHE_CONTROL);
  }
  if (opts.hsts !== false && viaHttps(req, opts.trustedProxies)) {
    setDefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  // The master-only download (storage.trait.ts) serves the stored type: a file a browser would render (HTML, SVG,
  // XML) is a download, never a page of the API's origin.
  if (req.method === "GET" && /(^|\/)files\/[^/]+$/.test(new URL(req.url).pathname)) {
    const type = (headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!INLINE_FILE_TYPES.has(type)) setDefault("Content-Disposition", "attachment");
  }
}

// ─── Motor del Pipeline ────────────────────────────────────────────────────────

/**
 * Ejecuta una secuencia de pasos de pipeline de forma funcional y asíncrona.
 * Si cualquier paso lanza un ZenithError, lo propaga.
 */
export async function runPipeline(
  req: Request,
  initialCtx: ZenithRequestContext,
  steps: PipelineStep[],
): Promise<ZenithRequestContext> {
  let ctx = initialCtx;
  for (const step of steps) {
    ctx = await step(req, ctx);
  }
  return ctx;
}

/**
 * Wrapper principal del servidor. Maneja el ciclo completo de una request:
 * pipeline → router → respuesta → manejo de errores.
 */
export function createRequestHandler(
  pipeline: PipelineStep[],
  router: RouteHandler,
  corsOrigin = "*",
  security: SecurityHeaderOpts = {},
  /** More headers for the answer to an OPTIONS request, by path (what the resumable uploads support). */
  optionsHeaders: (pathname: string) => Record<string, string> = () => ({}),
): (req: Request) => Promise<Response> {
  const emptyCtx: ZenithRequestContext = { appId: "" };
  // The app being composed: its handler is built inside its boot (createZenithApp).
  const appId = zenithContext.getStore()?.appId;

  return async (req: Request): Promise<Response> => {
    const response = await asRequest(() => handle(req), appId);
    if (response.status === 101) return response; // WebSocket: the upgrade response must not be rebuilt
    try {
      applySecurityHeaders(req, response.headers, security);
      return response;
    } catch {
      // Immutable headers (a response passed through from fetch): copy them.
      const headers = new Headers(response.headers);
      applySecurityHeaders(req, headers, security);
      return new Response(response.body, { status: response.status, headers });
    }
  };

  async function handle(req: Request): Promise<Response> {
    const corsHeaders = corsHeadersFor(req, corsOrigin);
    // Preflight CORS
    if (req.method === "OPTIONS") {
      const more = optionsHeaders(new URL(req.url).pathname);
      return new Response(null, { status: 204, headers: { ...corsHeaders, ...more } });
    }

    try {
      const ctx = await runPipeline(req, emptyCtx, pipeline);
      const response = await router(req, ctx);

      // ── WebSocket upgrade guard ──────────────────────────────────────────────
      // Deno.upgradeWebSocket() returns a Response with status 101 that carries
      // internal state managing the WS connection. Wrapping it in new Response()
      // destroys that state, silently killing the connection.
      // LiveQuery depends on this — return as-is, no CORS injection needed.
      if (response.status === 101) {
        return response;
      }

      // Inyectar CORS en todas las respuestas exitosas
      const newHeaders = new Headers(response.headers);
      // A response a CDN may keep is served to every origin, and most CDNs ignore `Vary: Origin`: it must not carry
      // the origin (and the credentials permission) of whoever asked first.
      const cors = sharedCacheable(newHeaders) ? getCORSHeaders(corsOrigin) : corsHeaders;
      for (const [k, v] of Object.entries(cors)) {
        if (k === "Vary") newHeaders.append(k, v);
        else newHeaders.set(k, v);
      }
      return new Response(response.body, {
        status: response.status,
        headers: newHeaders,
      });
    } catch (err) {
      if (err instanceof ZenithError) {
        const errHeaders = new Headers({ "Content-Type": "application/json" });
        for (const [k, v] of Object.entries(corsHeaders)) {
          errHeaders.set(k, v);
        }
        return new Response(JSON.stringify(err.toJSON()), {
          status: err.httpStatus,
          headers: errHeaders,
        });
      }
      // Error inesperado (Sanitized for Enterprise Security)
      console.error("[ZenithRouter] Unhandled Error:", err);
      const internal = ZenithErrors.internal(
        "An internal server error occurred. Please try again later.",
      );

      const internalHeaders = new Headers({ "Content-Type": "application/json" });
      for (const [k, v] of Object.entries(corsHeaders)) {
        internalHeaders.set(k, v);
      }

      return new Response(JSON.stringify(internal.toJSON()), {
        status: 500,
        headers: internalHeaders,
      });
    }
  }
}
