import { atom } from "jotai";
import type { Field } from "@core/parse/types";
import { readPreference, writePreference } from "@core/state/storage";
import { resourceAtom } from "@core/state/resource";
import { placeNameAtom, sectionAtom, slugAtom } from "./location";
import { schemasAtom } from "./schemas";
import { operatorAtom } from "./tools";

export type Measure = "count" | "sum" | "avg" | "min" | "max";
export type Bucket = "day" | "month" | "year";
export type Display = "table" | "bars" | "line";
export type Source =
  | { kind: "group"; by: string; bucket?: Bucket; measure: Measure; field?: string }
  | { kind: "pipeline"; pipeline: Record<string, unknown>[] };

/** A question about a class, answered by the database and drawn as a table or a chart. */
export interface SavedView {
  name: string;
  className: string;
  show: Display;
  source: Source;
}

const FORMAT = { day: "%Y-%m-%d", month: "%Y-%m", year: "%Y" };
/** Fields a view can group by. The engine's aggregation loses which object a pointer names, so they are left out. */
export const groupable = (f: Field): boolean => ["String", "Number", "Boolean", "Date"].includes(f.type);

export function pipelineOf(source: Source): Record<string, unknown>[] {
  if (source.kind === "pipeline") return source.pipeline;
  const { by, bucket, measure, field } = source;
  return [
    {
      $group: {
        _id: bucket ? { $dateToString: { format: FORMAT[bucket], date: `$${by}` } } : `$${by}`,
        value: measure === "count" ? { $sum: 1 } : { [`$${measure}`]: `$${field}` },
      },
    },
    { $sort: bucket ? { _id: 1 } : { value: -1, _id: 1 } },
    { $limit: 500 },
  ];
}

const isViews = (v: unknown): v is SavedView[] =>
  Array.isArray(v) && v.every((x) => typeof x?.name === "string" && typeof x.className === "string" && (x.source?.kind === "group" || Array.isArray(x.source?.pipeline)));

const changes = atom<Readonly<Record<string, SavedView[]>>>({});
/** Views saved in this browser, by app. */
export const viewsAtom = atom(
  (get): SavedView[] => {
    const key = `views:${get(slugAtom)}`;
    return get(changes)[key] ?? readPreference(key, isViews) ?? [];
  },
  (get, set, change: (now: SavedView[]) => SavedView[]) => {
    const key = `views:${get(slugAtom)}`;
    const next = change(get(viewsAtom));
    set(changes, { ...get(changes), [key]: next });
    writePreference(key, next.length ? next : undefined);
  },
);

/** The view in the address. */
export const viewOpenAtom = atom((get) =>
  get(sectionAtom) === "views" ? get(viewsAtom).find((v) => v.name === get(placeNameAtom)) : undefined
);
export const viewRowsAtom = resourceAtom(async (get, signal) => {
  const zenith = get(operatorAtom);
  const view = get(viewOpenAtom);
  if (!zenith || !view) return [];
  const { results } = await zenith.call<{ results: Record<string, unknown>[] }>(`/aggregate/${encodeURIComponent(view.className)}`, {
    signal,
    query: { pipeline: JSON.stringify(pipelineOf(view.source)) },
  });
  return results;
}, (get) => JSON.stringify([get(slugAtom), get(viewOpenAtom)]));

/** The fields of a class, for the form. */
export const fieldsOfAtom = atom((get) => (className: string): [string, Field][] =>
  Object.entries(get(schemasAtom).data?.schemas.find((s) => s.className === className)?.fields ?? {}).sort(([a], [b]) => a.localeCompare(b))
);
