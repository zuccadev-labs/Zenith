/**
 * Audit trail stored in `_AuditLog` with a signature per entry, and a registry of the fields that hold personal data, with masking and encryption.
 */
import { AsyncLocalStorage } from "node:async_hooks";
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
import { isDuplicate } from "../../core/trait-utils.ts";

/** The compliance piece (`compliance` in the configuration, with `features.compliance`). */
export interface ComplianceConfig {
  /** Audit entries older than this many days are deleted, oldest first. Without it they stay. */
  readonly retentionDays?: number;
}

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
  /** Its number, one after the entry before, so a deleted one leaves a hole. Only with MongoDB or FerretDB. */
  seq?: number;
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

/** What `checkAudit` finds in the trail. */
export interface AuditTrailCheck {
  /** The last number given to an entry. */
  last: number;
  /** The first number still kept: `retentionDays` deleted the ones before, which are not missing. */
  keptFrom: number;
  /**
   * What keeps that number: `valid`; `altered`, somebody changed it; `restarted`, it was missing or altered and was
   * made again from the entries left, so the last ones may have been deleted; `unknown`, there is no key to check it.
   */
  counter: AuditCheck | "restarted";
  /** How many entries this call read. */
  checked: number;
  /** The numbers without an entry, as ranges with both ends: at most 100. */
  missing: { from: number; to: number }[];
  /** The numbers of the entries whose signature does not match: at most 100. */
  altered: number[];
  /** Where to go on (`from`) when there was more than one call reads. */
  next?: number;
}

/** The one document that keeps the last number: only the engine touches its class. */
const HEAD = "_AuditHead";
const HEAD_ID = "head";
type Head = { seq: number; keptFrom: number; restartedAt?: string; signature?: string };
const headText = (h: Head): string =>
  JSON.stringify([HEAD_ID, h.seq, h.keptFrom, h.restartedAt ?? null]);
/** The database refuses a second entry with the same number, because it is its id. */
const numberedId = (seq: number): string => `audit-${seq}`;
/** Entries one `checkAudit` reads, and how many holes or altered ones it lists. */
const MAX_CHECKED = 50_000;
const MAX_LISTED = 100;
/** Other replicas may take the number first this many times in a row. */
const NUMBER_ATTEMPTS = 50;
const DAY = 86_400_000;
const RETENTION_EVERY = 6 * 3_600_000;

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
  JSON.stringify([
    ...SIGNED.map((k) => e[k] === undefined ? null : ordered(e[k])),
    // Entries from before they had a number were signed without it.
    ...(e.seq === undefined ? [] : [e.seq]),
  ]);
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
        ["_AuditLog", { seq: 1 }],
      ]);

    const numbered = () => db.supports?.("createIndex") === true && db.supports("updateIf");
    /** Outside the transaction of the caller, if any: undoing it would leave a hole that looks like a deletion. */
    const outside = AsyncLocalStorage.snapshot();
    const sign = (text: string) => hmacSha256Hex(signingKey("AUDIT_SIGNING_KEY"), text);

    const check = async (signature: unknown, texts: string[]): Promise<AuditCheck> => {
      for (const key of [signingKey("AUDIT_SIGNING_KEY"), previousKey("AUDIT_SIGNING_KEY")]) {
        if (!key || typeof signature !== "string") continue;
        for (const text of texts) {
          if (await timingSafeEqualString(signature, await hmacSha256Hex(key, text))) {
            return "valid";
          }
        }
      }
      return Deno.env.get("AUDIT_SIGNING_KEY") ? "altered" : "unknown";
    };

    const readHead = (): Promise<Head | null> => db.findOne(HEAD, { objectId: HEAD_ID });
    const firstStored = async (): Promise<number> =>
      (await db.find("_AuditLog", { seq: { $gte: 1 } }, { order: "seq", limit: 1 }))[0]?.seq ?? 1;
    const lastStored = async (): Promise<number> =>
      (await db.find("_AuditLog", { seq: { $gte: 1 } }, { order: "-seq", limit: 1 }))[0]?.seq ?? 0;

    /** The counter to go on from. One that is missing or altered is made again, and says so from then on. */
    const goodHead = async (): Promise<Head> => {
      for (let i = 0; i < NUMBER_ATTEMPTS; i++) {
        const found = await readHead();
        if (found && await check(found.signature, [headText(found)]) !== "altered") return found;
        const seq = await lastStored();
        const head: Head = {
          seq,
          // The ones before are a hole unless something is meant to delete them.
          keptFrom: retentionDays ? await firstStored() : 1,
          ...(found || seq ? { restartedAt: new Date().toISOString() } : {}),
        };
        head.signature = await sign(headText(head));
        try {
          if (!found) await db.create(HEAD, { objectId: HEAD_ID, ...head });
          else await db.updateIf(HEAD, HEAD_ID, { signature: found.signature }, head);
        } catch (e) {
          if (!isDuplicate(e)) throw e; // another replica made it first
        }
      }
      throw new Error("The counter of the audit trail could not be made.");
    };

    /** `keptFrom` goes in the condition: what is signed must be what stays, and another replica may be deleting old ones. */
    const changeHead = async (change: (head: Head) => Head | null): Promise<void> => {
      for (let i = 0; i < NUMBER_ATTEMPTS; i++) {
        const { seq, keptFrom, restartedAt } = await goodHead();
        const next = change({ seq, keptFrom, ...(restartedAt ? { restartedAt } : {}) });
        if (!next) return;
        const signature = await sign(headText(next));
        if (await db.updateIf(HEAD, HEAD_ID, { seq, keptFrom }, { ...next, signature })) return;
      }
      throw new Error(
        "The counter of the audit trail could not be changed: too many writes at once.",
      );
    };

    const storeNumbered = async (entry: AuditEntry): Promise<AuditEntry> => {
      const head = await goodHead();
      let seq = head.seq + 1;
      for (let i = 0; i < NUMBER_ATTEMPTS; i++) {
        const full: AuditEntry = { ...entry, objectId: numberedId(seq), seq };
        full.signature = await sign(signedText(full));
        try {
          await db.create("_AuditLog", full);
        } catch (e) {
          if (!isDuplicate(e)) throw e;
          seq = Math.max(seq, await lastStored()) + 1;
          continue;
        }
        // After the entry: if this fails, the next one finds the number taken and goes on from there.
        await changeHead((h) => h.seq < seq ? { ...h, seq } : null);
        return full;
      }
      throw new Error("The audit entry could not get a number: too many writes at once.");
    };
    /** One at a time in this process: only other replicas compete for a number. */
    let queue: Promise<unknown> = Promise.resolve();
    const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
      const done = queue.then(work);
      queue = done.catch(() => {});
      return done;
    };

    let retentionDays: number | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;

    /** Deletes what matches, 20 at a time. shortcut: one by one, until the adapters can delete by a query. */
    const deleteAll = async (where: Record<string, unknown>): Promise<number> => {
      let deleted = 0, first: string | undefined;
      for (;;) {
        const page: AuditEntry[] = await db.find("_AuditLog", where, { limit: MAX_AUDIT_PAGE });
        for (let i = 0; i < page.length; i += 20) {
          await Promise.all(
            page.slice(i, i + 20).map(async (e) => {
              // Another replica may be deleting the same ones: each counts its own.
              const mine = db.supports?.("deleteIf")
                ? await db.deleteIf("_AuditLog", e.objectId, {})
                : (await db.delete("_AuditLog", e.objectId), true);
              if (mine) deleted++;
            }),
          );
        }
        // The same page again: the database does not delete them, and this would never end.
        if (page.length < MAX_AUDIT_PAGE || page[0].objectId === first) return deleted;
        first = page[0].objectId;
      }
    };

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
        if (numbered()) {
          return await outside(async () => {
            await indexes();
            return await inOrder(() => storeNumbered(fullEntry));
          });
        }
        fullEntry.signature = await sign(signedText(fullEntry));
        await indexes();
        // A failed write rejects: an action must not go on believing it left a trace.
        await db.create("_AuditLog", fullEntry);
        return fullEntry;
      },

      configure: (c: ComplianceConfig): void => {
        if (
          c.retentionDays !== undefined &&
          !(Number.isInteger(c.retentionDays) && c.retentionDays > 0)
        ) {
          throw new Error("compliance.retentionDays must be a whole number from 1.");
        }
        retentionDays = c.retentionDays;
      },

      /** Deletes the entries older than `retentionDays` and leaves an entry that says how many. */
      expireAudit: async (now = Date.now()): Promise<number> => {
        if (!retentionDays) return 0;
        const before = new Date(now - retentionDays * DAY).toISOString();
        const old = { timestamp: { $lt: before } };
        let deleted = 0;
        await indexes();
        if (numbered()) {
          const { keptFrom } = await goodHead();
          const [newest]: AuditEntry[] = await db.find("_AuditLog", {
            ...old,
            seq: { $gte: keptFrom },
          }, { order: "-seq", limit: 1 });
          // Its signed date answers for all the ones before: changing dates by hand must not get entries deleted.
          if (newest && await traitApi.verifyAudit(newest) === "altered") {
            throw new Error(`entry ${newest.seq} was altered; nothing was deleted.`);
          }
          // First what is kept, then the deletion: cut short, it goes on the next time and leaves no hole.
          const from = newest ? newest.seq! + 1 : keptFrom;
          if (from > keptFrom) {
            await inOrder(() =>
              changeHead((h) => h.keptFrom < from ? { ...h, keptFrom: from } : null)
            );
          }
          deleted = await deleteAll({ seq: { $gte: 1, $lt: from } });
        }
        deleted += await deleteAll(numbered() ? { ...old, seq: { $exists: false } } : old);
        if (deleted) {
          await traitApi.recordAudit({
            actor: "zenith",
            action: "expire",
            resource: "_AuditLog",
            resourceId: before,
            metadata: { deleted, retentionDays },
          });
        }
        return deleted;
      },

      startBackground: (): void => {
        if (!retentionDays || timer !== undefined) return;
        const expire = () =>
          void traitApi.expireAudit().catch((e: Error) =>
            console.error(`[compliance] old audit entries were not deleted: ${e.message}`)
          );
        expire();
        timer = setInterval(expire, RETENTION_EVERY);
        Deno.unrefTimer(timer);
      },
      stopBackground: (): void => {
        clearInterval(timer);
        timer = undefined;
      },

      /** Whether an entry is as it was signed. `checkAudit` says which ones were deleted. */
      verifyAudit: (entry: AuditEntry): Promise<AuditCheck> =>
        check(entry.signature, [signedText(entry), formerText(entry as any)]),

      /**
       * Reads the numbered entries in order, from the number `from`, and says which are missing or altered. It cannot
       * see that somebody put back an old copy of the whole trail with its counter: for that, keep `last` elsewhere.
       */
      checkAudit: async (from = 1): Promise<AuditTrailCheck> => {
        if (!numbered()) {
          throw new ZenithError(
            ZenithErrorCode.COMMAND_UNAVAILABLE,
            "The audit trail has numbers only with MongoDB or FerretDB.",
            400,
          );
        }
        await indexes();
        // Before the entries: one stored meanwhile is not a hole.
        const head = await readHead();
        const last = Math.max(head?.seq ?? 0, await lastStored());
        const signed = head ? await check(head.signature, [headText(head)]) : undefined;
        // Only a counter as it was signed may say that the first ones are not missing.
        const keptFrom = signed && signed !== "altered" ? head!.keptFrom : 1;
        const out: AuditTrailCheck = {
          last,
          keptFrom,
          counter: signed === undefined
            ? (last ? "altered" : "valid")
            : signed === "altered"
            ? "altered"
            : head!.restartedAt
            ? "restarted"
            : signed,
          checked: 0,
          missing: [],
          altered: [],
        };
        let expected = Math.max(from, keptFrom);
        const hole = (to: number) => {
          if (to >= expected && out.missing.length < MAX_LISTED) {
            out.missing.push({ from: expected, to });
          }
        };
        while (expected <= last) {
          if (out.checked >= MAX_CHECKED) return { ...out, next: expected };
          const page: AuditEntry[] = await db.find("_AuditLog", {
            seq: { $gte: expected, $lte: last },
          }, { order: "seq", limit: MAX_AUDIT_PAGE });
          for (const e of page) {
            out.checked++;
            const seq = e.seq!;
            // Under another id, it is a copy made to fill a hole.
            const good = e.objectId === numberedId(seq) &&
              await traitApi.verifyAudit(e) !== "altered";
            if (!good && out.altered.length < MAX_LISTED) out.altered.push(seq);
            if (seq < expected) continue;
            hole(seq - 1);
            expected = seq + 1;
          }
          if (page.length < MAX_AUDIT_PAGE) {
            hole(last);
            break;
          }
        }
        return out;
      },

      /** How many numbered entries are gone, counting and without checking signatures: 0 where they have no number. */
      missingAudit: async (): Promise<number> => {
        if (!numbered()) return 0;
        await indexes();
        const head = await readHead();
        if (!head) return 0;
        const { seq, keptFrom } = head;
        const kept = await db.count("_AuditLog", { seq: { $gte: keptFrom, $lte: seq } });
        return Math.max(0, seq - keptFrom + 1 - kept);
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
        method: "GET" as const,
        path: "/compliance/audit/check",
        readOnly: true,
        _openapi: {
          summary: "Recorre el registro de auditoría y dice qué entradas faltan o han cambiado",
          description:
            "Lee hasta 50 000 entradas por llamada; si quedan más, next es el from de la siguiente. missing y altered dan 100 como mucho. counter: valid, altered (alguien cambió el contador o lo borró), restarted (se rehízo con las entradas que quedaban) o unknown (sin AUDIT_SIGNING_KEY). Necesita MongoDB o FerretDB.",
          parameters: [{ name: "from", in: "query", schema: { type: "integer", minimum: 1 } }],
        },
        handler: async (req: Request) => {
          const from = Number(new URL(req.url).searchParams.get("from") ?? 1);
          try {
            if (!Number.isSafeInteger(from) || from < 1) {
              throw new ZenithError(
                ZenithErrorCode.INVALID_QUERY,
                "from is the number of an entry, from 1.",
                400,
              );
            }
            return Response.json(await traitApi.checkAudit(from));
          } catch (e) {
            if (e instanceof ZenithError) return e.toResponse();
            throw e;
          }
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
          seq: "integer",
          signature: "string HMAC-SHA256 en hexadecimal",
          createdAt: "date",
          updatedAt: "date",
        })),
      }, { required: ["entries"] }),
      "GET /compliance/audit/check": object({
        last: "integer!",
        keptFrom: "integer! El primero que se guarda: los anteriores los borró retentionDays",
        counter: "string! valid, altered, restarted o unknown",
        checked: "integer!",
        missing: listOf(object({ from: "integer!", to: "integer!" })),
        altered: listOf({ type: "integer" }),
        next: "integer",
      }, { required: ["missing", "altered"] }),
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
