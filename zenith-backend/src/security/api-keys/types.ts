/**
 * @module @zenith/security/api-keys/types
 *
 * Tipos del sistema de API Keys estilo Stripe.
 *
 * Formato de key: `<prefix>_<env>_<id>_<secret>`
 *   - prefix: sk (server), pk (publishable/client), rk (restricted), dk (a person's device, from the device
 *             authorization flow: traits/auth/device-authorization.ts)
 *   - env:    live, test
 *   - id:     8 chars alfanuméricos (público, aparece en logs)
 *   - secret: 32 chars alfanuméricos (secreto; se guarda su SHA-256, manager.ts)
 *
 * Ejemplo: sk_live_aB3xY9zK_qR7vN2pT8mE4wK6hJ1cV0sZ9bF2dL5gX8n
 */

export type ApiKeyPrefix = "sk" | "pk" | "rk" | "dk";
export type ApiKeyEnv = "live" | "test";

/**
 * Scopes disponibles. Ver ./scopes.ts para la jerarquía completa
 * y la función `hasScope()` para verificación.
 */
export type ApiKeyScope =
  | "*"
  | "admin:*"
  | "admin:read"
  | "admin:write"
  | "data:*"
  | "data:read"
  | "data:write"
  | "data:create"
  | "data:delete"
  /** LiveQuery subscriptions without a user session (`GET /livequery` with the key in the headers). */
  | "data:subscribe"
  | "users:*"
  | "users:read"
  | "users:write"
  | "functions:*"
  | "functions:invoke"
  /** One function (`functions:invoke:inv_list`) or a name prefix ending in `*` (`functions:invoke:inv_*`). */
  | `functions:invoke:${string}`
  | "functions:deploy"
  | "files:*"
  | "files:read"
  | "files:write"
  | "files:delete"
  | "push:*"
  | "push:send"
  | "analytics:read"
  | "webhooks:*"
  | "webhooks:read"
  | "webhooks:write"
  /** A customer's administrator: manages that customer's own keys (ADR-022, `/t/:tenantId/keys`). */
  | "tenant:admin"
  /** Runs Cloud Code jobs (`POST /jobs/:jobName`); `jobs:invoke:<job>` only that job. */
  | "jobs:*"
  | "jobs:invoke"
  | `jobs:invoke:${string}`
  /** Manages the app's own API keys (`/zen/api-keys`, ADR-024), never wider than itself. */
  | "keys:*"
  | "keys:manage";

/**
 * Registro completo de una API key (lo que se guarda en la DB).
 * El secreto NUNCA se almacena en claro — solo su hash.
 */
export interface ApiKeyRecord {
  /** Identificador público (los 8 chars del medio de la key) */
  id: string;
  /** Prefijo funcional */
  prefix: ApiKeyPrefix;
  /** Ambiente */
  env: ApiKeyEnv;
  /** Aplicación a la que pertenece */
  appId: string;
  /** `sha256$v1$<hex>` (manager.ts); las keys anteriores, Argon2id en formato PHC (`$argon2id$…`). */
  hash: string;
  /** Scopes concedidos a esta key */
  scopes: ApiKeyScope[];
  /** Etiqueta legible por humanos (ej. "Production server #1") */
  name: string;
  /** ISO 8601 */
  createdAt: string;
  /** Actor que la creó (user id, admin id, o "system:bootstrap") */
  createdBy: string;
  /** Última vez que se usó para autenticar (ISO 8601) */
  lastUsedAt?: string;
  /** ISO 8601; null = no expira */
  expiresAt?: string;
  /** Si está revocada, ISO 8601 */
  revokedAt?: string;
  revokedBy?: string;
  revokedReason?: string;
  /** id de la key que esta reemplaza (para rotación) */
  rotatedFrom?: string;
  /** Cuándo deja de ser válida la key rotada (grace period) */
  rotationExpiresAt?: string;
  /**
   * Access policy: IPv4/IPv6 addresses or CIDR ranges the key may be used from (policy.ts, ADR-015).
   * Absent or empty = any address, except for unrestricted keys (scope `*`), which require it.
   */
  allowedIps?: string[];
  /** Rate limit por key (además del global) */
  rateLimit: {
    /** requests por minuto; null = sin límite específico */
    requestsPerMinute: number;
  };
  /** Metadata libre (IP de origen esperada, descripción, etc.) */
  metadata: Record<string, unknown>;
  /**
   * The customer (`_Tenant`) the key belongs to, fixed at creation (ADR-022). A request with this key is that
   * customer's: `ctx.tenantId` comes from here, never from the `Zen-Tenant-Id` header.
   */
  tenantId?: string;
  /**
   * `device`: a key owned by a person (`ownerId`) for one device, bound to one customer (`tenantId`) and one micro-app
   * (`app`), minted by the device authorization flow (prefix `dk`). Always expires.
   */
  kind?: "device";
  /** The `_User` who approved the device and owns the key (device keys only). */
  ownerId?: string;
  /** The device as it named itself when it asked for the key (device keys only). */
  device?: DeviceInfo;
  /** The micro-app the key is for (device keys only). */
  app?: string;
}

/** A device as it names itself in the device authorization flow. */
export interface DeviceInfo {
  name: string;
  platform: string;
}

/**
 * Resultado de verificar una key. NUNCA contiene el secreto.
 */
export type ApiKeyVerification =
  | { valid: true; key: ApiKeyRecord }
  | { valid: false; reason: ApiKeyInvalidReason; keyId?: string };

export type ApiKeyInvalidReason =
  | "malformed" // formato incorrecto
  | "not_found" // id no existe
  | "wrong_secret" // id existe pero el secret no coincide
  | "revoked" // key revocada
  | "expired" // expirada
  | "device_key_expired" // a device key (dk) past its expiry: the device runs the device flow again
  | "rotated_grace_over" // periodo de gracia de rotación terminado
  | "ip_not_allowed" // la IP del cliente está fuera de la política de la key
  | "policy_missing" // key con scope * sin lista de IP (dato antiguo): se rechaza
  | "wrong_app"; // key válida, pero de otra app (el store puede ser compartido)

/**
 * Resultado de generar una key nueva. El `plaintext` solo se devuelve UNA VEZ.
 */
export interface ApiKeyCreateResult {
  /** El registro persistido (sin el plaintext) */
  record: Omit<ApiKeyRecord, "hash">;
  /** La key completa en claro. MOSTRAR UNA SOLA VEZ al operador. */
  plaintext: string;
  /** El hash del secreto (para persistir) */
  hash: string;
}

/**
 * Opciones al crear una key.
 */
export interface ApiKeyCreateOptions {
  appId: string;
  prefix: ApiKeyPrefix;
  env: ApiKeyEnv;
  scopes: ApiKeyScope[];
  name: string;
  createdBy: string;
  /** ISO 8601 o duración relativa ("90d", "1y"). null = no expira. */
  expiresIn?: string;
  /** Rate limit requests/min. Default: sk=1000, pk=∞, rk=60 */
  requestsPerMinute?: number;
  /** Access policy (policy.ts). Required, with an expiry, for scope `*`. */
  allowedIps?: string[];
  metadata?: Record<string, unknown>;
  /** The customer the key belongs to (ADR-022). */
  tenantId?: string;
  /** A device key (prefix `dk`): needs `ownerId`, `device`, `app`, `tenantId` and an expiry. */
  kind?: "device";
  ownerId?: string;
  device?: DeviceInfo;
  app?: string;
}
