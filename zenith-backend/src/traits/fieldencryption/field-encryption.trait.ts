/**
 * @module @zenith/traits/fieldencryption/field-encryption.trait
 *
 * The `fieldEncryption` piece: the fields a schema marks `sensitive: true` are stored encrypted (GDPR art. 32), with
 * per-tenant data keys wrapped by a keyring and the cryptography of syncbin's engine-vault loaded over FFI
 * (key-wrap-provider.ts). The database adapter is decorated at boot (field-crypto.ts, mod.ts), so every path that
 * reaches the database reads plaintext and stores ciphertext.
 *
 * Master-only routes migrate a populated field to encryption, rotate and rewrap the data keys, move values to the
 * current key, shred a tenant's keys (GDPR art. 17) and change the piece's settings; `zen fields` drives them. A
 * shred and a settings change write an audit line (`event.dataset: zenith.field_encryption`), never key material.
 */
import { describeAnswers, describeBodies, listOf, object, oneOf } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import {
  type CrudAdapter,
  FieldCrypto,
  LIVE_QUERY_MODES,
  type LiveQueryOnSensitive,
  sensitiveFieldsOf,
  sensitiveOptionError,
} from "./field-crypto.ts";
import {
  keyringOf,
  type KeyringRef,
  type KeyWrapProvider,
  loadSyncbinKeyWrapProvider,
} from "./key-wrap-provider.ts";
import type { FieldEncryptionConfig } from "../../core/types.ts";

/** `fieldEncryption` in the app's configuration (core/types.ts). */
export type { FieldEncryptionConfig };

/** Rows one migration or re-encryption call handles by default, and at most. */
const PAGE = 200;
const MAX_PAGE = 1000;
/**
 * How long a migration waits, after marking a field sensitive, before its last pass: every instance re-reads a
 * schema within 30 s (schema.trait.ts), so a write of an instance that had not seen the change yet is caught.
 */
export const MIGRATION_SETTLE_MS = 35_000;

type Doc = Record<string, any>;

const badRequest = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_QUERY, msg, 400);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Who asked, for the audit line: public identifiers only (core/router.ts actorOf). */
export interface FieldEncryptionActor {
  actor?: string;
  clientIp?: string;
}

/** What the keyring did with a shredded tenant's own keys (`dek.destroy`). */
export type KeyringShred = "destroyed" | "failed";

/** One JSON line per shred or settings change (`event.dataset: zenith.field_encryption`): never key material. */
function audit(
  action: string,
  outcome: "success" | "failure",
  by: FieldEncryptionActor,
  extra: Record<string, unknown>,
  warn = false,
) {
  console.log(JSON.stringify({
    "@timestamp": new Date().toISOString(),
    "log.level": outcome === "success" && !warn ? "info" : "warn",
    "event.kind": "event",
    "event.category": "configuration",
    "event.action": `field_encryption.${action}`,
    "event.dataset": "zenith.field_encryption",
    "event.outcome": outcome,
    "zenith.actor": by.actor ?? null,
    "client.ip": by.clientIp ?? null,
    ...extra,
  }));
}

/**
 * @barrits-trait ZenithFieldEncryption
 * @barrits-summary ZenithFieldEncryption
 * @barrits-provides field-encryption-routes, field-encryption
 * @barrits-consumes db, schema
 * @barrits-state crypto
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const FieldEncryptionTrait = createTraitDescriptor({
  name: "ZenithFieldEncryption",
  provides: ["field-encryption-routes", "field-encryption"],
  consumes: ["db", "schema"],
  state: ["crypto"],
  runtimes: ["deno"],
  summary:
    "Encryption at rest of sensitive fields with per-tenant keys and blind indexes, through syncbin's engine-vault.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const schema = deps.traits["schema"];
    let appId = "";
    let production = false;
    let config: FieldEncryptionConfig = {};
    let keyring: KeyringRef | null = null;
    let provider: KeyWrapProvider | null = null;
    let crypto: FieldCrypto | null = null;

    const current = (): FieldCrypto => {
      if (!crypto) {
        throw new ZenithError(
          ZenithErrorCode.INTERNAL_SERVER_ERROR,
          "fieldEncryption is not loaded.",
          503,
        );
      }
      return crypto;
    };
    const tenantOf = (tenantId: unknown) => {
      if (tenantId === undefined || tenantId === null || tenantId === "") return appId;
      if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
        throw badRequest("tenantId is not a valid tenant id.");
      }
      return `${appId}/${tenantId}`;
    };
    const page = (skip: unknown, limit: unknown) => {
      const s = skip === undefined ? 0 : Number(skip);
      const l = limit === undefined ? PAGE : Number(limit);
      if (!Number.isInteger(s) || s < 0) throw badRequest("skip must be a whole number.");
      if (!Number.isInteger(l) || l < 1 || l > MAX_PAGE) {
        throw badRequest(`limit must be 1 to ${MAX_PAGE}.`);
      }
      return { skip: s, limit: l };
    };
    const className = (v: unknown) => {
      if (typeof v !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(v)) {
        throw badRequest("className must name a class of the app.");
      }
      return v;
    };
    const fieldsOf = async (c: string): Promise<Doc> => (await schema.resolve(c))?.fields ?? {};

    const api: any = {
      /** `appId`, the configuration (`fieldEncryption` in the app's config) and whether the server is in production. */
      configure: (o: { appId: string; production?: boolean; config?: FieldEncryptionConfig }) => {
        appId = o.appId;
        production = o.production === true;
        config = o.config ?? {};
        const master = ["key", "keyPath", "masterKey", "previousKeys"].filter((k) => k in config);
        if (master.length) {
          throw new Error(
            `fieldEncryption cannot take ${master.join(", ")}: Zenith never holds a master key. ` +
              `Configure fieldEncryption.keyring; the keyring keeps it.`,
          );
        }
        // The keyring is required: without it there is no per-tenant key to destroy (dek.destroy).
        keyring = keyringOf(config.keyring);
        // A blind index's tenant (appId or appId/tenantId) cannot contain "|" (engine-vault's `blind`).
        if (typeof appId !== "string" || !appId || appId.includes("|")) {
          throw new Error('fieldEncryption: the appId cannot be empty or contain "|".');
        }
        const ttl = config.cacheTtlSeconds;
        if (ttl !== undefined && (!Number.isFinite(ttl) || ttl < 1 || ttl > 3600)) {
          throw new Error("fieldEncryption.cacheTtlSeconds must be 1 to 3600.");
        }
        const lq = config.liveQueryOnSensitive;
        if (lq !== undefined && !LIVE_QUERY_MODES.includes(lq)) {
          throw new Error(
            `fieldEncryption.liveQueryOnSensitive must be ${LIVE_QUERY_MODES.join(" or ")}.`,
          );
        }
      },
      /**
       * A provider other than engine-vault's: for tests only. A provider marked `testOnly` is refused in production
       * mode, and the configuration has no way to name one.
       */
      useProvider: (p: KeyWrapProvider) => {
        if (production && p.testOnly) {
          throw new Error("fieldEncryption: a test key provider cannot run in production mode.");
        }
        provider = p;
      },
      /**
       * Opens engine-vault's features and checks the keyring (`keyring.check`). Throws when they are missing or the
       * keyring's connector is not installed: the boot stops.
       */
      load: async () => {
        provider ??= await loadSyncbinKeyWrapProvider({ ...config, keyring });
        if (production && provider.testOnly) {
          throw new Error("fieldEncryption: a test key provider cannot run in production mode.");
        }
        // engine-vault loads a keyring's connector on first use: check it now, so a missing one stops the boot
        // instead of failing the first sensitive write.
        if (provider.checkKeyring) {
          const checked = await provider.checkKeyring();
          if (checked) {
            console.log(
              `[fieldEncryption] keyring checked: provider=${checked.provider} feature=${checked.feature} ` +
                `version=${checked.version} path=${checked.path ?? "none (built in)"}`,
            );
          } else {
            console.warn(
              `[fieldEncryption] the loaded vault_keywrap has no keyring.check (engine-vault before 0.3.2): the ` +
                `${keyring?.provider} keyring is not checked at boot, so a missing connector shows up on the first ` +
                `sensitive write. Update syncbin's engine-vault.`,
            );
          }
        }
      },
      /** The database adapter, decorated: called by mod.ts before the adapter is injected. */
      wrapAdapter: <T extends CrudAdapter>(inner: T): T => {
        if (!provider) throw new Error("fieldEncryption: load() before wrapAdapter()");
        crypto?.close();
        crypto = new FieldCrypto({
          provider,
          store: inner,
          appId,
          fields: fieldsOf,
          ...(config.cacheTtlSeconds ? { cacheTtlMs: config.cacheTtlSeconds * 1000 } : {}),
          ...(config.liveQueryOnSensitive
            ? { liveQueryOnSensitive: config.liveQueryOnSensitive }
            : {}),
        });
        return crypto.wrapAdapter(inner);
      },
      /** The decorator of this app's adapter (null before wrapAdapter). */
      crypto: () => crypto,
      /** LiveQuery events across replicas, sealed while they are stored (fanout.ts). */
      sealEvent: (e: any) => crypto ? crypto.sealEvent(e) : Promise.resolve(e),
      openEvent: (e: any) => crypto ? crypto.openEvent(e) : Promise.resolve(e),
      /** Whether `className.field` is sensitive (compliance.trait.ts's encryptPII). */
      isSensitive: async (c: string, field: string) =>
        sensitiveFieldsOf(await fieldsOf(c)).has(field),

      /** The classes with sensitive fields, from `_SCHEMA` and from code. */
      sensitiveClasses: async () => {
        const stored: Doc[] = await db.find("_SCHEMA", {}, { limit: 10_000 }).catch(() => []);
        const all = new Map<string, Doc>();
        for (const s of schema.listSchemas?.() ?? []) if (s?.className) all.set(s.className, s);
        for (const s of stored) if (s?.className) all.set(s.className, s);
        const out: Array<{ className: string; fields: Doc[] }> = [];
        for (const [c, s] of all) {
          const fields = sensitiveFieldsOf(s.fields);
          if (!fields.size || c.startsWith("_")) continue;
          out.push({
            className: c,
            fields: await Promise.all(
              [...fields].map(async ([name, o]) => ({
                name,
                searchable: o.searchable,
                encrypting: crypto ? await crypto.isMigrating(c, name) : false,
              })),
            ),
          });
        }
        return out;
      },

      /**
       * One step of the migration of a populated field to encryption: marks it sensitive (and searchable) and the
       * migration started, seals a page of plaintext values, and on the last page, once every instance has seen the
       * schema, checks that nothing is left in plaintext and ends the migration.
       */
      encryptStep: async (body: Doc) => {
        const fc = current();
        const c = className(body?.className);
        const field = body?.field;
        if (typeof field !== "string" || !field) throw badRequest("field is required.");
        const searchable = body?.searchable === true;
        const { skip, limit } = page(body?.skip, body?.limit);
        const def = (await fieldsOf(c))[field];
        if (!def) {
          throw new ZenithError(
            ZenithErrorCode.INCORRECT_TYPE,
            `${c}.${field} is not declared: add it to the schema first.`,
            400,
          );
        }
        const wanted = {
          ...def,
          sensitive: true,
          searchable: searchable || def.searchable === true,
        };
        const err = sensitiveOptionError(c, field, wanted);
        if (err) throw new ZenithError(ZenithErrorCode.INCORRECT_TYPE, err, 400);
        // The plaintext values stay readable while the field changes; then new writes are sealed.
        await fc.startMigration(c, field);
        if (def.sensitive !== true || (wanted.searchable && def.searchable !== true)) {
          await schema.setFieldOptions(c, field, {
            sensitive: true,
            searchable: wanted.searchable,
          });
        }
        const done = await fc.encryptPage(c, field, skip, limit);
        if (done.read === limit) return { done: false, next: skip + limit, ...done };
        const since = (await fc.migrationSince(c, field))?.getTime() ?? 0;
        const waitMs = since + MIGRATION_SETTLE_MS - Date.now();
        // Another pass after the wait catches what an instance with the old schema wrote meanwhile.
        if (waitMs > 0) return { done: false, next: 0, waitMs, ...done };
        let left = await fc.plaintextCount(c, field);
        if (!left && wanted.searchable) left = await fc.missingBlindCount(c, field);
        if (left) return { done: false, next: 0, left, ...done };
        await fc.endMigration(c, field);
        console.info(`[fieldEncryption] ${c}.${field} is encrypted`);
        return { done: true, ...done };
      },

      /** One page of moving the sealed values of a class to their tenant's current data key. */
      reencryptStep: async (body: Doc) => {
        const fc = current();
        const c = className(body?.className);
        const { skip, limit } = page(body?.skip, body?.limit);
        const done = await fc.reencryptPage(c, skip, limit);
        return done.read === limit
          ? { done: false, next: skip + limit, ...done }
          : { done: true, ...done };
      },

      rotate: async (body: Doc) => {
        const tenant = tenantOf(body?.tenantId);
        const kid = await current().keys.rotate(tenant);
        console.info(`[fieldEncryption] new data key ${kid} for ${tenant}`);
        return { kid, tenant };
      },

      rewrap: async () => await current().keys.rewrapAll(),

      /**
       * Crypto-shredding of a customer (GDPR art. 17): deletes every data key of `tenantId`, leaves a tombstone so it
       * never gets one again, and asks the keyring to destroy the tenant's key-encryption key (`dek.destroy`). The
       * app's own keys (no tenantId) cannot be shredded. Runs again safely (a failed keyring step is retried).
       */
      shred: async (body: Doc, by: FieldEncryptionActor = {}) => {
        const fc = current();
        const tenantId = body?.tenantId;
        if (tenantId === undefined || tenantId === null || tenantId === "") {
          throw badRequest("tenantId is required: the app's own data keys cannot be shredded.");
        }
        const tenant = tenantOf(tenantId);
        let result: { deleted: number; already: boolean };
        try {
          result = await fc.keys.shred(tenant);
        } catch (e) {
          audit("shred", "failure", by, { "tenant.id": tenantId });
          throw e;
        }
        let outcome: KeyringShred = "failed";
        let destroyed: { kid?: string; immediate?: boolean } = {};
        try {
          const d = await provider!.destroyTenant(tenant);
          destroyed = { ...(d.kid ? { kid: d.kid } : {}), immediate: d.immediate };
          outcome = "destroyed";
        } catch (e) {
          console.error(
            `[fieldEncryption] the keyring did not destroy the keys of ${tenant}:`,
            (e as Error)?.name ?? "error",
          );
        }
        audit("shred", "success", by, {
          "tenant.id": tenantId,
          "zenith.keys_deleted": result.deleted,
          "zenith.already_shredded": result.already,
          "zenith.keyring": outcome,
          ...(destroyed.kid ? { "zenith.keyring_kid": destroyed.kid } : {}),
          // Scheduled, not done: the keyring still holds the key for a while.
          ...(destroyed.immediate === false ? { "zenith.keyring_immediate": false } : {}),
        }, outcome === "failed");
        console.info(`[fieldEncryption] data keys of ${tenant} shredded (${result.deleted} rows)`);
        return {
          tenant,
          tenantId,
          ...result,
          keyring: outcome,
          ...(destroyed.kid ? { keyringKid: destroyed.kid } : {}),
          ...(destroyed.immediate === false ? { keyringImmediate: false } : {}),
        };
      },

      /** Whether a customer's data keys were shredded (the multiTenant piece refuses its id for a new customer). */
      isTenantShredded: async (tenantId: string) =>
        crypto ? await crypto.keys.isShredded(tenantOf(tenantId), true) : false,

      /** Throws 102 when a LiveQuery `where` asks of a sensitive field more than the settings allow. */
      checkLiveQueryWhere: async (c: string, where: Doc | undefined) =>
        crypto ? await crypto.checkLiveQueryWhere(c, where) : undefined,

      settings: async () => await current().settings(true),

      /** Stores the settings sent (only `liveQueryOnSensitive` today); they stay until changed again. */
      changeSettings: async (body: Doc, by: FieldEncryptionActor = {}) => {
        const fc = current();
        const mode = body?.liveQueryOnSensitive;
        if (!LIVE_QUERY_MODES.includes(mode)) {
          throw badRequest(`liveQueryOnSensitive must be ${LIVE_QUERY_MODES.join(" or ")}.`);
        }
        const { before, after } = await fc.setLiveQueryOnSensitive(mode as LiveQueryOnSensitive);
        audit("settings.change", "success", by, {
          "zenith.setting": "liveQueryOnSensitive",
          "zenith.previous": before.liveQueryOnSensitive,
          "zenith.value": after.liveQueryOnSensitive,
        });
        return after;
      },

      status: async () => ({
        provider: crypto?.providerName ?? null,
        keyring: keyring?.provider ?? null,
        classes: await api.sensitiveClasses(),
        keys: crypto ? await crypto.keys.list() : [],
        shredded: crypto ? await crypto.keys.shreddedTenants() : [],
        settings: crypto ? await crypto.settings() : null,
      }),
    };
    const actorOf = (ctx: any): FieldEncryptionActor => ({
      ...(typeof ctx?.actor === "string" ? { actor: ctx.actor } : {}),
      ...(typeof ctx?.clientIp === "string" ? { clientIp: ctx.clientIp } : {}),
    });

    const bodyOf = async (req: Request): Promise<Doc> => {
      try {
        const b = await req.json();
        if (b && typeof b === "object" && !Array.isArray(b)) return b;
      } catch (_e) { /* below */ }
      throw new ZenithError(ZenithErrorCode.INVALID_JSON, "The body must be a JSON object.", 400);
    };
    const objectBody = (properties: Doc, required: string[] = []) => ({
      content: {
        "application/json": { schema: { type: "object", properties, required } },
      },
    });

    // Master key only (no `access`): they read and change keys and every row of a class.
    const routes = [
      {
        method: "GET" as const,
        path: "/field-encryption/status",
        readOnly: true,
        _openapi: {
          summary: "Estado del cifrado de campos",
          description:
            "Clases con campos sensibles, campos en migración y claves de datos por tenant (sin la clave envuelta).",
        },
        handler: async () => json(await api.status()),
      },
      {
        method: "POST" as const,
        path: "/field-encryption/encrypt",
        _openapi: {
          summary: "Cifra los valores de un campo existente",
          description:
            "Un paso de la migración: marca el campo sensible y cifra una página de valores. Se repite hasta `done`.",
          requestBody: objectBody({
            className: { type: "string" },
            field: { type: "string" },
            searchable: { type: "boolean" },
            skip: { type: "integer" },
            limit: { type: "integer" },
          }, ["className", "field"]),
        },
        handler: async (req: Request) => json(await api.encryptStep(await bodyOf(req))),
      },
      {
        method: "POST" as const,
        path: "/field-encryption/reencrypt",
        _openapi: {
          summary: "Recifra una clase con la clave de datos vigente",
          description: "Una página por llamada; se repite hasta `done`.",
          requestBody: objectBody({
            className: { type: "string" },
            skip: { type: "integer" },
            limit: { type: "integer" },
          }, ["className"]),
        },
        handler: async (req: Request) => json(await api.reencryptStep(await bodyOf(req))),
      },
      {
        method: "POST" as const,
        path: "/field-encryption/keys/rotate",
        _openapi: {
          summary: "Crea una clave de datos nueva para un tenant",
          description:
            "Los valores nuevos se cifran con ella; los viejos pasan con /field-encryption/reencrypt.",
          requestBody: objectBody({ tenantId: { type: "string" } }),
        },
        handler: async (req: Request) => json(await api.rotate(await bodyOf(req))),
      },
      {
        method: "POST" as const,
        path: "/field-encryption/keys/rewrap",
        _openapi: {
          summary: "Reenvuelve las claves de datos con la clave maestra vigente",
        },
        handler: async () => json(await api.rewrap()),
      },
      {
        method: "POST" as const,
        path: "/field-encryption/keys/shred",
        _openapi: {
          summary: "Destruye las claves de datos de un tenant (RGPD art. 17)",
          description:
            "Irreversible: borra cada generación de `_TenantKey` del tenant, deja una lápida que impide crearle otra y destruye su clave de cifrado de claves en el keyring (`dek.destroy`). Sus campos sensibles se leen como null.",
          requestBody: objectBody({ tenantId: { type: "string" } }, ["tenantId"]),
        },
        handler: async (req: Request, ctx: any) =>
          json(await api.shred(await bodyOf(req), actorOf(ctx))),
      },
      {
        method: "GET" as const,
        path: "/field-encryption/settings",
        readOnly: true,
        _openapi: {
          summary: "Ajustes del cifrado de campos",
          description:
            "`liveQueryOnSensitive` y de dónde sale: guardado, configuración o valor por defecto.",
        },
        handler: async () => json(await api.settings()),
      },
      {
        method: "PUT" as const,
        path: "/field-encryption/settings",
        _openapi: {
          summary: "Cambia los ajustes del cifrado de campos",
          description:
            "`liveQueryOnSensitive`: `equality` (por defecto) o `any`. Se guarda y vale hasta el siguiente cambio; queda en la auditoría.",
          requestBody: objectBody({
            liveQueryOnSensitive: { type: "string", enum: ["equality", "any"] },
          }, ["liveQueryOnSensitive"]),
        },
        handler: async (req: Request, ctx: any) =>
          json(await api.changeSettings(await bodyOf(req), actorOf(ctx))),
      },
    ];

    describeBodies(routes, {
      "POST /field-encryption/keys/rewrap": null,
    });

    const page_ = {
      done: "boolean! false: repite con skip = next",
      next: "integer",
      read: "integer!",
      written: "integer!",
    };
    const settings = object({
      liveQueryOnSensitive: oneOf(LIVE_QUERY_MODES),
      source: oneOf(["stored", "config", "default"]),
      updatedAt: "date",
    }, { required: ["liveQueryOnSensitive", "source"] });
    describeAnswers(routes, {
      "GET /field-encryption/status": object({
        provider: "string?!",
        keyring: "string?!",
        classes: listOf(object({
          className: "string!",
          fields: listOf(
            object({ name: "string!", searchable: "boolean!", encrypting: "boolean!" }),
          ),
        })),
        keys: listOf(object({
          kid: "string!",
          tenant: "string!",
          generation: "integer!",
          alg: "string!",
          kek: "string!",
          createdAt: "string!",
        })),
        shredded: listOf(object({ tenant: "string!", shreddedAt: "string!" })),
        settings: { ...settings, type: ["object", "null"] },
      }, { required: ["classes", "keys", "shredded", "settings"] }),
      "POST /field-encryption/encrypt": object({
        ...page_,
        waitMs: "integer Espera antes de repetir",
        left: "integer Valores sin cifrar que quedan",
      }),
      "POST /field-encryption/reencrypt": object(page_),
      "POST /field-encryption/keys/rotate": object({ kid: "string!", tenant: "string!" }),
      "POST /field-encryption/keys/rewrap": object({ total: "integer!", rewrapped: "integer!" }),
      "POST /field-encryption/keys/shred": object({
        tenant: "string!",
        tenantId: "string!",
        deleted: "integer!",
        already: "boolean! Ya estaba destruida",
        keyring: oneOf(["destroyed", "failed"]),
        keyringKid: "string",
        keyringImmediate: "boolean false: el keyring la destruye más tarde",
      }, { required: ["keyring"] }),
      "GET /field-encryption/settings": settings,
      "PUT /field-encryption/settings": settings,
    });

    return { "field-encryption-routes": routes, "field-encryption": api };
  },
});
