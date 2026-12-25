import { atom } from "jotai";
import { type Filter, readFilters, toWhere, uniqueField } from "@core/parse/filters";
import type { ParseObject, Pointer } from "@core/parse/types";
import { toText } from "@core/parse/values";
import { resourceAtom } from "@core/state/resource";
import { searchAtom, slugAtom, zenithAtom } from "./location";
import { pointerKeysAtom } from "./columns";
import { classNameAtom, fieldsOfAtom, schemaAtom } from "./schemas";

export const PAGE_SIZES = [50, 100, 200, 500];
const DEFAULT_SIZE = 100;
/** Rows Zenith lets a query skip. */
const MAX_SKIP = 100_000;

/** The objects of a relation: the class on screen is its target. */
export interface RelationOf {
  className: string;
  objectId: string;
  key: string;
}

export interface View {
  filters: Filter[];
  match: "all" | "any";
  /** A field, with `-` in front for descending. */
  order: string;
  page: number;
  size: number;
  relation?: RelationOf;
}

export function readView(search: string): View {
  const q = new URLSearchParams(search);
  const size = Number(q.get("size"));
  const page = Math.trunc(Number(q.get("page")));
  const [className, objectId, key] = (q.get("rel") ?? "").split(":");
  const order = q.get("order") ?? "";
  return {
    filters: readFilters(q.get("filters") ?? ""),
    match: q.get("match") === "any" ? "any" : "all",
    order: /^-?[A-Za-z_][A-Za-z0-9_]*$/.test(order) ? order : "-createdAt",
    page: page >= 1 ? page : 1,
    size: PAGE_SIZES.includes(size) ? size : DEFAULT_SIZE,
    relation: className && objectId && key ? { className, objectId, key } : undefined,
  };
}

/** The query string of a view; what is as by default is left out. */
export function writeView(view: Partial<View>): string {
  const q = new URLSearchParams();
  if (view.relation) q.set("rel", `${view.relation.className}:${view.relation.objectId}:${view.relation.key}`);
  if (view.filters?.length) q.set("filters", JSON.stringify(view.filters));
  if (view.match === "any") q.set("match", "any");
  if (view.order && view.order !== "-createdAt") q.set("order", view.order);
  if (view.page && view.page > 1) q.set("page", String(view.page));
  if (view.size && view.size !== DEFAULT_SIZE) q.set("size", String(view.size));
  const text = q.toString();
  return text ? `?${text}` : "";
}

export const viewAtom = atom((get) => readView(get(searchAtom)));

/** What the query selects, without order or page: it is also what counting, exporting and purging by filter use. */
const whereTextAtom = atom((get) => {
  const { filters, match, relation } = get(viewAtom);
  const where = toWhere(filters, get(classNameAtom) ?? "", get(fieldsOfAtom), match);
  if (!relation) return JSON.stringify(where);
  const related = {
    $relatedTo: {
      object: { __type: "Pointer", className: relation.className, objectId: relation.objectId },
      key: relation.key,
    },
  };
  return JSON.stringify("$or" in where || "$and" in where ? { ...related, $and: [where] } : { ...related, ...where });
});
export const whereAtom = atom((get) => JSON.parse(get(whereTextAtom)) as Record<string, unknown>);

const scope = (get: <V>(a: import("jotai").Atom<V>) => V) => {
  const { relation } = get(viewAtom);
  return `${get(slugAtom)}/${get(classNameAtom)}/${relation ? Object.values(relation).join(":") : ""}`;
};

/** The field whose different values are listed instead of the rows. */
export const uniqueAtom = atom((get) => uniqueField(get(viewAtom).filters, get(classNameAtom) ?? ""));
export const uniqueValuesAtom = resourceAtom((get, signal) => {
  const field = get(uniqueAtom);
  if (!field) return undefined;
  return get(zenithAtom)?.call<{ results: unknown[] }>(`/aggregate/${get(classNameAtom)}`, {
    signal,
    query: { distinct: field, where: JSON.stringify(get(whereAtom)) },
  }).then((r) => r.results);
}, (get) => `${scope(get)}|${get(uniqueAtom)}`);

const loaded = resourceAtom((get, signal) => {
  const zenith = get(zenithAtom);
  const schema = get(schemaAtom);
  if (!zenith || !schema || get(uniqueAtom)) return undefined;
  const { order, page, size } = get(viewAtom);
  return zenith.find(schema.className, {
    where: get(whereAtom),
    order,
    limit: size,
    skip: Math.min((page - 1) * size, MAX_SKIP),
  }, signal).then((r) => r.results);
}, scope);

/** Rows changed here since they were loaded, so an edit shows without asking for the page again. */
const patches = atom<{ of: readonly ParseObject[] | undefined; rows: ReadonlyMap<string, ParseObject> }>({
  of: undefined,
  rows: new Map(),
});

export const rowsAtom = atom(
  (get) => {
    const page = get(loaded);
    const patch = get(patches);
    if (!page.data || patch.of !== page.data || !patch.rows.size) return page;
    return { ...page, data: page.data.map((r) => patch.rows.get(r.objectId) ?? r) };
  },
  (get, set, row: ParseObject) => {
    const of = get(loaded).data;
    const patch = get(patches);
    set(patches, { of, rows: new Map(patch.of === of ? patch.rows : []).set(row.objectId, row) });
  },
);

/**
 * What stands for each object the rows on screen point to, by `class id`, when a field of its class was chosen for it.
 * It is asked apart, so that a row keeps its pointers as they are.
 */
export const pointerLabelsAtom = resourceAtom(async (get, signal): Promise<ReadonlyMap<string, string>> => {
  const labels = new Map<string, string>();
  const zenith = get(zenithAtom);
  const keys = get(pointerKeysAtom) ?? {};
  const wanted = new Map<string, Set<string>>();
  for (const row of Object.keys(keys).length ? get(loaded).data ?? [] : []) {
    for (const value of Object.values(row)) {
      const p = value as Pointer | null;
      if (p?.__type !== "Pointer" || !keys[p.className]) continue;
      if (!wanted.has(p.className)) wanted.set(p.className, new Set());
      wanted.get(p.className)!.add(p.objectId);
    }
  }
  await Promise.all([...wanted].flatMap(([className, set]) => {
    const ids = [...set];
    return Array.from({ length: Math.ceil(ids.length / 100) }, async (_, i) => {
      const some = ids.slice(i * 100, (i + 1) * 100);
      const { results } = await zenith!.find(className, { where: { objectId: { $in: some } }, keys: [keys[className]!], limit: 100 }, signal);
      for (const row of results) labels.set(`${className} ${row.objectId}`, toText(row[keys[className]!]));
    });
  }));
  return labels;
}, scope);

export const countAtom = resourceAtom((get, signal) => {
  const zenith = get(zenithAtom);
  const schema = get(schemaAtom);
  if (!zenith || !schema) return undefined;
  return zenith.find(schema.className, { where: get(whereAtom), count: true, limit: 0 }, signal).then((r) => r.count ?? 0);
}, scope);

/** Asks again for the page and its count. */
export const reloadRowsAtom = atom(null, (_get, set) => {
  set(loaded);
  set(countAtom);
  set(uniqueValuesAtom);
});

const NOTHING: readonly string[] = [];
const chosen = atom<{ scope: string; ids: readonly string[] }>({ scope: "", ids: NOTHING });
/** Selected rows. Another class, relation or filter starts with none. */
export const selectionAtom = atom(
  (get) => {
    const { scope: of, ids } = get(chosen);
    return of === scope(get) + get(whereTextAtom) ? ids : NOTHING;
  },
  (get, set, ids: readonly string[]) => set(chosen, { scope: scope(get) + get(whereTextAtom), ids }),
);

/** Whether the filter editor is open. */
export const filterEditorAtom = atom(false);
