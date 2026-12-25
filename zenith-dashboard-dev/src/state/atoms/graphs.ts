import { atom } from "jotai";
import { type Graph, readGraph } from "@core/parse/graph";
import { readPreference, writePreference } from "@core/state/storage";
import { slugAtom } from "./location";
import { classNameAtom } from "./schemas";
import { storedList } from "./stored";

export const GRAPHS = "browser.graphs.graph.";
export const readGraphs = (raw: unknown[]): Graph[] => raw.flatMap((g) => readGraph(g) ?? []);
/** The charts of the open class, over the rows on screen. */
export const graphsAtom = storedList(
  (get) => `graphs:${get(slugAtom)}:${get(classNameAtom)}`,
  readGraphs,
  { prefix: GRAPHS, write: (g, get) => ({ ...g, className: get(classNameAtom) }), className: (get) => get(classNameAtom) },
);
const chosen = atom<string>();
/** The one on screen: the one chosen, or the first. */
export const graphAtom = atom(
  (get): Graph | undefined => {
    const all = get(graphsAtom);
    return all.find((g) => g.id === get(chosen)) ?? all[0];
  },
  (_get, set, id: string) => set(chosen, id),
);

const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
const shown = atom(readPreference("graph-panel", isBoolean) ?? false);
export const graphOpenAtom = atom((get) => get(shown), (_get, set, open: boolean) => {
  set(shown, open);
  writePreference("graph-panel", open);
});
