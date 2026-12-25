import { atom, type Getter } from "jotai";
import { readSettings, type Settings, writeSetting } from "@core/api/client";
import { resourceAtom } from "@core/state/resource";
import { readPreference, writePreference } from "@core/state/storage";
import { appAtom, canWriteAtom, slugAtom } from "./location";

/** What the dashboard keeps in Zenith (`apps[].config.className`): everyone's views, filters and charts, and each operator's columns. */

const loadedAtom = resourceAtom((get, signal): Promise<Settings> | undefined => {
  const slug = get(slugAtom);
  return slug && get(appAtom)?.settings ? readSettings(slug, signal) : undefined;
}, (get) => get(slugAtom) ?? "");

/** Changes made here since they were loaded: they show at once, and go when they could not be saved. */
const patches = atom<{ of?: Settings; values: Readonly<Record<string, unknown>> }>({ values: {} });
const isMine = (key: string): boolean => /^(browser\.columns|settings)\./.test(key);
const valuesAtom = atom((get): Record<string, unknown> => {
  const { data } = get(loadedAtom);
  const patch = get(patches);
  if (!data) return {};
  const all = { ...data.shared, ...data.mine, ...(patch.of === data ? patch.values : {}) };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null));
});

/** Whether settings are kept in Zenith, and whether they are here. Writing asks for them again. */
export const settingsAtom = atom(
  (get) => (get(appAtom)?.settings ? get(loadedAtom) : null),
  (_get, set) => {
    set(failed, undefined);
    set(loadedAtom);
  },
);
const failed = atom<unknown>(undefined);
/** Why the last change was not saved. */
export const settingFailedAtom = atom((get) => get(failed), (_get, set) => set(failed, undefined));

/** Whether this operator may change the views, filters and charts: in the browser, always. */
export const canShareAtom = atom((get) => get(appAtom)?.settings?.editable ?? true);

/** The last write of each setting: the next waits for it, and one that another replaced is not sent. */
const sending = atom((): Map<string, { turn: object; done: Promise<unknown> }> => new Map());

export const saveSettingAtom = atom(null, async (get, set, key: string, value: unknown): Promise<boolean> => {
  const of = get(loadedAtom).data;
  const now = get(patches);
  set(patches, { of, values: { ...(now.of === of ? now.values : {}), [key]: value } });
  const slug = get(slugAtom)!;
  const line = get(sending);
  const at = `${slug} ${key}`;
  const turn = {};
  const before = line.get(at)?.done.catch(() => {});
  const done = (async () => {
    await before;
    if (line.get(at)?.turn === turn) await writeSetting(slug, key, value);
  })();
  line.set(at, { turn, done });
  try {
    await done;
    return true;
  } catch (e) {
    set(failed, e);
    set(loadedAtom);
    return false;
  }
});

/** Settings in Zenith that this dashboard did not write, such as Parse Dashboard's: `[key, value]`. */
export const unsignedAtom = atom((get): [string, unknown][] => {
  const patch = get(patches);
  const { data } = get(loadedAtom);
  return Object.entries(data?.unsigned ?? {}).filter(([key]) => !(patch.of === data && key in patch.values));
});
/** Saves them as they were shown, which is what makes them ours. */
export const trustAtom = atom(null, async (_get, set, list: readonly [string, unknown][]): Promise<boolean> => {
  for (const [key, value] of list) if (!(await set(saveSettingAtom, key, value))) return false;
  return true;
});

/** Settings under a prefix, by what comes after it. */
export const settingsUnder = (get: Getter, prefix: string): [string, unknown][] =>
  Object.entries(get(valuesAtom)).flatMap(([k, v]) => (k.startsWith(prefix) ? [[k.slice(prefix.length), v]] : []));

/** A preference of this operator alone: in Zenith when settings are kept there and it may write, and in this browser. */
export function ownPreference<T>(keyOf: (get: Getter) => string, serverKey: (get: Getter) => string, is: (v: unknown) => v is T) {
  const changes = atom<Readonly<Record<string, T | null>>>({});
  return atom(
    (get): T | undefined => {
      const key = keyOf(get);
      const local = get(changes)[key];
      if (local !== undefined) return local ?? undefined;
      const saved = get(valuesAtom)[serverKey(get)];
      return is(saved) ? saved : readPreference(key, is);
    },
    (get, set, value: T | null) => {
      const key = keyOf(get);
      set(changes, { ...get(changes), [key]: value });
      writePreference(key, value ?? undefined);
      if (get(appAtom)?.settings && get(canWriteAtom) && isMine(serverKey(get))) void set(saveSettingAtom, serverKey(get), value);
    },
  );
}
