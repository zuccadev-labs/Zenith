/**
 * @module @zenith/core/cloud-cms
 *
 * `Zen.Cms`: the content of the `cms` piece from Cloud Code. It acts as the server, without `cms:*` permissions: who
 * may ask is the calling function's job. The customer is the request's, and a request cannot name another (119); jobs
 * and code outside a request may, with `{ tenantId }`. Reads give published content only, as the public API does,
 * also of types that are not public.
 */
import { ZenithError, ZenithErrorCode } from "./errors.ts";
import { zenithContext } from "./context.ts";
import { TENANT_ID_PATTERN } from "../security/tenant-acl.ts";

/** A published entry, in one language. */
export interface ZenCmsContent {
  /** The entry's id. */
  objectId: string;
  /** Its content type. */
  type: string;
  /** The language it is in. */
  locale: string;
  /** Its slug in that language; absent if the type has none. */
  slug?: string | null;
  /** Its public fields. */
  fields: Record<string, unknown>;
  /** When this version went out. */
  publishedAt: string;
  /** When the first one did. */
  firstPublishedAt: string;
}

/** An entry with its draft, as editors see it. */
export interface ZenCmsEntry {
  /** The entry's id. */
  objectId: string;
  /** Its content type. */
  type: string;
  /** The customer it belongs to; absent for the project's own. */
  tenantId?: string;
  /** Changes with every write; send it back to be told if somebody wrote in between. */
  rev: number;
  /** `modified`: published, with a draft that has changed since. */
  status: "draft" | "published" | "modified";
  /** The draft's fields; a localized one, by language. */
  fields: Record<string, unknown>;
  /** The draft's slug in each language. */
  slug: Record<string, string>;
  /** The version the public sees, if any. */
  publishedVersion: number | null;
  /** When it went out. */
  publishedAt: string | null;
  /** When it is scheduled to go out. */
  publishAt: string | null;
  /** When it is scheduled to be taken down. */
  unpublishAt: string | null;
  /** Why the last scheduled publication did not happen. */
  scheduleError: string | null;
  /** When it was created. */
  createdAt: string;
  /** When it last changed, drafts included. */
  updatedAt: string;
}

/** The customer, for code outside a request; and the language of a read. */
export interface ZenCmsOptions {
  /** The customer (only outside a request). */
  tenantId?: string;
  /** The language; the type's default one otherwise. */
  locale?: string;
  /** References to bring whole. */
  include?: string[];
}

/** `Zen.Cms.list`: filters and pages as the public API takes them. */
export interface ZenCmsQuery extends ZenCmsOptions {
  /** Conditions on public fields. */
  where?: Record<string, unknown>;
  /** Words the entry must have, or how they begin. */
  q?: string;
  /** Up to three fields, `-` for descending. */
  order?: string;
  /** 1 to 100; 20 by default. */
  limit?: number;
  /** 0 to 10,000. */
  skip?: number;
  /** Also the total. */
  count?: boolean;
}

/** A draft's fields and slug: a localized field takes one value per language, `null` clears. */
export interface ZenCmsDraft {
  /** The fields to change. */
  fields?: Record<string, unknown>;
  /** The slug, in the default language or in each one. */
  slug?: string | Record<string, string | null> | null;
}

type Where = Pick<ZenCmsOptions, "tenantId">;

/** `Zen.Cms`. */
export interface ZenCmsAPI {
  /** Published entries of a type. */
  list(type: string, query?: ZenCmsQuery): Promise<
    { results: ZenCmsContent[]; locale: string; count?: number }
  >;
  /** A published entry by slug or objectId, or null. */
  get(type: string, slugOrId: string, options?: ZenCmsOptions): Promise<ZenCmsContent | null>;
  /** Creates a draft. */
  create(
    type: string,
    draft: ZenCmsDraft,
    options?: Pick<ZenCmsOptions, "tenantId">,
  ): Promise<ZenCmsEntry>;
  /** Changes the draft; what is published stays. */
  update(
    objectId: string,
    draft: ZenCmsDraft & { rev?: number },
    options?: Pick<ZenCmsOptions, "tenantId">,
  ): Promise<ZenCmsEntry>;
  /** Publishes the draft. */
  publish(objectId: string, options?: Pick<ZenCmsOptions, "tenantId">): Promise<ZenCmsEntry>;
  /** Takes it down; the draft and the versions stay. */
  unpublish(objectId: string, options?: Pick<ZenCmsOptions, "tenantId">): Promise<ZenCmsEntry>;
  /** ISO dates with zone; `null` clears one. The draft goes out as it is now. */
  schedule(
    objectId: string,
    when: { publishAt?: string | null; unpublishAt?: string | null },
    options?: Pick<ZenCmsOptions, "tenantId">,
  ): Promise<ZenCmsEntry>;
  /** Deletes the entry and its versions, taking it down first. */
  delete(objectId: string, options?: Pick<ZenCmsOptions, "tenantId">): Promise<void>;
}

/** Builds `Zen.Cms` over the engine's `cms` capability. */
export function createZenCms(deps: { engine: () => Record<string, unknown> | null }): ZenCmsAPI {
  // deno-lint-ignore no-explicit-any
  const piece = (): any => {
    const engine = deps.engine();
    if (!engine?.["cms"]) {
      throw new Error(
        engine
          ? "Zen.Cms: the cms piece is off (features.cms)."
          : "Zen.Cms: the engine has not started yet.",
      );
    }
    return engine["cms"];
  };
  const scope = async (o: Where = {}): Promise<string | null> => {
    const refuse = (code: ZenithErrorCode, m: string) =>
      new ZenithError(code, `Zen.Cms: ${m}`, 400);
    const store = zenithContext.getStore();
    const asked = o.tenantId;
    if (asked === undefined) return store?.tenantId ?? null;
    if (typeof asked !== "string" || !TENANT_ID_PATTERN.test(asked)) {
      throw refuse(ZenithErrorCode.VALIDATION_ERROR, "tenantId must be a tenant id.");
    }
    if (asked === store?.tenantId) return asked;
    // A request names no customer but its own, and a job run for one customer stays in it.
    if (store && (!store.job || store.tenantId)) {
      throw refuse(ZenithErrorCode.OPERATION_FORBIDDEN, "this code cannot name another customer.");
    }
    const tenants = deps.engine()?.["tenant"] as
      | { getTenant?: (t: string) => Promise<{ status?: string } | null> }
      | undefined;
    const t = await tenants?.getTenant?.(asked);
    if (!t || t.status === "suspended") {
      throw refuse(
        ZenithErrorCode.OBJECT_NOT_FOUND,
        "this customer does not exist or is suspended.",
      );
    }
    return asked;
  };
  return {
    list: async (type, q = {}) => await piece().list(type, q, await scope(q)),
    get: async (type, ref, o = {}) => await piece().get(type, ref, o, await scope(o)),
    create: async (type, d, o) =>
      await piece().create(type, { fields: d?.fields, slug: d?.slug }, await scope(o)),
    update: async (id, d, o) =>
      await piece().update(id, { fields: d?.fields, slug: d?.slug, rev: d?.rev }, await scope(o)),
    publish: async (id, o) => await piece().publish(id, await scope(o)),
    unpublish: async (id, o) => await piece().unpublish(id, await scope(o)),
    schedule: async (id, when, o) =>
      await piece().schedule(id, {
        publishAt: when?.publishAt,
        unpublishAt: when?.unpublishAt,
      }, await scope(o)),
    delete: async (id, o) => await piece().delete(id, await scope(o)),
  };
}
