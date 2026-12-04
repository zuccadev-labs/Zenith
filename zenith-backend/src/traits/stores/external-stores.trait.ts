/**
 * External stores of micro-apps (ADR-022): a micro-app that keeps its data outside Zenith's database (its own
 * SurrealDB, say) gets an authenticated client by name, with credentials of least privilege from the environment.
 *
 * ```ts
 * // zen.config.ts
 * features: { externalStores: true },
 * stores: { memory: { kind: "surrealdb", url: "http://surrealdb:8000", namespace: "memory" } },
 * // environment: ZENITH_STORE_MEMORY_USER, ZENITH_STORE_MEMORY_PASS
 *
 * // Cloud Code
 * const store = Zen.Stores.get("memory");
 * await store.query("SELECT * FROM memory WHERE owner = $o", { o: id }, { db: `t_${req.tenantId}` });
 * ```
 *
 * The boot signs every store in and stops if a credential is missing or refused. Credentials never reach a log.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { SurrealStore } from "./surrealdb.ts";

/** A store as `zen.config.ts` declares it (credentials come from the environment, never from here). */
export interface ExternalStoreConfig {
  kind: "surrealdb";
  url: string;
  namespace: string;
  timeoutMs?: number;
}

export type ExternalStore = SurrealStore;

const NAME = /^[a-z][a-z0-9_]{0,31}$/;

/** The environment variable of a store's credential: `memory`, `USER` → `ZENITH_STORE_MEMORY_USER`. */
export const storeEnv = (name: string, what: "USER" | "PASS") =>
  `ZENITH_STORE_${name.toUpperCase()}_${what}`;

/** Builds the stores of a configuration; throws naming the first problem. `env` is for tests. */
export function buildStores(
  stores: Record<string, ExternalStoreConfig>,
  env: (k: string) => string | undefined = (k) => Deno.env.get(k),
  fetchFn: typeof fetch = fetch,
): Map<string, ExternalStore> {
  const out = new Map<string, ExternalStore>();
  for (const [name, cfg] of Object.entries(stores ?? {})) {
    if (!NAME.test(name)) {
      throw new Error(`stores.${name}: names are lowercase letters, digits and _.`);
    }
    if (cfg?.kind !== "surrealdb") {
      throw new Error(`stores.${name}: unknown kind ${JSON.stringify(cfg?.kind)}.`);
    }
    const user = env(storeEnv(name, "USER"));
    const pass = env(storeEnv(name, "PASS"));
    if (!user || !pass) {
      throw new Error(
        `stores.${name}: set ${storeEnv(name, "USER")} and ${storeEnv(name, "PASS")}.`,
      );
    }
    if (user === "root") {
      throw new Error(`stores.${name}: use a namespace user of least privilege, not root.`);
    }
    out.set(name, new SurrealStore({ ...cfg, user, pass }, fetchFn));
  }
  return out;
}

/**
 * @barrits-trait ZenithExternalStores
 * @barrits-summary ZenithExternalStores
 * @barrits-provides external-stores
 * @barrits-state stores
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ExternalStoresTrait = createTraitDescriptor({
  name: "ZenithExternalStores",
  provides: ["external-stores"],
  state: ["stores"],
  runtimes: ["deno"],
  summary:
    "External stores for micro-apps (SurrealDB), signed in with least-privilege credentials from the environment.",
  create: () => {
    let stores = new Map<string, ExternalStore>();
    const api = {
      /** Builds and signs in every store of the configuration (the boot); throws on the first failure. */
      configure: async (config: Record<string, ExternalStoreConfig> | undefined) => {
        const built = buildStores(config ?? {});
        for (const [name, store] of built) {
          try {
            await store.connect();
          } catch (e) {
            throw new Error(`stores.${name}: ${(e as Error).message}`);
          }
        }
        stores = built;
        return [...built.keys()];
      },
      /** Replaces the stores (tests). */
      use: (map: Map<string, ExternalStore>) => {
        stores = map;
      },
      get: (name: string): ExternalStore => {
        const s = stores.get(name);
        if (!s) {
          throw new Error(
            `Zen.Stores.get: no store named ${JSON.stringify(name)} (zen.config.ts, stores).`,
          );
        }
        return s;
      },
      names: () => [...stores.keys()],
    };
    return { "external-stores": api };
  },
});
