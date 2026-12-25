/**
 * The encryption of the files of a backup (`zen backup`): AES-256-GCM, the engine's own encryption at rest, in blocks,
 * so a file of any size goes through without being held in memory.
 *
 * A file is a run of blocks, each `length (4 bytes, big endian) ‖ iv ‖ ciphertext`. The name of the file, the place of
 * the block and whether it is the last one are authenticated with it: a block cannot be moved, repeated, taken from
 * another file or cut from the end without the decryption failing.
 *
 * @example
 * ```ts
 * import { openBlocks, sealBlocks } from "@zuccadev-labs/zenith/backup";
 *
 * const key = Deno.env.get("ZENITH_BACKUP_KEY")!;
 * const sealed = sealBlocks(key, file.readable, "data/00001");
 * for await (const bytes of openBlocks(key, sealed, "data/00001")) await out.write(bytes);
 * ```
 *
 * @module
 */
import { sealBytes, unsealBytes } from "../../core/crypto.ts";

const BLOCK = 1024 * 1024;
/** What AES-GCM adds to a block: the iv and the tag. */
const OVERHEAD = 12 + 16;

/** A backup key shorter than this is refused: it is used as it is, without a slow derivation that would cover for it. */
export const MIN_BACKUP_KEY = 32;

const contextOf = (name: string, i: number, last: boolean) =>
  `zenith-backup|${name}|${i}|${last ? "last" : "more"}`;

/** Takes `n` bytes at a time from what arrives; fewer only at the end. */
function chunker(source: AsyncIterable<Uint8Array>) {
  const it = source[Symbol.asyncIterator]();
  let held: Uint8Array[] = [];
  let size = 0;
  return {
    take: async (n: number): Promise<Uint8Array> => {
      while (size < n) {
        const { done, value } = await it.next();
        if (done) break;
        held.push(value);
        size += value.byteLength;
      }
      const out = new Uint8Array(Math.min(n, size));
      let at = 0;
      while (at < out.byteLength) {
        const piece = held[0].subarray(0, out.byteLength - at);
        out.set(piece, at);
        at += piece.byteLength;
        if (piece.byteLength === held[0].byteLength) held.shift();
        else held[0] = held[0].subarray(piece.byteLength);
      }
      size -= out.byteLength;
      if (!size) held = [];
      return out;
    },
    close: async () => void await it.return?.(),
  };
}

/**
 * Encrypts `source`, block by block.
 *
 * @param secret The key: {@link MIN_BACKUP_KEY} characters or more, random.
 * @param source The bytes to encrypt.
 * @param name What {@link openBlocks} must be given to open them again.
 */
export async function* sealBlocks(
  secret: string,
  source: AsyncIterable<Uint8Array>,
  name: string,
): AsyncGenerator<Uint8Array> {
  const from = chunker(source);
  try {
    let block = await from.take(BLOCK);
    for (let i = 0;; i++) {
      const next = await from.take(BLOCK);
      const last = !next.byteLength;
      const sealed = await sealBytes(secret, block, contextOf(name, i, last));
      const out = new Uint8Array(4 + sealed.byteLength);
      new DataView(out.buffer).setUint32(0, sealed.byteLength);
      out.set(sealed, 4);
      yield out;
      if (last) return;
      block = next;
    }
  } finally {
    await from.close();
  }
}

/**
 * Decrypts what {@link sealBlocks} made. Throws if the key or the name are others, or if the content was changed or
 * cut; the blocks given before the error are good.
 *
 * @param secret The key they were encrypted with.
 * @param source The encrypted bytes.
 * @param name The name they were encrypted with.
 */
export async function* openBlocks(
  secret: string,
  source: AsyncIterable<Uint8Array>,
  name: string,
): AsyncGenerator<Uint8Array> {
  const from = chunker(source);
  const broken = () => new Error(`${name}: wrong key, or the file was changed or cut.`);
  try {
    let head = await from.take(4);
    for (let i = 0;; i++) {
      if (head.byteLength !== 4) throw broken();
      const length = new DataView(head.buffer).getUint32(0);
      if (length < OVERHEAD || length > BLOCK + OVERHEAD) throw broken();
      const sealed = await from.take(length);
      head = await from.take(4);
      const last = !head.byteLength;
      let block: Uint8Array;
      try {
        block = await unsealBytes(secret, sealed, contextOf(name, i, last));
      } catch {
        throw broken();
      }
      yield block;
      if (last) return;
    }
  } finally {
    await from.close();
  }
}
