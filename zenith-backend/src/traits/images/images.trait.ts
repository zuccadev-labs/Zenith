/**
 * Images at the size and format a page needs (`features.images`, off by default): `?width=…&format=webp` on any URL
 * that already downloads the file. Who may read the original may read its variants, and nobody else.
 *
 * A variant is made once, in a worker of its own ({@link import("./image-worker.ts")}), and kept where the files are.
 * Its record in `_FileVariant`, unique per file and parameters, is also what makes one replica work on it while the
 * others wait.
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { type ContentStore, recordedIn } from "../storage/content-store.ts";
import { sniffType } from "../storage/upload-policy.ts";
import {
  canonicalQuery,
  type ImageJob,
  type ImageParams,
  imageParams,
  type ImageResult,
  type ImagesConfig,
  type ImageSettings,
  imageSettings,
  SOURCE_TYPES,
  type SourceType,
} from "./image-params.ts";

export const VARIANT_CLASS = "_FileVariant";
/** Room for reading the original and storing the result, besides the transformation. */
const LEASE_EXTRA_MS = 30_000;
/** Requests that may wait for a place in this process, per transformation at once. */
const QUEUE_PER_SLOT = 16;
/** How long a file that could not be transformed is not tried again. */
const FAILED_MS = 3_600_000;

type Doc = Record<string, any>;
type Transform = (job: ImageJob, timeoutMs: number) => Promise<ImageResult>;

/** What the `images` piece plugs into file storage. */
export interface FileImages {
  /**
   * The file to send for this request: `file` itself, or the variant its query asks for. Throws a `ZenithError` if it
   * cannot be made. `canonical` is false when the same variant has another address.
   */
  variant(
    query: URLSearchParams,
    file: Doc,
    read: () => Promise<Uint8Array | null>,
  ): Promise<{ file: Doc; canonical: boolean }>;
  /** The query strings of the variants a file has. */
  queries(file: Doc): Promise<string[]>;
  /** Deletes the variants of a file that is gone. */
  forget(file: Doc): Promise<void>;
}

/** Runs one job in a new worker, and stops it at the time limit. A fault in the decoder ends with that worker. */
export const inWorker: Transform = (job, timeoutMs) =>
  new Promise((resolve) => {
    // Never called: a literal import() puts the worker in the module graph, so `deno compile` embeds it.
    void (() => import("./image-worker.ts"));
    const worker = new Worker(new URL("./image-worker.ts", import.meta.url), { type: "module" });
    const end = (result: ImageResult) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(
      () => end({ error: "The image takes too long to transform.", detail: "time limit" }),
      timeoutMs,
    );
    worker.onmessage = (e) => end(e.data);
    worker.onerror = (e) => {
      e.preventDefault();
      end({ error: "The image cannot be transformed.", detail: e.message });
    };
    worker.postMessage(job, [job.bytes.buffer]);
  });

const busy = () =>
  new ZenithError(155, "Too many images are being transformed. Try again in a few seconds.", 503);
const unreadable = (why: string) => new ZenithError(130, why, 422);

/**
 * The `images` piece: variants of the image files, made on read and kept.
 *
 * @barrits-trait ZenithImages
 * @barrits-summary ZenithImages
 * @barrits-provides images
 * @barrits-consumes db, storage
 * @barrits-tags uses:runtime-features
 * @barrits-state imageSettings
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ImagesTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithImages",
  provides: ["images"],
  consumes: ["db", "storage"],
  tags: ["uses:runtime-features"],
  state: ["imageSettings"],
  runtimes: ["deno"],
  summary:
    "Image files resized, cropped and converted to WebP, AVIF, JPEG or PNG on read, once per variant, in a worker with limits.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const storage = deps.traits["storage"];
    const features = deps.traits["runtime-features"];
    let settings: ImageSettings = imageSettings();
    let transform = inWorker;
    const contents = (): { current(): ContentStore; of(file: Doc): ContentStore } =>
      storage.contents();

    // ── Places in this process ─────────────────────────────────────────────
    let running = 0;
    const waiting: Array<() => void> = [];
    const slot = async <T>(work: () => Promise<T>): Promise<T> => {
      if (running >= settings.concurrency) {
        if (waiting.length >= settings.concurrency * QUEUE_PER_SLOT) throw busy();
        await new Promise<void>((r) => waiting.push(r));
      } else running++;
      try {
        return await work();
      } finally {
        // The place goes to the next one as it is; without one, it is free.
        const next = waiting.shift();
        if (next) next();
        else running--;
      }
    };

    const find = async (key: string): Promise<Doc | null> =>
      (await db.find(VARIANT_CLASS, { key }, { limit: 1 }))[0] ?? null;

    const make = async (
      file: Doc,
      from: SourceType,
      params: ImageParams,
      read: () => Promise<Uint8Array | null>,
    ): Promise<Doc> => {
      const bytes = await read();
      if (!bytes) throw new ZenithError(101, "file not found", 404);
      if (sniffType(bytes.subarray(0, 512)) !== from) {
        throw unreadable("The file is not the image it says it is.");
      }
      const to = params.to ?? (from === "image/gif" ? "image/png" : from);
      const result = await transform({
        ...params,
        // A copy the worker keeps: the buffer is transferred, not cloned.
        bytes: new Uint8Array(bytes),
        from,
        to,
        maxPixels: settings.maxPixels,
      }, settings.timeoutSeconds * 1000);
      if ("error" in result) {
        console.warn(`[Images] ${file.objectId}: ${result.detail}`);
        throw unreadable(result.error);
      }
      // A customer's image keeps its variants in the customer's bucket.
      const store = file.store === "tenant" ? contents().of(file) : contents().current();
      const storageKey = crypto.randomUUID();
      await store.put(storageKey, new Blob([result.bytes]).stream(), to, result.bytes.byteLength);
      return {
        storageKey,
        ...recordedIn(store),
        ...(file.tenantId ? { tenantId: file.tenantId } : {}),
        contentType: to,
        size: result.bytes.byteLength,
      };
    };

    const drop = (made: Doc) =>
      contents().of(made).remove(made.storageKey).catch((e) =>
        console.warn(`[Images] A variant's content stays in the storage: ${(e as Error).message}`)
      );

    /** The variant's record, made by this process or by whoever got there first. */
    const obtain = async (
      file: Doc,
      from: SourceType,
      params: ImageParams,
      query: string,
      read: () => Promise<Uint8Array | null>,
    ): Promise<Doc> => {
      const key = `${file.objectId}?${query}`;
      const leaseMs = settings.timeoutSeconds * 1000 + LEASE_EXTRA_MS;
      const giveUp = Date.now() + leaseMs;
      for (;;) {
        const now = Date.now();
        const known = await find(key);
        if (known?.status === "ready") return known;
        if (known?.status === "failed" && known.leaseUntil > now) throw unreadable(known.error);
        const mine = { status: "pending", lease: crypto.randomUUID(), leaseUntil: now + leaseMs };
        let id: string | undefined;
        if (!known) {
          if (await db.count(VARIANT_CLASS, { fileId: file.objectId }) >= settings.maxVariants) {
            throw ZenithErrors.invalidRequest(
              `This file already has ${settings.maxVariants} variants: ask for one of them.`,
            );
          }
          try {
            id = (await db.create(VARIANT_CLASS, {
              key,
              fileId: file.objectId,
              query,
              ...(file.tenantId ? { tenantId: file.tenantId } : {}),
              ...mine,
            })).objectId;
          } catch (e) {
            if ((e as { code?: unknown }).code !== 11000) throw e;
          }
        } else if (
          known.leaseUntil <= now &&
          await db.updateIf(
            VARIANT_CLASS,
            known.objectId,
            { lease: known.lease, leaseUntil: known.leaseUntil },
            mine,
          )
        ) id = known.objectId;
        if (id) return await work(id, mine.lease);
        if (now >= giveUp) throw busy();
        await new Promise((r) => setTimeout(r, 200));
      }

      async function work(id: string, lease: string): Promise<Doc> {
        let made: Doc;
        try {
          made = await slot(() => make(file, from, params, read));
        } catch (e) {
          // What the image itself cannot do is remembered; a busy server or a failing storage is not.
          if (e instanceof ZenithError && e.httpStatus === 422) {
            await db.updateIf(VARIANT_CLASS, id, { lease }, {
              status: "failed",
              error: e.message,
              leaseUntil: Date.now() + FAILED_MS,
            });
          } else await db.delete(VARIANT_CLASS, id);
          throw e;
        }
        const kept = await db.updateIf(VARIANT_CLASS, id, { lease }, { ...made, status: "ready" });
        // Deleted meanwhile, or taken over after a very long time: nobody would find this content again.
        if (!kept || !(await db.read("_File", file.objectId))) {
          await drop(made);
          if (kept) await db.delete(VARIANT_CLASS, id);
          const other = await find(key);
          if (other?.status === "ready") return other;
          throw new ZenithError(101, "file not found", 404);
        }
        return { ...made, createdAt: new Date().toISOString() };
      }
    };

    const images: FileImages = {
      variant: async (query, file, read) => {
        const params = features?.isEnabled && !features.isEnabled("images")
          ? null
          : imageParams(query, settings);
        if (!params) return { file, canonical: true };
        const type = String(file.contentType ?? "").toLowerCase() as SourceType;
        if (!SOURCE_TYPES.includes(type)) {
          throw ZenithErrors.invalidRequest(
            "Only JPEG, PNG, WebP, AVIF and GIF files can be transformed.",
          );
        }
        if (Number(file.size) > settings.maxInputBytes) {
          throw unreadable(`The image is larger than ${settings.maxInputBytes} bytes.`);
        }
        const asked = new URLSearchParams(query);
        for (const own of ["expires", "sig", "appId"]) asked.delete(own);
        const canonical = canonicalQuery(params, settings);
        return {
          file: await obtain(file, type, params, canonical, read),
          canonical: asked.toString() === canonical,
        };
      },

      queries: async (file) =>
        (await db.find(VARIANT_CLASS, { fileId: file.objectId }, { limit: settings.maxVariants }))
          .map((v: Doc) => v.query),

      forget: async (file) => {
        for (;;) {
          const rows: Doc[] = await db.find(VARIANT_CLASS, { fileId: file.objectId }, {
            limit: 100,
          });
          if (!rows.length) return;
          for (const v of rows) {
            if (v.storageKey) {
              await contents().of(v).remove(v.storageKey).catch((e) => {
                if (v.store !== "tenant") throw e;
                console.warn(`[Images] A variant stays in a bucket: ${(e as Error).message}`);
              });
            }
            await db.delete(VARIANT_CLASS, v.objectId);
          }
        }
      },
    };
    storage.useImages(images);

    return {
      images: {
        ...images,
        /** Reads the `images` configuration (createZenithApp, at boot); throws if it is invalid. */
        configure: (config: ImagesConfig = {}, over: { transform?: Transform } = {}) => {
          settings = imageSettings(config);
          transform = over.transform ?? inWorker;
        },
        startBackground: () =>
          ensureIndexes(db, "images", [
            [VARIANT_CLASS, { key: 1 }, { unique: true }],
            [VARIANT_CLASS, { fileId: 1 }],
          ]),
      },
    };
  },
});
