/**
 * @module @zenith/security/api-keys/middleware
 *
 * Middleware para validar API keys en el pipeline de requests.
 *
 * Estrategia:
 *   1. Lee la key del header `Authorization: Bearer <key>` o
 *      `X-API-Key: <key>` (compat con SDK Parse-Server).
 *   2. Verifica la key contra el store (SHA-256; Argon2id en keys antiguas, manager.ts).
 *   3. Verifica scopes vs la operación solicitada.
 *   4. Emite audit log.
 *   5. Si todo OK, enriquece el contexto con `auth.apiKey`.
 *
 * Integración con el pipeline existente (src/core/pipeline.ts):
 *   El pipeline llama a `extractContext(headers, url, ip)`. Esta función
 *   añade verificación de API keys en el campo `auth.apiKey`.
 *
 * Rate limiting por key: with a store (security/rate-limit-store.ts, the server passes the ratelimit trait's), a
 * fixed one-minute window counted in memory or in MongoDB shared by every replica; without one, a sliding window
 * in this process.
 */

import { audit } from "./audit.ts";
import { hasScope, normalizeScopes } from "./scopes.ts";
import type { ApiKeyManager } from "./manager.ts";
import type { ApiKeyRecord, ApiKeyScope } from "./types.ts";
import type { RateLimitStore } from "../rate-limit-store.ts";

// ─── Rate limiter (sliding window in-memory) ─────────────────────────────────

interface RateLimitEntry {
  timestamps: number[]; // últimos N timestamps
}

/**
 * Per-key limit (`rateLimit.requestsPerMinute`). With a store it counts there (`key:<id>`, one-minute windows);
 * without one, in a sliding window of this process.
 */
export class PerKeyRateLimiter {
  private readonly windows = new Map<string, RateLimitEntry>();

  /** @param store The store, or a getter for it (the boot chooses it after the server is built). */
  constructor(private readonly store?: RateLimitStore | (() => RateLimitStore | undefined)) {}

  /**
   * @returns true si la request está dentro del límite, false si fue rechazada. A promise when counting in a store.
   */
  check(record: ApiKeyRecord, now = Date.now()): boolean | Promise<boolean> {
    const limit = record.rateLimit.requestsPerMinute;
    if (limit <= 0) return true; // 0 o negativo = sin límite

    const store = typeof this.store === "function" ? this.store() : this.store;
    if (store) return store.hit(`key:${record.id}`, 60_000, now).then((n) => n <= limit);

    let entry = this.windows.get(record.id);
    if (!entry) {
      entry = { timestamps: [] };
      this.windows.set(record.id, entry);
    }

    // Drop timestamps older than 60s
    const cutoff = now - 60_000;
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);

    if (entry.timestamps.length >= limit) {
      return false;
    }
    entry.timestamps.push(now);
    return true;
  }

  /** Limpia entradas inactivas (llamar periódicamente) */
  cleanup(): void {
    const cutoff = Date.now() - 60_000;
    for (const [id, entry] of this.windows) {
      entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
      if (entry.timestamps.length === 0) this.windows.delete(id);
    }
  }
}

// ─── Middleware ──────────────────────────────────────────────────────────────

/** What a Zenith API key looks like (`sk_live_…`, `pk_test_…`, `rk_…`, `dk_…`). */
const KEY_SHAPE = /^(sk|pk|rk|dk)_/;

export interface ApiKeyContext {
  /** Registro de la key verificada (si válida) */
  record?: ApiKeyRecord;
  /** Scopes normalizados */
  scopes?: ApiKeyScope[];
  /** Motivo de rechazo (si inválida) */
  reason?: string;
  /**
   * The credential is shaped like a Zenith API key (`sk_`/`pk_`/`rk_`/`dk_`), so the caller meant to authenticate
   * with it. Other values (the REST API key a Parse SDK sends in `X-Parse-REST-API-Key`) are not keys of ours.
   */
  presented?: boolean;
}

export interface ExtractKeyOpts {
  /** Función para resolver la IP del cliente (debe ser la IP real, no X-Forwarded-For) */
  resolveClientIp?: (headers: Headers) => string;
  /** Si true, emite audit log en cada verificación */
  audit?: boolean;
}

/** The API key credential a request carries, from the headers below in their order, or null. */
export function credentialOf(headers: Headers): string | null {
  const auth = headers.get("authorization");
  const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
  // A Bearer is an API key only when it looks like one (sk_/pk_/rk_/dk_). The client SDK sends the session
  // token as Bearer too (r:… or an engine-auth JWT); before, that hid the API key in the other headers,
  // and every request of a signed-in user was audited as a rejected key.
  return (bearer && KEY_SHAPE.test(bearer) ? bearer : null) ??
    headers.get("x-api-key") ??
    headers.get("zen-api-key") ??
    headers.get("x-parse-rest-api-key") ??
    null;
}

/** Whether the request presents something shaped like a Zenith API key (`sk_`/`pk_`/`rk_`/`dk_`). */
export function presentsApiKey(headers: Headers): boolean {
  const c = credentialOf(headers);
  return !!c && KEY_SHAPE.test(c);
}

/**
 * Extrae y verifica una API key de los headers. Retorna el contexto.
 *
 * Headers aceptados (en orden de prioridad):
 *   1. `Authorization: Bearer <key>`
 *   2. `X-API-Key: <key>`           (estándar)
 *   3. `Zen-Api-Key: <key>`         (Parse-Server compat)
 *   4. `X-Parse-REST-API-Key: <key>` (Parse-Server legacy)
 */
export async function extractAndVerifyKey(
  headers: Headers,
  manager: ApiKeyManager,
  rateLimiter: PerKeyRateLimiter,
  opts: ExtractKeyOpts = {},
): Promise<ApiKeyContext> {
  const plaintext = credentialOf(headers);

  if (!plaintext) {
    return { reason: "no_key_provided" };
  }

  const clientIp = opts.resolveClientIp?.(headers);
  const presented = KEY_SHAPE.test(plaintext);
  const result = await manager.verify(plaintext, clientIp);

  if (!result.valid) {
    if (opts.audit !== false) {
      await audit.rejected(result.reason, result.keyId, clientIp);
    }
    return { reason: result.reason, presented };
  }

  const record = result.key;

  // Rate limit
  if (!(await rateLimiter.check(record))) {
    if (opts.audit !== false) {
      await audit.rateLimited(record, clientIp);
    }
    return {
      record,
      scopes: normalizeScopes(record.scopes),
      reason: "rate_limited",
      presented: true,
    };
  }

  if (opts.audit !== false) {
    await audit.verified(record, clientIp);
  }

  return { record, scopes: normalizeScopes(record.scopes), presented: true };
}

/**
 * Helper para que un handler verifique scope sin tener que conocer
 * la estructura interna del contexto.
 *
 * @throws  Error con código 403 si falta el scope
 */
export function requireScope(ctx: ApiKeyContext, required: ApiKeyScope): ApiKeyRecord {
  if (!ctx.record) {
    throw new Error("AUTH_REQUIRED: no API key in context");
  }
  if (!hasScope(ctx.scopes ?? [], required)) {
    // Fire-and-forget audit (no awaited para no bloquear la respuesta)
    audit.scopeDenied(ctx.record, required).catch(() => {});
    const err: any = new Error(`FORBIDDEN: missing scope '${required}'`);
    err.code = 403;
    throw err;
  }
  return ctx.record;
}
