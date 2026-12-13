/**
 * @module @zenith/security/api-keys/audit
 *
 * API key audit log in ECS (Elastic Common Schema).
 *
 * Events:
 *   - key.created       — a key is created
 *   - key.verified      — every successful verification that passes the key's rate limit (no sampling); not written
 *                         when the caller turns auditing off (`audit: false` in the middleware's options)
 *   - key.rejected      — a failed use (wrong_secret, expired, revoked…)
 *   - key.revoked       — a key is revoked
 *   - key.rotated       — a key is rotated (new id; the old one is marked)
 *   - key.rate_limited  — a key went over its rate limit
 *   - key.scope_denied  — a valid key without the scope for the operation
 *   - key.manage_denied — a key with keys:manage asked for something past its bounds (ADR-024)
 *   - key.job_invoked   — a key started a job
 *
 * Output: one JSON line per event on stdout (stderr for warnings and errors), and best-effort appended to
 * `./logs/api-key-audit.jsonl` when that directory exists.
 *
 * Privacy: never the key's plaintext, nor its hash: only the `keyId` (its public part).
 */

import type { ApiKeyInvalidReason, ApiKeyRecord } from "./types.ts";

const LOG_PATH = "./logs/api-key-audit.jsonl";

export type ApiKeyAuditEvent =
  | "key.created"
  | "key.verified"
  | "key.rejected"
  | "key.revoked"
  | "key.rotated"
  | "key.rate_limited"
  | "key.scope_denied"
  | "key.manage_denied"
  | "key.job_invoked";

export interface ApiKeyAuditEntry {
  "@timestamp": string;
  "log.level": "info" | "warn" | "error";
  "event.kind": "event";
  "event.category": "authentication" | "configuration";
  "event.action": ApiKeyAuditEvent;
  "event.dataset": "zenith.api_keys";
  "event.outcome": "success" | "failure" | "unknown";
  "key.id"?: string;
  "key.prefix"?: "sk" | "pk" | "rk";
  "key.env"?: "live" | "test";
  "key.app_id"?: string;
  "key.name"?: string;
  "key.scopes"?: string[];
  "key.rotated_from"?: string;
  "client.ip"?: string;
  "client.user_agent"?: string;
  "actor.id"?: string;
  "reason"?: ApiKeyInvalidReason | string;
  "job.name"?: string;
  "message": string;
}

async function writeLog(entry: ApiKeyAuditEntry): Promise<void> {
  const line = JSON.stringify(entry);
  // Always echo to stdout (for container log aggregation)
  if (entry["log.level"] === "error") {
    console.error(line);
  } else if (entry["log.level"] === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
  // Best-effort file write
  try {
    await Deno.writeTextFile(LOG_PATH, line + "\n", { append: true });
  } catch { /* logs dir may not exist; rotate via stderr if needed */ }
}

export const audit = {
  /** A Cloud Code job started with an API key (`jobs:invoke`): the key's public id, never its secret. */
  jobInvoked(keyId: string, jobName: string, clientIp?: string): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "info",
      "event.kind": "event",
      "event.category": "authentication",
      "event.action": "key.job_invoked",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "success",
      "key.id": keyId,
      "job.name": jobName,
      ...(clientIp ? { "client.ip": clientIp } : {}),
      "message": `Job ${jobName} started with key ${keyId}`,
    });
  },

  created(record: ApiKeyRecord, actor: string): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "info",
      "event.kind": "event",
      "event.category": "configuration",
      "event.action": "key.created",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "success",
      "key.id": record.id,
      "key.prefix": record.prefix,
      "key.env": record.env,
      "key.app_id": record.appId,
      "key.name": record.name,
      "key.scopes": record.scopes,
      "actor.id": actor,
      "message":
        `API key '${record.name}' created for app ${record.appId} (${record.prefix}_${record.env}_${record.id})`,
    });
  },

  verified(record: ApiKeyRecord, clientIp?: string): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "info",
      "event.kind": "event",
      "event.category": "authentication",
      "event.action": "key.verified",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "success",
      "key.id": record.id,
      "key.prefix": record.prefix,
      "key.env": record.env,
      "key.app_id": record.appId,
      "client.ip": clientIp,
      "message": `Key ${record.prefix}_${record.env}_${record.id} verified`,
    });
  },

  rejected(
    reason: ApiKeyInvalidReason,
    keyId: string | undefined,
    clientIp?: string,
    requiredScope?: string,
  ): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "warn",
      "event.kind": "event",
      "event.category": "authentication",
      "event.action": "key.rejected",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "failure",
      "key.id": keyId,
      "client.ip": clientIp,
      "reason": requiredScope ? `scope_denied:${requiredScope}` : reason,
      "message": `Key verification failed: ${reason}${keyId ? ` (id=${keyId})` : ""}${
        clientIp ? ` from ${clientIp}` : ""
      }`,
    });
  },

  revoked(record: ApiKeyRecord, actor: string, reason: string): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "warn",
      "event.kind": "event",
      "event.category": "configuration",
      "event.action": "key.revoked",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "success",
      "key.id": record.id,
      "key.prefix": record.prefix,
      "key.env": record.env,
      "key.app_id": record.appId,
      "key.name": record.name,
      "actor.id": actor,
      "reason": reason,
      "message":
        `Key '${record.name}' (${record.prefix}_${record.env}_${record.id}) revoked by ${actor}: ${reason}`,
    });
  },

  rotated(oldId: string, newId: string, actor: string): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "info",
      "event.kind": "event",
      "event.category": "configuration",
      "event.action": "key.rotated",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "success",
      "key.id": newId,
      "key.rotated_from": oldId,
      "actor.id": actor,
      "message": `Key ${oldId} rotated → ${newId} (24h grace period for old key)`,
    });
  },

  rateLimited(record: ApiKeyRecord, clientIp?: string): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "warn",
      "event.kind": "event",
      "event.category": "authentication",
      "event.action": "key.rate_limited",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "failure",
      "key.id": record.id,
      "key.prefix": record.prefix,
      "key.app_id": record.appId,
      "client.ip": clientIp,
      "message":
        `Rate limit exceeded for key ${record.prefix}_${record.env}_${record.id} (limit=${record.rateLimit.requestsPerMinute}/min)`,
    });
  },

  /** A key-management request refused (`actor` is `key:<id>` or `master`); never the key nor its secret. */
  manageDenied(actor: string, action: string, reason: string, clientIp?: string): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "warn",
      "event.kind": "event",
      "event.category": "configuration",
      "event.action": "key.manage_denied",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "failure",
      "actor.id": actor,
      "client.ip": clientIp,
      "reason": reason,
      "message": `Key management (${action}) by ${actor} refused: ${reason}`,
    });
  },

  scopeDenied(record: ApiKeyRecord, required: string, clientIp?: string): Promise<void> {
    return writeLog({
      "@timestamp": new Date().toISOString(),
      "log.level": "warn",
      "event.kind": "event",
      "event.category": "authentication",
      "event.action": "key.scope_denied",
      "event.dataset": "zenith.api_keys",
      "event.outcome": "failure",
      "key.id": record.id,
      "key.prefix": record.prefix,
      "key.app_id": record.appId,
      "key.scopes": record.scopes,
      "client.ip": clientIp,
      "reason": `missing_scope:${required}`,
      "message": `Key ${record.id} attempted operation requiring scope '${required}' (granted: ${
        record.scopes.join(",") || "<none>"
      })`,
    });
  },
};
