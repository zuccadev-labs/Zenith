/**
 * File contents in a store of objects that takes them in parts, as S3 does: what the project's bucket
 * (adapters/storage/s3-content.ts) and each customer's own (adapters/storage/engine-storage.adapter.ts) have in common.
 *
 * @module
 */
import {
  blocksOf,
  blocksUntilCut,
  bytesOf,
  type ContentStore,
  ContentStoreError,
  plainKeys,
} from "./content-store.ts";

/** What a store of objects does. Every failure is a {@link ContentStoreError}. */
export interface ObjectCalls {
  putObject(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** Begins an object that arrives in parts, and answers its id. */
  createUpload(key: string, contentType: string): Promise<string>;
  /** Stores a part, counted from 1, and answers its etag. */
  uploadPart(key: string, id: string, part: number, body: Uint8Array): Promise<string>;
  completeUpload(key: string, id: string, etags: string[]): Promise<void>;
  /** One that does not exist is not an error. */
  abortUpload(key: string, id: string): Promise<void>;
  size: ContentStore["size"];
  read: ContentStore["read"];
  remove: ContentStore["remove"];
}

const MIB = 1024 * 1024;
/** A part, and the most a stored file holds in memory. S3 takes 5 MiB at least, and the same size in all but the last. */
const PART_BYTES = 8 * MIB;
/** S3's limit of parts in one object. */
const MAX_PARTS = 10_000;

/** The size of each part of an object of up to `maxBytes`. */
export const partSize = (maxBytes: number): number =>
  Math.max(PART_BYTES, Math.ceil(maxBytes / MAX_PARTS / MIB) * MIB);

const tailOf = (key: string) => `${key}.tail`;

/** `first` and then `body`. */
function after(first: Uint8Array, body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let sent = first.byteLength === 0;
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      if (!sent) {
        sent = true;
        return c.enqueue(first);
      }
      const { done, value } = await reader.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel: (why) => reader.cancel(why),
  }, { highWaterMark: 0 });
}

/** `calls` as a place for file contents. */
export function objectStore(kind: ContentStore["kind"], calls: ObjectCalls): ContentStore {
  const { putObject, createUpload, uploadPart, completeUpload, abortUpload, size, read, remove } =
    calls;

  const putParts = async (
    key: string,
    first: Uint8Array,
    rest: AsyncGenerator<Uint8Array>,
    contentType: string,
  ): Promise<number> => {
    const id = await createUpload(key, contentType);
    const etags: string[] = [];
    let size = 0;
    const add = async (block: Uint8Array) => {
      etags.push(await uploadPart(key, id, etags.length + 1, block));
      size += block.byteLength;
    };
    try {
      await add(first);
      for await (const block of rest) await add(block);
      await completeUpload(key, id, etags);
    } catch (e) {
      await abortUpload(key, id).catch((err) =>
        console.warn(`[Files] ${(err as Error).message}: the bucket keeps its parts`)
      );
      throw e;
    }
    return size;
  };

  return plainKeys({
    kind,
    async put(key, body, contentType, maxBytes) {
      const part = partSize(maxBytes);
      const blocks = blocksOf(body, part);
      const first = (await blocks.next()).value ?? new Uint8Array(0);
      if (first.byteLength === part) return await putParts(key, first, blocks, contentType);
      await putObject(key, first, contentType);
      return first.byteLength;
    },
    size,
    read,
    remove,
    pieces: {
      async start(key, contentType, length) {
        const id = await createUpload(key, contentType);
        return {
          offset: 0,
          state: { id, contentType, part: partSize(length), etags: [], tail: 0 },
        };
      },
      // S3 takes no part under 5 MiB but the last one, and a request may stop anywhere: what does not fill a part waits
      // in an object of its own (`<key>.tail`) and goes before what the next request brings.
      async append(key, from, length, body, save) {
        const { id, contentType, part } = from.state;
        let etags: string[] = from.state.etags;
        let safe = from.offset - from.state.tail; // where the parts end
        const kept = from.state.tail ? await read(tailOf(key), 0, from.state.tail) : null;
        if (from.state.tail && !kept) throw new ContentStoreError("an upload: its tail is missing");
        const before = kept ? await bytesOf(kept) : new Uint8Array(0);
        const { blocks, failure: cut } = blocksUntilCut(after(before, body), part);
        for await (const block of blocks) {
          const offset = safe + block.byteLength;
          if (offset <= from.offset && offset < length) break; // nothing new arrived
          if (block.byteLength === part || offset === length) {
            etags = [...etags, await uploadPart(key, id, etags.length + 1, block)];
            safe = offset;
            await save({ offset, state: { id, contentType, part, etags, tail: 0 } });
          } else {
            await putObject(tailOf(key), block, "application/octet-stream");
            await save({ offset, state: { id, contentType, part, etags, tail: block.byteLength } });
          }
        }
        cut();
      },
      async finish(key, state, length) {
        if (length === 0) {
          await putObject(key, new Uint8Array(0), state.contentType);
          await abortUpload(key, state.id);
        } else {
          await completeUpload(key, state.id, state.etags).catch(async (e) => {
            // Finished already, by a replica that stopped before saying so.
            if (await size(key) !== length) throw e;
          });
        }
        await remove(tailOf(key));
      },
      async abort(key, state) {
        await abortUpload(key, state.id);
        await remove(tailOf(key));
        await remove(key);
      },
    },
  });
}
