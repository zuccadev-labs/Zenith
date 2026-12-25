import { atom } from "jotai";
import type { Filter } from "@core/parse/filters";
import { preferencesUnder, writePreference } from "@core/state/storage";
import type { Column } from "./columns";
import { GRAPHS, readGraphs } from "./graphs";
import { slugAtom } from "./location";
import { FILTERS, readSaved, type SavedFilter } from "./saved-filters";
import { saveSettingAtom, settingsAtom, settingsUnder } from "./settings";
import { readViews, VIEWS, writeSavedView } from "./views";

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const turnAtom = atom(0);

/**
 * The filters and columns chosen in every class, in the shape of the configuration's `classPreference` and
 * `columnPreference`: pasted there, every operator has them.
 */
export const classPreferencesAtom = atom((get) => {
  get(turnAtom);
  const slug = get(slugAtom);
  const filters = new Map<string, SavedFilter[]>();
  if (get(settingsAtom)) {
    for (const [id, v] of settingsUnder(get, FILTERS.prefix)) {
      const className = (v as { className?: unknown } | null)?.className;
      if (typeof className === "string") filters.set(className, [...(filters.get(className) ?? []), ...readSaved([{ ...(v as object), id }])]);
    }
  } else for (const [className, v] of preferencesUnder(`filters:${slug}:`)) filters.set(className, readSaved(list(v)));
  const columns = new Map([...preferencesUnder(`columns:${slug}:`), ...settingsUnder(get, "browser.columns.class.")]);
  return {
    classPreference: Object.fromEntries([...filters].filter(([, f]) => f.length).map(([name, all]) => [
      name,
      { filters: all.map((f): { name: string; filter: Filter[] } => ({ name: f.name, filter: f.filters })) },
    ])),
    columnPreference: Object.fromEntries([...columns].flatMap(([name, v]) => {
      const chosen = (list(v) as Column[]).map((c) => ({ name: c.name, visible: c.visible !== false }));
      return chosen.length ? [[name, chosen]] : [];
    })),
  };
});

interface Local {
  key: string;
  value: unknown;
}
/** What this browser keeps that Zenith could keep for everyone, and how to forget it here. */
const localAtom = atom((get): Local[] => {
  get(turnAtom);
  const slug = get(slugAtom);
  const named = (id: string) => (/^[\w-]{1,100}$/.test(id) ? id : crypto.randomUUID());
  return [
    ...preferencesUnder(`filters:${slug}:`).flatMap(([className, v]) =>
      readSaved(list(v)).map((f) => ({ key: FILTERS.prefix + named(f.id), value: FILTERS.write(f, className) }))
    ),
    ...preferencesUnder(`graphs:${slug}:`).flatMap(([className, v]) =>
      readGraphs(list(v)).map((g) => ({ key: GRAPHS + named(g.id), value: { ...g, className } }))
    ),
    ...preferencesUnder(`views:${slug}`).filter(([rest]) => !rest).flatMap(([, v]) =>
      readViews(list(v)).map((x) => ({ key: VIEWS + named(x.id), value: writeSavedView(x) }))
    ),
  ];
});
export const localCountAtom = atom((get) => get(localAtom).length);

/** Takes this browser's views, filters and charts to Zenith. They stay here until every one is saved. */
export const moveToZenithAtom = atom(null, async (get, set): Promise<boolean> => {
  const slug = get(slugAtom);
  for (const { key, value } of get(localAtom)) if (!(await set(saveSettingAtom, key, value))) return false;
  for (const [className] of preferencesUnder(`filters:${slug}:`)) writePreference(`filters:${slug}:${className}`, undefined);
  for (const [className] of preferencesUnder(`graphs:${slug}:`)) writePreference(`graphs:${slug}:${className}`, undefined);
  writePreference(`views:${slug}`, undefined);
  set(turnAtom, (n) => n + 1);
  return true;
});
