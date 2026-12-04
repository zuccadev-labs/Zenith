/**
 * @module @zenith/adapters/cache/resp-cache
 *
 * The external backend of the cache piece: Redis or LuxDB over RESP (`resp-client.ts`), selected by the
 * app's `cacheURI` (`REDIS_URI` in the multi-app server).
 *
 * - **Keys** live under a prefix per app (`zenith:<appId>:`), so several apps can share one server and
 *   `clear()` only empties this app's keys (SCAN + DEL, never FLUSHALL).
 * - **Values** are JSON; the TTL is `SET … PX`, as the in-memory cache (5 minutes by default).
 * - **Tags** are sets of keys (`…t:<tag>`), kept at least as long as the longest TTL written under them;
 *   invalidating a tag deletes its keys and the set.
 */
import { RespClient, type RespClientOptions, type RespValue } from "./resp-client.ts";

/** What the cache trait needs from an external backend. */
export interface CacheBackend {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, options?: { ttlMs?: number; tags?: string[] }): Promise<void>;
  delete(key: string): Promise<boolean>;
  invalidateByTag(tag: string): Promise<number>;
  clear(): Promise<void>;
  /** A round trip to the server (readiness). */
  ping(): Promise<void>;
  close(): void;
}

export const DEFAULT_CACHE_TTL_MS = 300_000;

/** A cache backend on a RESP client; keys under `prefix`. */
export function createRespCacheAdapter(client: RespClient, prefix: string): CacheBackend {
  const k = (key: string) => `${prefix}k:${key}`;
  const t = (tag: string) => `${prefix}t:${tag}`;
  return {
    async get(key) {
      const raw = await client.get(k(key));
      if (raw === null) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    },
    async set(key, value, options = {}) {
      const ttl = options.ttlMs && options.ttlMs > 0 ? options.ttlMs : DEFAULT_CACHE_TTL_MS;
      await client.set(k(key), JSON.stringify(value ?? null), ttl);
      for (const tag of options.tags ?? []) {
        await client.command("SADD", t(tag), key);
        const left = await client.command("PTTL", t(tag)) as number;
        if (left < ttl) await client.command("PEXPIRE", t(tag), ttl);
      }
    },
    async delete(key) {
      return (await client.del(k(key))) > 0;
    },
    async invalidateByTag(tag) {
      const members = (await client.command("SMEMBERS", t(tag)) ?? []) as string[];
      const removed = members.length ? await client.del(...members.map(k)) : 0;
      await client.del(t(tag));
      return removed;
    },
    async clear() {
      let cursor = "0";
      do {
        const [next, keys] = await client.command(
          "SCAN",
          cursor,
          "MATCH",
          `${prefix}*`,
          "COUNT",
          500,
        ) as [string, RespValue[]];
        if (keys.length) await client.del(...(keys as string[]));
        cursor = next;
      } while (cursor !== "0");
    },
    async ping() {
      await client.ping();
    },
    close() {
      client.close();
    },
  };
}

/**
 * Connects to the cache server at `uri` and checks it answers (AUTH, SELECT and PING). Throws when it
 * cannot; the caller decides whether that stops the boot.
 */
export async function connectRespCache(
  uri: string,
  options: { appId: string } & RespClientOptions,
): Promise<CacheBackend> {
  const client = new RespClient(uri, options);
  try {
    await client.connect();
  } catch (e) {
    client.close();
    throw e;
  }
  return createRespCacheAdapter(client, `zenith:${options.appId}:`);
}
