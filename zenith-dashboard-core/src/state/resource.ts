import { atom, type Atom, type Getter, type WritableAtom } from "jotai";
import { unwrap } from "jotai/utils";

/** Something loaded from the server. While it reloads or fails, `data` keeps the last good answer. */
export interface Resource<T> {
  status: "loading" | "ready" | "error";
  data?: T;
  error?: Error;
}

/**
 * An atom that loads with `load` and again when what it reads changes, or when it is written. An answer that arrives
 * late is dropped and its request aborted. `load` may return undefined when there is nothing to ask yet.
 */
export function resourceAtom<T>(
  load: (get: Getter, signal: AbortSignal) => Promise<T> | undefined,
  /** Data of another key (another class, another app) must not show while the new one loads. */
  keyOf?: (get: Getter) => string,
): WritableAtom<Resource<T>, [], void> {
  const turn = atom(0);
  const settled = atom(async (get, { signal }): Promise<Resource<T> & { key?: string }> => {
    get(turn);
    const key = keyOf?.(get);
    const promise = load(get, signal);
    if (!promise) return { status: "loading", key };
    try {
      return { status: "ready", data: await promise, key };
    } catch (e) {
      return { status: "error", error: e as Error, key };
    }
  });
  type Kept = Resource<T> & { key?: string };
  const current = unwrap(settled as Atom<Promise<Kept>>, (): Kept => ({ status: "loading" }));
  /** The last good answer, one per store. */
  const kept = atom((): { good?: Kept } => ({}));
  return atom(
    (get) => {
      const now = get(current);
      const memory = get(kept);
      if (now.status === "ready") memory.good = now;
      const good = memory.good && memory.good.key === keyOf?.(get) ? memory.good.data : undefined;
      // An answer for the key before this one is still not ours.
      const status = now.status === "ready" && good === undefined ? "loading" : now.status;
      return { status, data: good, error: now.error };
    },
    (_get, set) => set(turn, (n) => n + 1),
  );
}
