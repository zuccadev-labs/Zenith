import { atom } from "jotai";
import { type Graph, readGraph } from "@core/parse/graph";
import type { Field } from "@core/parse/types";
import { resourceAtom } from "@core/state/resource";
import type { Zenith } from "@core/api/zenith";
import { canWriteAtom, placeNameAtom, sectionAtom, slugAtom } from "./location";
import { storedList } from "./stored";
import { operatorAtom } from "./tools";

export type Measure = "count" | "sum" | "avg" | "min" | "max";
export type Bucket = "day" | "month" | "year";
export const DISPLAYS = ["table", "bars", "line", "pie", "graph"] as const;
/** `graph` is a chart of the operator's own over the columns of the answer. */
export type Display = (typeof DISPLAYS)[number];
export type Source =
  | { kind: "group"; by: string; bucket?: Bucket; measure: Measure; field?: string }
  | { kind: "pipeline"; pipeline: Record<string, unknown>[] }
  /** A Cloud Code function that gives the rows; `text` and `file` are asked for when the view opens. */
  | { kind: "function"; name: string; text?: boolean; file?: boolean };

/** A question about a class, answered by the database or by Cloud Code, and drawn as a table or a chart. */
export interface SavedView {
  id: string;
  name: string;
  /** None in the ones of a function. */
  className: string;
  show: Display;
  source: Source;
  /** How many rows it gives, next to its name. */
  showCounter?: boolean;
  graph?: Graph;
}

const FORMAT = { day: "%Y-%m-%d", month: "%Y-%m", year: "%Y" };
/** Fields a view can group by. */
export const groupable = (f: Field): boolean => ["String", "Number", "Boolean", "Date", "Pointer"].includes(f.type);

export function pipelineOf(source: Source): Record<string, unknown>[] {
  if (source.kind === "pipeline") return source.pipeline;
  if (source.kind === "function") return [];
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

const isSource = (s: Partial<Source> | undefined): s is Source =>
  s?.kind === "group" || (s?.kind === "pipeline" && Array.isArray(s.pipeline)) || (s?.kind === "function" && typeof s.name === "string");

/** A view as Parse Dashboard keeps it: an aggregation as text, or a function. */
interface ParseView {
  query?: unknown;
  cloudFunction?: unknown;
  requireTextInput?: unknown;
  requireFileUpload?: unknown;
}
function fromParse(v: ParseView): Source | undefined {
  if (typeof v.cloudFunction === "string" && v.cloudFunction) {
    return { kind: "function", name: v.cloudFunction, text: v.requireTextInput === true, file: v.requireFileUpload === true };
  }
  let query = v.query;
  try {
    if (typeof query === "string") query = JSON.parse(query);
  } catch {
    return undefined;
  }
  return Array.isArray(query) ? { kind: "pipeline", pipeline: query as Record<string, unknown>[] } : undefined;
}

export const readViews = (raw: unknown[]): SavedView[] =>
  (raw as (Partial<SavedView> & ParseView | null)[]).flatMap((v): SavedView[] => {
    const source = v && (isSource(v.source) ? v.source : fromParse(v));
    const className = v?.className ?? "";
    return typeof v?.name === "string" && typeof className === "string" && source
      ? [{
        // The ones of an earlier version have no id: their name is unique.
        id: typeof v.id === "string" ? v.id : v.name,
        name: v.name,
        className,
        show: DISPLAYS.includes(v.show as Display) ? v.show! : "table",
        source,
        ...(v.showCounter === true ? { showCounter: true } : {}),
        ...(readGraph(v.graph) ? { graph: readGraph(v.graph) } : {}),
      }]
      : [];
  });
export const VIEWS = "views.view.";
/** So Parse Dashboard can read it too, with what it does not know apart. */
export const writeSavedView = ({ id: _id, ...view }: SavedView): Record<string, unknown> => ({
  ...view,
  ...(view.source.kind === "function"
    ? { cloudFunction: view.source.name, requireTextInput: !!view.source.text, requireFileUpload: !!view.source.file }
    : { query: JSON.stringify(pipelineOf(view.source)) }),
});
/** The views of an app: this browser's or, with `config.className`, everyone's. */
export const viewsAtom = storedList((get) => `views:${get(slugAtom)}`, readViews, { prefix: VIEWS, write: writeSavedView });

/** The view in the address. */
export const viewOpenAtom = atom((get) =>
  get(sectionAtom) === "views" ? get(viewsAtom).find((v) => v.name === get(placeNameAtom)) : undefined
);

export interface ViewInput {
  text?: string;
  /** As Parse Dashboard sends it: the content in base64. */
  fileData?: { name: string; type: string; size: number; data: string };
}
const given = atom<{ view: string; input: ViewInput } | null>(null);
/** What the open view asked for: kept while the page lives, never saved. */
export const viewInputAtom = atom(
  (get): ViewInput | undefined => {
    const now = get(given);
    return now && now.view === get(viewOpenAtom)?.id ? now.input : undefined;
  },
  (get, set, input: ViewInput | null) => set(given, input && { view: get(viewOpenAtom)?.id ?? "", input }),
);
export const asksInput = ({ source }: SavedView): boolean => source.kind === "function" && !!(source.text || source.file);

type Rows = Record<string, unknown>[];
async function ask(zenith: Zenith, { source, className }: SavedView, input: ViewInput | undefined, signal?: AbortSignal): Promise<Rows> {
  if (source.kind !== "function") {
    return (await zenith.call<{ results: Rows }>(`/aggregate/${encodeURIComponent(className)}`, {
      signal,
      query: { pipeline: JSON.stringify(pipelineOf(source)) },
    })).results;
  }
  const { result } = await zenith.call<{ result?: unknown }>(`/functions/${encodeURIComponent(source.name)}`, {
    method: "POST",
    body: input ?? {},
    signal,
  });
  // Whatever is not a row is shown as one, under `value`.
  return (Array.isArray(result) ? result : result === undefined || result === null ? [] : [result])
    .map((r) => (r && typeof r === "object" && !Array.isArray(r) && !("__type" in r) ? r as Rows[number] : { value: r }));
}

export const viewRowsAtom = resourceAtom((get, signal) => {
  const zenith = get(operatorAtom);
  const view = get(viewOpenAtom);
  const input = get(viewInputAtom);
  if (!zenith || !view || (asksInput(view) && !input)) return undefined;
  return ask(zenith, view, input, signal);
}, (get) => JSON.stringify([get(slugAtom), get(viewOpenAtom)?.id, get(viewOpenAtom)?.source]));

/** How many rows each view with a counter gives. A function that asks for something is not run for it. */
export const viewCountsAtom = resourceAtom(async (get, signal): Promise<ReadonlyMap<string, number>> => {
  const zenith = get(operatorAtom);
  const canWrite = get(canWriteAtom);
  const counts = new Map<string, number>();
  if (!zenith) return counts;
  for (const view of get(viewsAtom)) {
    if (!view.showCounter || asksInput(view) || (view.source.kind === "function" && !canWrite)) continue;
    try {
      counts.set(view.id, (await ask(zenith, view, undefined, signal)).length);
    } catch {
      // The view says what is wrong when it opens; here it has no number.
    }
  }
  return counts;
}, (get) => get(slugAtom) ?? "");
