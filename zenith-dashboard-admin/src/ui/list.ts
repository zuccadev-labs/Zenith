import { atom, type WritableAtom } from "jotai";

export const PAGE = 25;
export interface Page<T> {
  results: T[];
  count: number;
}
/** What of a page is asked for to Zenith. */
export const pageQuery = (page: number) => ({ limit: PAGE, skip: (page - 1) * PAGE, count: 1 });

/** What a list is asked for. Another question starts from its first page. */
export function viewAtom<F extends object>(start: F): WritableAtom<F & { page: number }, [Partial<F & { page: number }>], void> {
  const view = atom({ ...start, page: 1 });
  return atom((get) => get(view), (get, set, change) => set(view, { ...get(view), page: 1, ...change }));
}
