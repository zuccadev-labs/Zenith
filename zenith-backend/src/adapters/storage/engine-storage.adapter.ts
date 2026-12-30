/**
 * File contents in a customer's own bucket, through syncbin's engine-storage: the address and the key go with each call
 * and nothing is stored in the engine. It resolves the address itself and connects only to public ones, so what a
 * customer writes cannot reach this server's network. It works with files, so each block passes through a temporary one.
 */
import type { Feature } from "@zuccadev-labs/syncbin-ffi";
import { type ContentStore, ContentStoreError } from "../../traits/storage/content-store.ts";
import { objectStore } from "../../traits/storage/object-store.ts";

/** A customer's bucket and its key, as engine-storage's `connection` takes it. */
export interface EngineStorageConnection {
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `https://host[:port]`; without it, AWS S3. */
  endpoint?: string;
  region?: string;
  pathStyle?: boolean;
  /** The operator's, never a customer's: see {@link engineStorageStore}. */
  prefix?: string;
  allowHosts?: string[];
}

export type StorageEngine = Pick<Feature, "callAsync">;

/** A customer's bucket did not do what was asked; `reason`, the engine's word for why. */
export class TenantStoreError extends ContentStoreError {
  constructor(message: string, readonly reason?: string) {
    super(message);
  }
}

/**
 * Calls at once. Each holds one of Deno's blocking threads (32, shared with files, DNS and engine-llm) until the bucket
 * answers; past them a call waits, and past the ones waiting it is refused.
 */
const MAX_AT_ONCE = 12;
const MAX_PER_TENANT = 4;
const MAX_WAITING = 500;
/** Seconds the engine gives each call: a block, never a whole file. */
const TIMEOUT_SECONDS = 120;
/** What a download brings at a time, and the most it holds in memory. */
const READ_BYTES = 4 * 1024 * 1024;

const running = new Map<string, number>();
const waiting: Array<{ tenantId: string; start: () => void }> = [];
let total = 0;

const fits = (tenantId: string) =>
  total < MAX_AT_ONCE && (running.get(tenantId) ?? 0) < MAX_PER_TENANT;
const enter = (tenantId: string) => {
  total++;
  running.set(tenantId, (running.get(tenantId) ?? 0) + 1);
};
const leave = (tenantId: string) => {
  total--;
  const left = running.get(tenantId)! - 1;
  if (left) running.set(tenantId, left);
  else running.delete(tenantId);
  const next = waiting.findIndex((w) => fits(w.tenantId));
  if (next < 0) return;
  const [w] = waiting.splice(next, 1);
  enter(w.tenantId);
  w.start();
};

async function inPlace<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
  if (fits(tenantId)) enter(tenantId);
  else {
    if (waiting.length >= MAX_WAITING) {
      throw new TenantStoreError("too many calls to customers' buckets are waiting");
    }
    await new Promise<void>((start) => waiting.push({ tenantId, start }));
  }
  try {
    return await work();
  } finally {
    leave(tenantId);
  }
}

/** Runs `work` with a file of its own that is gone afterwards. */
async function withFile<T>(work: (path: string) => Promise<T>): Promise<T> {
  const path = await Deno.makeTempFile({ prefix: "zenith-bucket-" });
  try {
    return await work(path);
  } finally {
    await Deno.remove(path).catch(() => {});
  }
}

/** The bucket of `tenantId`. Its keys go under `prefix` and the customer's id. */
export function engineStorageStore(
  engine: StorageEngine,
  tenantId: string,
  connect: () => Promise<EngineStorageConnection>,
): ContentStore {
  const call = async <T>(op: string, args: Record<string, unknown>): Promise<T> => {
    const connection = await connect();
    try {
      return await inPlace(tenantId, () =>
        engine.callAsync<T>(op, {
          connection,
          scope: tenantId,
          timeoutSeconds: TIMEOUT_SECONDS,
          ...args,
        }));
    } catch (e) {
      if (e instanceof ContentStoreError) throw e;
      const said = (e instanceof Error ? e.message : String(e))
        .replaceAll(connection.secretAccessKey, "***").slice(0, 300);
      throw new TenantStoreError(
        `the bucket of customer ${tenantId}, ${op}: ${said}`,
        /^([a-z_]+):/.exec(said)?.[1],
      );
    }
  };
  const orMissing = <T>(e: unknown, value: T): T => {
    if (e instanceof TenantStoreError && e.reason === "not_found") return value;
    throw e;
  };
  /** Null when the object does not exist. */
  const block = (key: string, offset: number, length: number): Promise<Uint8Array | null> =>
    withFile(async (file) => {
      await call("download", { key, file, offset, length, overwrite: true });
      const bytes = await Deno.readFile(file);
      if (bytes.byteLength !== length) {
        throw new TenantStoreError(`the bucket of customer ${tenantId}: a content is cut short`);
      }
      return bytes;
    }).catch((e) => orMissing(e, null));

  return objectStore("tenant", {
    putObject: (key, body, contentType) =>
      withFile(async (file) => {
        await Deno.writeFile(file, body);
        await call("upload", { key, file, contentType, overwrite: true });
      }),
    createUpload: async (key, contentType) =>
      (await call<{ uploadId: string }>("multipart.start", { key, contentType })).uploadId,
    uploadPart: (key, uploadId, part, body) =>
      withFile(async (file) => {
        await Deno.writeFile(file, body);
        return (await call<{ etag: string }>("multipart.part", { key, uploadId, part, file })).etag;
      }),
    completeUpload: async (key, uploadId, etags) => {
      const parts = etags.map((etag, i) => ({ part: i + 1, etag }));
      await call("multipart.complete", { key, uploadId, parts, overwrite: true });
    },
    abortUpload: async (key, uploadId) => {
      await call("multipart.abort", { key, uploadId }).catch((e) => orMissing(e, null));
    },
    size: async (key) =>
      await call<{ size: number }>("head", { key }).then((r) => r.size, (e) => orMissing(e, null)),
    async read(key, start, length) {
      if (length === 0) return new Blob([]).stream();
      const end = start + length;
      let at = start;
      const next = () => block(key, at, Math.min(READ_BYTES, end - at));
      // Asked for now: one that does not exist is known before the answer starts.
      let ready = await next();
      if (!ready) return null;
      return new ReadableStream<Uint8Array>({
        async pull(c) {
          const bytes = ready ?? await next();
          ready = null;
          if (!bytes) throw new TenantStoreError("a content went away while it was read");
          c.enqueue(bytes);
          at += bytes.byteLength;
          if (at === end) c.close();
        },
      }, { highWaterMark: 0 });
    },
    async remove(key) {
      const { failed } = await call<{ failed: Array<{ code: string }> }>("delete", { keys: [key] });
      if (failed.length) {
        throw new TenantStoreError(
          `the bucket of customer ${tenantId}, delete: ${failed[0].code}`,
          failed[0].code,
        );
      }
    },
  });
}
