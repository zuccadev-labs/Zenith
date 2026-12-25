/**
 * @module @zenith/traits/cms
 *
 * A headless CMS (optional piece `cms`, off by default): content types a project defines, entries with a draft and a
 * published version, history, scheduled publishing, languages, and a public read API.
 *
 * - **Storage.** `_CmsType`, `_CmsEntry` and `_CmsVersion`. They start with `_`, so `/classes`, `/batch`, GraphQL,
 *   search, CSV and LiveQuery keep them for the master key whatever their CLP says, and this piece writes them with
 *   `db`, which publishes nothing to LiveQuery.
 * - **One document per entry.** The draft (`draft`), the snapshot waiting for its date (`scheduled`) and the published
 *   version (`pub`) live together, so publishing is one conditional update on `rev`: two editors, two replicas or an
 *   editor and the scheduler never publish over each other, and a reader sees one version or the next, never a mix.
 *   Contents are kept as JSON text: rich text comes back exactly as it was sent and never becomes a database value.
 * - **What the public can see** is built by one function (`render`) from `pub` alone, by the type as it is now, and
 *   filters only name `pub.index` (content-query.ts). The entry's `updatedAt`, which moves with every draft edit, its
 *   dates of publication and its author never go out.
 * - **Who.** Permissions of `_Role` (RBAC): `cms:read` (drafts, versions, preview), `cms:edit`, `cms:publish` and
 *   `cms:types`. In a customer's request the member's role in that customer may give the first three
 *   (`cms.tenantRoles`). API keys do not reach the editor routes.
 * - **Customers.** An entry belongs to the customer of the request that made it, or to the project. Types are the
 *   project's and shared; every read and write of entries is filtered by that customer, and slugs are unique in it.
 * - **Schedules.** The engine's scheduler (cloud/scheduler.ts, a `_JobSchedule` record with a lease) runs `runDue`
 *   every minute on one instance. What it does is a conditional update too, so running it twice publishes once.
 * - **Events.** `CmsEntry.published` and `CmsEntry.unpublished` on the event bus (webhooks, automations), stored with
 *   the change and sent again if the process dies in between: at least once.
 */
import {
  content,
  describeAnswers,
  describeBodies,
  free,
  listOf,
  object,
  oneOf,
  results,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { parseSchedule } from "../../core/cloud-schedule.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { errRes, jsonRes, NO_CONTENT } from "../../core/trait-utils.ts";
import { can, registerPermissions } from "../../security/permissions.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import { MEMBER_CLASS } from "../tenant/tenant.trait.ts";
import { createScheduler } from "../cloud/scheduler.ts";
import { permissionsFor } from "../rbac/rbac.trait.ts";
import { aclAllows, type Caller } from "../rest/crud.guard.ts";
import { fileAllows } from "../storage/storage.trait.ts";
import { callerOf } from "../rest/crud.trait.ts";
import {
  type CmsContent,
  type CmsType,
  editContent,
  ENTRY_ID,
  fitContent,
  indexOf,
  instantOf,
  localeFor,
  MAX_SLUG,
  MAX_TYPES,
  parseType,
  pathsOf,
  publishRefusal,
  resolveFields,
  SLUG,
  TYPE_NAME,
  typeChangeRefusal,
  withSlugs,
} from "./content-model.ts";
import { CMS_ENTRY_CLASS } from "./classes.ts";
import { createMedia, inLibrary } from "./media.ts";
import { panelPage } from "./panel.ts";
import { pageOf, parseWhere, publicFilter, publicOrder } from "./content-query.ts";
import { draftWords, publicWords, searchFilter } from "./content-search.ts";
import { newPreviewKey, previewToken, readPreviewToken } from "./preview-link.ts";

registerPermissions([
  { name: "cms:read", description: "Ver borradores, versiones y la vista previa del contenido" },
  { name: "cms:edit", description: "Crear y cambiar borradores, y restaurar versiones" },
  { name: "cms:publish", description: "Publicar, retirar y programar contenido" },
  { name: "cms:types", description: "Definir los tipos de contenido del proyecto" },
]);

export const CMS_TYPE_CLASS = "_CmsType";
export { CMS_ENTRY_CLASS };
export const CMS_VERSION_CLASS = "_CmsVersion";
/** Bus events (webhooks can subscribe to them, or to `CmsEntry.*`). */
export const CMS_PUBLISHED = "CmsEntry.published";
export const CMS_UNPUBLISHED = "CmsEntry.unpublished";
export const CMS_TYPE_UPDATED = "CmsType.updated";

/** Published versions kept per entry by default. */
export const DEFAULT_MAX_VERSIONS = 50;
/** Entries one `include` may bring in, over the whole page. */
const MAX_REFERENCES = 1_000;
const MAX_INCLUDES = 5;
/** How long an event waits for the process that made it before the scheduler sends it again. */
const EVENT_GRACE_MS = 30_000;
const EVENT_TIMEOUT_MS = 10_000;
const TICK_MS = 15_000;
const LEASE_MS = 60_000;
const DUE_BATCH = 50;
const DUE_ROUNDS = 20;
const MAX_AHEAD_MS = 5 * 366 * 86_400_000;

type Doc = Record<string, any>;
type Permission = "cms:read" | "cms:edit" | "cms:publish" | "cms:types";

/** `cms` in the configuration. */
export interface CmsConfig {
  /** What a member's role in a customer may do there: `{ editor: ["cms:read", "cms:edit"] }`. None by default. */
  readonly tenantRoles?: Record<string, string[]>;
  /** Published versions kept per entry (1 to 500, 50 by default). */
  readonly maxVersions?: number;
  /**
   * The page of your website that shows drafts, with `{token}` where the link's token goes
   * (`https://www.example.com/preview?token={token}`). Without it, preview links open the API's JSON.
   */
  readonly previewUrl?: string;
  /** Serves the editing panel at `/zen/cms/panel`. Off by default. */
  readonly panel?: boolean;
}

/** What the event bus gets when an entry is published or taken down. */
export interface CmsEntryEvent {
  /** The same if the event is sent again: dedupe by it. */
  eventId: string;
  /** The entry's objectId. */
  entryId: string;
  /** The content type's name. */
  type: string;
  /** The customer it belongs to; null for the project's own content. */
  tenantId: string | null;
  /** The version published, or taken down. */
  version: number;
  /** Whether the public API serves this type. */
  public: boolean;
  /** The slug in each language ({} for a type without slugs). */
  slugs: Record<string, string>;
  /** The slugs it was published with before, if it was. */
  previousSlugs: Record<string, string>;
  /** When it happened (ISO 8601). */
  at: string;
}

/** Where a read or a write happens: the customer, or null for the project's own content. */
type Scope = string | null;

const bad = (m: string) => ZenithErrors.validationFailed(m);
const notFound = (what = "Entry") =>
  new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, `${what} not found.`, 404);
const conflict = () =>
  new ZenithError(
    ZenithErrorCode.VALIDATION_ERROR,
    "The entry changed meanwhile: read it again.",
    409,
  );
const isDuplicate = (e: unknown) =>
  (e as { code?: number })?.code === 11000 ||
  /\bE11000\b/.test(String((e as Error)?.message ?? ""));
const parse = (body: string): CmsContent => JSON.parse(body);
/** With at most this many entries for one word of a search, the rest is checked on them alone. */
const FEW = 500;
const ANYONE: Caller = { master: false, user: null, anonymous: true };

const typeView = (t: Doc) => ({
  name: t.name,
  ...(t.label ? { label: t.label } : {}),
  ...(t.description ? { description: t.description } : {}),
  fields: t.fields,
  locales: t.locales,
  defaultLocale: t.defaultLocale,
  public: t.public === true,
  singleton: t.singleton === true,
  slug: t.slug === true,
  ...(t.slugFrom ? { slugFrom: t.slugFrom } : {}),
  rev: t.rev,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
});

/** An entry as its editors see it: the draft, and where its publication stands. */
const editorView = (e: Doc) => {
  const { fields, slugs } = parse(e.draft);
  return {
    objectId: e.objectId,
    type: e.type,
    ...(e.tenantId ? { tenantId: e.tenantId } : {}),
    rev: e.rev,
    status: !e.live ? "draft" : e.pub?.draftRev === e.draftRev ? "published" : "modified",
    fields,
    slug: slugs,
    publishedVersion: e.live ? e.pub.version : null,
    publishedAt: e.live ? e.publishedAt : null,
    publishAt: e.publishAt ?? null,
    unpublishAt: e.unpublishAt ?? null,
    scheduleError: e.scheduleError ?? null,
    createdBy: e.createdBy ?? null,
    updatedBy: e.updatedBy ?? null,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
};

/** The values of the fields of `kinds` in every language, with their field. */
function* valuesOf(type: CmsType, content: CmsContent, kinds: readonly string[]) {
  for (const f of type.fields) {
    if (!kinds.includes(f.type)) continue;
    const v = Object.hasOwn(content.fields, f.name) ? content.fields[f.name] : undefined;
    if (v === undefined) continue;
    for (const x of f.localized ? Object.values(v as Doc) : [v]) {
      for (const one of Array.isArray(x) ? x : [x]) yield { field: f, value: one };
    }
  }
}

/**
 * Trait of the `cms` piece: the `cms` capability (what `Zen.Cms` calls) and its routes: `/zen/cms/types` and
 * `/zen/cms/entries` for editors, `/zen/cms/content` and `/t/:tenantId/cms/content` for everyone.
 *
 * @barrits-trait ZenithCms
 * @barrits-summary ZenithCms
 * @barrits-provides cms-routes, cms
 * @barrits-consumes db, events
 * @barrits-tags uses:permissions, uses:tenant, uses:storage, uses:runtime-features
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const CmsTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCms",
  provides: ["cms-routes", "cms"],
  consumes: ["db", "events"],
  tags: ["uses:permissions", "uses:tenant", "uses:storage", "uses:runtime-features"],
  state: [],
  runtimes: ["deno"],
  summary:
    "Headless CMS: content types, drafts and published versions, history, scheduled publishing, languages and a public read API.",
  create: (deps: Record<string, any>) => {
    const caps = (deps.traits ?? deps) as Record<string, any>;
    const db = caps["db"];
    let tenantRoles: Record<string, string[]> = {};
    let maxVersions = DEFAULT_MAX_VERSIONS;
    let previewUrl: string | undefined;
    let panel = false;
    let passkeys = false;
    const media = createMedia(caps);

    // ── Database ───────────────────────────────────────────────────────────────
    let indexes: Promise<void> | undefined;
    /**
     * The indexes, once, before the first write. Unique slugs and single entries rest on a unique index, so a
     * database without them is refused rather than trusted.
     */
    const ready = () =>
      indexes ??= (async () => {
        if (typeof db.supports === "function" && !db.supports("createIndex")) {
          throw new ZenithError(
            ZenithErrorCode.COMMAND_UNAVAILABLE,
            "The cms piece needs a database with unique indexes (MongoDB).",
            501,
          );
        }
        if (typeof db.createIndex !== "function") return;
        await db.createIndex(CMS_TYPE_CLASS, { name: 1 }, { unique: true });
        await db.createIndex(CMS_ENTRY_CLASS, { keys: 1 }, { unique: true });
        // The two lists in their usual order, `objectId` included: a page is read from the index, not sorted.
        await db.createIndex(CMS_ENTRY_CLASS, {
          tenantId: 1,
          type: 1,
          live: 1,
          publishedAt: -1,
          _id: 1,
        });
        await db.createIndex(CMS_ENTRY_CLASS, { tenantId: 1, type: 1, updatedAt: -1, _id: 1 });
        await db.createIndex(CMS_ENTRY_CLASS, { type: 1 });
        await db.createIndex(CMS_ENTRY_CLASS, { tenantId: 1, type: 1, "pub.words": 1 });
        await db.createIndex(CMS_ENTRY_CLASS, { tenantId: 1, words: 1 });
        for (const f of ["publishAt", "unpublishAt", "pendingAt"]) {
          await db.createIndex(CMS_ENTRY_CLASS, { [f]: 1 }, { sparse: true });
        }
        await db.createIndex(CMS_VERSION_CLASS, { entryId: 1, version: -1 });
        await media.index();
      })().catch((e) => {
        indexes = undefined; // tried again on the next write
        throw e;
      });

    const typeOf = async (name: unknown): Promise<CmsType & { rev: number }> => {
      const t = typeof name === "string" && TYPE_NAME.test(name)
        ? await db.findOne(CMS_TYPE_CLASS, { name })
        : null;
      if (!t) throw notFound("Content type");
      return t;
    };
    /** An entry of this scope; anyone else's does not exist. */
    const entryOf = async (id: unknown, scope: Scope): Promise<Doc> => {
      const e = typeof id === "string" && ENTRY_ID.test(id)
        ? await db.read(CMS_ENTRY_CLASS, id)
        : null;
      if (!e || (e.tenantId ?? null) !== scope) throw notFound();
      return e;
    };

    /**
     * What an entry holds in the unique index: every slug of its draft, its scheduled snapshot and its published
     * version, per language (so nobody takes a slug that is live or about to be), and the type itself for a
     * singleton. `|` is in none of the parts. Never empty: MongoDB would treat two empty lists as equal.
     */
    const keysOf = (type: CmsType, scope: Scope, own: string, contents: CmsContent[]): string[] => {
      const at = `${scope ?? ""}|${type.name}`;
      const keys = new Set<string>([own]);
      if (type.singleton) keys.add(`${at}|`);
      for (const c of contents) {
        for (const [l, s] of Object.entries(pathsOf(type, c))) keys.add(`${at}|${l}|${s}`);
      }
      return [...keys];
    };
    const taken = (type: CmsType) =>
      new ZenithError(
        ZenithErrorCode.DUPLICATE_VALUE,
        type.singleton
          ? `${type.name} already has its entry.`
          : `Another ${type.name} entry uses this slug.`,
        409,
      );
    const checkKeys = async (type: CmsType, keys: string[], own?: string) => {
      const rows: Doc[] = await db.find(CMS_ENTRY_CLASS, { keys: { $in: keys } }, { limit: 2 });
      if (rows.some((r) => r.objectId !== own)) throw taken(type);
    };

    /** Applies `set` to the entry as it was read: 409 if anybody changed it since. The one way entries change. */
    const commit = async (type: CmsType, e: Doc, set: Doc): Promise<Doc> => {
      await ready();
      const next: Doc = { ...e, ...set };
      const keys = keysOf(type, e.tenantId ?? null, e.keys[0], [
        parse(next.draft),
        ...(next.scheduled ? [parse(next.scheduled.body)] : []),
        ...(next.live ? [parse(next.pub.body)] : []),
      ]);
      await checkKeys(type, keys, e.objectId);
      let won: unknown;
      try {
        won = await db.updateIf(CMS_ENTRY_CLASS, e.objectId, { rev: e.rev }, {
          ...set,
          ...(set.draft ? { words: draftWords(type, parse(set.draft)) } : {}),
          keys,
          rev: e.rev + 1,
        });
      } catch (err) {
        if (isDuplicate(err)) throw taken(type);
        throw err;
      }
      if (!won) throw conflict();
      return await db.read(CMS_ENTRY_CLASS, e.objectId) ?? { ...next, keys, rev: e.rev + 1 };
    };

    // ── Events ─────────────────────────────────────────────────────────────────
    const inFlight = new Set<Promise<void>>();
    /** The event fields of a change: stored with it, so an event is never lost between the write and the bus. */
    const withEvent = (e: Doc, event: string, payload: Omit<CmsEntryEvent, "eventId">): Doc => ({
      pending: [...(e.pending ?? []), {
        event,
        payload: { eventId: crypto.randomUUID(), ...payload },
      }].slice(-20),
      pendingKey: crypto.randomUUID(),
      pendingAt: new Date(Date.now() + EVENT_GRACE_MS).toISOString(),
    });
    const sendEvents = async (e: Doc): Promise<void> => {
      for (const { event, payload } of e.pending ?? []) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          caps["events"]?.emit?.(event, payload),
          new Promise<void>((r) => timer = setTimeout(r, EVENT_TIMEOUT_MS)),
        ]).finally(() => clearTimeout(timer));
      }
      // Only if no other change added one meanwhile: then all of them go again, with the same eventId.
      await db.updateIf(CMS_ENTRY_CLASS, e.objectId, { pendingKey: e.pendingKey }, {
        pending: [],
        pendingKey: null,
        pendingAt: null,
      });
    };
    /** After the answer: a slow subscriber never holds an editor. */
    const sendSoon = (e: Doc) => {
      const p = sendEvents(e).catch((err) =>
        console.warn(`[cms] events of ${e.objectId}: ${(err as Error).message}`)
      );
      inFlight.add(p);
      void p.finally(() => inFlight.delete(p));
    };

    // ── References and files ───────────────────────────────────────────────────
    /** What `next` points to and `prev` did not: entries of this scope and type, and files the editor can read. */
    const checkTargets = async (
      type: CmsType,
      scope: Scope,
      prev: CmsContent,
      next: CmsContent,
      caller: Caller,
    ) => {
      const refs = new Map<string, Set<string>>();
      const had = new Set([...valuesOf(type, prev, ["Pointer", "Relation"])].map((x) => x.value));
      for (const { field, value } of valuesOf(type, next, ["Pointer", "Relation"])) {
        if (had.has(value)) continue;
        const ids = refs.get(field.targetClass!) ?? new Set();
        refs.set(field.targetClass!, ids.add(value as string));
      }
      for (const [target, ids] of refs) {
        const n = await db.count(CMS_ENTRY_CLASS, {
          objectId: { $in: [...ids] },
          type: target,
          tenantId: scope,
        });
        // The same answer for an id that does not exist and one of another customer.
        if (n !== ids.size) {
          throw bad(`A reference to ${target} names an entry that does not exist.`);
        }
      }
      const files = (c: CmsContent) =>
        [...valuesOf(type, c, ["File"])].map((x) => (x.value as Doc).name as string);
      const old = new Set(files(prev));
      const added = [...new Set(files(next))].filter((n) => !old.has(n));
      if (added.length) {
        const rows: Doc[] = await db.find("_File", { name: { $in: added } });
        const seen = new Set(
          rows.filter((r) => fileAllows(r, "r", caller) || inLibrary(r, scope)).map((r) => r.name),
        );
        const missing = added.find((n) => !seen.has(n));
        if (missing) throw bad(`File ${missing} does not exist, or you cannot read it.`);
      }
    };

    /** 142 unless `content` can go out: what is required is there, and a public type's files are public. */
    const checkPublishable = async (type: CmsType, content: CmsContent) => {
      const why = publishRefusal(type, content);
      if (why) throw bad(why);
      if (!type.public) return;
      const shown = { ...type, fields: type.fields.filter((f) => !f.private) };
      const names = [
        ...new Set(
          [...valuesOf(shown, content, ["File"])].map((x) => (x.value as Doc).name as string),
        ),
      ];
      if (!names.length) return;
      const rows: Doc[] = await db.find("_File", { name: { $in: names } });
      const open = new Set(rows.filter((r) => aclAllows(r.ACL, "r", ANYONE)).map((r) => r.name));
      const closed = names.find((n) => !open.has(n));
      if (closed) {
        throw bad(`File ${closed} is not public: give its ACL "*": { "read": true } first.`);
      }
    };

    /**
     * What the people behind these labels (`user:<id>`) are called, for the project's own editors. A customer's editors
     * do not get it: the operator's accounts are not theirs to know.
     */
    const peopleOf = async (scope: Scope, labels: unknown[]): Promise<Record<string, string>> => {
      const ids = new Set(
        labels.flatMap((l) => typeof l === "string" && l.startsWith("user:") ? [l.slice(5)] : []),
      );
      if (scope || !ids.size) return {};
      const rows: Doc[] = await db.find("_User", { objectId: { $in: [...ids] } }, {
        limit: ids.size,
      });
      return Object.fromEntries(
        rows.filter((u) => u.username).map((u) => [`user:${u.objectId}`, u.username as string]),
      );
    };

    // ── Versions ───────────────────────────────────────────────────────────────
    /** Copies the published version to the history. Its id says which it is, so doing it twice keeps one. */
    const archive = async (e: Doc) => {
      if (!e.pub) return;
      const at = { entryId: e.objectId, version: e.pub.version };
      if (await db.findOne(CMS_VERSION_CLASS, at)) return;
      try {
        await db.create(CMS_VERSION_CLASS, {
          objectId: `${e.objectId}-${e.pub.version}`,
          ...at,
          tenantId: e.tenantId ?? null,
          type: e.type,
          body: e.pub.body,
          publishedBy: e.pub.by ?? null,
          publishedAt: e.publishedAt,
        });
      } catch (err) {
        if (!isDuplicate(err)) throw err;
      }
    };
    const prune = async (e: Doc) => {
      const extra = (await db.count(CMS_VERSION_CLASS, { entryId: e.objectId })) - maxVersions;
      if (extra <= 0) return;
      const old: Doc[] = await db.find(CMS_VERSION_CLASS, { entryId: e.objectId }, {
        order: "version",
        limit: extra,
      });
      for (const v of old) {
        if (v.version !== e.pub?.version) await db.delete(CMS_VERSION_CLASS, v.objectId);
      }
    };

    // ── Entries ────────────────────────────────────────────────────────────────
    const atRev = (e: Doc, rev: unknown) => {
      if (rev === undefined) return;
      if (!Number.isInteger(rev)) throw bad("rev: the number you read.");
      if (rev !== e.rev) throw conflict();
    };

    const createEntry = async (body: Doc, scope: Scope, by: string, caller: Caller) => {
      const type = await typeOf(body.type);
      const empty: CmsContent = { fields: {}, slugs: {} };
      const content = editContent(type, empty, { fields: body.fields, slug: body.slug });
      await checkTargets(type, scope, empty, content, caller);
      await ready();
      const keys = keysOf(type, scope, `id:${crypto.randomUUID()}`, [content]);
      await checkKeys(type, keys);
      try {
        return await db.create(CMS_ENTRY_CLASS, {
          type: type.name,
          tenantId: scope,
          rev: 1,
          draftRev: 1,
          draft: JSON.stringify(content),
          words: draftWords(type, content),
          live: false,
          lastVersion: 0,
          keys,
          createdBy: by,
          updatedBy: by,
        });
      } catch (e) {
        if (isDuplicate(e)) throw taken(type);
        throw e;
      }
    };

    const updateEntry = async (
      id: unknown,
      body: Doc,
      scope: Scope,
      by: string,
      caller: Caller,
    ) => {
      const e = await entryOf(id, scope);
      atRev(e, body.rev);
      const type = await typeOf(e.type);
      const prev = parse(e.draft);
      const next = editContent(type, prev, { fields: body.fields, slug: body.slug });
      await checkTargets(type, scope, prev, next, caller);
      return await commit(type, e, {
        draft: JSON.stringify(next),
        draftRev: e.draftRev + 1,
        updatedBy: by,
      });
    };

    /** The change that makes `content` the published version. */
    const publication = (
      type: CmsType,
      e: Doc,
      content: CmsContent,
      draftRev: number,
      by: string,
    ): Doc => {
      const at = new Date().toISOString();
      const version = (e.lastVersion ?? 0) + 1;
      const paths = pathsOf(type, content);
      return {
        live: true,
        publishedAt: at,
        firstPublishedAt: e.firstPublishedAt ?? at,
        lastVersion: version,
        pub: {
          version,
          body: JSON.stringify(content),
          draftRev,
          index: indexOf(type, content),
          words: publicWords(type, content),
          paths,
          by,
        },
        // A snapshot waiting for its date would put older content back over this one.
        publishAt: null,
        scheduled: null,
        scheduleError: null,
        ...withEvent(e, CMS_PUBLISHED, {
          entryId: e.objectId,
          type: type.name,
          tenantId: e.tenantId ?? null,
          version,
          public: type.public,
          slugs: paths,
          previousSlugs: e.live ? e.pub.paths ?? {} : {},
          at,
        }),
      };
    };

    const published = async (before: Doc, change: () => Promise<Doc>): Promise<Doc> => {
      // The version being replaced, if a crash kept it out of the history.
      await archive(before);
      const e = await change();
      await archive(e);
      await prune(e);
      sendSoon(e);
      return e;
    };

    const publish = async (id: unknown, scope: Scope, by: string, rev?: unknown) => {
      const e = await entryOf(id, scope);
      atRev(e, rev);
      if (e.live && e.pub.draftRev === e.draftRev) return e; // already what is published
      const type = await typeOf(e.type);
      const content = withSlugs(type, fitContent(type, parse(e.draft)));
      await checkPublishable(type, content);
      return await published(e, () =>
        commit(type, e, {
          ...publication(type, e, content, e.draftRev, by),
          draft: JSON.stringify(content),
        }));
    };

    const takeDown = async (e: Doc, extra: Doc = {}) => {
      const type = await typeOf(e.type);
      return await published(e, () =>
        commit(type, e, {
          live: false,
          unpublishAt: null,
          ...extra,
          ...withEvent(e, CMS_UNPUBLISHED, {
            entryId: e.objectId,
            type: type.name,
            tenantId: e.tenantId ?? null,
            version: e.pub.version,
            public: type.public,
            slugs: {},
            previousSlugs: e.pub.paths ?? {},
            at: new Date().toISOString(),
          }),
        }));
    };
    const unpublish = async (id: unknown, scope: Scope, rev?: unknown) => {
      const e = await entryOf(id, scope);
      atRev(e, rev);
      return e.live ? await takeDown(e) : e;
    };

    /**
     * Sets or clears (`null`) the dates. The draft is copied now: what goes out at `publishAt` is what the publisher
     * saw, not what somebody without `cms:publish` wrote afterwards.
     */
    const schedule = async (id: unknown, scope: Scope, by: string, body: Doc) => {
      const e = await entryOf(id, scope);
      atRev(e, body.rev);
      const type = await typeOf(e.type);
      const when = (k: "publishAt" | "unpublishAt"): string | null | undefined => {
        const v = body[k];
        if (v === undefined || v === null) return v;
        const at = instantOf(v);
        const ms = at ? Date.parse(at) : 0;
        if (!at || ms <= Date.now() || ms > Date.now() + MAX_AHEAD_MS) {
          throw bad(`${k}: a future ISO 8601 date and time with zone, within five years.`);
        }
        return at;
      };
      const publishAt = when("publishAt");
      const unpublishAt = when("unpublishAt");
      if (publishAt === undefined && unpublishAt === undefined) {
        throw bad("Give publishAt, unpublishAt or both (null clears one).");
      }
      const set: Doc = { scheduleError: null };
      if (publishAt) {
        const content = withSlugs(type, fitContent(type, parse(e.draft)));
        await checkPublishable(type, content);
        set.publishAt = publishAt;
        set.scheduled = { body: JSON.stringify(content), draftRev: e.draftRev, by };
      } else if (publishAt === null) Object.assign(set, { publishAt: null, scheduled: null });
      if (unpublishAt !== undefined) set.unpublishAt = unpublishAt;
      const from = publishAt === undefined ? e.publishAt : publishAt;
      const to = unpublishAt === undefined ? e.unpublishAt : unpublishAt;
      if (to && !from && !e.live) throw bad("unpublishAt: the entry is not published.");
      if (from && to && to <= from) throw bad("unpublishAt must come after publishAt.");
      return await commit(type, e, set);
    };

    const removeEntry = async (id: unknown, scope: Scope) => {
      let e = await entryOf(id, scope);
      if (e.live) {
        // Taken down first, so subscribers hear of it before it is gone.
        e = await takeDown(e);
        await settle();
        e = await entryOf(id, scope);
        if (e.live) throw conflict();
      }
      // Only as it was read: a publication in between is not deleted unseen.
      if (!(await db.deleteIf(CMS_ENTRY_CLASS, e.objectId, { rev: e.rev }))) throw conflict();
      await db.delete(CMS_VERSION_CLASS, { entryId: e.objectId });
    };

    const versionsOf = async (id: unknown, scope: Scope, page: { limit: number; skip: number }) => {
      const e = await entryOf(id, scope);
      await archive(e);
      const rows: Doc[] = await db.find(CMS_VERSION_CLASS, { entryId: e.objectId }, {
        order: "-version",
        ...page,
      });
      return {
        names: await peopleOf(scope, rows.map((v) => v.publishedBy)),
        results: rows.map((v) => ({
          version: v.version,
          publishedAt: v.publishedAt,
          publishedBy: v.publishedBy ?? null,
          live: e.live === true && e.pub.version === v.version,
        })),
      };
    };
    const versionOf = async (id: unknown, scope: Scope, version: unknown) => {
      const e = await entryOf(id, scope);
      const n = Number(version);
      if (!Number.isInteger(n) || n < 1) throw notFound("Version");
      await archive(e);
      const v = await db.findOne(CMS_VERSION_CLASS, { entryId: e.objectId, version: n });
      if (!v) throw notFound("Version");
      return { e, v };
    };

    // ── Rendering ──────────────────────────────────────────────────────────────
    interface View {
      locale: string | null | undefined;
      include: string[];
      /**
       * `draft`: the preview, with the drafts it points to. Editors only. `shared`: the draft for whoever has its link,
       * without private fields; what it points to shows only as published.
       */
      mode: "public" | "draft" | "shared";
      /** Whether types that are not public are served (Cloud Code, preview). */
      anyType: boolean;
      base?: string;
      appId?: string;
      caller: Caller;
    }
    const contentIn = (e: Doc, mode: View["mode"]): CmsContent =>
      parse(mode === "public" ? e.pub.body : e.draft);

    /**
     * Entries of one type as a reader gets them. In `public` mode `rows` must be live and only `pub` is read. A
     * reference to an entry the reader cannot see is null (or missing from a list): its id never goes out.
     */
    const render = async (type: CmsType, rows: Doc[], scope: Scope, view: View): Promise<Doc[]> => {
      const locale = localeFor(type, view.locale);
      const editor = view.mode === "draft";
      const out = rows.map((e) => ({
        e,
        fields: resolveFields(type, contentIn(e, view.mode), locale, editor) as Doc,
      }));
      const refs = type.fields.filter((f) =>
        (f.type === "Pointer" || f.type === "Relation") && (editor || !f.private)
      );
      // What a shared draft points to is seen as anybody sees it.
      const over: View = view.mode === "shared"
        ? { ...view, mode: "public", anyType: false, caller: ANYONE }
        : view;
      const targets = new Map<string, Map<string, Doc>>();
      for (const f of refs) {
        const ids = new Set<string>();
        for (const { fields } of out) {
          const v = fields[f.name];
          for (const id of Array.isArray(v) ? v : v === undefined ? [] : [v]) ids.add(id);
        }
        const known = targets.get(f.name) ?? new Map<string, Doc>();
        targets.set(f.name, known);
        if (!ids.size) continue;
        if (ids.size > MAX_REFERENCES) {
          throw ZenithErrors.invalidQuery(`More than ${MAX_REFERENCES} references: ask for less.`);
        }
        const target = await db.findOne(CMS_TYPE_CLASS, { name: f.targetClass });
        if (!target || (!over.anyType && !target.public)) continue;
        const found: Doc[] = await db.find(CMS_ENTRY_CLASS, {
          objectId: { $in: [...ids] },
          type: f.targetClass,
          tenantId: scope,
          ...(editor ? {} : { live: true }),
        });
        const full = view.include.includes(f.name)
          ? new Map((await render(target, found, scope, { ...over, include: [] }))
            .map((x) => [x.objectId as string, x]))
          : null;
        for (const t of found) {
          const slug = pathsOf(target, contentIn(t, over.mode))[localeFor(target, view.locale)];
          known.set(
            t.objectId,
            full?.get(t.objectId) ??
              { objectId: t.objectId, type: t.type, ...(slug ? { slug } : {}) },
          );
        }
      }
      const files: Doc[] = [];
      const results = out.map(({ e, fields }) => {
        for (const f of refs) {
          const known = targets.get(f.name)!;
          const v = fields[f.name];
          if (v === undefined) continue;
          fields[f.name] = Array.isArray(v)
            ? v.map((id) => known.get(id)).filter(Boolean)
            : known.get(v) ?? null;
        }
        for (const f of type.fields) {
          if (f.type === "File" && fields[f.name]) files.push(fields[f.name]);
        }
        const slug = pathsOf(type, contentIn(e, view.mode))[locale];
        return {
          objectId: e.objectId,
          type: type.name,
          locale,
          ...(type.slug ? { slug: slug ?? null } : {}),
          fields,
          ...(view.mode === "public"
            ? { publishedAt: e.publishedAt, firstPublishedAt: e.firstPublishedAt }
            : {}),
        };
      });
      if (files.length) {
        // In parts: storage signs at most a thousand names per call.
        for (let i = 0; i < files.length; i += 500) {
          await caps["storage"]?.signFileFields?.(files.slice(i, i + 500), view.caller, {
            base: view.base,
            appId: view.appId,
          });
        }
        // No url: the reader cannot open it, so not even its name goes out.
        for (const r of results) {
          for (const f of type.fields) {
            if (f.type === "File" && r.fields[f.name] && !r.fields[f.name].url) {
              r.fields[f.name] = null;
            }
          }
        }
      }
      return results;
    };

    const includesOf = (type: CmsType, raw: string | null | undefined, editor = false) => {
      const names = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (names.length > MAX_INCLUDES) {
        throw ZenithErrors.invalidQuery(`include: at most ${MAX_INCLUDES} fields.`);
      }
      for (const n of names) {
        const f = type.fields.find((x) => x.name === n);
        if (!f || (f.private && !editor) || (f.type !== "Pointer" && f.type !== "Relation")) {
          throw new ZenithError(
            ZenithErrorCode.INVALID_KEY_NAME,
            `include: ${JSON.stringify(n)} is not a reference of ${type.name}.`,
            400,
          );
        }
      }
      return names;
    };

    type PublicView = Pick<View, "anyType" | "base" | "appId">;
    const readableType = async (name: unknown, v: PublicView) => {
      const type = await typeOf(name);
      if (!type.public && !v.anyType) throw notFound("Content type");
      return type;
    };

    /**
     * The entries to look among when one of several words is in few of them. MongoDB reads the index for one word
     * only, and it may choose the one that is everywhere.
     */
    const amongFew = async (where: Doc, words: Doc[]): Promise<Doc> => {
      if (words.length < 2 || !db.supports?.("aggregate")) return {};
      const found: Doc[][] = await Promise.all(words.map((w) =>
        db.aggregate(CMS_ENTRY_CLASS, [
          { $match: { ...where, ...w } },
          { $limit: FEW + 1 },
          { $project: { _id: 1 } },
        ])
      ));
      const few = found.reduce((a, b) => (b.length < a.length ? b : a));
      return few.length <= FEW ? { objectId: { $in: few.map((x) => x._id ?? x.objectId) } } : {};
    };

    const listPublished = async (
      name: unknown,
      scope: Scope,
      q: URLSearchParams,
      v: PublicView,
    ) => {
      const type = await readableType(name, v);
      const locale = localeFor(type, q.get("locale"));
      const include = includesOf(type, q.get("include"));
      const page = pageOf(q);
      const visible = async (targetType: string, ids: string[]) => {
        const target = await db.findOne(CMS_TYPE_CLASS, { name: targetType });
        if (!target || (!v.anyType && !target.public)) return new Set<string>();
        const rows: Doc[] = await db.find(CMS_ENTRY_CLASS, {
          objectId: { $in: ids },
          type: targetType,
          tenantId: scope,
          live: true,
        });
        return new Set(rows.map((r) => r.objectId as string));
      };
      const asked = await publicFilter(type, locale, parseWhere(q.get("where")), visible);
      const words = searchFilter(q.get("q"), "pub.words", locale);
      const and = [...(Object.keys(asked).length ? [asked] : []), ...words];
      const all = { type: type.name, tenantId: scope, live: true };
      const where: Doc = {
        ...all,
        ...await amongFew(all, words),
        ...(and.length ? { $and: and } : {}),
      };
      const rows: Doc[] = await db.find(CMS_ENTRY_CLASS, where, {
        ...page,
        order: publicOrder(type, locale, q.get("order")),
      });
      const results = await render(type, rows, scope, {
        ...v,
        locale,
        include,
        mode: "public",
        caller: ANYONE,
      });
      return {
        results,
        locale,
        ...(q.get("count") === "1" ? { count: await db.count(CMS_ENTRY_CLASS, where) } : {}),
      };
    };

    /** One published entry, by its slug in the language asked for or by its objectId. */
    const getPublished = async (
      name: unknown,
      ref: unknown,
      scope: Scope,
      q: URLSearchParams,
      v: PublicView,
    ) => {
      const type = await readableType(name, v);
      const locale = localeFor(type, q.get("locale"));
      const include = includesOf(type, q.get("include"));
      const where = { type: type.name, tenantId: scope, live: true };
      let e: Doc | null = null;
      if (typeof ref === "string") {
        if (type.slug && ref.length <= MAX_SLUG && SLUG.test(ref)) {
          e = await db.findOne(CMS_ENTRY_CLASS, { ...where, [`pub.paths.${locale}`]: ref });
        }
        if (!e && ENTRY_ID.test(ref)) {
          e = await db.findOne(CMS_ENTRY_CLASS, { ...where, objectId: ref });
        }
      }
      if (!e) throw notFound();
      const [one] = await render(type, [e], scope, {
        ...v,
        locale,
        include,
        mode: "public",
        caller: ANYONE,
      });
      return one;
    };

    // ── Preview links ──────────────────────────────────────────────────────────
    /** A token that opens this entry's draft without an account until it expires or the entry's links are cancelled. */
    const previewLink = async (id: unknown, scope: Scope, expiresIn: unknown) => {
      const seconds = expiresIn ?? 7 * 86_400;
      if (
        !Number.isInteger(seconds) || (seconds as number) < 60 || (seconds as number) > 30 * 86_400
      ) {
        throw bad("expiresIn: whole seconds, from 60 to 2592000 (30 days).");
      }
      let e = await entryOf(id, scope);
      if (!e.previewKey) {
        // `rev` stays: making a link is not editing. If two editors ask at once, both use the first key.
        await db.updateIf(CMS_ENTRY_CLASS, e.objectId, { previewKey: null }, {
          previewKey: newPreviewKey(),
        });
        e = await entryOf(id, scope);
        if (!e.previewKey) throw conflict();
      }
      const expires = Math.floor(Date.now() / 1000) + (seconds as number);
      return {
        token: await previewToken(e.previewKey, e.objectId, expires),
        expiresAt: new Date(expires * 1000).toISOString(),
      };
    };
    const sharedDraft = async (token: unknown, q: URLSearchParams, v: Doc) => {
      const read = readPreviewToken(token);
      const e = read && ENTRY_ID.test(read.id) ? await db.read(CMS_ENTRY_CLASS, read.id) : null;
      // One answer whatever is wrong with it.
      if (!read || !e || !(await read.signedWith(e.previewKey))) throw notFound("Preview");
      if (e.tenantId) {
        const t = await caps["tenant"]?.getTenant?.(e.tenantId);
        if (!t || t.status === "suspended") throw notFound("Preview");
      }
      const type = await typeOf(e.type);
      const content = withSlugs(type, parse(e.draft));
      const [one] = await render(
        type,
        [{ ...e, draft: JSON.stringify(content) }],
        e.tenantId ?? null,
        {
          locale: q.get("locale"),
          include: includesOf(type, q.get("include")),
          mode: "shared",
          anyType: true,
          ...v,
          // Its files are part of what the link shows, public or not yet.
          caller: { master: true, user: null },
        },
      );
      return one;
    };

    // ── Types ──────────────────────────────────────────────────────────────────
    const createType = async (body: unknown) => {
      const t = parseType(body);
      await ready();
      if (await db.findOne(CMS_TYPE_CLASS, { name: t.name })) {
        throw ZenithErrors.duplicate("name", t.name);
      }
      if ((await db.count(CMS_TYPE_CLASS, {})) >= MAX_TYPES) {
        throw bad(`At most ${MAX_TYPES} content types.`);
      }
      try {
        return typeView(await db.create(CMS_TYPE_CLASS, { ...t, rev: 1 }));
      } catch (e) {
        if (isDuplicate(e)) throw ZenithErrors.duplicate("name", t.name);
        throw e;
      }
    };

    /** Rebuilds what published entries of `type` are found by, after its fields or languages changed. */
    const reindex = async (type: CmsType, only: Doc = {}) => {
      let last: string | undefined;
      for (;;) {
        const rows: Doc[] = await db.find(CMS_ENTRY_CLASS, {
          ...only,
          type: type.name,
          ...(last ? { objectId: { $gt: last } } : {}),
        }, { order: "objectId", limit: 100 });
        for (const row of rows) {
          last = row.objectId;
          let e: Doc | null = row;
          for (let i = 0; e && i < 5; i++) {
            const contents = [
              parse(e.draft),
              ...(e.scheduled ? [parse(e.scheduled.body)] : []),
              ...(e.live ? [parse(e.pub.body)] : []),
            ];
            const body = e.pub ? parse(e.pub.body) : null;
            // `rev` stays: an editor with the entry open does not lose its place.
            const won = await db.updateIf(CMS_ENTRY_CLASS, e.objectId, { rev: e.rev }, {
              keys: keysOf(type, e.tenantId ?? null, e.keys[0], contents),
              words: draftWords(type, parse(e.draft)),
              ...(body
                ? {
                  pub: {
                    ...e.pub,
                    index: indexOf(type, body),
                    words: publicWords(type, body),
                    paths: pathsOf(type, body),
                  },
                }
                : {}),
            });
            if (won) break;
            e = await db.read(CMS_ENTRY_CLASS, e.objectId);
          }
        }
        if (rows.length < 100) return;
      }
    };

    /** Gives the entries written before there was a search (0.8.0) their words. Safe on several instances. */
    const addMissingWords = async () => {
      const without = { words: { $exists: false } };
      if (!(await db.findOne(CMS_ENTRY_CLASS, without))) return;
      for (const t of await db.find(CMS_TYPE_CLASS, {}, { limit: MAX_TYPES })) {
        await reindex(t, without);
      }
    };

    const updateType = async (name: unknown, body: unknown) => {
      const prev = await typeOf(name);
      const next = parseType(body, prev.name);
      const rev = (body as Doc).rev;
      if (rev !== undefined && rev !== prev.rev) throw conflict();
      const used = (await db.count(CMS_ENTRY_CLASS, { type: prev.name })) > 0;
      const why = used ? typeChangeRefusal(prev, next) : undefined;
      if (why) throw bad(why);
      const won = await db.updateIf(
        CMS_TYPE_CLASS,
        (prev as Doc).objectId,
        { rev: prev.rev },
        {
          ...next,
          label: next.label ?? null,
          description: next.description ?? null,
          slugFrom: next.slugFrom ?? null,
          rev: prev.rev + 1,
        },
      );
      if (!won) throw conflict();
      if (used) await reindex(next);
      void caps["events"]?.emit?.(CMS_TYPE_UPDATED, { type: next.name, public: next.public });
      return typeView(await db.findOne(CMS_TYPE_CLASS, { name: next.name }));
    };

    const removeType = async (name: unknown) => {
      const t = await typeOf(name);
      if ((await db.count(CMS_ENTRY_CLASS, { type: t.name })) > 0) {
        throw new ZenithError(
          ZenithErrorCode.CLASS_NOT_EMPTY,
          `${t.name} still has entries: delete them first.`,
          400,
        );
      }
      await db.delete(CMS_TYPE_CLASS, (t as Doc).objectId);
    };

    // ── Schedules ──────────────────────────────────────────────────────────────
    /** Runs `act` on the entry as it is now, reading it again when somebody changed it in between. */
    const settleEntry = async (id: string, act: (e: Doc) => Promise<unknown>) => {
      for (let i = 0; i < 5; i++) {
        const e = await db.read(CMS_ENTRY_CLASS, id);
        if (!e) return;
        try {
          await act(e);
          return;
        } catch (err) {
          if (err instanceof ZenithError && err.httpStatus === 409 && i < 4) {
            if (err.code !== ZenithErrorCode.DUPLICATE_VALUE) continue;
          }
          throw err;
        }
      }
    };
    const due = (at: unknown) => typeof at === "string" && Date.parse(at) <= Date.now();

    const publishDue = (id: string) =>
      settleEntry(id, async (e) => {
        if (!due(e.publishAt) || !e.scheduled) return; // cancelled, moved, or another instance did it
        try {
          const type = await typeOf(e.type);
          const content = fitContent(type, parse(e.scheduled.body));
          await checkPublishable(type, content);
          await published(e, () =>
            commit(
              type,
              e,
              publication(type, e, content, e.scheduled.draftRev, e.scheduled.by ?? "schedule"),
            ));
        } catch (err) {
          const why = err as ZenithError;
          if (
            !(err instanceof ZenithError) ||
            (why.httpStatus === 409 && why.code !== ZenithErrorCode.DUPLICATE_VALUE)
          ) throw err;
          // It can never go out as it is: the editors read why, and it is not tried every minute.
          await db.updateIf(CMS_ENTRY_CLASS, e.objectId, { rev: e.rev }, {
            publishAt: null,
            scheduled: null,
            scheduleError: why.message,
            rev: e.rev + 1,
          });
        }
      });

    /** Publishes, takes down and announces what is due. Safe to run on several instances at once. */
    const runDue = async (): Promise<void> => {
      const each = async (field: string, act: (id: string) => Promise<unknown>) => {
        for (let round = 0; round < DUE_ROUNDS; round++) {
          const rows: Doc[] = await db.find(CMS_ENTRY_CLASS, {
            [field]: { $lte: new Date().toISOString() },
          }, { order: field, limit: DUE_BATCH });
          let failed = 0;
          for (const r of rows) {
            try {
              await act(r.objectId);
            } catch (e) {
              failed++;
              console.warn(`[cms] ${field} of ${r.objectId}: ${(e as Error).message}`);
            }
          }
          if (rows.length < DUE_BATCH || failed) return;
        }
      };
      await each("publishAt", publishDue);
      await each("unpublishAt", (id) =>
        settleEntry(id, async (e) => {
          if (!due(e.unpublishAt)) return;
          if (e.live) await takeDown(e);
          else {
            await db.updateIf(CMS_ENTRY_CLASS, e.objectId, { rev: e.rev }, {
              unpublishAt: null,
              rev: e.rev + 1,
            });
          }
        }));
      await each("pendingAt", async (id) => {
        const e = await db.read(CMS_ENTRY_CLASS, id);
        if (e && due(e.pendingAt)) await sendEvents(e);
      });
    };

    const everyMinute = parseSchedule("zenith.cms", { every: "1m", job: "zenith.cms" });
    const scheduler = createScheduler({
      db: () => db,
      schedules: () => [everyMinute],
      runJob: async () => {
        await runDue();
        return true;
      },
      tenants: () => Promise.resolve(undefined),
      tenantActive: () => Promise.resolve(false),
      // Short: what a dead instance held is published a minute later, not ten.
      leaseMs: LEASE_MS,
      renewMs: LEASE_MS / 3,
    });
    let timer: ReturnType<typeof setInterval> | null = null;
    const enabled = () => caps["runtime-features"]?.isEnabled?.("cms") !== false;
    const settle = async () => {
      while (inFlight.size) await Promise.all([...inFlight]);
    };

    // ── Who, and where ─────────────────────────────────────────────────────────
    const scopeOf = (ctx: Doc): Scope =>
      typeof ctx?.tenantId === "string" && ctx.tenantId ? ctx.tenantId : null;

    /**
     * What the caller may do here. The tenant gate has already checked that a signed-in user is a member of the
     * request's customer (or its operator); without that proof (`principal.tenantId`) it may do nothing there. Types
     * are the project's: a role in a customer never gives `cms:types`.
     */
    const held = async (ctx: Doc): Promise<string[]> => {
      if (ctx?.master === true) return ["*"];
      if (!ctx?.user?.objectId || ctx.apiKey) return [];
      const scope = scopeOf(ctx);
      const p = ctx.principal;
      if (scope && (p?.kind !== "user" || p.tenantId !== scope)) return [];
      const out = [...await permissionsFor(caps, ctx.user.roles ?? [])];
      const role = scope && !p.operator ? p.tenantRoleRaw ?? p.tenantRole : undefined;
      if (typeof role === "string" && Object.hasOwn(tenantRoles, role)) {
        out.push(...tenantRoles[role]);
      }
      return out;
    };
    const allow = async (ctx: Doc, wanted: Permission) => {
      if (!can(await held(ctx), wanted)) {
        throw ZenithErrors.forbidden(`This needs the permission ${wanted}.`);
      }
    };
    /** The customers this member may read drafts of (100 at most), for the panel's selector. */
    const customersOf = async (userId: string, own: readonly string[]) => {
      if (!caps["tenant"]) return [];
      const rows: Doc[] = await db.find(MEMBER_CLASS, { userId }, { limit: 100 });
      const ids = rows.filter((m) =>
        can(
          [...own, ...(Object.hasOwn(tenantRoles, m.role) ? tenantRoles[m.role] : [])],
          "cms:read",
        )
      ).map((m) => m.tenantId);
      if (!ids.length) return [];
      const found: Doc[] = await db.find("_Tenant", { tenantId: { $in: ids } }, { limit: 100 });
      return found.filter((x) => x.status !== "suspended")
        .map((x) => ({ tenantId: x.tenantId as string, name: (x.name ?? null) as string | null }))
        .sort((a, b) => (a.name ?? a.tenantId).localeCompare(b.name ?? b.tenantId));
    };
    const actor = (ctx: Doc): string => ctx?.actor ?? (ctx?.master ? "master" : "unknown");

    /** The scope of a public read: the request's customer, the one its path names, or the project. */
    const publicScope = async (ctx: Doc): Promise<Scope> => {
      const named = ctx?.params?.tenantId;
      if (named !== undefined) {
        const t = TENANT_ID_PATTERN.test(named) ? await caps["tenant"]?.getTenant?.(named) : null;
        if (!t || t.status === "suspended") throw notFound("Tenant");
        return named;
      }
      const scope = scopeOf(ctx);
      if (!scope && ctx?.requestedTenantId && caps["tenant"]) {
        // Never answer with the project's content to somebody who asked for a customer's.
        throw ZenithErrors.forbidden(
          "Without a credential of the customer, read its content under /t/:tenantId/cms/content.",
        );
      }
      return scope;
    };

    const nameOf = (ctx: Doc): string => {
      try {
        return decodeURIComponent(String(ctx?.params?.name ?? ""));
      } catch (_e) {
        return "";
      }
    };
    const bodyOf = async (req: Request): Promise<Doc> => {
      let b: unknown;
      try {
        b = await req.json();
      } catch (_e) {
        b = undefined;
      }
      if (!b || typeof b !== "object" || Array.isArray(b)) {
        throw new ZenithError(ZenithErrorCode.INVALID_JSON, "The body must be a JSON object.", 400);
      }
      return b as Doc;
    };
    const only = (b: Doc, allowed: string[]) => {
      const extra = Object.keys(b).find((k) => !allowed.includes(k));
      if (extra !== undefined) throw bad(`Field ${JSON.stringify(extra)} cannot be set.`);
      return b;
    };
    /** `{ rev }`, or nothing at all. */
    const revOf = async (req: Request) => {
      const text = await req.text();
      if (!text) return undefined;
      return only(await bodyOf(new Request("http://x", { method: "POST", body: text })), ["rev"])
        .rev;
    };

    type Handler = (req: Request, ctx: Doc, q: URLSearchParams) => Promise<Response>;
    const editor = (
      method: string,
      path: string,
      permission: Permission,
      summary: string,
      description: string,
      run: Handler,
    ) => ({
      method,
      path,
      // Drafts and previews go by the editor's permissions, and entries may hold signed file links.
      readOnly: false,
      access: "user" as const,
      _openapi: {
        tag: "CMS",
        summary,
        description: `Permiso ${permission}. ${description}`.trim(),
      },
      handler: async (req: Request, ctx: Doc) => {
        try {
          await allow(ctx, permission);
          return await run(req, ctx, new URL(req.url).searchParams);
        } catch (e) {
          return errRes(e);
        }
      },
    });

    const queryParam = (name: string, description: string) => ({
      name,
      in: "query",
      required: false,
      description,
      schema: { type: "string" },
    });
    const readParams = [
      queryParam("locale", "Idioma; si el tipo no lo tiene, su idioma base o el de por defecto."),
      queryParam(
        "include",
        "Referencias que se traen enteras, separadas por comas (5 como mucho).",
      ),
    ];
    const open = (path: string, summary: string, one: boolean) => ({
      method: "GET" as const,
      path,
      readOnly: false,
      access: "public" as const,
      _openapi: {
        tag: "CMS",
        summary,
        description:
          "Solo entradas publicadas de un tipo con public: true; lo demás responde 404. Un campo private no sale ni se puede filtrar.",
        parameters: [
          ...readParams,
          ...(one ? [] : [
            queryParam("where", "Filtro JSON sobre campos públicos."),
            queryParam("q", "Palabras que debe tener la entrada, o su principio (8 como mucho)."),
            queryParam(
              "order",
              "Hasta 3 campos, con - para descendente; por defecto -publishedAt.",
            ),
            queryParam("limit", "De 1 a 100; por defecto 20."),
            queryParam("skip", "De 0 a 10 000."),
            queryParam("count", "1 para recibir también el total."),
          ]),
        ],
      },
      handler: async (req: Request, ctx: Doc) => {
        try {
          const scope = await publicScope(ctx);
          const q = new URL(req.url).searchParams;
          const v = {
            anyType: false,
            base: caps["storage"]?.urlBase?.(req),
            appId: ctx?.appId,
          };
          return jsonRes(
            one
              ? await getPublished(ctx.params.type, ctx.params.slug, scope, q, v)
              : await listPublished(ctx.params.type, scope, q, v),
          );
        } catch (e) {
          return errRes(e);
        }
      },
    });

    const E = "/zen/cms/entries/:objectId";
    const cms_routes = [
      open("/zen/cms/content/:type", "Lista el contenido publicado de un tipo", false),
      open("/zen/cms/content/:type/:slug", "Lee una entrada publicada por slug u objectId", true),
      open(
        "/t/:tenantId/cms/content/:type",
        "Lista el contenido publicado de un cliente",
        false,
      ),
      open(
        "/t/:tenantId/cms/content/:type/:slug",
        "Lee una entrada publicada de un cliente",
        true,
      ),
      {
        method: "GET" as const,
        path: "/zen/cms/panel",
        readOnly: false,
        access: "public" as const,
        // A browser opens it, and it sends no app header; with several apps on one server, `?appId=` says which.
        appIdOptional: true,
        _openapi: {
          tag: "CMS",
          summary: "Panel de edición",
          description:
            "Una página: pide la sesión y usa estas mismas rutas. Sin cms.panel: true en la configuración, 404.",
        },
        handler: (_req: Request, ctx: Doc) =>
          panel ? panelPage(String(ctx?.appId ?? ""), passkeys) : errRes(notFound("Page")),
      },
      {
        method: "GET" as const,
        path: "/zen/cms/me",
        readOnly: false,
        access: "user" as const,
        _openapi: {
          tag: "CMS",
          summary: "Lo que puede hacer quien llama en el CMS",
          description:
            "read, edit, publish y types en el cliente de la petición, y places: el proyecto y los clientes donde puede leer borradores.",
        },
        handler: async (_req: Request, ctx: Doc) => {
          try {
            const user = ctx?.user;
            if (!user?.objectId || ctx.apiKey) {
              throw ZenithErrors.forbidden("This needs a session.");
            }
            const mine = await held(ctx);
            const account = await db.findOne("_User", { objectId: user.objectId });
            const own = await permissionsFor(caps, user.roles ?? []);
            return jsonRes({
              userId: user.objectId,
              username: account?.username ?? null,
              read: can(mine, "cms:read"),
              edit: can(mine, "cms:edit"),
              publish: can(mine, "cms:publish"),
              types: can(mine, "cms:types"),
              places: [
                ...(can(own, "cms:read") ? [{ tenantId: null, name: null }] : []),
                ...await customersOf(user.objectId, own),
              ],
            });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      editor(
        "GET",
        "/zen/cms/types",
        "cms:read",
        "Lista los tipos de contenido",
        "",
        async () => {
          const rows: Doc[] = await db.find(CMS_TYPE_CLASS, {}, {
            limit: MAX_TYPES,
            order: "name",
          });
          return jsonRes({ results: rows.map(typeView) });
        },
      ),
      editor(
        "GET",
        "/zen/cms/types/:type",
        "cms:read",
        "Lee un tipo de contenido",
        "",
        async (_req, ctx) => jsonRes(typeView(await typeOf(ctx.params.type))),
      ),
      editor(
        "POST",
        "/zen/cms/types",
        "cms:types",
        "Crea un tipo de contenido",
        "name, fields, locales, defaultLocale, public, singleton, slug y slugFrom.",
        async (req) => jsonRes(await createType(await bodyOf(req)), 201),
      ),
      editor(
        "PUT",
        "/zen/cms/types/:type",
        "cms:types",
        "Sustituye la definición de un tipo de contenido",
        "Con entradas, no cambian el tipo de un campo, localized, singleton, slug ni defaultLocale.",
        async (req, ctx) => jsonRes(await updateType(ctx.params.type, await bodyOf(req))),
      ),
      editor(
        "DELETE",
        "/zen/cms/types/:type",
        "cms:types",
        "Borra un tipo de contenido sin entradas",
        "",
        async (_req, ctx) => {
          await removeType(ctx.params.type);
          return NO_CONTENT.clone();
        },
      ),
      {
        ...editor(
          "GET",
          "/zen/cms/entries",
          "cms:read",
          "Lista las entradas con su borrador",
          "",
          async (_req, ctx, q) => {
            const status = q.get("status");
            const byStatus: Record<string, Doc> = {
              draft: { live: false },
              published: { live: true },
              scheduled: { $or: [{ publishAt: { $gt: "" } }, { unpublishAt: { $gt: "" } }] },
            };
            if (status && !Object.hasOwn(byStatus, status)) {
              throw bad("status: draft, published or scheduled.");
            }
            const words = searchFilter(q.get("q"), "words");
            const where = {
              tenantId: scopeOf(ctx),
              ...await amongFew({ tenantId: scopeOf(ctx) }, words),
              ...(q.get("type") ? { type: (await typeOf(q.get("type"))).name } : {}),
              ...(status ? byStatus[status] : {}),
              ...(words.length ? { $and: words } : {}),
            };
            const rows: Doc[] = await db.find(CMS_ENTRY_CLASS, where, {
              ...pageOf(q),
              order: "-updatedAt,objectId",
            });
            return jsonRes({
              results: rows.map(editorView),
              names: await peopleOf(scopeOf(ctx), rows.flatMap((e) => [e.createdBy, e.updatedBy])),
              ...(q.get("count") === "1" ? { count: await db.count(CMS_ENTRY_CLASS, where) } : {}),
            });
          },
        ),
        _openapi: {
          tag: "CMS",
          summary: "Lista las entradas con su borrador",
          description: "Permiso cms:read. Solo las del cliente de la petición.",
          parameters: [
            queryParam("type", "Solo las de este tipo."),
            queryParam("status", "draft, published o scheduled."),
            queryParam("q", "Palabras del borrador, o su principio, en cualquier idioma."),
            queryParam("limit", "De 1 a 100; por defecto 20."),
            queryParam("skip", "De 0 a 10 000."),
            queryParam("count", "1 para recibir también el total."),
          ],
        },
      },
      editor(
        "POST",
        "/zen/cms/entries",
        "cms:edit",
        "Crea una entrada en borrador",
        "Cuerpo: { type, fields, slug? }.",
        async (req, ctx) =>
          jsonRes(
            editorView(
              await createEntry(
                only(await bodyOf(req), ["type", "fields", "slug"]),
                scopeOf(ctx),
                actor(ctx),
                callerOf(ctx),
              ),
            ),
            201,
          ),
      ),
      editor(
        "GET",
        E,
        "cms:read",
        "Lee una entrada con su borrador",
        "",
        async (_req, ctx) => {
          const e = await entryOf(ctx.params.objectId, scopeOf(ctx));
          return jsonRes({
            ...editorView(e),
            names: await peopleOf(scopeOf(ctx), [e.createdBy, e.updatedBy]),
          });
        },
      ),
      editor(
        "PUT",
        E,
        "cms:edit",
        "Cambia el borrador de una entrada",
        "Lo publicado no cambia. Cuerpo: { fields?, slug?, rev? }; con rev, 409 si alguien la cambió antes.",
        async (req, ctx) =>
          jsonRes(
            editorView(
              await updateEntry(
                ctx.params.objectId,
                only(await bodyOf(req), ["fields", "slug", "rev"]),
                scopeOf(ctx),
                actor(ctx),
                callerOf(ctx),
              ),
            ),
          ),
      ),
      editor(
        "DELETE",
        E,
        "cms:edit",
        "Borra una entrada y sus versiones",
        "Publicada o programada, hace falta cms:publish.",
        async (_req, ctx) => {
          const e = await entryOf(ctx.params.objectId, scopeOf(ctx));
          if (e.live || e.publishAt) await allow(ctx, "cms:publish");
          await removeEntry(e.objectId, scopeOf(ctx));
          return NO_CONTENT.clone();
        },
      ),
      editor(
        "POST",
        `${E}/publish`,
        "cms:publish",
        "Publica el borrador de una entrada",
        "Cuerpo opcional: { rev }.",
        async (req, ctx) =>
          jsonRes(
            editorView(
              await publish(ctx.params.objectId, scopeOf(ctx), actor(ctx), await revOf(req)),
            ),
          ),
      ),
      editor(
        "POST",
        `${E}/unpublish`,
        "cms:publish",
        "Retira una entrada publicada",
        "El borrador y las versiones se quedan. Cuerpo opcional: { rev }.",
        async (req, ctx) =>
          jsonRes(
            editorView(await unpublish(ctx.params.objectId, scopeOf(ctx), await revOf(req))),
          ),
      ),
      editor(
        "POST",
        `${E}/schedule`,
        "cms:publish",
        "Programa la publicación o la retirada",
        "Cuerpo: { publishAt?, unpublishAt?, rev? }; null quita la fecha. Saldrá el borrador tal como está ahora.",
        async (req, ctx) =>
          jsonRes(
            editorView(
              await schedule(
                ctx.params.objectId,
                scopeOf(ctx),
                actor(ctx),
                only(await bodyOf(req), ["publishAt", "unpublishAt", "rev"]),
              ),
            ),
          ),
      ),
      {
        ...editor(
          "GET",
          `${E}/preview`,
          "cms:read",
          "Vista previa del borrador",
          "",
          async (req, ctx, q) => {
            const scope = scopeOf(ctx);
            const e = await entryOf(ctx.params.objectId, scope);
            const type = await typeOf(e.type);
            const content = withSlugs(type, parse(e.draft));
            const [one] = await render(
              type,
              [{ ...e, draft: JSON.stringify(content) }],
              scope,
              {
                locale: q.get("locale"),
                include: includesOf(type, q.get("include"), true),
                mode: "draft",
                anyType: true,
                base: caps["storage"]?.urlBase?.(req),
                appId: ctx?.appId,
                caller: callerOf(ctx),
              },
            );
            return new Response(JSON.stringify(one), {
              headers: { "content-type": "application/json", "cache-control": "no-store" },
            });
          },
        ),
        _openapi: {
          tag: "CMS",
          summary: "Vista previa del borrador",
          description:
            "Permiso cms:read. Con la forma de la API pública, más los campos private y las referencias a borradores.",
          parameters: readParams,
        },
      },
      editor(
        "POST",
        `${E}/preview-link`,
        "cms:edit",
        "Crea un enlace de vista previa para quien no tiene cuenta",
        "Cuerpo opcional: { expiresIn? } en segundos, de 60 a 30 días (7 días por defecto). El enlace enseña el borrador tal como esté al abrirlo, sin los campos private.",
        async (req, ctx) => {
          const text = await req.text();
          const body = text
            ? only(await bodyOf(new Request("http://x", { method: "POST", body: text })), [
              "expiresIn",
            ])
            : {};
          const link = await previewLink(ctx.params.objectId, scopeOf(ctx), body.expiresIn);
          const own = `${caps["storage"]?.urlBase?.(req) ?? ""}/zen/cms/preview/${link.token}` +
            (ctx?.appId ? `?appId=${encodeURIComponent(ctx.appId)}` : "");
          return new Response(
            JSON.stringify({ ...link, url: previewUrl?.replaceAll("{token}", link.token) ?? own }),
            {
              status: 201,
              headers: { "content-type": "application/json", "cache-control": "no-store" },
            },
          );
        },
      ),
      editor(
        "DELETE",
        `${E}/preview-link`,
        "cms:edit",
        "Anula los enlaces de vista previa de una entrada",
        "Todos los creados hasta ahora dejan de abrir.",
        async (_req, ctx) => {
          const e = await entryOf(ctx.params.objectId, scopeOf(ctx));
          await db.update(CMS_ENTRY_CLASS, { objectId: e.objectId }, { previewKey: null });
          return NO_CONTENT.clone();
        },
      ),
      {
        method: "GET" as const,
        path: "/zen/cms/preview/:token",
        readOnly: false,
        access: "public" as const,
        _openapi: {
          tag: "CMS",
          summary: "Abre un enlace de vista previa",
          description:
            "El borrador con la forma de la API pública, sin campos private. Caducado, anulado o falso, 404.",
          parameters: readParams,
        },
        handler: async (req: Request, ctx: Doc) => {
          try {
            const one = await sharedDraft(ctx?.params?.token, new URL(req.url).searchParams, {
              base: caps["storage"]?.urlBase?.(req),
              appId: ctx?.appId,
            });
            return new Response(JSON.stringify(one), {
              headers: {
                "content-type": "application/json",
                "cache-control": "private, no-store",
                "referrer-policy": "no-referrer",
                "x-robots-tag": "noindex, nofollow",
              },
            });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      editor(
        "GET",
        `${E}/versions`,
        "cms:read",
        "Lista las versiones publicadas de una entrada",
        "De la más nueva a la más antigua; limit y skip.",
        async (_req, ctx, q) =>
          jsonRes(await versionsOf(ctx.params.objectId, scopeOf(ctx), pageOf(q))),
      ),
      editor(
        "GET",
        `${E}/versions/:version`,
        "cms:read",
        "Lee una versión de una entrada",
        "",
        async (_req, ctx) => {
          const { v } = await versionOf(
            ctx.params.objectId,
            scopeOf(ctx),
            ctx.params.version,
          );
          const { fields, slugs } = parse(v.body);
          return jsonRes({
            version: v.version,
            publishedAt: v.publishedAt,
            publishedBy: v.publishedBy ?? null,
            fields,
            slug: slugs,
          });
        },
      ),
      editor(
        "POST",
        `${E}/versions/:version/restore`,
        "cms:edit",
        "Copia una versión al borrador",
        "Sustituye el borrador; no publica nada. Cuerpo opcional: { rev }.",
        async (req, ctx) => {
          const rev = await revOf(req);
          const { e, v } = await versionOf(
            ctx.params.objectId,
            scopeOf(ctx),
            ctx.params.version,
          );
          atRev(e, rev);
          const type = await typeOf(e.type);
          return jsonRes(
            editorView(
              await commit(type, e, {
                draft: JSON.stringify(fitContent(type, parse(v.body))),
                draftRev: e.draftRev + 1,
                updatedBy: actor(ctx),
              }),
            ),
          );
        },
      ),
    ];

    const place = (req: Request, ctx: Doc) => ({
      base: caps["storage"]?.urlBase?.(req) as string | undefined,
      appId: ctx?.appId as string | undefined,
    });
    const M = "/zen/cms/media/:name";
    const media_routes = [
      {
        ...editor(
          "GET",
          "/zen/cms/media",
          "cms:read",
          "Lista la biblioteca de archivos",
          "",
          async (req, ctx, q) => {
            const { rows, count } = await media.list(scopeOf(ctx), q, pageOf(q));
            return jsonRes({
              results: await media.view(rows, place(req, ctx)),
              ...(count === undefined ? {} : { count }),
            });
          },
        ),
        _openapi: {
          tag: "CMS",
          summary: "Lista la biblioteca de archivos",
          description:
            "Permiso cms:read. Los archivos que comparten los editores del proyecto, o del cliente de la petición, del más nuevo al más antiguo. Las URL son firmadas y caducan.",
          parameters: [
            queryParam("q", "Palabras del título, o su principio."),
            queryParam("kind", "image, video, audio o document."),
            queryParam(
              "names",
              "Solo estos, por su nombre y separados por comas (100 como mucho).",
            ),
            queryParam("limit", "De 1 a 100; por defecto 20."),
            queryParam("skip", "De 0 a 10 000."),
            queryParam("count", "1 para recibir también el total."),
          ],
        },
      },
      editor(
        "POST",
        "/zen/cms/media",
        "cms:edit",
        "Añade a la biblioteca un archivo ya subido",
        "Quien puede escribirlo, que suele ser quien lo subió. Con public: true lo puede abrir cualquiera que tenga su enlace, y puede salir en contenido público.",
        async (req, ctx) => {
          const body = only(await bodyOf(req), ["name", "title", "public"]);
          await ready();
          const file = await media.add(body, scopeOf(ctx), callerOf(ctx));
          return jsonRes((await media.view([file], place(req, ctx)))[0], 201);
        },
      ),
      editor(
        "PUT",
        M,
        "cms:edit",
        "Cambia el título de un archivo de la biblioteca, o lo abre a cualquiera",
        "public solo admite true: algo publicado puede estar enseñándolo.",
        async (req, ctx) => {
          const body = only(await bodyOf(req), ["title", "public"]);
          const file = await media.change(nameOf(ctx), body, scopeOf(ctx));
          return jsonRes((await media.view([file], place(req, ctx)))[0]);
        },
      ),
      editor(
        "DELETE",
        M,
        "cms:edit",
        "Borra un archivo de la biblioteca",
        "409 si está en alguna entrada: en su borrador, en lo publicado o en lo programado.",
        async (_req, ctx) => {
          await media.remove(nameOf(ctx), scopeOf(ctx));
          return NO_CONTENT.clone();
        },
      ),
    ];
    cms_routes.push(...media_routes as typeof cms_routes);

    const rev = "integer La revisión que leíste: 409 si alguien la cambió después";
    const fields = free("Los campos del tipo; uno localized, por idioma");
    const slug = { description: "Texto, o un objeto por idioma" };
    const when = { type: ["string" as const, "null" as const], format: "date-time" };
    const type = {
      label: "string",
      description: "string",
      fields: listOf(object({
        name: "string!",
        type: "string!",
        label: "string",
        description: "string",
        required: "boolean",
        localized: "boolean",
        private: "boolean",
        maxLength: "integer",
        targetClass: "string",
        options: listOf(object({ value: "string!", label: "string!", color: "string" })),
      })),
      locales: "string[]",
      defaultLocale: "string",
      public: "boolean",
      singleton: "boolean",
      slug: "boolean",
      slugFrom: "string",
    };
    describeBodies(cms_routes, {
      "POST /zen/cms/types": object({ name: "string! blog-post", ...type }, {
        required: ["fields"],
      }),
      "PUT /zen/cms/types/:type": object({ name: "string", ...type }, { required: ["fields"] }),
      "POST /zen/cms/entries": object({ type: "string!", fields, slug }, { required: ["fields"] }),
      [`PUT ${E}`]: object({ fields, slug, rev }),
      [`POST ${E}/publish`]: object({ rev }),
      [`POST ${E}/unpublish`]: object({ rev }),
      [`POST ${E}/schedule`]: object({ publishAt: when, unpublishAt: when, rev }),
      [`POST ${E}/preview-link`]: object({
        expiresIn: { type: "integer", minimum: 60, maximum: 2_592_000, description: "Segundos" },
      }),
      [`POST ${E}/versions/:version/restore`]: object({ rev }),
      "POST /zen/cms/media": object({ name: "string!", title: "string", public: "boolean" }),
      [`PUT ${M}`]: object({ title: "string", public: "boolean" }),
    });

    const localized = {
      type: "object" as const,
      additionalProperties: { type: "string" as const },
    };
    const typeAnswer = object({
      name: "string!",
      label: "string",
      description: "string",
      fields: listOf(object({ name: "string!", type: "string!" }, { additionalProperties: true })),
      locales: "string[]!",
      defaultLocale: "string!",
      public: "boolean!",
      singleton: "boolean!",
      slug: "boolean!",
      slugFrom: "string",
      rev: "integer!",
      createdAt: "date",
      updatedAt: "date",
    });
    const entryFields = {
      objectId: "string!",
      type: "string!",
      tenantId: "string",
      rev: "integer! Se envía al cambiarla",
      status: oneOf(["draft", "published", "modified"]),
      fields: "object! El borrador; los campos localized, por idioma",
      slug: { ...localized, description: "Por idioma" },
      publishedVersion: "integer?",
      publishedAt: "date?",
      publishAt: "date?",
      unpublishAt: "date?",
      scheduleError: "string?",
      createdBy: "string?",
      updatedBy: "string?",
      createdAt: "date",
      updatedAt: "date",
    } as const;
    const entry = object(entryFields);
    const served = object({
      objectId: "string!",
      type: "string!",
      locale: "string!",
      slug: "string?",
      fields: "object! Los campos en ese idioma",
      publishedAt: "date",
      firstPublishedAt: "date",
    });
    const names = free(
      "Cómo se llama cada quien de createdBy, updatedBy y publishedBy; solo en el contenido del proyecto",
    );
    const file = object({
      name: "string!",
      title: "string!",
      contentType: "string?",
      size: "integer?",
      public: "boolean! Lo abre cualquiera que tenga su enlace",
      url: "string Firmada",
      createdAt: "date",
    });
    const version = {
      version: "integer!",
      publishedAt: "date!",
      publishedBy: "string?",
    };
    const publishedList = results(served, { locale: "string!", count: "integer Con count=1" });
    describeAnswers(cms_routes, {
      "GET /zen/cms/content/:type": publishedList,
      "GET /zen/cms/content/:type/:slug": served,
      "GET /t/:tenantId/cms/content/:type": publishedList,
      "GET /t/:tenantId/cms/content/:type/:slug": served,
      "GET /zen/cms/panel": content("text/html"),
      "GET /zen/cms/me": object({
        userId: "string!",
        username: "string?",
        read: "boolean!",
        edit: "boolean!",
        publish: "boolean!",
        types: "boolean!",
        places: listOf(
          object({ tenantId: "string?", name: "string?" }),
          "Dónde puede leer borradores",
        ),
      }),
      "GET /zen/cms/types": results(typeAnswer),
      "GET /zen/cms/types/:type": typeAnswer,
      "POST /zen/cms/types": { 201: typeAnswer },
      "PUT /zen/cms/types/:type": typeAnswer,
      "DELETE /zen/cms/types/:type": null,
      "GET /zen/cms/entries": results(entry, { count: "integer Con count=1", names }),
      "POST /zen/cms/entries": { 201: entry },
      [`GET ${E}`]: object({ ...entryFields, names }),
      [`PUT ${E}`]: entry,
      [`DELETE ${E}`]: null,
      [`POST ${E}/publish`]: entry,
      [`POST ${E}/unpublish`]: entry,
      [`POST ${E}/schedule`]: entry,
      [`GET ${E}/preview`]: served,
      [`POST ${E}/preview-link`]: {
        201: object({ token: "string!", url: "string!", expiresAt: "date!" }),
      },
      [`DELETE ${E}/preview-link`]: null,
      "GET /zen/cms/preview/:token": served,
      [`GET ${E}/versions`]: results(object({ ...version, live: "boolean! Es la publicada" }), {
        names,
      }),
      "GET /zen/cms/media": results(file, { count: "integer Con count=1" }),
      "POST /zen/cms/media": { 201: file },
      [`PUT ${M}`]: file,
      [`DELETE ${M}`]: null,
      [`GET ${E}/versions/:version`]: object({ ...version, fields: "object!", slug: localized }),
      [`POST ${E}/versions/:version/restore`]: entry,
    });

    // ── Capability ─────────────────────────────────────────────────────────────
    const CLOUD = "cloud";
    const SERVER: Caller = { master: true, user: null };
    const asQuery = (o: Doc = {}): URLSearchParams => {
      const q = new URLSearchParams();
      for (const k of ["locale", "order", "limit", "skip", "q"]) {
        if (o[k] !== undefined) q.set(k, String(o[k]));
      }
      if (o.where !== undefined) q.set("where", JSON.stringify(o.where));
      if (o.include !== undefined) q.set("include", [o.include].flat().join(","));
      if (o.count === true) q.set("count", "1");
      return q;
    };
    const server = (): PublicView => ({
      anyType: true,
      base: caps["storage"]?.urlBase?.(),
    });
    const api = {
      /** `auth.passkeys`: whether the app lets people sign in with one, for the panel. */
      configure: (c: CmsConfig = {}, auth: { passkeys?: boolean } = {}) => {
        passkeys = auth.passkeys === true;
        const roles: Record<string, string[]> = {};
        for (const [role, list] of Object.entries(c.tenantRoles ?? {})) {
          const ok = ["cms:read", "cms:edit", "cms:publish"];
          if (!Array.isArray(list) || !list.every((p) => ok.includes(p))) {
            throw new Error(`cms.tenantRoles.${role}: a list of ${ok.join(", ")}.`);
          }
          roles[role] = [...list];
        }
        const max = c.maxVersions ?? DEFAULT_MAX_VERSIONS;
        if (!Number.isInteger(max) || max < 1 || max > 500) {
          throw new Error("cms.maxVersions: 1 to 500.");
        }
        if (c.previewUrl !== undefined) {
          const url = String(c.previewUrl);
          if (!/^https?:\/\//.test(url) || !url.includes("{token}") || !URL.canParse(url)) {
            throw new Error("cms.previewUrl: an http(s) URL with {token} in it.");
          }
        }
        tenantRoles = roles;
        maxVersions = max;
        previewUrl = c.previewUrl;
        panel = c.panel === true;
      },
      runDue,
      /** One turn of the scheduler, as the timer runs it: whether this instance did the work. */
      tick: async () => (await scheduler.tick()).length > 0,
      /** Resolves when the events sent so far have been delivered (tests, shutdown). */
      settle,
      startBackground: async () => {
        if (timer !== null) return;
        timer = setInterval(() => {
          if (!enabled()) return;
          void scheduler.tick().catch((e) => console.warn(`[cms] ${(e as Error).message}`));
        }, TICK_MS);
        Deno.unrefTimer(timer);
        await ready();
        void addMissingWords().catch((e) =>
          console.warn(`[cms] words for the search: ${(e as Error).message}`)
        );
      },
      addMissingWords,
      stopBackground: async () => {
        if (timer !== null) clearInterval(timer);
        timer = null;
        await settle();
      },
      // As the server, for Zen.Cms (core/cloud-cms.ts decides the customer).
      list: (type: string, o: Doc, scope: Scope) =>
        listPublished(type, scope, asQuery(o), server()),
      get: async (type: string, ref: string, o: Doc, scope: Scope) => {
        try {
          return await getPublished(type, ref, scope, asQuery(o), server());
        } catch (e) {
          if (e instanceof ZenithError && e.message === "Entry not found.") return null;
          throw e;
        }
      },
      create: async (type: string, body: Doc, scope: Scope) =>
        editorView(await createEntry({ ...body, type }, scope, CLOUD, SERVER)),
      update: async (id: string, body: Doc, scope: Scope) =>
        editorView(await updateEntry(id, body, scope, CLOUD, SERVER)),
      publish: async (id: string, scope: Scope) => editorView(await publish(id, scope, CLOUD)),
      unpublish: async (id: string, scope: Scope) => editorView(await unpublish(id, scope)),
      schedule: async (id: string, when: Doc, scope: Scope) =>
        editorView(await schedule(id, scope, CLOUD, when)),
      delete: (id: string, scope: Scope) => removeEntry(id, scope),
      /** Deletes every entry of a customer, with its versions; what was live is announced as unpublished. */
      eraseTenant: async (tenantId: string): Promise<number> => {
        if (typeof tenantId !== "string" || !tenantId) throw bad("tenantId is required.");
        let erased = 0;
        for (;;) {
          const rows: Doc[] = await db.find(CMS_ENTRY_CLASS, { tenantId }, { limit: 200 });
          if (!rows.length) return erased;
          for (const e of rows) {
            await removeEntry(e.objectId, tenantId);
            erased++;
          }
        }
      },
    };

    return { "cms-routes": cms_routes, cms: api };
  },
});
