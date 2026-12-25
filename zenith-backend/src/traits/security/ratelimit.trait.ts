/**
 * Request limits counted in fixed windows, in this process's memory or in MongoDB shared by every replica
 * (security/rate-limit-store.ts). The pipeline's per-IP limit and the per-key limit of the API keys count here.
 */
import { describeAnswers, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { memoryRateLimitStore, type RateLimitStore } from "../../security/rate-limit-store.ts";

/** The window the admin routes look at: the pipeline's limits are per minute. */
const ADMIN_WINDOW_MS = 60_000;

/**
 * @barrits-trait ZenithRateLimit
 * @barrits-summary ZenithRateLimit
 * @barrits-provides ratelimit-routes, ratelimit, rateLimiter
 * @barrits-consumes telemetry
 * @barrits-state rateLimitStore
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const RateLimitTrait = createTraitDescriptor({
  name: "ZenithRateLimit",
  provides: ["ratelimit-routes", "ratelimit", "rateLimiter"],
  consumes: ["telemetry"],
  state: ["rateLimitStore"],
  runtimes: ["deno"],
  summary:
    "Request limits counted in fixed windows, in memory or in MongoDB shared by every replica.",
  create: (_deps: Record<string, unknown>) => {
    let store: RateLimitStore = memoryRateLimitStore();

    const traitApi = {
      /** Where the counts live. The boot sets it (mod.ts: `rateLimit.store`); memory until then. */
      get store(): RateLimitStore {
        return store;
      },
      useStore(next: RateLimitStore) {
        store = next;
      },

      /** Counts one request of `key`; `allowed` is false past `max` in the current window of `windowMs`. */
      limit: async (
        key: string,
        max: number,
        windowMs: number,
      ): Promise<{ allowed: boolean; remaining: number; resetMs: number }> => {
        const now = Date.now();
        const n = await store.hit(key, windowMs, now);
        return {
          allowed: n <= max,
          remaining: Math.max(0, max - n),
          resetMs: windowMs - (now % windowMs),
        };
      },

      reset: (key: string) => store.reset(key),

      peek: async (key: string): Promise<{ count: number; windowMs: number }> => ({
        count: await store.peek(key, ADMIN_WINDOW_MS),
        windowMs: ADMIN_WINDOW_MS,
      }),
    };

    const keyOf = (req: Request) => decodeURIComponent(new URL(req.url).pathname.split("/")[2]);

    const ratelimit_routes = [
      {
        method: "GET" as const,
        path: "/ratelimit/:key",
        readOnly: true,
        _openapi: {
          summary: "Peticiones contadas para una clave en el minuto actual",
          description: "Claves: `api:<ip>`, `auth:<ip>`, `key:<id>`.",
          parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request) => Response.json(await traitApi.peek(keyOf(req))),
      },
      {
        method: "DELETE" as const,
        path: "/ratelimit/:key",
        _openapi: {
          summary: "Pone a cero la cuenta de una clave",
          parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request) => {
          await traitApi.reset(keyOf(req));
          return new Response(null, { status: 204 });
        },
      },
    ];

    describeAnswers(ratelimit_routes, {
      "GET /ratelimit/:key": object({ count: "integer!", windowMs: "integer!" }),
      "DELETE /ratelimit/:key": null,
    });

    return {
      "ratelimit-routes": ratelimit_routes,
      "ratelimit": traitApi,
      "rateLimiter": traitApi,
    };
  },
});
