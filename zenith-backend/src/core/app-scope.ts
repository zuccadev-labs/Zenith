/**
 * @module @zenith/core/app-scope
 *
 * Which app the running code works for, when one process serves several (`serveZenith`), and the registries that keep
 * apart what each one registers.
 *
 * What Cloud Code registers is every app's while a server boots or a shared module loads (`cloudCodePath`, plugins, a
 * plain `import`), and one app's when it is registered by that app's `cloud` function or in one of its requests. A
 * lookup gives the app's own first, then the shared. With a single app there is nothing to tell apart.
 */
import { zenithContext } from "./context.ts";

/** Every app of this process, by id: what `Zen.DB` and `Zen.App(id)` reach. */
// deno-lint-ignore no-explicit-any
export const ZenAppRegistry = new Map<string, any>();

/** The app of the running code. Outside any context, the only app there is; with several, undefined. */
export function currentApp(): string | undefined {
  return zenithContext.getStore()?.appId ||
    (ZenAppRegistry.size === 1 ? ZenAppRegistry.keys().next().value : undefined);
}

/**
 * {@link currentApp} for code that reads or writes an app's data; undefined before any app has started. With several
 * apps and no context it throws: a guess would touch another app's database.
 */
export function appToUse(what: string): string | undefined {
  const app = currentApp();
  if (!app && ZenAppRegistry.size > 1) {
    throw new Error(
      `${what}: this process serves several apps (${
        [...ZenAppRegistry.keys()].join(", ")
      }) and this code runs ` +
        "outside all of them. Call it from a function, trigger or job, start it from the app's `cloud` function, " +
        "or name the app: Zen.App(appId).DB.",
    );
  }
  return app;
}

/** Whose is what the running code registers: an app's id, or undefined for every app's. */
export function registeringApp(): string | undefined {
  const store = zenithContext.getStore();
  return store?.appId && !store.everyApp ? store.appId : undefined;
}

// deno-lint-ignore no-explicit-any
const maps = new Set<AppMap<any, any>>();

/** A registry: a `Map` of what every app shares, with what each app registered for itself on top. */
export class AppMap<K, V> extends Map<K, V> {
  readonly #own = new Map<string, Map<K, V>>();

  constructor() {
    super();
    maps.add(this);
  }

  #mine(): Map<K, V> | undefined {
    if (!this.#own.size) return undefined;
    return this.#own.get(currentApp() ?? "");
  }

  /** What the running code sees: the shared entries, replaced and followed by the app's own. */
  #view(): Map<K, V> {
    return new Map([...super.entries(), ...this.#mine() ?? []]);
  }

  override get(key: K): V | undefined {
    const mine = this.#mine();
    return mine?.has(key) ? mine.get(key) : super.get(key);
  }

  override has(key: K): boolean {
    return this.#mine()?.has(key) || super.has(key);
  }

  /** Stores it for `app`, or for every app without one; by default, for whom the running code registers. */
  override set(key: K, value: V, app: string | undefined = registeringApp()): this {
    if (!app) return super.set(key, value);
    let own = this.#own.get(app);
    if (!own) this.#own.set(app, own = new Map());
    own.set(key, value);
    return this;
  }

  override delete(key: K): boolean {
    return this.#mine()?.delete(key) || super.delete(key);
  }

  /** Empties it, for every app. */
  override clear(): void {
    super.clear();
    this.#own.clear();
  }

  override get size(): number {
    return this.#view().size;
  }

  override entries(): MapIterator<[K, V]> {
    return this.#view().entries();
  }

  override keys(): MapIterator<K> {
    return this.#view().keys();
  }

  override values(): MapIterator<V> {
    return this.#view().values();
  }

  override [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }

  override forEach(fn: (value: V, key: K, map: Map<K, V>) => void): void {
    this.#view().forEach(fn);
  }

  /** What was registered under `key` for `app` alone, or, without one, for every app. */
  within(app: string | undefined, key: K): V | undefined {
    return app ? this.#own.get(app)?.get(key) : super.get(key);
  }

  /** The value of `key` for some app or for all: what a registration for every app has to respect. */
  anyone(key: K): V | undefined {
    if (super.has(key)) return super.get(key);
    for (const own of this.#own.values()) if (own.has(key)) return own.get(key);
    return undefined;
  }

  /** Drops what `app` registered for itself. */
  forget(app: string): void {
    this.#own.delete(app);
  }
}

/** Drops everything `app` registered for itself: before it boots (again) and when it stops. */
export function forgetApp(app: string): void {
  for (const map of maps) map.forget(app);
}
