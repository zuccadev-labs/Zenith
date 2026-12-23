/**
 * @module @zenith/security/api-keys/manager
 *
 * Generación, hash y verificación de API keys.
 *
 * Hash: SHA-256 del secreto, ligado al id de la key y con una etiqueta de dominio:
 *   sha256$v1$<hex de SHA-256("zenith-api-key/v1\0" + id + "\0" + secret)>
 *
 * El secreto son 32 caracteres aleatorios uniformes (~190 bits): ni un diccionario ni la fuerza bruta sirven
 * contra su SHA-256, así que un hash lento no añade nada y sí cuesta. Antes era Argon2id (64 MiB, t=3), y como
 * cualquier petición con un valor con forma de key lo verificaba antes del límite por IP, bastaba conocer el id
 * público de una key para ocupar 64 MiB y varios núcleos por petición. Sin «pepper»: un secreto del servidor que,
 * perdido o cambiado, invalidaría todas las keys, y que con 190 bits de entropía no protege nada más.
 *
 * Las keys creadas con Argon2id (PHC `$argon2id$…`) siguen valiendo: la primera verificación correcta las pasa a
 * SHA-256 (`upgradeHash`), con un máximo de {@link LEGACY_VERIFY_CONCURRENCY} verificaciones Argon2id a la vez.
 *
 * Verificación: comparación en tiempo constante (core/crypto.ts).
 */

import { ApiKeyPolicyError, checkKeyPolicy, ipAllowed, needsAllowlist } from "./policy.ts";
import { randomString, sha256Hex, timingSafeEqualString } from "../../core/crypto.ts";
import { verify as argon2Verify } from "@node-rs/argon2";
import { DEFAULT_RATE_LIMITS } from "./scopes.ts";
import type {
  ApiKeyCreateOptions,
  ApiKeyCreateResult,
  ApiKeyEnv,
  ApiKeyPrefix,
  ApiKeyRecord,
  ApiKeyVerification,
} from "./types.ts";

// ─── Random generation ────────────────────────────────────────────────────────

/** Id público: 8 caracteres sin ambiguos (sin 0/O/1/l/I). */
const PUBLIC_ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Secreto: 32 caracteres alfanuméricos (~190 bits). */
const SECRET_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const generatePublicId = (): string => randomString(8, PUBLIC_ID_ALPHABET);
// Uniforme (core/crypto.ts): con `byte % 62`, 8 de los 62 caracteres salían un 25 % más.
const generateSecret = (): string => randomString(32, SECRET_ALPHABET);

/**
 * Parsea una duración estilo Stripe: "30d", "24h", "1y", "90m" → Date futuro.
 * Si es ISO 8601, lo devuelve tal cual. Si es null/undefined, null.
 */
export function parseExpiresIn(value: string | undefined | null): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return value; // ISO 8601 ya

  const match = value.match(/^(\d+)([smhdwMy])$/);
  if (!match) {
    throw new Error(
      `[api-keys] Invalid expiresIn: "${value}". Use ISO 8601 or shorthand like "30d", "24h", "1y".`,
    );
  }
  const n = parseInt(match[1], 10);
  const unit = match[2];
  const ms = unit === "s"
    ? n * 1000
    : unit === "m"
    ? n * 60 * 1000
    : unit === "h"
    ? n * 60 * 60 * 1000
    : unit === "d"
    ? n * 24 * 60 * 60 * 1000
    : unit === "w"
    ? n * 7 * 24 * 60 * 60 * 1000
    : unit === "M"
    ? n * 30 * 24 * 60 * 60 * 1000 // mes ≈ 30 días
    : unit === "y"
    ? n * 365 * 24 * 60 * 60 * 1000
    : 0;
  return new Date(Date.now() + ms).toISOString();
}

// ─── Key format ───────────────────────────────────────────────────────────────

/**
 * Construye la key completa a partir de sus partes.
 */
export function buildKey(prefix: ApiKeyPrefix, env: ApiKeyEnv, id: string, secret: string): string {
  return `${prefix}_${env}_${id}_${secret}`;
}

/**
 * Parsea una key completa. Retorna null si el formato es inválido.
 */
export function parseKey(plaintext: string): {
  prefix: ApiKeyPrefix;
  env: ApiKeyEnv;
  id: string;
  secret: string;
} | null {
  // sk_live_aB3xY9zK_qR7vN2pT8mE4wK6hJ1cV0sZ9bF2dL5gX8n
  // ^^^^^^^^ ^^^^^^ ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  // prefix   env    <id>_<secret>   (id=8, secret=32, separados por _)
  const m = plaintext.match(/^(sk|pk|rk|dk)_(live|test)_([A-Za-z0-9]{8})_([A-Za-z0-9]{32})$/);
  if (!m) return null;
  return {
    prefix: m[1] as ApiKeyPrefix,
    env: m[2] as ApiKeyEnv,
    id: m[3],
    secret: m[4],
  };
}

// ─── Hash + verify ───────────────────────────────────────────────────────────

const HASH_PREFIX = "sha256$v1$";

/**
 * The stored form of a key's secret: SHA-256 over a domain label, the key's id and the secret. Binding the id means
 * a hash copied onto another record does not verify there.
 */
export async function hashSecret(id: string, secret: string): Promise<string> {
  return HASH_PREFIX + await sha256Hex(`zenith-api-key/v1\0${id}\0${secret}`);
}

/** Argon2id verifications running at once, for keys created before SHA-256; the rest wait their turn. */
export const LEGACY_VERIFY_CONCURRENCY = 2;
let legacyRunning = 0;
const legacyQueue: Array<() => void> = [];

async function withLegacySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (legacyRunning >= LEGACY_VERIFY_CONCURRENCY) {
    await new Promise<void>((resolve) => legacyQueue.push(resolve));
  }
  legacyRunning++;
  try {
    return await fn();
  } finally {
    legacyRunning--;
    legacyQueue.shift()?.();
  }
}

/** Whether a stored hash is the Argon2id of a key created before SHA-256. */
export const isLegacyHash = (stored: string): boolean => stored.startsWith("$argon2");

/**
 * Checks a secret against its stored hash, in constant time. An Argon2id hash (keys created before SHA-256) is
 * verified with Argon2id, at most {@link LEGACY_VERIFY_CONCURRENCY} at a time.
 */
export async function verifySecret(id: string, secret: string, stored: string): Promise<boolean> {
  try {
    if (stored.startsWith(HASH_PREFIX)) {
      return await timingSafeEqualString(await hashSecret(id, secret), stored);
    }
    if (isLegacyHash(stored)) return await withLegacySlot(() => argon2Verify(stored, secret));
    return false;
  } catch {
    return false;
  }
}

// ─── Device keys ─────────────────────────────────────────────────────────────

/** Longest life of a device key, in days (`engineAuth.deviceAuthorization.maxKeyTtlDays` may only lower it). */
export const DEVICE_KEY_MAX_DAYS = 365;

/**
 * A device key (prefix `dk`, kind `device`) has an owner, a device, a micro-app, a customer and an expiry within
 * {@link DEVICE_KEY_MAX_DAYS}; no other key uses the prefix. Throws {@link ApiKeyPolicyError}.
 */
function checkDeviceKey(opts: ApiKeyCreateOptions, expiresAt: string | undefined): void {
  const device = opts.kind === "device";
  if (device !== (opts.prefix === "dk")) {
    throw new ApiKeyPolicyError("Prefix dk is for device keys only, and a device key is dk.");
  }
  if (!device) return;
  if (!opts.ownerId || !opts.app || !opts.tenantId || !opts.device?.name || !opts.device.platform) {
    throw new ApiKeyPolicyError("A device key needs ownerId, app, tenantId and device.");
  }
  const left = expiresAt ? new Date(expiresAt).getTime() - Date.now() : NaN;
  if (!(left > 0) || left > DEVICE_KEY_MAX_DAYS * 86_400_000 + 60_000) {
    throw new ApiKeyPolicyError(`A device key must expire within ${DEVICE_KEY_MAX_DAYS} days.`);
  }
}

// ─── Manager class ───────────────────────────────────────────────────────────

export interface ApiKeyStore {
  /** Recupera un registro por id. */
  get(id: string): Promise<ApiKeyRecord | null>;
  /** Lista todas las keys de una app (sin el hash). */
  listByApp(appId: string): Promise<Omit<ApiKeyRecord, "hash">[]>;
  /** Persiste un registro nuevo. */
  put(record: ApiKeyRecord): Promise<void>;
  /** Actualiza un registro (para lastUsedAt, revocación, etc.). */
  update(id: string, patch: Partial<ApiKeyRecord>): Promise<void>;
  /** Elimina un registro (solo para revocación definitiva; preferir update con revokedAt). */
  delete(id: string): Promise<void>;
  /**
   * Replaces the stored hash of `id` if it is still `from` (a key created with Argon2id, moved to SHA-256 on its
   * first good verification). `update` never touches the hash.
   */
  upgradeHash?(id: string, from: string, to: string): Promise<void>;
}

/**
 * Manager de API keys: orquesta generación, hash, persistencia y verificación.
 */
/** The record if the key still works: it exists, is not revoked, not expired and not past its rotation grace. */
function activeRecord(record: ApiKeyRecord | null): ApiKeyRecord | null {
  if (!record || record.revokedAt) return null;
  const now = new Date();
  if (record.expiresAt && new Date(record.expiresAt) <= now) return null;
  if (record.rotationExpiresAt && new Date(record.rotationExpiresAt) <= now) return null;
  return record;
}

export class ApiKeyManager {
  constructor(private readonly store: ApiKeyStore) {}

  /**
   * Crea una key nueva. Retorna el plaintext UNA SOLA VEZ; el caller debe
   * mostrárselo al operador y no loggearlo.
   */
  async create(opts: ApiKeyCreateOptions): Promise<ApiKeyCreateResult> {
    const expiresAt = parseExpiresIn(opts.expiresIn) ?? undefined;
    checkDeviceKey(opts, expiresAt);
    // Before any secret exists: a key that breaks the policy is never created.
    const allowedIps = checkKeyPolicy({
      prefix: opts.prefix,
      scopes: opts.scopes,
      allowedIps: opts.allowedIps,
      expiresAt,
    });
    const id = generatePublicId();
    const secret = generateSecret();
    const plaintext = buildKey(opts.prefix, opts.env, id, secret);
    const hash = await hashSecret(id, secret);

    const record: ApiKeyRecord = {
      id,
      prefix: opts.prefix,
      env: opts.env,
      appId: opts.appId,
      hash,
      scopes: opts.scopes,
      name: opts.name,
      createdAt: new Date().toISOString(),
      createdBy: opts.createdBy,
      expiresAt,
      ...(allowedIps.length ? { allowedIps } : {}),
      rateLimit: {
        requestsPerMinute: opts.requestsPerMinute ?? DEFAULT_RATE_LIMITS[opts.prefix],
      },
      metadata: opts.metadata ?? {},
      ...(opts.tenantId ? { tenantId: opts.tenantId } : {}),
      ...(opts.kind === "device"
        ? {
          kind: "device" as const,
          ownerId: opts.ownerId,
          device: { name: opts.device!.name, platform: opts.device!.platform },
          app: opts.app,
        }
        : {}),
    };

    await this.store.put(record);

    // No incluir el hash en el resultado público
    const { hash: _h, ...recordWithoutHash } = record;
    return { record: recordWithoutHash, plaintext, hash };
  }

  /**
   * Verifica una key en texto claro. Retorna el registro o el motivo de rechazo.
   */
  async verify(plaintext: string, clientIp?: string): Promise<ApiKeyVerification> {
    const parsed = parseKey(plaintext);
    if (!parsed) return { valid: false, reason: "malformed" };

    const record = await this.store.get(parsed.id);
    if (!record) return { valid: false, reason: "not_found", keyId: parsed.id };

    const secretOk = await verifySecret(parsed.id, parsed.secret, record.hash);
    if (!secretOk) return { valid: false, reason: "wrong_secret", keyId: parsed.id };
    if (isLegacyHash(record.hash) && this.store.upgradeHash) {
      // Fire and forget, like lastUsedAt: a failed upgrade leaves the Argon2id hash, which still verifies.
      const upgraded = await hashSecret(parsed.id, parsed.secret);
      this.store.upgradeHash(parsed.id, record.hash, upgraded).catch(() => {});
    }

    // A revocation is final. Before, a key revoked after being rotated kept working until its rotation grace ended,
    // skipping its expiry and its IP allowlist. Rotation grace is only `rotationExpiresAt` on the old key of a
    // rotation, which is never revoked, and it goes through every check below.
    if (record.revokedAt) {
      return { valid: false, reason: "revoked", keyId: parsed.id };
    }

    if (record.expiresAt && new Date(record.expiresAt) <= new Date()) {
      // Only the holder of the secret learns it was a device key that ran out (it runs the device flow again).
      const reason = record.kind === "device" ? "device_key_expired" : "expired";
      return { valid: false, reason, keyId: parsed.id };
    }

    if (record.rotationExpiresAt && new Date(record.rotationExpiresAt) <= new Date()) {
      return { valid: false, reason: "rotated_grace_over", keyId: parsed.id };
    }

    // Access policy (policy.ts): checked last, so a wrong secret never reveals the policy.
    if (record.allowedIps?.length) {
      if (!ipAllowed(clientIp, record.allowedIps)) {
        return { valid: false, reason: "ip_not_allowed", keyId: parsed.id };
      }
    } else if (needsAllowlist(record.scopes)) {
      return { valid: false, reason: "policy_missing", keyId: parsed.id };
    }

    // Update lastUsedAt (fire and forget — no bloqueamos la auth)
    this.store.update(parsed.id, { lastUsedAt: new Date().toISOString() }).catch(() => {});

    return { valid: true, key: record };
  }

  /**
   * Whether the key `id` still works: it exists, is not revoked, not expired and not past its rotation grace. For
   * long-lived connections (LiveQuery) that verified the key once, at the upgrade, and must notice when it ends.
   */
  async isActive(id: string): Promise<boolean> {
    return activeRecord(await this.store.get(id)) !== null;
  }

  /**
   * The scopes the key `id` has now, or null when it no longer works (as `isActive`). For work that runs later on a
   * key's behalf (durable events), so it acts with the key's current scopes, not the ones it had when queued.
   */
  async currentScopes(id: string): Promise<string[] | null> {
    const record = activeRecord(await this.store.get(id));
    return record ? [...record.scopes] : null;
  }

  /**
   * Revoca una key inmediatamente.
   */
  async revoke(id: string, revokedBy: string, reason: string): Promise<void> {
    // A revocation ends any rotation grace too (rotationExpiresAt cleared).
    await this.store.update(id, {
      revokedAt: new Date().toISOString(),
      revokedBy,
      revokedReason: reason,
      rotationExpiresAt: undefined,
    });
    await this.revokeMinted(id, revokedBy);
  }

  /**
   * Revokes the keys that a `keys:manage` key minted (`createdBy: "manager:<id>"`, ADR-024), and those minted by the
   * keys it replaced by rotation: a revoked manager takes what it made with it, so a stolen one leaves nothing behind.
   */
  private async revokeMinted(id: string, revokedBy: string): Promise<void> {
    const rec = await this.store.get(id);
    if (!rec) return;
    // The manager and the keys it was rotated from (metadata.rotatedFrom), a few levels back.
    // A link counts only if the older record agrees: the server writes `rotatedFrom: <new id>` on the old key when it
    // rotates it, so a forged `metadata.rotatedFrom` (metadata comes from clients) cannot drag another key's keys in.
    const managers = new Set<string>([id]);
    let current = rec;
    for (let i = 0; i < 16; i++) {
      const prevId = current.metadata?.rotatedFrom;
      if (typeof prevId !== "string" || managers.has(prevId)) break;
      const prev = await this.store.get(prevId);
      if (!prev || prev.appId !== rec.appId || prev.rotatedFrom !== current.id) break;
      managers.add(prevId);
      current = prev;
    }
    const minted = (await this.store.listByApp(rec.appId)).filter((k) =>
      !k.revokedAt && k.createdBy.startsWith("manager:") &&
      managers.has(k.createdBy.slice("manager:".length))
    );
    for (const k of minted) {
      await this.store.update(k.id, {
        revokedAt: new Date().toISOString(),
        revokedBy,
        revokedReason: `minted by revoked key ${id}`,
        rotationExpiresAt: undefined,
      });
    }
  }

  /**
   * Rota una key: crea una nueva que hereda los scopes de la anterior, y
   * marca la anterior para expirar en `gracePeriodMs` (default 24h).
   */
  async rotate(oldId: string, opts: {
    createdBy: string;
    gracePeriodMs?: number;
    /** The latest the new key may expire (a key minted by a `keys:manage` key never outlives it). */
    maxExpiresAt?: string;
  }): Promise<ApiKeyCreateResult> {
    const old = await this.store.get(oldId);
    if (!old) throw new Error(`[api-keys] Key ${oldId} not found for rotation`);
    if (old.revokedAt) throw new Error(`[api-keys] Key ${oldId} is already revoked`);

    // The new key keeps the old one's policy and lifetime: rotating must never widen a key
    // (before, a key that expired rotated into one that never did).
    let lifetimeMs = old.expiresAt
      ? new Date(old.expiresAt).getTime() - new Date(old.createdAt).getTime()
      : undefined;
    // One clock reading for the bound and the new expiry: two could let the new key outlive the bound by a few ms.
    const now = Date.now();
    if (opts.maxExpiresAt) {
      const room = new Date(opts.maxExpiresAt).getTime() - now;
      if (!(room > 0)) throw new Error(`[api-keys] No lifetime left to rotate ${oldId}`);
      lifetimeMs = lifetimeMs === undefined ? room : Math.min(lifetimeMs, room);
    }
    const newKey = await this.create({
      appId: old.appId,
      prefix: old.prefix,
      env: old.env,
      scopes: old.scopes,
      name: `${old.name} (rotated)`,
      createdBy: opts.createdBy,
      requestsPerMinute: old.rateLimit.requestsPerMinute,
      ...(lifetimeMs !== undefined
        ? {
          expiresIn: new Date(
            now + (opts.maxExpiresAt ? lifetimeMs : Math.max(lifetimeMs, 60_000)),
          ).toISOString(),
        }
        : {}),
      ...(old.allowedIps?.length ? { allowedIps: old.allowedIps } : {}),
      metadata: { ...old.metadata, rotatedFrom: oldId },
      ...(old.tenantId ? { tenantId: old.tenantId } : {}),
      ...(old.kind === "device"
        ? { kind: "device" as const, ownerId: old.ownerId, device: old.device, app: old.app }
        : {}),
    });

    // The same clock reading for the grace: two could let its end pass the bound by a few ms.
    let ends = now + (opts.gracePeriodMs ?? 24 * 60 * 60 * 1000); // 24h
    // The old key's grace never outlives the bound either (a manager's own expiry).
    if (opts.maxExpiresAt) {
      ends = Math.max(now, Math.min(ends, new Date(opts.maxExpiresAt).getTime()));
    }
    await this.store.update(oldId, {
      rotatedFrom: newKey.record.id,
      rotationExpiresAt: new Date(ends).toISOString(),
    });

    return newKey;
  }

  /**
   * Lista todas las keys de una app (sin el hash).
   */
  async listByApp(appId: string): Promise<Omit<ApiKeyRecord, "hash">[]> {
    return await this.store.listByApp(appId);
  }
}
