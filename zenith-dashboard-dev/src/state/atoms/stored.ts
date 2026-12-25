import { atom, type Getter } from "jotai";
import { readPreference, writePreference } from "@core/state/storage";

/** A list the operator keeps in this browser, one per key. `read` drops what is not an item of it. */
export function storedList<T>(keyOf: (get: Getter) => string, read: (raw: unknown[]) => T[]) {
  const changes = atom<Readonly<Record<string, T[]>>>({});
  const isList = (v: unknown): v is unknown[] => Array.isArray(v);
  return atom(
    (get): T[] => {
      const key = keyOf(get);
      return get(changes)[key] ?? read(readPreference(key, isList) ?? []);
    },
    (get, set, change: (now: T[]) => T[]) => {
      const key = keyOf(get);
      const next = change(get(changes)[key] ?? read(readPreference(key, isList) ?? []));
      set(changes, { ...get(changes), [key]: next });
      writePreference(key, next.length ? next : undefined);
    },
  );
}
