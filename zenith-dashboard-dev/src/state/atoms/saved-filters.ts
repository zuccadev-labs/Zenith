import { atom } from "jotai";
import { type Filter, readFilters } from "@core/parse/filters";
import { appAtom, slugAtom } from "./location";
import { classNameAtom } from "./schemas";
import { storedList } from "./stored";

export interface SavedFilter {
  name: string;
  filters: Filter[];
  match: "all" | "any";
  /** From the operator's configuration: everyone has it and it is not deleted here. */
  shared?: boolean;
}

const readSaved = (raw: unknown[]): SavedFilter[] =>
  (raw as (Partial<SavedFilter> | null)[]).flatMap((f) =>
    typeof f?.name === "string"
      ? [{ name: f.name, filters: readFilters(f.filters), match: f.match === "any" ? "any" as const : "all" as const }]
      : []
  );
const mine = storedList((get) => `filters:${get(slugAtom)}:${get(classNameAtom)}`, readSaved);

/** Filters saved for the open class: the configuration's, then this browser's. Writing changes the latter. */
export const savedFiltersAtom = atom(
  (get): SavedFilter[] => {
    const preference = get(appAtom)?.classPreference[get(classNameAtom) ?? ""]?.filters ?? [];
    return [
      ...preference.map((f) => ({ name: f.name, filters: readFilters(f.filter), match: "all" as const, shared: true })),
      ...get(mine),
    ];
  },
  (_get, set, change: (now: SavedFilter[]) => SavedFilter[]) => set(mine, change),
);
