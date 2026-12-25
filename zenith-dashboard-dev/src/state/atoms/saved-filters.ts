import { atom } from "jotai";
import { type Filter, readFilters } from "@core/parse/filters";
import { appAtom, slugAtom } from "./location";
import { classNameAtom } from "./schemas";
import { storedList } from "./stored";

export interface SavedFilter {
  id: string;
  name: string;
  filters: Filter[];
  match: "all" | "any";
  /** From the operator's configuration: everyone has it and it is not deleted here. */
  shared?: boolean;
}

/** Filters saved here or by Parse Dashboard, that calls them `filter` and writes them as text. */
export const readSaved = (raw: unknown[]): SavedFilter[] =>
  (raw as (Partial<SavedFilter> & { filter?: unknown } | null)[]).flatMap((f) =>
    typeof f?.name === "string"
      ? [{
        // The ones of an earlier version have no id: their name is unique.
        id: typeof f.id === "string" ? f.id : f.name,
        name: f.name,
        filters: readFilters(f.filters ?? f.filter),
        match: f.match === "any" ? "any" as const : "all" as const,
      }]
      : []
  );
export const FILTERS = {
  prefix: "browser.filters.filter.",
  write: (f: SavedFilter, className: string | undefined) => ({ name: f.name, className, filter: JSON.stringify(f.filters), match: f.match }),
};
const mine = storedList((get) => `filters:${get(slugAtom)}:${get(classNameAtom)}`, readSaved, {
  prefix: FILTERS.prefix,
  write: (f, get) => FILTERS.write(f, get(classNameAtom)),
  className: (get) => get(classNameAtom),
});

/** Filters saved for the open class: the configuration's, then the operators'. Writing changes the latter. */
export const savedFiltersAtom = atom(
  (get): SavedFilter[] => {
    const preference = get(appAtom)?.classPreference[get(classNameAtom) ?? ""]?.filters ?? [];
    return [
      ...preference.map((f) => ({ id: `shared:${f.name}`, name: f.name, filters: readFilters(f.filter), match: "all" as const, shared: true })),
      ...get(mine),
    ];
  },
  (_get, set, change: (now: SavedFilter[]) => SavedFilter[]) => set(mine, change),
);
