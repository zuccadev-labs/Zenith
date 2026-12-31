/**
 * Audit trail stored in `_AuditLog` with a signature per entry, and a registry of the fields that hold personal data, with masking and encryption.
 */
import { describeAnswers, describeBodies, listOf, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  hmacSha256Hex,
  previousKey,
  signingKey,
  timingSafeEqualString,
} from "../../core/crypto.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";

/** An entry of the audit trail, persisted in `_AuditLog`. */
export interface AuditEntry {
  /** Unique id generated when the entry is recorded. */
  objectId: string;
  /** Who performed the action (user id, service name, ...). */
  actor: string;
  /** What was done (for example `create`, `delete`, `export`). */
  action: string;
  /** Kind of resource acted on (for example a class name). */
  resource: string;
  /** Id of the resource acted on. */
  resourceId: string;
  /** When the entry was recorded (ISO 8601). */
  timestamp: string;
  /** Client IP address, if known. */
  ipAddress?: string;
  /** Client user agent, if known. */
  userAgent?: string;
  /** Additional context about the action. */
  metadata?: Record<string, any>;
  /** HMAC-SHA256 (hex) of the entry, keyed with `AUDIT_SIGNING_KEY`, to detect tampering. */
  signature?: string;
}

/** A field of a class registered as personal or sensitive data. */
export interface PII_Field {
  /** Name of the field. */
  field: string;
  /** Sensitivity class of the data the field holds. */
  classification: DataClassification;
  /** Whether `encryptPII` replaces the value with a Vault transit ciphertext (`<field>__encrypted`). */
  encryptionRequired: boolean;
  /** String `maskPII` repeats (up to 8 times) in place of the value; defaults to `*`. */
  maskingPattern?: string;
}

/**
 * Sensitivity class of a data field, from `public` to `restricted`, plus `pii` (personally
 * identifiable information) and `phi` (protected health information).
 */
export type DataClassification =
  | "public"
  | "internal"
  | "confidential"
  | "restricted"
  | "pii"
  | "phi";

/** What `queryAudit` and `GET /compliance/audit` filter by. */
export interface AuditFilter {
  /** Entries of this actor. */
  actor?: string;
  /** Entries about this kind of resource. */
  resource?: string;
  /** Entries recorded at or after this time (any date `Date` reads). */
  from?: string;
  /** Entries recorded at or before this time. */
  to?: string;
  /** How many entries, at most 1000. */
  limit?: number;
  /** Entries to pass over, for the next page. */
  skip?: number;
  /** Entries whose `metadata.outcome` is this one (`success`, `failure`, `denied`): the ones `/admin` leaves. */
  outcome?: string;
}

/**
 * What the signature of a stored entry says: `valid`; `altered`, somebody changed it (or `AUDIT_SIGNING_KEY` is another
 * one); `unknown`, there is no `AUDIT_SIGNING_KEY`, so what another process signed cannot be checked.
 */
export type AuditCheck = "valid" | "altered" | "unknown";

const SIGNED = [
  "objectId",
  "timestamp",
  "actor",
  "action",
  "resource",
  "resourceId",
  "ipAddress",
  "userAgent",
  "metadata",
] as const;
/** Keys in order at any depth: a database may give them back in another one. */
const ordered = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(ordered) : v && typeof v === "object"
    ? Object.fromEntries(
      Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1).map(([k, x]) => [k, ordered(x)]),
    )
    : v;
const signedText = (e: AuditEntry): string =>
  JSON.stringify(SIGNED.map((k) => e[k] === undefined ? null : ordered(e[k])));
/** What was signed before `signedText`: the entry as it was given, which only a database that keeps the order returns. */
const formerText = (
  { signature: _s, createdAt: _c, updatedAt: _u, ACL: _a, ...e }:
    & AuditEntry
    & Record<string, unknown>,
): string => {
  const { objectId, timestamp, ...rest } = e;
  return JSON.stringify({ objectId, timestamp, ...rest });
};

const MAX_AUDIT_PAGE = 1000;

/** Entries carry `toISOString()` times, compared as text: the filter has to be written the same way. */
function isoTime(value: string, name: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ZenithError(ZenithErrorCode.INVALID_QUERY, `"${name}" is not a valid date.`, 400);
  }
  return date.toISOString();
}

function auditWhere(filter: AuditFilter): Record<string, unknown> {
  const where: Record<string, unknown> = {};
  if (filter.actor) where.actor = filter.actor;
  if (filter.resource) where.resource = filter.resource;
  if (filter.outcome) where["metadata.outcome"] = filter.outcome;
  if (filter.from || filter.to) {
    where.timestamp = {
      ...(filter.from ? { $gte: isoTime(filter.from, "from") } : {}),
      ...(filter.to ? { $lte: isoTime(filter.to, "to") } : {}),
    };
  }
  return where;
}

/**
 * @barrits-trait ZenithCompliance
 * @barrits-summary ZenithCompliance
 * @barrits-provides compliance-routes, compliance, auditLogger, piiRegistry
 * @barrits-consumes db
 * @barrits-tags uses:vault, uses:field-encryption
 * @barrits-state piiFields
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ComplianceTrait = createTraitDescriptor({
  name: "ZenithCompliance",
  provides: ["compliance-routes", "compliance", "auditLogger", "piiRegistry"],
  consumes: ["db"],
  tags: ["uses:vault", "uses:field-encryption"],
  state: ["piiFields"],
  runtimes: ["deno"],
  summary:
    "Audit trail stored in `_AuditLog` with a signature per entry, and a registry of the fields that hold personal data, with masking and encryption.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const vault = deps.traits["vault"];

    /** Once in the process, the first time the trail is used. */
    let indexed: Promise<void> | undefined;
    const indexes = () =>
      indexed ??= ensureIndexes(db, "compliance", [
        ["_AuditLog", { timestamp: -1 }],
        ["_AuditLog", { actor: 1, timestamp: -1 }],
        ["_AuditLog", { resource: 1, timestamp: -1 }],
      ]);

    const traitApi: any = {
      piiFields: new Map<string, PII_Field[]>(),

      recordAudit: async (entry: Omit<AuditEntry, "objectId" | "timestamp">) => {
        const fullEntry: AuditEntry = {
          objectId: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          ...entry,
        };
        // As JSON keeps it: what the database gives back is what was signed.
        if (fullEntry.metadata) fullEntry.metadata = JSON.parse(JSON.stringify(fullEntry.metadata));
        fullEntry.signature = await hmacSha256Hex(
          signingKey("AUDIT_SIGNING_KEY"),
          signedText(fullEntry),
        );
        await indexes();
        // A failed write rejects: an action must not go on believing it left a trace.
        await db.create("_AuditLog", fullEntry);
        return fullEntry;
      },

      /** Whether an entry is as it was signed. It says nothing of one that was deleted. */
      verifyAudit: async (entry: AuditEntry): Promise<AuditCheck> => {
        for (const key of [signingKey("AUDIT_SIGNING_KEY"), previousKey("AUDIT_SIGNING_KEY")]) {
          if (!key || typeof entry.signature !== "string") continue;
          for (const text of [signedText(entry), formerText(entry as any)]) {
            if (await timingSafeEqualString(entry.signature, await hmacSha256Hex(key, text))) {
              return "valid";
            }
          }
        }
        return Deno.env.get("AUDIT_SIGNING_KEY") ? "altered" : "unknown";
      },

      /**
       * The stored entries that match, newest first: 100 unless `limit` says otherwise, at most 1000. ScyllaDB does
       * not sort: there, when more entries match than fit, which ones come back is not defined, so narrow the dates.
       */
      queryAudit: (filter: AuditFilter = {}): Promise<AuditEntry[]> => {
        const limit = Math.trunc(Number(filter.limit ?? 100));
        return db.find("_AuditLog", auditWhere(filter), {
          order: "-timestamp",
          limit: limit >= 1 ? Math.min(limit, MAX_AUDIT_PAGE) : 100,
          ...(filter.skip ? { skip: filter.skip } : {}),
        });
      },
      /** How many entries match, for the pages. */
      countAudit: (filter: AuditFilter = {}): Promise<number> =>
        db.count("_AuditLog", auditWhere(filter)),

      registerPII: (
        className: string,
        field: string,
        options: {
          classification: DataClassification;
          encryptionRequired: boolean;
          maskingPattern?: string;
        },
      ) => {
        if (!traitApi.piiFields.has(className)) traitApi.piiFields.set(className, []);
        traitApi.piiFields.get(className)!.push({ field, ...options });
      },

      maskPII: (className: string, data: Record<string, any>): Record<string, any> => {
        const piiList = traitApi.piiFields.get(className);
        if (!piiList) return data;
        const masked = { ...data };
        for (const pii of piiList) {
          if (masked[pii.field] !== undefined) {
            const pattern = pii.maskingPattern || "*";
            const value = String(masked[pii.field]);
            masked[pii.field] = pattern.repeat(Math.min(value.length, 8));
          }
        }
        return masked;
      },

      /**
       * With the fieldEncryption piece, the PII fields that require encryption are sensitive fields of the schema:
       * the database adapter seals them at rest with engine-vault, so `data` is returned as it is, and a field that is
       * not declared sensitive throws (it would be stored in plaintext). Without the piece, each one is replaced by a
       * Vault transit ciphertext in `<field>__encrypted`; without Vault either, it throws: nothing would encrypt it.
       */
      encryptPII: async (
        className: string,
        data: Record<string, any>,
      ): Promise<Record<string, any>> => {
        const piiList = traitApi.piiFields.get(className);
        if (!piiList) return data;
        const fieldEncryption = deps.traits["field-encryption"];
        if (fieldEncryption?.isSensitive) {
          for (const pii of piiList) {
            if (
              pii.encryptionRequired && !(await fieldEncryption.isSensitive(className, pii.field))
            ) {
              throw new Error(
                `${className}.${pii.field} requires encryption: declare it sensitive: true in the schema.`,
              );
            }
          }
          return data;
        }
        const encrypted = { ...data };
        for (const pii of piiList) {
          if (pii.encryptionRequired && (encrypted[pii.field] ?? null) !== null) {
            if (!vault?.transitEncrypt) {
              throw new Error(
                `${className}.${pii.field} requires encryption and nothing here encrypts: turn on the fieldEncryption piece, or Vault.`,
              );
            }
            encrypted[`${pii.field}__encrypted`] = await vault.transitEncrypt(
              "pii-key",
              String(encrypted[pii.field]),
            );
            delete encrypted[pii.field];
          }
        }
        return encrypted;
      },
    };

    const compliance_routes = [
      {
        method: "GET" as const,
        path: "/compliance/audit",
        readOnly: true,
        _openapi: {
          summary: "Consulta el registro de auditoría, de lo más reciente a lo más antiguo",
          parameters: ["actor", "resource", "from", "to", "limit"].map((name) => ({
            name,
            in: "query",
            schema: { type: name === "limit" ? "integer" : "string" },
          })),
        },
        handler: async (req: Request) => {
          const url = new URL(req.url);
          const filter: any = {};
          if (url.searchParams.get("actor")) filter.actor = url.searchParams.get("actor");
          if (url.searchParams.get("resource")) filter.resource = url.searchParams.get("resource");
          if (url.searchParams.get("from")) filter.from = url.searchParams.get("from");
          if (url.searchParams.get("to")) filter.to = url.searchParams.get("to");
          if (url.searchParams.get("limit")) filter.limit = Number(url.searchParams.get("limit"));
          let entries: AuditEntry[];
          try {
            entries = await traitApi.queryAudit(filter);
          } catch (e) {
            if (e instanceof ZenithError) return e.toResponse();
            throw e;
          }
          return new Response(JSON.stringify({ entries }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "POST" as const,
        path: "/compliance/pii",
        _openapi: { summary: "Registra un campo con datos personales (PII)" },
        handler: async (req: Request) => {
          const body = await req.json() as {
            className: string;
            field: string;
            classification: DataClassification;
            encryptionRequired: boolean;
            maskingPattern?: string;
          };
          traitApi.registerPII(body.className, body.field, {
            classification: body.classification,
            encryptionRequired: body.encryptionRequired,
            maskingPattern: body.maskingPattern,
          });
          return new Response(JSON.stringify({ registered: true }), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        },
      },
    ];

    describeBodies(compliance_routes, {
      "POST /compliance/pii": object({
        className: "string!",
        field: "string!",
        classification: "string!",
        encryptionRequired: "boolean!",
        maskingPattern: "string",
      }),
    });

    describeAnswers(compliance_routes, {
      "GET /compliance/audit": object({
        entries: listOf(object({
          objectId: "string!",
          actor: "string!",
          action: "string!",
          resource: "string!",
          resourceId: "string",
          timestamp: "date!",
          ipAddress: "string",
          userAgent: "string",
          metadata: "object",
          signature: "string HMAC-SHA256 en hexadecimal",
          createdAt: "date",
          updatedAt: "date",
        })),
      }, { required: ["entries"] }),
      "POST /compliance/pii": { 201: object({ registered: "boolean!" }) },
    });

    return {
      "compliance-routes": compliance_routes,
      "compliance": traitApi,
      "auditLogger": traitApi,
      "piiRegistry": traitApi,
    };
  },
});
