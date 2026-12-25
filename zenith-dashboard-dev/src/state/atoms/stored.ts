import { atom, type Getter } from "jotai";
import { readPreference, writePreference } from "@core/state/storage";
import { appAtom } from "./location";
import { saveSettingAtom, settingsUnder } from "./settings";

/** How a list is kept in Zenith: one setting for each item, under a prefix, as Parse Dashboard writes them. */
interface InZenith<T> {
  prefix: string;
  write: (item: T, get: Getter) => Record<string, unknown>;
  /** The class the items are of, when the list is one class's. */
  className?: (get: Getter) => string | undefined;
}
const isList = (v: unknown): v is unknown[] => Array.isArray(v);

/** What a list holds in this browser. */
export const readList = <T>(key: string, read: (raw: unknown[]) => T[]): T[] => read(readPreference(key, isList) ?? []);

/**
 * A list the operator keeps, one per key: in this browser or, with `config.className`, in Zenith for everyone. `read`
 * drops what is not an item of it.
 */
export function storedList<T extends { id: string }>(keyOf: (get: Getter) => string, read: (raw: unknown[]) => T[], server: InZenith<T>) {
  const changes = atom<Readonly<Record<string, T[]>>>({});
  const inZenith = (get: Getter): T[] => {
    const className = server.className?.(get);
    return read(settingsUnder(get, server.prefix).flatMap(([id, v]) => {
      const item = v as { className?: unknown } | null;
      return item && typeof item === "object" && (!server.className || item.className === className) ? [{ ...item, id }] : [];
    }));
  };
  const now = (get: Getter): T[] => {
    if (get(appAtom)?.settings) return inZenith(get);
    const key = keyOf(get);
    return get(changes)[key] ?? readList(key, read);
  };
  return atom(now, (get, set, change: (now: T[]) => T[]) => {
    const before = now(get);
    const next = change(before);
    if (!get(appAtom)?.settings) {
      const key = keyOf(get);
      set(changes, { ...get(changes), [key]: next });
      writePreference(key, next.length ? next : undefined);
      return;
    }
    for (const item of next) {
      if (!before.includes(item)) void set(saveSettingAtom, server.prefix + item.id, server.write(item, get));
    }
    for (const { id } of before) if (!next.some((i) => i.id === id)) void set(saveSettingAtom, server.prefix + id, null);
  });
}
