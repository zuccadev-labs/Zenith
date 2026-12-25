import { atom } from "jotai";
import { type Filter, readFilters } from "@core/parse/filters";
import { readPreference, writePreference } from "@core/state/storage";
import { appAtom, slugAtom } from "./location";
import { classNameAtom } from "./schemas";

export interface SavedFilter {
  name: string;
  filters: Filter[];
  match: "all" | "any";
  /** From the operator's configuration: everyone has it and it is not deleted here. */
  shared?: boolean;
}

const isSaved = (v: unknown): v is SavedFilter[] =>
  Array.isArray(v) && v.every((f) => f && typeof f === "object" && typeof (f as SavedFilter).name === "string");

const changes = atom<Readonly<Record<string, SavedFilter[]>>>({});
const keyAtom = atom((get) => `filters:${get(slugAtom)}:${get(classNameAtom)}`);

const mine = (get: <V>(a: import("jotai").Atom<V>) => V): SavedFilter[] => {
  const key = get(keyAtom);
  return get(changes)[key] ??
    (readPreference(key, isSaved) ?? []).map((f) => ({
      name: f.name,
      filters: readFilters(f.filters),
      match: f.match === "any" ? "any" : "all",
    }));
};

/** Filters saved for the open class: the configuration's, then this browser's. Writing replaces the latter. */
export const savedFiltersAtom = atom(
  (get): SavedFilter[] => {
    const preference = get(appAtom)?.classPreference[get(classNameAtom) ?? ""]?.filters ?? [];
    return [
      ...preference.map((f) => ({ name: f.name, filters: readFilters(f.filter), match: "all" as const, shared: true })),
      ...mine(get),
    ];
  },
  (get, set, change: (now: SavedFilter[]) => SavedFilter[]) => {
    const key = get(keyAtom);
    const next = change(mine(get));
    set(changes, { ...get(changes), [key]: next });
    writePreference(key, next.length ? next : undefined);
  },
);
