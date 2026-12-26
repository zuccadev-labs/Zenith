/** Where the units of each product are, and how they have moved. */
import { type Atom, atom } from "jotai";
import { type Resource, resourceAtom } from "@core/state/resource";
import type { When } from "../format";
import { ownerOf, zenithAtom } from "../state";
import { pageQuery, viewAtom } from "../ui/list";
import { type Book, BOOKS, routeOf } from "./definitions";
import { anyOf, type Names, type Page, placeAtom, type Pointer, type Row } from "./state";

/** The one there always is once there are several: what names no warehouse is of this one. */
export const MAIN = "main";

/** The main warehouse, or null in a project that keeps all its stock together. */
export const mainAtom = resourceAtom<Row | null>((get, signal) =>
  get(zenithAtom)?.call<Page>(routeOf(BOOKS.warehouses), {
    query: { where: JSON.stringify({ objectId: MAIN }), limit: 1 },
    signal,
  }).then((r) => r.results[0] ?? null), ownerOf);

/** For the lists that have nothing to do with warehouses, that do not ask for it. */
const noneAtom = atom<Resource<Row | null>>({ status: "ready", data: null });
export const mainFor = (book: Book): Atom<Resource<Row | null>> => book.id === "orders" ? mainAtom : noneAtom;

/** The units a product has in a warehouse. */
export interface Place {
  warehouse: Pointer;
  warehouseName: string | null;
  status: string;
  isDefault: boolean;
  quantity: number;
}
export interface Moving {
  objectId: string;
  name: string;
  /** Where its units leave from, when that is already known. */
  from?: string;
}
/** The product whose units are being taken to another warehouse. */
export const movingAtom = atom<Moving | null>(null);

const productAtom = atom((get) => {
  const place = get(placeAtom);
  return get(movingAtom)?.objectId ?? (place?.book.id === "products" ? place.id : null);
});
export const placesAtom = resourceAtom<Place[]>((get, signal) => {
  const id = get(productAtom);
  if (!id) return undefined;
  return get(zenithAtom)?.call<{ results: Place[] }>(`${routeOf(BOOKS.products, id)}/warehouses`, { signal }).then((r) => r.results);
}, (get) => `${ownerOf(get)}\0${get(productAtom)}`);

export interface Held {
  productId: string;
  sku: string;
  name: string;
  unit?: string;
  quantity: number;
  total: number;
}
const heldViews = viewAtom({ of: "", q: "" });
/** The page and the search of the warehouse on screen: those of another one do not count. */
export const heldViewAtom = atom((get) => {
  const view = get(heldViews);
  const of = get(placeAtom)?.id ?? "";
  return view.of === of ? view : { of, q: "", page: 1 };
}, (get, set, change: { q?: string; page?: number }) => {
  const now = get(heldViewAtom);
  set(heldViews, { ...now, page: 1, ...change });
});
export const heldAtom = resourceAtom<{ results: Held[]; count: number }>((get, signal) => {
  const place = get(placeAtom);
  if (place?.book.id !== "warehouses" || !place.id) return undefined;
  const { q, page } = get(heldViewAtom);
  return get(zenithAtom)?.call(`${routeOf(place.book, place.id)}/stock`, {
    query: { ...pageQuery(page), ...(q.trim() ? { where: JSON.stringify(anyOf(BOOKS.products, q.trim())) } : {}) },
    signal,
  });
}, (get) => `${ownerOf(get)}\0${get(placeAtom)?.id}`);

export const MOVEMENTS = ["initial", "adjustment", "transfer", "sale", "purchase", "undo"] as const;
export type MovementType = typeof MOVEMENTS[number];
export interface Movement {
  objectId: string;
  type: MovementType;
  createdAt: When;
  product: Pointer;
  productName?: string;
  qty: number;
  /** What it changes the total: nothing when the units only go from one warehouse to another. */
  change: number;
  from?: Pointer;
  to?: Pointer;
  order?: Pointer;
  user?: Pointer;
  reason?: string;
}
export const NO_FILTERS = { type: "", productId: "", product: "", warehouseId: "", warehouse: "", orderId: "", order: "" };
export type MovementFilters = typeof NO_FILTERS;
export const movementsViewAtom = viewAtom(NO_FILTERS);
export const movementsAtom = resourceAtom<{ results: Movement[]; count: number; names: Names }>((get, signal) => {
  const { type, productId, warehouseId, orderId, page } = get(movementsViewAtom);
  const asked = Object.fromEntries(Object.entries({ type, productId, warehouseId, orderId }).filter(([, v]) => v));
  return get(zenithAtom)?.call("/admin/erp/movements", { query: { ...pageQuery(page), ...asked }, signal });
}, ownerOf);

/** How much of a product one can take from a warehouse, and what is wrong with taking it to another. */
export type TransferProblem = "requiredField" | "sameWarehouse" | "tooManyThere";
export function transferProblems(
  form: { from: string; to: string; units: number | null; reason: string },
  places: readonly Place[],
): Partial<Record<"from" | "to" | "units" | "reason", TransferProblem>> {
  const there = places.find((p) => p.warehouse.objectId === form.from)?.quantity ?? 0;
  return {
    ...(form.from ? {} : { from: "requiredField" as const }),
    ...(!form.to ? { to: "requiredField" as const } : form.to === form.from ? { to: "sameWarehouse" as const } : {}),
    ...(!form.units ? { units: "requiredField" as const } : form.from && form.units > there ? { units: "tooManyThere" as const } : {}),
    ...(form.reason.trim() ? {} : { reason: "requiredField" as const }),
  };
}
