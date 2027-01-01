import { atom, type Atom, type WritableAtom } from "jotai";
import type { Zenith } from "@core/api/zenith";
import { type Resource, resourceAtom } from "@core/state/resource";
import { can } from "../permissions";
import { ownerOf, pathAtom, permissionsAtom, sessionAtom, zenithAtom } from "../state";
import { type Book, type BookId, BOOKS, fieldOf, isBook, routeOf } from "./definitions";

export interface Pointer {
  objectId: string;
  className: string;
}
export type Row = Record<string, unknown> & { objectId: string; names?: Names };
/** What each record that is pointed at is called, by class and id. */
export type Names = Record<string, Record<string, string>>;
export interface Page {
  results: Row[];
  count: number;
  names: Names;
  /** More linked records than `LINKED` have the name searched for: some of theirs may be missing. */
  cut?: boolean;
}

export const PAGE = 25;
/** How many linked records a search by name follows: their ids go in the address of the question. */
export const LINKED = 200;

export interface View {
  q: string;
  /** The chosen value of each filter; `owner: "me"` and `pending: "1"` are ours. */
  filters: Record<string, string>;
  order: string;
  page: number;
}
const views = atom<Partial<Record<BookId, View>>>({});
export const viewOf = (id: BookId): WritableAtom<View, [Partial<View>], void> => VIEWS[id];
const VIEWS = Object.fromEntries(
  Object.values(BOOKS).map((book) => [
    book.id,
    atom(
      (get): View => get(views)[book.id] ?? { q: "", filters: {}, order: book.order, page: 1 },
      (get, set, change: Partial<View>) => {
        const now = get(views)[book.id] ?? { q: "", filters: {}, order: book.order, page: 1 };
        // Another question starts from its first page.
        set(views, { ...get(views), [book.id]: { ...now, page: 1, ...change } });
      },
    ),
  ]),
) as Record<BookId, WritableAtom<View, [Partial<View>], void>>;

export const mayRead = (permissions: readonly string[], book: Book) => can(permissions, `${book.area}:read`);
export const mayManage = (permissions: readonly string[], book: Book) => can(permissions, `${book.area}:manage`);

type Where = Record<string, unknown>;
/** What a person typed, to be found as it is. */
const containing = (text: string) => ({ $regex: text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" });

/** The warehouses that are not switched off. */
export const IN_USE: Where = { status: { $ne: "inactive" } };

interface Asker {
  zenith: Zenith;
  permissions: readonly string[];
  me: string;
  signal?: AbortSignal;
  /** A search by the name of what is linked found more than `LINKED`, and goes on with those. */
  onCut?: () => void;
}

/** The question a view asks Zenith. The names of what is linked are looked up first: a record only keeps its id. */
export async function whereOf(book: Book, view: Pick<View, "q" | "filters">, ask: Asker): Promise<Where> {
  // What Zenith writes on its own is in the history of each record; here it would bury what people did.
  const all: Where[] = book.id === "activities" ? [{ type: { $ne: "system" } }] : [];
  for (const [name, value] of Object.entries(view.filters)) {
    if (!value || name === "low") continue;
    if (name === "owner") all.push({ "owner.objectId": ask.me });
    else if (name === "pending") all.push({ dueAt: { $ne: null }, completedAt: null });
    // The main warehouse, that Zenith makes by itself, has no state written.
    else if (book.id === "warehouses" && value === "active") all.push(IN_USE);
    else all.push({ [name]: value });
  }
  const text = view.q.trim();
  if (text) {
    const linked = await Promise.all((book.searchLinks ?? []).map(async (name): Promise<Where[]> => {
      const other = BOOKS[fieldOf(book, name).to!];
      if (!mayRead(ask.permissions, other)) return [];
      const found = await ask.zenith.call<Page>(routeOf(other), {
        query: { where: JSON.stringify(anyOf(other, text)), limit: LINKED + 1 },
        signal: ask.signal,
      });
      if (found.results.length > LINKED) ask.onCut?.();
      return found.results.length ? [{ [`${name}.objectId`]: { $in: found.results.slice(0, LINKED).map((r) => r.objectId) } }] : [];
    }));
    const some = [...book.search.map((f) => ({ [f]: containing(text) })), ...linked.flat()];
    all.push(some.length ? { $or: some } : { objectId: "" });
  }
  return all.length > 1 ? { $and: all } : all[0] ?? {};
}
/** What is asked beside the conditions: how much stock is little is told by each product. */
export const alsoOf = (view: Pick<View, "filters">) => (view.filters.low ? { low: 1 } : {});
export const anyOf = (book: Book, text: string): Where => ({ $or: book.search.map((f) => ({ [f]: containing(text) })) });

type ListAtom = WritableAtom<Resource<Page>, [], void>;
const askerAtom = atom((get): Asker | null => {
  const zenith = get(zenithAtom);
  const session = get(sessionAtom);
  return zenith && session ? { zenith, permissions: get(permissionsAtom), me: session.userId } : null;
});
export const askerOf = askerAtom as Atom<Asker | null>;

export const listAtoms = Object.fromEntries(
  Object.values(BOOKS).map((book): [BookId, ListAtom] => [
    book.id,
    resourceAtom<Page>((get, signal) => {
      const ask = get(askerAtom);
      if (!ask) return undefined;
      const view = get(VIEWS[book.id]);
      let cut = false;
      return whereOf(book, view, { ...ask, signal, onCut: () => (cut = true) }).then((where) =>
        ask.zenith.call<Page>(routeOf(book), {
          query: {
            where: JSON.stringify(where),
            ...alsoOf(view),
            order: view.order,
            limit: PAGE,
            skip: (view.page - 1) * PAGE,
            count: 1,
          },
          signal,
        })
      ).then((page) => ({ ...page, cut }));
    }, ownerOf),
  ]),
) as Record<BookId, ListAtom>;

/** The list and the record on screen, by the address. */
export const placeAtom = atom((get) => {
  const [, , , book = "", id] = get(pathAtom)?.split("/") ?? [];
  return isBook(book) ? { book: BOOKS[book], id: id ? decodeURIComponent(id) : null } : null;
});

export const recordAtom = resourceAtom<Row>((get, signal) => {
  const place = get(placeAtom);
  if (!place?.id) return undefined;
  return get(zenithAtom)?.call<Row>(routeOf(place.book, place.id), { signal });
}, (get) => `${ownerOf(get)}\0${get(placeAtom)?.book.id}\0${get(placeAtom)?.id}`);

export interface Person {
  objectId: string;
  username: string;
}
/** Who may manage a record: only asked for by who may give it to someone. */
export const peopleAtom = resourceAtom<Person[]>((get, signal) => {
  if (!can(get(permissionsAtom), "crm:manage")) return undefined;
  return get(zenithAtom)?.call<{ results: Person[] }>("/admin/crm/people", { signal }).then((r) => r.results);
}, ownerOf);

export const nameOf = (pointer: unknown, names: Names | undefined): string => {
  const p = pointer as Pointer | null | undefined;
  return p?.objectId ? names?.[p.className]?.[p.objectId] ?? "" : "";
};
export const idOf = (pointer: unknown): string | null => (pointer as Pointer | null | undefined)?.objectId ?? null;
