// deno-lint-ignore-file no-unused-vars
/**
 * Parse Server-compatible file storage: multipart upload, download, delete, with content-type detection, ACL, cloud triggers (beforeSaveFile/afterSaveFile), presigned URLs.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  hmacSha256Hex,
  previousKey,
  signingKey,
  timingSafeEqualString,
} from "../../core/crypto.ts";
import { callerFields, denied } from "../../core/router.ts";
import { aclAllows, type Caller, normalizeAcl } from "../rest/crud.guard.ts";
import { callerOf } from "../rest/crud.trait.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { errRes, jsonObject, jsonRes, mountPrefix, wireJson } from "../../core/trait-utils.ts";
import type { StorageEngine } from "../../adapters/storage/engine-storage.adapter.ts";
import type { FileImages } from "../images/images.trait.ts";
import { createResumableUploads, UPLOAD_CLASS, UPLOADS_PATH } from "./resumable.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { PRIVATE_NO_STORE, serveFile } from "./serve-file.ts";
import {
  bytesOf,
  type ContentStore,
  ContentStoreError,
  diskStore,
  recordedIn,
  streamOf,
} from "./content-store.ts";
import {
  s3FilesFromEnv,
  type S3FilesSettings,
  s3FilesSettings,
  s3Store,
  s3Upload,
} from "../../adapters/storage/s3-content.ts";
import {
  type FileConnectionInput,
  type FileTenantConnections,
  openTenantStorage,
  type TenantFiles,
  tenantFiles,
} from "./tenant-connections.ts";
import {
  contentRefusal,
  declaredType,
  fileDataOf,
  type FileUploadConfig,
  type FileUploadPolicy,
  openUpload,
  storedFileName,
  TooLargeError,
  uploadPolicy,
} from "./upload-policy.ts";
import {
  content,
  describeAnswers,
  describeBodies,
  empty,
  object,
  results,
} from "../../core/openapi-body.ts";

export type { FileUploadConfig } from "./upload-policy.ts";

/** Longest life of a signed file URL (the limit of AWS SigV4 presigned URLs). */
export const MAX_SIGNED_URL_SECONDS = 7 * 24 * 3600;

/** Where file contents live (`ZENITH_FILES_DIR`, default `./.zenith-storage`). */
export function filesDir(): string {
  try {
    return Deno.env.get("ZENITH_FILES_DIR") || "./.zenith-storage";
  } catch {
    return "./.zenith-storage";
  }
}

/** Largest content a `beforeSaveFile` trigger gets whole in `request.data`; a larger one, from `request.stream()`. */
export const TRIGGER_DATA_BYTES = 32 * 1024 * 1024;

/** HMAC-SHA256 of `objectId:expires`, truncated to 128 bits (hex). */
export async function signFile(
  objectId: string,
  expiresMs: number,
  key: string = signingKey("FILE_SIGNING_KEY"),
): Promise<string> {
  return (await hmacSha256Hex(key, `${objectId}:${expiresMs}`)).slice(0, 32);
}

/**
 * Whether a signed URL's `expires` and `sig` are valid for `objectId` now. Constant-time comparison;
 * an expired, malformed or far-future (beyond MAX_SIGNED_URL_SECONDS) URL is refused.
 */
export async function verifyFileSignature(
  objectId: string,
  expires: string | null,
  sig: string | null,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!expires || !sig || !/^\d{1,16}$/.test(expires) || !/^[0-9a-f]{32}$/.test(sig)) return false;
  const at = Number(expires);
  if (at <= nowMs || at - nowMs > MAX_SIGNED_URL_SECONDS * 1000) return false;
  if (await timingSafeEqualString(await signFile(objectId, at), sig)) return true;
  const before = previousKey("FILE_SIGNING_KEY");
  return !!before && await timingSafeEqualString(await signFile(objectId, at, before), sig);
}

/** Life of the URLs Zenith hands out for files (upload answer and objects read back): one hour. */
export const FILE_URL_SECONDS = 3600;
/**
 * Expiries are rounded up to this step, so reading the same object twice within it gives the same URL (a page does
 * not reload the image). A URL then lives between FILE_URL_SECONDS and FILE_URL_SECONDS + this.
 */
export const FILE_URL_STEP_SECONDS = 900;

/** When a URL handed out now expires: at least `seconds` from `nowMs`, rounded up to the step. */
export function fileUrlExpiry(seconds = FILE_URL_SECONDS, nowMs = Date.now()): number {
  const step = FILE_URL_STEP_SECONDS * 1000;
  return Math.ceil((nowMs + seconds * 1000) / step) * step;
}

/**
 * `publicServerURL` (Parse's name): the absolute URL clients reach this app at, mount path included
 * (`https://api.example.com/parse`). Throws on anything else, so the app does not boot with it.
 */
export function publicServerUrl(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  let u: URL;
  try {
    u = new URL(String(raw));
  } catch {
    throw new Error(`publicServerURL: ${JSON.stringify(raw)} is not an absolute URL.`);
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.search || u.hash || u.username) {
    throw new Error(
      "publicServerURL: an http(s) URL without query, fragment or credentials, such as https://api.example.com/parse.",
    );
  }
  return u.href.replace(/\/+$/, "");
}

type Doc = Record<string, any>;
const BUCKET_PATH = "/zen/files/tenants/:tenantId/bucket";

/**
 * Whether anyone may read this `_File`: its ACL says so outright (`{"*": {r: true}}`). A record without an ACL is
 * not public here: what goes to a shared cache has to be public on purpose.
 */
export const isPublicFile = (file: Doc | null | undefined): boolean => file?.ACL?.["*"]?.r === true;

/**
 * Whether `caller` may read or write this `_File`: its ACL, and the customer it was uploaded for (`tenantId`, set by
 * the server). Only requests of that customer and the master key reach it, even when the ACL names a user who is
 * also a member of another customer. A public file (`*` read) is public for everyone.
 */
export function fileAllows(file: Doc, perm: "r" | "w", caller: Caller): boolean {
  if (!aclAllows(file.ACL, perm, caller)) return false;
  return caller.master || !file.tenantId || file.tenantId === caller.requestTenant ||
    (perm === "r" && isPublicFile(file));
}

/** The caller of a route of this piece, with its request's customer. */
const routeCaller = (ctx: any): Caller => callerOf({ ...ctx, ...callerFields(ctx ?? {}) });

/**
 * {@link fileAllows} for a request. An API key also reaches what it uploaded itself, which no ACL can say: a key is not a
 * user. The customer still has to be the same.
 */
function reaches(file: Doc, perm: "r" | "w", ctx: any): boolean {
  const caller = routeCaller(ctx);
  if (fileAllows(file, perm, caller)) return true;
  return !!ctx?.apiKey?.id && !ctx.auth?.userId && !file.metadata?.owner &&
    file.metadata?.apiKeyId === ctx.apiKey.id &&
    (!file.tenantId || file.tenantId === caller.requestTenant);
}

/** What the `cdn` piece plugs into file storage. */
export interface PublicFileUrls {
  /** The lasting URL of a public file, or undefined to give a signed one. */
  url(file: Doc): string | undefined;
  /** A public file is about to stop being served (deleted, or its ACL closed). Throwing stops the change. */
  retire(file: Doc): Promise<void>;
}

/** What identifies the content of a `_File`, and its key in the store: written once, never overwritten. */
export const contentId = (file: Doc): string => String(file.storageKey ?? file.objectId);

/** The `_File` as an HTTP answer to a GET or HEAD, or null if its content is missing. */
const fileResponse = (
  store: ContentStore,
  req: Request,
  file: Doc,
  headers: Record<string, string>,
) =>
  serveFile(req, {
    store,
    key: contentId(file),
    // The record knows the size: one call to the bucket per download instead of two.
    ...(store.kind !== "disk" && typeof file.size === "number" ? { size: file.size } : {}),
    contentId: contentId(file),
    contentType: file.contentType,
    ...(file.createdAt
      ? {
        storedAt: file.createdAt instanceof Date
          ? file.createdAt.toISOString()
          : String(file.createdAt),
      }
      : {}),
  }, headers);

/** The `{__type: "File"}` values inside `obj` (fields, arrays, nested and included objects), up to `depth`. */
/** The File values inside `obj`, however deep (up to 8). */
export function fileRefs(obj: unknown, out: Doc[] = [], depth = 0): Doc[] {
  if (depth > 8 || !obj || typeof obj !== "object") return out;
  if (Array.isArray(obj)) {
    for (const x of obj) fileRefs(x, out, depth + 1);
    return out;
  }
  const o = obj as Doc;
  if (o.__type === "File") {
    out.push(o);
    return out;
  }
  for (const v of Object.values(o)) fileRefs(v, out, depth + 1);
  return out;
}

const fileError = (status: number, code: number, error: string) =>
  new Response(JSON.stringify({ code, error }), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * @barrits-trait ZenithFileStorage
 * @barrits-summary ZenithFileStorage
 * @barrits-provides storage-routes, storage, fileStore
 * @barrits-consumes acl, cloud, db
 * @barrits-state defaultBucket
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const FileStorageTrait = createTraitDescriptor({
  name: "ZenithFileStorage",
  provides: ["storage-routes", "storage", "fileStore"],
  consumes: ["acl", "cloud", "db"],
  state: ["defaultBucket"],
  runtimes: ["deno"],
  summary:
    "Parse Server-compatible file storage: multipart upload, download, delete, with content-type detection, ACL, cloud triggers (beforeSaveFile/afterSaveFile), presigned URLs.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const acl = deps.traits["acl"];
    const cloud = deps.traits["cloud"];

    // Upload limits (`files` in the app configuration): createZenithApp calls configure() at boot.
    let policy: FileUploadPolicy = uploadPolicy();
    let publicBase: string | undefined;
    let publicUrls: PublicFileUrls | undefined;
    let images: FileImages | undefined;
    // Each file is read from where it was written (`store` in its record; without it, the directory), so an app that
    // moves to a bucket keeps the files it had.
    const disk = diskStore(filesDir);
    let bucket: ContentStore | undefined;
    let bucketSettings: S3FilesSettings | undefined;
    let customers: TenantFiles | undefined;
    const storeOf = (file: Doc): ContentStore => {
      if (file.store !== "s3" && file.store !== "tenant") return disk;
      const found = file.store === "s3" ? bucket : file.tenantId && customers?.store(file.tenantId);
      if (found) return found;
      console.error(
        file.store === "s3"
          ? "[Files] A file is in S3 and files.s3 is not set."
          : "[Files] A file is in its customer's bucket and files.tenantStorage is not set.",
      );
      throw storageDown();
    };
    /** Where a new content goes: the bucket of its customer if it has one, and if not the project's place. */
    const placeFor = async (tenantId?: string): Promise<ContentStore> =>
      (tenantId && await customers?.current(tenantId)) || (bucket ?? disk);
    /** The refusal a client gets when the storage fails; the log says why. */
    const storageDown = () =>
      new ZenithError(
        ZenithErrorCode.FILE_SAVE_ERROR,
        "The file storage is not available. Try again later.",
        503,
      );
    const answered = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (e) {
        if (!(e instanceof ContentStoreError)) throw e;
        console.error(`[Files] ${e.message}`);
        throw storageDown();
      }
    };

    /** `/files/<objectId>/<name>?expires=…&sig=…` for a `_File` record. */
    const signedPath = async (file: Doc, expires: number) =>
      `/files/${file.objectId}/${
        encodeURIComponent(file.name)
      }?expires=${expires}&sig=${await signFile(
        file.objectId,
        expires,
      )}`;
    /** The app id in the query: the pipeline requires it, and whoever opens a file URL sends no headers. */
    const appQuery = (appId: unknown) =>
      typeof appId === "string" && appId ? `&appId=${encodeURIComponent(appId)}` : "";

    const callerOfTrigger = (caller?: Pick<Caller, "master" | "user">) => ({
      master: caller?.master === true,
      user: caller?.user ?? undefined,
    });

    /**
     * The `beforeSaveFile` triggers over a content already stored, with nothing pointing to it yet. `data` is the whole
     * content up to {@link TRIGGER_DATA_BYTES}; beyond that reading it throws, so a scan that does not know about
     * `stream()` refuses the upload instead of letting it through unread.
     */
    const runBeforeSave = async (
      store: ContentStore,
      file: Doc,
      caller?: Pick<Caller, "master" | "user">,
    ): Promise<void> => {
      if (!cloud?.runFileTrigger) return;
      if (cloud.hasFileTrigger && !cloud.hasFileTrigger("beforeWrite")) return;
      const stream = async () => {
        const body = await answered(() => store.read(file.storageKey, 0, file.size));
        if (!body) throw storageDown();
        return body;
      };
      const data = file.size <= TRIGGER_DATA_BYTES ? await bytesOf(await stream()) : undefined;
      await cloud.runFileTrigger("beforeWrite", {
        file,
        fileSize: file.size,
        stream,
        get data(): Uint8Array {
          if (!data) {
            throw new Error(
              `The file is larger than ${TRIGGER_DATA_BYTES} bytes: read it with request.stream().`,
            );
          }
          return data;
        },
        ...callerOfTrigger(caller),
      });
    };

    /** The `_File` of a content already stored, with its triggers. If it is refused, the content is deleted. */
    const register = async (
      store: ContentStore,
      file: Doc,
      acl: Doc,
      caller?: Pick<Caller, "master" | "user">,
      /** Keep the content when it was not refused but something failed, for a later try. */
      retriable = false,
    ): Promise<Doc> => {
      let record: Doc;
      try {
        await runBeforeSave(store, file, caller);
        record = await db.create("_File", { ...file, ACL: acl });
      } catch (e) {
        const refused = e instanceof ZenithError && e.httpStatus < 500;
        if (refused || !retriable) {
          await store.remove(file.storageKey).catch((err) =>
            console.warn(`[Files] A refused upload stays in the storage: ${(err as Error).message}`)
          );
        }
        throw e;
      }
      if (cloud?.runFileTrigger) {
        await cloud.runFileTrigger("afterWrite", {
          file: record,
          fileSize: file.size,
          ...callerOfTrigger(caller),
        });
      }
      return record;
    };

    /**
     * Deletes every file `where` matches, content first: if one fails it throws and that file's record stays, so
     * repeating it finishes the work. What a customer's own bucket does not let go is logged and left there. No
     * triggers run. Answers how many it deleted.
     */
    const eraseFiles = async (where: Doc): Promise<number> => {
      let n = 0;
      for (;;) {
        const rows: Doc[] = await db.find("_File", where, { limit: 500 });
        if (!rows.length) return n;
        for (let i = 0; i < rows.length; i += 20) {
          await Promise.all(
            rows.slice(i, i + 20).map(async (file) => {
              if (isPublicFile(file)) await publicUrls?.retire(file);
              await images?.forget(file);
              try {
                await storeOf(file).remove(contentId(file));
              } catch (e) {
                // The bucket is the customer's: one that no longer lets us in must not stop its deletion here.
                if (file.store !== "tenant") throw e;
                console.warn(`[Files] A content stays in a bucket: ${(e as Error).message}`);
              }
              await db.delete("_File", { objectId: file.objectId });
            }),
          );
        }
        n += rows.length;
      }
    };

    const traitApi: any = {
      defaultBucket: "zenith-files",

      /**
       * Sets the upload limits and the public URL file links start with (`publicServerURL`); throws on an invalid
       * configuration so the app does not boot with it.
       */
      configure: (
        config: FileUploadConfig = {},
        opts: { publicServerURL?: string; appId?: string; storageEngine?: StorageEngine } = {},
      ) => {
        policy = uploadPolicy(config);
        publicBase = publicServerUrl(opts.publicServerURL);
        const s3 = config.s3 ?? s3FilesFromEnv();
        bucketSettings = s3 ? s3FilesSettings(s3, opts.appId ?? "zenith") : undefined;
        bucket = bucketSettings && s3Store(bucketSettings);
        const own = config.tenantStorage === true ? {} : config.tenantStorage;
        customers = own && tenantFiles(
          db,
          opts.storageEngine ?? openTenantStorage(own),
          own,
          opts.appId ?? "zenith",
        );
      },

      /**
       * A place in the bucket for a content that another service writes by itself (the recorder of the calls), with the
       * bucket's credentials: they are for that service only. Null without a bucket.
       */
      externalUpload: (extension: ".mp4") =>
        answered(async () => {
          if (!bucketSettings) return null;
          const key = `${crypto.randomUUID()}${extension}`;
          return { key, to: await s3Upload(bucketSettings, key) };
        }),

      /**
       * Makes a `_File` of a content written that way, with its triggers; the one it already has, if this is repeated.
       * Null when there is no content. If beforeSaveFile refuses it, the content is deleted.
       */
      adopt: async (storageKey: string, file: Doc): Promise<Doc | null> => {
        const [known] = await db.find("_File", { storageKey }, { limit: 1 });
        if (known) return known;
        const store = bucket;
        const size = store ? await answered(() => store.size(storageKey)) : null;
        if (!store || size === null) return null;
        const { ACL, ...rest } = file;
        return await register(
          store,
          {
            __type: "File",
            url: `/files/${encodeURIComponent(file.name)}`,
            ...rest,
            size,
            storageKey,
            store: "s3",
            createdAt: new Date().toISOString(),
          },
          ACL,
          { master: true, user: null },
          true,
        );
      },

      /** Deletes a content written that way that is not to be a file. */
      dropExternal: (storageKey: string) => answered(async () => await bucket?.remove(storageKey)),

      /**
       * The `_File` as the answer to a GET or HEAD (validators, one range), or null if its content is missing. With the
       * `images` piece, the variant its query asks for.
       */
      respond: (req: Request, file: Doc, headers: Record<string, string>) =>
        answered(async () => {
          const query = new URL(req.url).searchParams;
          const sent = await images?.variant(query, file, async () => {
            const store = storeOf(file);
            const size = await store.size(contentId(file));
            const body = size === null ? null : await store.read(contentId(file), 0, size);
            return body && await bytesOf(body);
          });
          return await fileResponse(
            storeOf(sent?.file ?? file),
            req,
            sent?.file ?? file,
            // Only the address a purge knows may stay in a shared cache.
            sent?.canonical === false ? { ...headers, "cache-control": PRIVATE_NO_STORE } : headers,
          );
        }),

      /** The `images` piece: variants of the files, made on read. */
      useImages: (piece: FileImages) => {
        images = piece;
      },

      /** The query strings a file is also served under (its variants), for a purge. */
      variantQueries: async (file: Doc): Promise<string[]> => await images?.queries(file) ?? [],

      /** The customers' own buckets; undefined without `files.tenantStorage`. */
      get tenants(): FileTenantConnections | undefined {
        return customers?.api;
      },

      /** Where contents go now, and where a recorded one is. For pieces that keep something next to the files. */
      contents: () => ({ current: () => bucket ?? disk, of: storeOf }),

      /** The `cdn` piece: lasting URLs for public files, and notice of those that stop being public. */
      usePublicUrls: (urls: PublicFileUrls) => {
        publicUrls = urls;
      },

      /**
       * Where the file URLs of a response start: `publicServerURL` when the app sets it; otherwise the origin the
       * request arrived at plus its mount prefix (X-Forwarded-Prefix); without a request, a path from the root.
       */
      urlBase: (req?: Request): string => {
        if (publicBase) return publicBase;
        if (!req) return "";
        return `${new URL(req.url).origin}${mountPrefix(req)}`;
      },

      /**
       * Parse Server rewrites the `url` of every file it returns; Zenith does the same, with a signed URL that opens
       * without headers (`<img src>`) for about an hour (fileUrlExpiry). Only for files whose `_File` ACL lets
       * `caller` read them: any other file keeps its name and loses its `url`, so a client that writes someone
       * else's file name into its own object gets nothing to download. The stored `url` is never trusted.
       * With the `cdn` piece on, a public file gets its lasting URL on the CDN instead.
       * Changes `objects` in place.
       */
      signFileFields: async (
        objects: unknown[],
        caller: Caller,
        opts: { base?: string; appId?: string } = {},
      ): Promise<void> => {
        const refs = fileRefs(objects);
        if (refs.length === 0) return;
        const names = [
          ...new Set(refs.map((r) => r.name).filter((n) => typeof n === "string" && n)),
        ].slice(0, 1000) as string[];
        const records: Doc[] = names.length
          ? await db.find("_File", { name: { $in: names } }, { limit: names.length })
          : [];
        const byName = new Map(records.map((r) => [r.name as string, r]));
        const expires = fileUrlExpiry();
        const base = opts.base ?? publicBase ?? "";
        for (const ref of refs) {
          const record = byName.get(ref.name);
          if (record && fileAllows(record, "r", caller)) {
            ref.url = (isPublicFile(record) ? publicUrls?.url(record) : undefined) ??
              `${base}${await signedPath(record, expires)}${appQuery(opts.appId)}`;
          } else {
            delete ref.url;
          }
        }
      },

      /** The limits in force (maxBytes, allowedTypes, allowAnonymous). */
      uploadPolicy: (): FileUploadPolicy => policy,

      detectContentType: (filename: string, bytes: Uint8Array): string => {
        const ext = filename.split(".").pop()?.toLowerCase();
        const map: Record<string, string> = {
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          png: "image/png",
          gif: "image/gif",
          webp: "image/webp",
          pdf: "application/pdf",
          json: "application/json",
          txt: "text/plain",
          html: "text/html",
          mp4: "video/mp4",
          mp3: "audio/mpeg",
          zip: "application/zip",
        };
        if (ext && map[ext]) return map[ext];
        if (bytes.length >= 4) {
          if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return "image/jpeg";
          if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
            return "image/png";
          }
          if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
        }
        return "application/octet-stream";
      },

      /**
       * Stores a content and its `_File`. A stream is never held whole in memory; whoever passes one bounds it
       * (openUpload).
       */
      upload: async (
        filename: string,
        data: Uint8Array | ReadableStream<Uint8Array>,
        options: {
          contentType?: string;
          acl?: any;
          metadata?: Record<string, any>;
          /** The customer the file belongs to: the request's, as the tenant gate left it. */
          tenantId?: string;
          /** Who uploads, for the triggers and their validators. */
          caller?: Pick<Caller, "master" | "user">;
        } = {},
      ) => {
        const contentType = options.contentType ||
          traitApi.detectContentType(
            filename,
            data instanceof Uint8Array ? data : new Uint8Array(),
          );
        // The content gets its own key: the database assigns the record's objectId.
        const storageKey = crypto.randomUUID();
        const tenantId = typeof options.tenantId === "string" &&
            TENANT_ID_PATTERN.test(options.tenantId)
          ? options.tenantId
          : undefined;
        const store = await placeFor(tenantId);
        const file = {
          __type: "File",
          name: filename,
          url: `/files/${encodeURIComponent(filename)}`,
          contentType,
          size: 0,
          storageKey,
          ...recordedIn(store),
          metadata: options.metadata || {},
          ...(tenantId ? { tenantId } : {}),
          createdAt: new Date().toISOString(),
        };
        const aclPolicy = options.acl || { "*": { r: true, w: false } };
        // Content first, record after: a failed write must not leave a _File without data. Until the record exists
        // nothing serves the content, so the beforeSaveFile trigger can still refuse it.
        file.size = await answered(() =>
          store.put(
            storageKey,
            data instanceof Uint8Array ? streamOf(data) : data,
            contentType,
            data instanceof Uint8Array ? data.byteLength : policy.maxBytes,
          )
        );
        return await register(store, file, aclPolicy, options.caller);
      },

      download: async (name: string): Promise<{ data: Uint8Array; contentType: string } | null> => {
        const files = await db.find("_File", { name });
        if (files.length === 0) return null;
        const file = files[0];
        const store = storeOf(file);
        const size = await store.size(contentId(file));
        const body = size === null ? null : await store.read(contentId(file), 0, size);
        return body ? { data: await bytesOf(body), contentType: file.contentType } : null;
      },

      delete: async (
        name: string,
        caller?: Pick<Caller, "master" | "user">,
      ): Promise<boolean> => {
        const files = await db.find("_File", { name });
        if (files.length === 0) return false;
        const file = files[0];
        if (cloud?.runFileTrigger) {
          await cloud.runFileTrigger("beforeDelete", { file, ...callerOfTrigger(caller) });
        }
        if (isPublicFile(file)) await publicUrls?.retire(file);
        await db.delete("_File", { objectId: file.objectId });
        await storeOf(file).remove(contentId(file)).catch((e) =>
          console.warn(`[Files] The content of a deleted file stays: ${(e as Error).message}`)
        );
        await images?.forget(file).catch((e) =>
          console.warn(`[Files] The variants of a deleted file stay: ${(e as Error).message}`)
        );
        if (cloud?.runFileTrigger) {
          await cloud.runFileTrigger("afterDelete", { file, ...callerOfTrigger(caller) });
        }
        return true;
      },

      /** Deletes every file of a customer, unfinished uploads too ({@link eraseFiles}). */
      eraseTenant: async (tenantId: string): Promise<number> => {
        await uploads.eraseTenant(tenantId);
        return await eraseFiles({ tenantId });
      },

      /** The records of the files a person uploaded with their session. */
      filesOfUser: (userId: string): Promise<Doc[]> =>
        db.find("_File", { "metadata.owner": userId }),

      /** Deletes them, unfinished uploads too, but not those uploaded for a customer: they are the customer's. */
      eraseUser: async (userId: string): Promise<number> => {
        await uploads.eraseUser(userId);
        return await eraseFiles({ "metadata.owner": userId, tenantId: null });
      },

      /**
       * A URL anyone can use to download the file until it expires (`expiresIn` seconds, 1 to 7 days
       * max). Served by GET /files/:objectId/:filename, which checks the signature.
       */
      presignedUrl: async (name: string, expiresIn: number = 3600): Promise<string | null> => {
        if (!Number.isFinite(expiresIn) || expiresIn < 1 || expiresIn > MAX_SIGNED_URL_SECONDS) {
          throw Object.assign(new Error(`expiresIn: 1 to ${MAX_SIGNED_URL_SECONDS} seconds.`), {
            httpStatus: 400,
            code: 142,
          });
        }
        const files = await db.find("_File", { name });
        if (files.length === 0) return null;
        const file = files[0];
        const expires = Date.now() + Math.floor(expiresIn) * 1000;
        // HMAC-SHA256 truncated to 128 bits (core/crypto.ts). Before: sha256(data + key) with the key
        // "default" when FILE_SIGNING_KEY was missing, so anyone could sign a URL.
        return await signedPath(file, expires);
      },

      /** The `_File` a signed URL points to, or null if the signature, expiry or name do not match. */
      downloadSigned: async (
        objectId: string,
        name: string,
        expires: string | null,
        sig: string | null,
      ) => {
        if (!(await verifyFileSignature(objectId, expires, sig))) return null;
        const file = await db.read("_File", objectId);
        if (!file || file.name !== name) return null;
        return file;
      },
    };

    /** The ACL, metadata and customer of a file this request uploads. */
    const ownership = (ctx: any, originalName: string) => {
      const owner = ctx?.auth?.userId ?? null;
      return {
        // Readable and writable by its owner only (and the master key): the ACL guards the _File
        // record. Contents are served by name to the master key or through a signed URL.
        // With files.publicRead, anyone may read it too (Parse's public files).
        acl: {
          ...(policy.publicRead ? { "*": { r: true } } : {}),
          ...(owner ? { [owner]: { r: true, w: true } } : {}),
        },
        tenantId: ctx?.tenantId,
        metadata: {
          owner,
          originalName: originalName.slice(0, 256),
          ...(ctx?.apiKey?.id ? { apiKeyId: ctx.apiKey.id } : {}),
        },
      };
    };

    // `url` is signed and opens without headers for about an hour, so `file.url()` works in an <img>; reading an
    // object back gives a fresh one (signFileFields). GET /files/:filename by name stays master-only.
    const uploadedUrl = async (req: Request, ctx: any, file: Doc): Promise<string> =>
      (isPublicFile(file) ? publicUrls?.url(file) : undefined) ??
        `${traitApi.urlBase(req)}${await signedPath(file, fileUrlExpiry())}${appQuery(ctx?.appId)}`;

    const uploads = createResumableUploads({
      db,
      policy: () => policy,
      store: placeFor,
      storeOf,
      register: (store, file, acl, caller) =>
        register(
          store,
          {
            __type: "File",
            url: `/files/${encodeURIComponent(file.name)}`,
            ...file,
            ...recordedIn(store),
            createdAt: new Date().toISOString(),
          },
          acl,
          caller,
          true,
        ),
      ownership,
      callerOf: routeCaller,
      fileUrl: uploadedUrl,
      urlBase: (req) => traitApi.urlBase(req),
      deleteFile: async (ctx, name) => {
        const [file] = await db.find("_File", { name });
        if (!file) return true;
        return reaches(file, "w", ctx) &&
          await traitApi.delete(name, routeCaller(ctx));
      },
    });
    Object.assign(traitApi, {
      /** The headers OPTIONS answers on the resumable uploads. */
      optionsHeaders: uploads.options,
      /** Deletes what expired of the resumable uploads. */
      sweepUploads: uploads.sweep,
      startBackground: async () => {
        await ensureIndexes(db, "files", [
          [UPLOAD_CLASS, { uploadId: 1 }, { unique: true }],
          [UPLOAD_CLASS, { quota: 1 }],
          [UPLOAD_CLASS, { expiresAt: 1 }],
          ["_File", { "metadata.owner": 1 }],
        ]);
        uploads.start();
        await customers?.sealStored().catch((e) =>
          console.warn(`[Files] connections keep the key before: ${(e as Error).message}`)
        );
      },
      stopBackground: uploads.stop,
    });

    /** A route about a customer's own bucket. */
    const ownBucket =
      (work: (t: FileTenantConnections, tenantId: string, req: Request) => Promise<unknown>) =>
      async (req: Request, ctx: any): Promise<Response> => {
        try {
          if (!customers) {
            throw new ZenithError(
              ZenithErrorCode.MISSING_PROVIDER,
              "The customers' own buckets are off (files.tenantStorage).",
              501,
            );
          }
          return jsonRes(await work(customers.api, String(ctx.params.tenantId), req));
        } catch (e) {
          return errRes(e);
        }
      };

    const storage_routes = [
      ...uploads.routes,
      {
        method: "POST" as const,
        path: "/files/:filename",
        access: "public" as const,
        _openapi: {
          summary: "Sube un archivo",
          description:
            "Lo puede subir un usuario con sesión, una API key con files:write o la master key (sin sesión, solo con files.allowAnonymous). La cabecera Zen-File-Data lleva metadatos y etiquetas propios: {metadata, tags}. Responde 413 si pasa de files.maxBytes y 415 si el tipo no está en files.allowedTypes o el contenido no coincide con él.",
          parameters: [{
            name: "filename",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
          requestBody: {
            content: {
              "application/octet-stream": { schema: { type: "string", format: "binary" } },
            },
          },
        },
        handler: async (req: Request, ctx: any) => {
          // Who may upload: a signed-in user, an API key with files:write or the master key; without any of
          // them only if the app sets files.allowAnonymous. The route is "public" so that switch can open it,
          // and the same check as the router's "user" access runs here.
          const userId: string | undefined = ctx?.auth?.userId;
          if (!policy.allowAnonymous || userId || ctx?.apiKey || ctx?.masterKey) {
            const refusal = denied("user", ctx ?? {}, "files:write");
            if (refusal) return refusal;
          }
          let raw: string;
          try {
            raw = decodeURIComponent(
              String(ctx?.params?.filename ?? new URL(req.url).pathname.split("/")[2]),
            );
          } catch {
            raw = "";
          }
          const name = storedFileName(raw);
          if (!name) return fileError(400, 122, "Invalid file name.");
          const fileData = fileDataOf(req.headers.get("zen-file-data"));
          if (!fileData) return fileError(400, 130, "Invalid file metadata or tags.");
          // Content-Length only lets an honest oversized upload fail before any byte is read; the real
          // limit is the count readLimited keeps while the body arrives.
          const length = Number(req.headers.get("content-length") ?? NaN);
          if (Number.isFinite(length) && length > policy.maxBytes) {
            await req.body?.cancel().catch(() => {});
            return fileError(413, 130, `The file is larger than ${policy.maxBytes} bytes.`);
          }
          const type = declaredType(req.headers.get("content-type"), raw);
          let file: Doc;
          try {
            const { head, body } = await openUpload(req.body, policy.maxBytes);
            const why = contentRefusal(type, head, policy);
            if (why) {
              await body.cancel().catch(() => {});
              return fileError(415, 130, why);
            }
            const own = ownership(ctx, raw);
            file = await traitApi.upload(name, body, {
              contentType: type!,
              ...own,
              metadata: { ...own.metadata, ...fileData },
              caller: routeCaller(ctx),
            });
          } catch (e) {
            if (e instanceof TooLargeError) return fileError(413, 130, e.message);
            throw e;
          }
          // The Parse answer: name and an absolute URL (publicServerURL, or the request's origin and mount prefix).
          const url = await uploadedUrl(req, ctx, file);
          return new Response(JSON.stringify({ name: file.name, url }), {
            status: 201,
            headers: { "content-type": "application/json", location: url },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/files/:filename",
        // Nothing in a file can be redacted: opening one needs full access.
        readOnly: false,
        _openapi: {
          summary: "Descarga un archivo por su nombre",
          parameters: [{
            name: "filename",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: async (req: Request) => {
          const filename = decodeURIComponent(new URL(req.url).pathname.split("/")[2]);
          const [file] = await db.find("_File", { name: filename });
          const res = file &&
            await traitApi.respond(req, file, { "cache-control": PRIVATE_NO_STORE });
          return res || new Response(JSON.stringify({ error: "file not found" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/files/:objectId/:filename",
        readOnly: false,
        access: "public" as const,
        _openapi: {
          summary: "Descarga un archivo con una URL firmada",
          description:
            "La URL lleva expires y sig. Responde 403 si la firma no es válida o ha caducado.",
          parameters: [
            { name: "expires", in: "query", required: true, schema: { type: "string" } },
            { name: "sig", in: "query", required: true, schema: { type: "string" } },
          ],
        },
        handler: async (req: Request, ctx: any) => {
          const url = new URL(req.url);
          const objectId = String(ctx?.params?.objectId ?? "");
          const name = decodeURIComponent(String(ctx?.params?.filename ?? ""));
          const file = await traitApi.downloadSigned(
            objectId,
            name,
            url.searchParams.get("expires"),
            url.searchParams.get("sig"),
          );
          // no-store whatever the file's ACL: the URL is a credential, and a copy would outlive its expiry.
          const res = file && await traitApi.respond(req, file, {
            "x-content-type-options": "nosniff",
            "cache-control": PRIVATE_NO_STORE,
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          });
          // One answer for a bad signature and a missing file: the URL reveals nothing.
          return res || new Response(
            JSON.stringify({ code: 119, error: "Invalid or expired signed URL." }),
            { status: 403, headers: { "content-type": "application/json" } },
          );
        },
      },
      {
        method: "GET" as const,
        path: "/files/:appId/metadata/:filename",
        access: "public" as const,
        readOnly: false,
        _openapi: {
          summary: "Lee los metadatos propios de un archivo",
          description:
            "Los que puso quien lo subió (`Parse.File.addMetadata`), si quien pregunta puede leer el archivo por su ACL. Si no puede, o no existe, responde `{}`: no dice cuál de las dos.",
          tags: ["Files"],
        },
        handler: async (_req: Request, ctx: any) => {
          const name = decodeURIComponent(String(ctx?.params?.filename ?? ""));
          const [file] = await db.find("_File", { name });
          const metadata = file && reaches(file, "r", ctx)
            ? file.metadata?.custom ?? {}
            : undefined;
          return new Response(wireJson(metadata ? { metadata } : {}), {
            headers: { "content-type": "application/json", "cache-control": PRIVATE_NO_STORE },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/zen/files",
        access: "user" as const,
        scope: "files:read" as const,
        // Only fixed filters, and nothing written.
        readOnly: true,
        _openapi: {
          summary: "Lista tus archivos",
          description:
            "Los que subió quien pregunta (un usuario o una API key), del más nuevo al más antiguo; con la master key, todos. `limit` de 1 a 1000 (100 por defecto) y `skip`. Las URL son firmadas y caducan.",
          tags: ["Files"],
          parameters: ["limit", "skip"].map((name) => ({
            name,
            in: "query",
            schema: { type: "integer" },
          })),
        },
        handler: async (req: Request, ctx: any) => {
          const query = new URL(req.url).searchParams;
          const page = (name: string, otherwise: number, min: number, max: number) => {
            const raw = query.get(name) ?? String(otherwise);
            const n = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
            if (!(n >= min && n <= max)) {
              throw ZenithErrors.invalidRequest(`${name}: an integer from ${min} to ${max}.`);
            }
            return n;
          };
          const limit = page("limit", 100, 1, 1000);
          const skip = page("skip", 0, 0, 1_000_000);
          const caller = routeCaller(ctx);
          const mine = caller.master
            ? {}
            : ctx?.auth?.userId
            ? { "metadata.owner": ctx.auth.userId }
            // Not what a user uploaded through it: that is the user's.
            : { "metadata.apiKeyId": ctx.apiKey.id, "metadata.owner": null };
          // As everywhere: the request's customer, or a file without one.
          const tenant = caller.master
            ? {}
            : { tenantId: { $in: [caller.requestTenant ?? null, null] } };
          const rows: Doc[] = await db.find("_File", { ...mine, ...tenant }, {
            order: "-createdAt",
            limit,
            skip,
          });
          const results = await Promise.all(rows.map(async (file) => ({
            __type: "File",
            name: file.name,
            // Its owner may have given up reading it.
            ...(reaches(file, "r", ctx) ? { url: await uploadedUrl(req, ctx, file) } : {}),
            originalName: file.metadata?.originalName,
            ...(file.metadata?.custom ? { metadata: file.metadata.custom } : {}),
            ...(file.metadata?.tags ? { tags: file.metadata.tags } : {}),
            contentType: file.contentType,
            size: file.size,
            createdAt: file.createdAt,
            ACL: file.ACL,
          })));
          return new Response(wireJson({ results }), {
            headers: { "content-type": "application/json", "cache-control": PRIVATE_NO_STORE },
          });
        },
      },
      {
        method: "DELETE" as const,
        path: "/zen/files/:filename",
        access: "user" as const,
        scope: "files:write" as const,
        _openapi: {
          summary: "Borra un archivo que puedes escribir",
          description:
            "Según su ACL: por defecto, quien lo subió. 404 si no lo puedes leer y 403 si solo lo puedes leer.",
          tags: ["Files"],
        },
        handler: async (_req: Request, ctx: any) => {
          let filename: string;
          try {
            filename = decodeURIComponent(String(ctx?.params?.filename ?? ""));
          } catch {
            filename = "";
          }
          const caller = routeCaller(ctx);
          const [record] = filename ? await db.find("_File", { name: filename }) : [];
          if (!record || !reaches(record, "r", ctx) && !reaches(record, "w", ctx)) {
            return fileError(404, 101, "file not found");
          }
          if (!reaches(record, "w", ctx)) {
            return fileError(403, 119, "The file's ACL does not let you delete it.");
          }
          await traitApi.delete(filename, caller);
          return new Response("{}", { headers: { "content-type": "application/json" } });
        },
      },
      {
        method: "GET" as const,
        path: "/zen/files/:filename/url",
        // It hands out a download that outlives the read-only access that asked for it.
        readOnly: false,
        access: "user" as const,
        scope: "files:read" as const,
        _openapi: {
          summary: "Crea una URL de descarga firmada",
          description:
            "?expiresIn en segundos: 3600 por defecto, 7 días como máximo. La master key, para cualquier archivo; un usuario, para los que su ACL le deja leer.",
          tags: ["Files"],
        },
        handler: async (req: Request, ctx: any) => {
          const raw = new URL(req.url).searchParams.get("expiresIn");
          const expiresIn = raw === null ? 3600 : Number(raw);
          let filename: string;
          try {
            filename = decodeURIComponent(String(ctx?.params?.filename ?? ""));
          } catch {
            filename = "";
          }
          // Without the master key, only a file the caller may read; a file they cannot read answers like
          // a missing one, so the route does not reveal which names exist.
          const caller = routeCaller(ctx);
          if (!caller.master) {
            const [record] = filename ? await db.find("_File", { name: filename }) : [];
            if (!record || !reaches(record, "r", ctx)) {
              return new Response(JSON.stringify({ code: 101, error: "file not found" }), {
                status: 404,
                headers: { "content-type": "application/json" },
              });
            }
          }
          try {
            const path = await traitApi.presignedUrl(filename, expiresIn);
            if (!path) {
              return new Response(JSON.stringify({ code: 101, error: "file not found" }), {
                status: 404,
                headers: { "content-type": "application/json" },
              });
            }
            // Usable as is: absolute, from publicServerURL or the request's origin with the prefix the app is
            // mounted under (/parse in the multi-app server, which sends it as X-Forwarded-Prefix). The app id
            // goes in the query: the pipeline requires it on every request, and whoever opens a signed URL sends
            // no headers. Before, the URL answered 401.
            const url = `${traitApi.urlBase(req)}${path}${appQuery(ctx?.appId)}`;
            return new Response(JSON.stringify({ url, expiresIn }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          } catch (e) {
            return new Response(JSON.stringify({ code: 142, error: (e as Error).message }), {
              status: 400,
              headers: { "content-type": "application/json" },
            });
          }
        },
      },
      {
        method: "PUT" as const,
        path: "/zen/files/:filename/acl",
        access: "user" as const,
        scope: "files:write" as const,
        _openapi: {
          summary: "Sustituye la ACL de un archivo",
          description:
            'Cuerpo {"ACL": {...}}, con la forma de Parse. Comparte el archivo quien puede escribirlo según la ACL actual (por defecto, quien lo subió); los lectores renuevan luego su propia URL firmada.',
          tags: ["Files"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ACL"],
                  properties: { ACL: { type: "object", additionalProperties: true } },
                },
              },
            },
          },
        },
        handler: async (req: Request, ctx: any) => {
          const json = (status: number, body: unknown) =>
            new Response(wireJson(body), {
              status,
              headers: { "content-type": "application/json" },
            });
          let filename: string;
          try {
            filename = decodeURIComponent(String(ctx?.params?.filename ?? ""));
          } catch {
            filename = "";
          }
          const [record] = filename ? await db.find("_File", { name: filename }) : [];
          // A file the caller cannot read answers like a missing one; readable but not writable is a 403.
          if (!record || !reaches(record, "r", ctx)) {
            return json(404, { code: 101, error: "file not found" });
          }
          if (!reaches(record, "w", ctx)) {
            return json(403, { code: 119, error: "The file's ACL does not let you change it." });
          }
          let acl;
          try {
            const body = await req.json();
            acl = normalizeAcl(body?.ACL);
          } catch (e) {
            if (e instanceof ZenithError) return json(400, { code: e.code, error: e.message });
            return json(400, { code: 107, error: "The body must be JSON with an ACL object." });
          }
          if (isPublicFile(record) && !isPublicFile({ ACL: acl })) await publicUrls?.retire(record);
          await db.update("_File", { objectId: record.objectId }, { ACL: acl });
          return json(200, { name: record.name, ACL: acl });
        },
      },
      {
        method: "DELETE" as const,
        path: "/files/:filename",
        _openapi: {
          summary: "Borra un archivo por su nombre",
          parameters: [{
            name: "filename",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: async (req: Request) => {
          const filename = decodeURIComponent(new URL(req.url).pathname.split("/")[2]);
          const ok = await traitApi.delete(filename);
          return new Response(null, { status: ok ? 204 : 404 });
        },
      },
      {
        method: "GET" as const,
        path: BUCKET_PATH,
        readOnly: true,
        access: "master" as const,
        _openapi: {
          summary: "Consulta el bucket propio de un cliente, sin su clave",
          tags: ["Files"],
        },
        handler: ownBucket(async (tenants, tenantId) => {
          const found = await tenants.get(tenantId);
          if (!found) throw ZenithErrors.notFound("Bucket", tenantId);
          return found;
        }),
      },
      {
        method: "PUT" as const,
        path: BUCKET_PATH,
        access: "master" as const,
        _openapi: {
          summary: "Guarda el bucket propio de un cliente",
          description:
            "Antes escribe, lee y borra un objeto de prueba en él. La clave se guarda cifrada y no vuelve a salir: sin `accessKeyId` ni `secretAccessKey` se conserva la guardada, si no cambian el bucket ni la dirección.",
          tags: ["Files"],
        },
        handler: ownBucket(async (tenants, tenantId, req) => {
          const input = await jsonObject(req) as unknown as FileConnectionInput;
          return await tenants.set(tenantId, input);
        }),
      },
      {
        method: "DELETE" as const,
        path: BUCKET_PATH,
        access: "master" as const,
        _openapi: {
          summary: "Quita el bucket propio de un cliente y su clave",
          description: "409 mientras haya archivos en él.",
          tags: ["Files"],
        },
        handler: ownBucket(async (tenants, tenantId) => ({
          removed: await tenants.remove(tenantId),
        })),
      },
    ];

    const binary = content("*/*", { type: "string", format: "binary" });
    const chunk = {
      required: true,
      content: {
        "application/offset+octet-stream": { schema: { type: "string", format: "binary" } },
      },
    } as const;
    describeBodies(storage_routes, {
      [`POST ${UPLOADS_PATH}`]: null,
      [`PATCH ${UPLOADS_PATH}/:uploadId`]: chunk,
      [`POST ${UPLOADS_PATH}/:uploadId`]: { ...chunk, required: false }, // only when it stands for a PATCH
      [`PUT ${BUCKET_PATH}`]: object({
        bucket: "string!",
        endpoint: "string `https://host[:puerto]`; sin él, AWS S3",
        region: "string Obligatoria en AWS; Cloudflare R2 usa `auto`",
        pathStyle: "boolean",
        accessKeyId: "string",
        secretAccessKey: "string",
      }),
    });
    const bucketAnswer = object({
      tenantId: "string!",
      bucket: "string!",
      endpoint: "string",
      region: "string",
      pathStyle: "boolean",
      hasKey: "boolean!",
      updatedAt: "string",
    });
    // What the tus protocol answers travels in headers.
    describeAnswers(storage_routes, {
      [`POST ${UPLOADS_PATH}`]: { 201: null },
      [`HEAD ${UPLOADS_PATH}/:uploadId`]: { 200: null },
      [`PATCH ${UPLOADS_PATH}/:uploadId`]: null,
      [`DELETE ${UPLOADS_PATH}/:uploadId`]: null,
      [`POST ${UPLOADS_PATH}/:uploadId`]: { 200: null, 204: null },
      [`GET ${BUCKET_PATH}`]: bucketAnswer,
      [`PUT ${BUCKET_PATH}`]: bucketAnswer,
      [`DELETE ${BUCKET_PATH}`]: object({ removed: "boolean!" }),
      "GET /files/:appId/metadata/:filename": object({ metadata: "object" }),
      "GET /zen/files": results(object({
        __type: "string!",
        name: "string!",
        url: "string Firmada; no está si no puedes leerlo",
        originalName: "string?",
        contentType: "string?",
        size: "integer?",
        createdAt: "date",
        ACL: "object",
      })),
      "DELETE /zen/files/:filename": empty,
      "POST /files/:filename": { 201: object({ name: "string!", url: "string!" }) },
      "GET /files/:filename": { 200: binary, 206: binary, 304: null },
      "GET /files/:objectId/:filename": { 200: binary, 206: binary, 304: null },
      "GET /zen/files/:filename/url": object({ url: "string!", expiresIn: "integer! Segundos" }),
      "PUT /zen/files/:filename/acl": object({ name: "string!", ACL: "object!" }),
      "DELETE /files/:filename": null,
    });

    return {
      "storage-routes": storage_routes,
      "storage": traitApi,
      "fileStore": traitApi,
    };
  },
});
