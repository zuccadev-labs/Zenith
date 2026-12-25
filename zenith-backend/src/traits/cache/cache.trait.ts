// deno-lint-ignore-file no-unused-vars
/**
 * Cache facade: an in-memory cache with TTL expiry and tag-based invalidation, or Redis/LuxDB (RESP) when the
 * app sets `cacheURI` (`REDIS_URI` in the multi-app server).
 */
import { describeAnswers, object } from "../../core/openapi-body.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { errRes } from "../../core/trait-utils.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  type CacheBackend,
  connectRespCache,
  DEFAULT_CACHE_TTL_MS,
} from "../../adapters/cache/resp-cache.adapter.ts";
import { redactRespUrl } from "../../adapters/cache/resp-client.ts";

/**
 * The boot step of the cache: with a `cacheURI`, connect to it and use it. If the server cannot be reached,
 * production stops the boot (the operator asked for a shared cache; replicas with private in-memory caches
 * would serve stale entries the others invalidated); development warns and stays in memory.
 */
export async function connectCache(
  cache: { useAdapter(a: CacheBackend | null): void },
  uri: string | undefined,
  options: {
    appId: string;
    production: boolean;
    warn?: (m: string) => void;
    connect?: typeof connectRespCache;
  },
): Promise<"external" | "memory"> {
  if (!uri) return "memory";
  const warn = options.warn ?? console.warn;
  try {
    const adapter = await (options.connect ?? connectRespCache)(uri, { appId: options.appId });
    cache.useAdapter(adapter);
    return "external";
  } catch (e) {
    const why = `${redactRespUrl(uri)}: ${(e as Error).message}`;
    if (options.production) {
      throw new Error(
        `[Cache] The cache server is unreachable (${why}). Fix REDIS_URI/cacheURI or unset it to use the ` +
          "in-memory cache.",
      );
    }
    warn(
      `[Cache] The cache server is unreachable (${why}); using the in-memory cache (development).`,
    );
    return "memory";
  }
}

/**
 * Cache trait: an in-memory cache, or an external Redis/LuxDB backend once {@link connectCache} sets one,
 * with TTL expiry and tag-based invalidation, exposed as `cache` and over `/cache/:key`. With the external
 * backend, a failed read is a miss and a failed write is skipped (logged): the cache never breaks a request.
 *
 * @barrits-trait ZenithCache
 * @barrits-summary ZenithCache
 * @barrits-provides cache-routes, cache, cacheManager
 * @barrits-consumes
 * @barrits-state store, adapter
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const CacheTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCache",
  provides: ["cache-routes", "cache", "cacheManager"],
  consumes: [],
  state: ["store", "adapter"],
  runtimes: ["deno"],
  summary:
    "Cache with TTL expiry and tag-based invalidation: in memory, or Redis/LuxDB over RESP when the app sets cacheURI (REDIS_URI).",
  create: (deps: Record<string, any>) => {
    const warn = (m: string) => console.warn(`[Cache] ${m}`);
    const traitApi: any = {
      store: new Map<string, { value: any; expiresAt: number; tags: string[] }>(),
      adapter: null as CacheBackend | null,

      /** Sets (or, with null, removes) the external backend. The previous one is closed. */
      useAdapter: (adapter: CacheBackend | null) => {
        if (traitApi.adapter && traitApi.adapter !== adapter) traitApi.adapter.close?.();
        traitApi.adapter = adapter;
      },

      get: async <T>(key: string): Promise<T | null> => {
        if (traitApi.adapter) {
          try {
            return (await traitApi.adapter.get(key)) as T | null;
          } catch (e) {
            warn(`get failed, treated as a miss: ${(e as Error).message}`);
            return null;
          }
        }
        const entry = traitApi.store.get(key);
        if (!entry) return null;
        if (entry.expiresAt < Date.now()) {
          traitApi.store.delete(key);
          return null;
        }
        return entry.value as T;
      },

      set: async <T>(
        key: string,
        value: T,
        options: { ttlMs?: number; tags?: string[] } = {},
      ): Promise<void> => {
        if (traitApi.adapter) {
          try {
            await traitApi.adapter.set(key, value, options);
          } catch (e) {
            warn(`set failed, not cached: ${(e as Error).message}`);
          }
          return;
        }
        const ttl = options.ttlMs || DEFAULT_CACHE_TTL_MS;
        traitApi.store.set(key, { value, expiresAt: Date.now() + ttl, tags: options.tags || [] });
      },

      /** Throws when the external backend fails: a delete that did not happen must not look done. */
      delete: async (key: string): Promise<boolean> => {
        if (traitApi.adapter) return await traitApi.adapter.delete(key);
        return traitApi.store.delete(key);
      },

      invalidateByTag: async (tag: string): Promise<number> => {
        if (traitApi.adapter) return await traitApi.adapter.invalidateByTag(tag);
        let count = 0;
        for (const [key, entry] of traitApi.store) {
          if (entry.tags.includes(tag)) {
            traitApi.store.delete(key);
            count++;
          }
        }
        return count;
      },

      clear: async (): Promise<void> => {
        traitApi.store.clear();
        if (traitApi.adapter) await traitApi.adapter.clear();
      },

      wrap: async <T>(
        key: string,
        fn: () => Promise<T>,
        options: { ttlMs?: number; tags?: string[] } = {},
      ): Promise<T> => {
        const cached = (await traitApi.get(key)) as T | null;
        if (cached !== null) return cached;
        const value = await fn();
        await traitApi.set(key, value, options);
        return value;
      },
    };

    /** The key of `/cache/:key`, decoded: `user%3A1%2Fname` is `user:1/name`. */
    const keyOf = (req: Request): string => {
      try {
        return decodeURIComponent(new URL(req.url).pathname.split("/")[2]);
      } catch {
        throw ZenithErrors.invalidRequest("The key is not valid percent-encoding.");
      }
    };

    const cache_routes = [
      {
        method: "GET" as const,
        path: "/cache/:key",
        // A cached value may be a session or a token.
        readOnly: false,
        _openapi: {
          summary: "Lee un valor de la caché",
          parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request) => {
          try {
            const key = keyOf(req);
            const value = await traitApi.get(key);
            if (value === null) {
              throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "not found", 404);
            }
            return new Response(JSON.stringify({ key, value }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "DELETE" as const,
        path: "/cache/:key",
        _openapi: {
          summary: "Invalida una clave de la caché",
          parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request) => {
          try {
            await traitApi.delete(keyOf(req));
            return new Response(null, { status: 204 });
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeAnswers(cache_routes, {
      "GET /cache/:key": object({ key: "string!", value: "any! Lo que se guardó" }),
      "DELETE /cache/:key": null,
    });

    return {
      "cache-routes": cache_routes,
      "cache": traitApi,
      "cacheManager": traitApi,
    };
  },
});
