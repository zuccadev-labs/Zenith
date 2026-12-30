/**
 * Where the content of a `_File` is: a directory, a bucket of any S3 server (adapters/storage/s3-content.ts), or the
 * bucket of the customer it belongs to (tenant-connections.ts).
 * Content is written once, under a key of its own, and never changed. Everything here streams: no call holds a whole
 * file in memory.
 *
 * @module
 */

/** One place that keeps file contents. */
export interface ContentStore {
  /** What a `_File` records in `store`, so that each file is read from where it was written. */
  readonly kind: "disk" | "s3" | "tenant";
  /**
   * Stores `body` under `key` and answers its size. If it fails, or `body` does, nothing is left behind.
   * @param maxBytes The most `body` can hold: whoever builds the stream enforces it.
   */
  put(
    key: string,
    body: ReadableStream<Uint8Array>,
    contentType: string,
    maxBytes: number,
  ): Promise<number>;
  /** The size of `key`, or null if it does not exist. */
  size(key: string): Promise<number | null>;
  /** `length` bytes of `key` from `start`, or null if it does not exist. */
  read(key: string, start: number, length: number): Promise<ReadableStream<Uint8Array> | null>;
  /** Deletes `key`; one that does not exist is not an error. */
  remove(key: string): Promise<void>;
  /** Contents that arrive in several requests (resumable.ts). */
  readonly pieces: PieceStore;
}

/** How far a content that arrives in pieces got: what the database keeps, so that any replica goes on with it. */
export interface Progress {
  readonly offset: number;
  /** What the store needs to go on; only the store reads it. */
  // deno-lint-ignore no-explicit-any
  readonly state: Record<string, any>;
}

/** Contents written in several requests, maybe by several replicas, one at a time. */
export interface PieceStore {
  /** Prepares a content of exactly `length` bytes. */
  start(key: string, contentType: string, length: number): Promise<Progress>;
  /**
   * Adds `body` after `from.offset`. `save` runs after each block is safe in the store. If `body` fails, what arrived
   * is stored and saved first, and then the error is thrown.
   */
  append(
    key: string,
    from: Progress,
    length: number,
    body: ReadableStream<Uint8Array>,
    save: (p: Progress) => Promise<void>,
  ): Promise<void>;
  /** Makes a content whose bytes have all arrived readable under `key`. Repeating it does no harm. */
  finish(key: string, state: Progress["state"], length: number): Promise<void>;
  /** Drops an unfinished content. Repeating it does no harm. */
  abort(key: string, state: Progress["state"]): Promise<void>;
}

/** What the record of a content says about where it is, to find it again. */
export const recordedIn = ({ kind }: ContentStore): { store?: "s3" | "tenant" } =>
  kind === "disk" ? {} : { store: kind };

/** The storage did not do what was asked. The message is for the log: it names no credential. */
export class ContentStoreError extends Error {}

/**
 * `store` for plain keys only. The key of a file comes from its `_File` record, which the master key can write: one with
 * a path in it would reach what is not a content. It answers as a content that does not exist.
 */
export function plainKeys(store: ContentStore): ContentStore {
  // `.mp4` is of the recorder of the calls, which puts it to what it writes.
  const plain = (key: string) => /^[A-Za-z0-9_-]+(\.mp4)?$/.test(key);
  const no = () =>
    Promise.reject(new ContentStoreError("the key of a content is not a plain name"));
  const { pieces } = store;
  return {
    kind: store.kind,
    put: (key, ...rest) => plain(key) ? store.put(key, ...rest) : no(),
    size: (key) => plain(key) ? store.size(key) : Promise.resolve(null),
    read: (key, ...rest) => plain(key) ? store.read(key, ...rest) : Promise.resolve(null),
    remove: (key) => plain(key) ? store.remove(key) : Promise.resolve(),
    pieces: {
      start: (key, ...rest) => plain(key) ? pieces.start(key, ...rest) : no(),
      append: (key, ...rest) => plain(key) ? pieces.append(key, ...rest) : no(),
      finish: (key, ...rest) => plain(key) ? pieces.finish(key, ...rest) : no(),
      abort: (key, ...rest) => plain(key) ? pieces.abort(key, ...rest) : Promise.resolve(),
    },
  };
}

const CHUNK = 64 * 1024;
/**
 * What an upload holds in memory before each write. Smaller writes are far slower: Deno 2.9.8 reads a chunked request
 * body at about 1 MB/s when a file write is awaited after every chunk, and at full speed from 4 MiB.
 */
const WRITE_BYTES = 4 * 1024 * 1024;

/** Contents as files of a directory, read again on each call (`ZENITH_FILES_DIR` may change between tests). */
export function diskStore(dir: () => string): ContentStore {
  const path = (key: string) => `${dir()}/${key}`;
  const sizeOf = async (key: string): Promise<number | null> => {
    try {
      const info = await Deno.stat(path(key));
      return info.isFile ? info.size : null;
    } catch {
      return null;
    }
  };
  const remove = async (key: string): Promise<void> => {
    await Deno.remove(path(key)).catch((e) => {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    });
  };
  return plainKeys({
    kind: "disk",
    async put(key, body) {
      await Deno.mkdir(dir(), { recursive: true });
      let size = 0;
      const file = await Deno.open(path(key), { write: true, createNew: true });
      try {
        for await (const block of blocksOf(body, WRITE_BYTES)) {
          for (let at = 0; at < block.byteLength;) at += await file.write(block.subarray(at));
          size += block.byteLength;
        }
        file.close();
      } catch (e) {
        file.close();
        await Deno.remove(path(key)).catch(() => {});
        throw e;
      }
      return size;
    },
    size: sizeOf,
    async read(key, start, length) {
      if (await sizeOf(key) === null) return null;
      // Opened by the first pull: a response nobody reads leaves no open file.
      let file: Deno.FsFile | undefined;
      let left = length;
      const close = () => {
        file?.close();
        file = undefined;
      };
      return new ReadableStream<Uint8Array>({
        async pull(c) {
          try {
            if (left > 0 && !file) {
              file = await Deno.open(path(key), { read: true });
              await file.seek(start, Deno.SeekMode.Start);
            }
            if (left > 0) {
              const chunk = new Uint8Array(Math.min(CHUNK, left));
              const n = await file!.read(chunk);
              if (n === null) throw new Error("the file is shorter than its size");
              left -= n;
              c.enqueue(chunk.subarray(0, n));
            }
            if (left === 0) {
              close();
              c.close();
            }
          } catch (e) {
            close();
            c.error(e);
          }
        },
        cancel: close,
      }, { highWaterMark: 0 });
    },
    remove,
    pieces: {
      async start(key) {
        await Deno.mkdir(dir(), { recursive: true });
        (await Deno.open(path(key), { write: true, createNew: true })).close();
        return { offset: 0, state: {} };
      },
      async append(key, from, _length, body, save) {
        // Shorter than what was saved: another replica wrote it to a directory of its own.
        if ((await sizeOf(key) ?? -1) < from.offset) {
          throw new ContentStoreError("part of an upload is not in this replica's directory");
        }
        using file = await Deno.open(path(key), { write: true });
        await file.seek(from.offset, Deno.SeekMode.Start);
        let offset = from.offset;
        const { blocks, failure } = blocksUntilCut(body, WRITE_BYTES);
        for await (const block of blocks) {
          for (let at = 0; at < block.byteLength;) at += await file.write(block.subarray(at));
          // The database must never count bytes a power cut could still take away.
          await file.syncData();
          offset += block.byteLength;
          await save({ offset, state: {} });
        }
        failure();
      },
      async finish(key, _state, length) {
        if ((await sizeOf(key) ?? -1) < length) {
          throw new ContentStoreError("part of an upload is not in this replica's directory");
        }
        await Deno.truncate(path(key), length);
      },
      abort: remove,
    },
  });
}

/** `blocksOf` that, when `body` fails, still gives what arrived before; `failure()` then throws the error. */
export function blocksUntilCut(
  body: ReadableStream<Uint8Array>,
  size: number,
): { blocks: AsyncGenerator<Uint8Array>; failure: () => void } {
  let cut: { error: unknown } | undefined;
  const reader = body.getReader();
  const tolerant = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const { done, value } = await reader.read();
        if (done) c.close();
        else c.enqueue(value);
      } catch (error) {
        cut = { error };
        c.close();
      }
    },
    cancel: (why) => reader.cancel(why),
  }, { highWaterMark: 0 });
  return {
    blocks: blocksOf(tolerant, size),
    failure: () => {
      if (cut) throw cut.error;
    },
  };
}

/** Bytes already in memory, as a stream. */
export const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(c) {
      if (bytes.byteLength) c.enqueue(bytes);
      c.close();
    },
  });

/** A whole stream in memory, for content known to be small. */
export const bytesOf = async (body: ReadableStream<Uint8Array>): Promise<Uint8Array> =>
  new Uint8Array(await new Response(body as ReadableStream<Uint8Array<ArrayBuffer>>).arrayBuffer());

/** Cuts a stream into blocks of exactly `size` bytes, except the last one, which is shorter (or empty: none). */
export async function* blocksOf(
  body: ReadableStream<Uint8Array>,
  size: number,
): AsyncGenerator<Uint8Array> {
  let pending: Uint8Array[] = [];
  let used = 0;
  const take = () => {
    const block = new Uint8Array(used);
    let at = 0;
    for (const p of pending) {
      block.set(p, at);
      at += p.byteLength;
    }
    pending = [];
    used = 0;
    return block;
  };
  for await (const chunk of body) {
    for (let at = 0; at < chunk.byteLength;) {
      const piece = chunk.subarray(at, at + size - used);
      pending.push(piece);
      used += piece.byteLength;
      at += piece.byteLength;
      if (used === size) yield take();
    }
  }
  if (used) yield take();
}
