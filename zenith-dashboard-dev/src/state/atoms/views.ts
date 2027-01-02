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

/** The most groups a view asks for. */
export const MAX_GROUPS = 500;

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
    { $limit: MAX_GROUPS },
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

/** How many rows a view has: the database counts them, past the groups the view shows. */
export function counterOf(source: Source): Record<string, unknown>[] {
  return [...(source.kind === "group" ? pipelineOf(source).slice(0, 1) : pipelineOf(source)), { $count: "n" }];
}
async function countRows(zenith: Zenith, { source, className }: SavedView, signal?: AbortSignal): Promise<number> {
  const { results } = await zenith.call<{ results: { n?: number }[] }>(`/aggregate/${encodeURIComponent(className)}`, {
    signal,
    query: { pipeline: JSON.stringify(counterOf(source)) },
  });
  return results[0]?.n ?? 0;
}

/** How many rows each view of a function gave, once somebody opened it here. */
const functionCounts = atom(() => new Map<string, number>());

export const viewRowsAtom = resourceAtom((get, signal) => {
  const zenith = get(operatorAtom);
  const view = get(viewOpenAtom);
  const input = get(viewInputAtom);
  if (!zenith || !view || (asksInput(view) && !input)) return undefined;
  if (view.source.kind !== "function") return ask(zenith, view, input, signal);
  // Running a function is a write: a read-only account does not even ask.
  if (!get(canWriteAtom)) return undefined;
  const counts = get(functionCounts);
  const key = `${get(slugAtom)} ${view.id}`;
  return ask(zenith, view, input, signal).then((rows) => (counts.set(key, rows.length), rows));
}, (get) => JSON.stringify([get(slugAtom), get(viewOpenAtom)?.id, get(viewOpenAtom)?.source]));

/** How many rows each view with a counter gives, but the ones of a function: counting would run it. */
const databaseCounts = resourceAtom(async (get, signal): Promise<ReadonlyMap<string, number>> => {
  const zenith = get(operatorAtom);
  const counts = new Map<string, number>();
  if (!zenith) return counts;
  for (const view of get(viewsAtom)) {
    if (!view.showCounter || view.source.kind === "function") continue;
    try {
      counts.set(view.id, await countRows(zenith, view, signal));
    } catch {
      // The view says what is wrong when it opens; here it has no number.
    }
  }
  return counts;
}, (get) => get(slugAtom) ?? "");

/** The number next to each view with a counter. The one of a function has it after it is opened, never before. */
export const viewCountsAtom = atom((get): ReadonlyMap<string, number> => {
  get(viewRowsAtom);
  const slug = get(slugAtom);
  const all = new Map(get(databaseCounts).data);
  for (const { id, showCounter } of get(viewsAtom)) {
    const n = get(functionCounts).get(`${slug} ${id}`);
    if (showCounter && n !== undefined) all.set(id, n);
  }
  return all;
});
