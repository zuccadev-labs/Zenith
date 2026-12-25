import { useAtomValue, useStore } from "jotai";
import { type MouseEvent, useCallback, useMemo } from "react";
import { useHref, useNavigate } from "react-router";
import { slugAtom, type View, viewAtom, writeView } from "../state";

/** Address of a class in the browser, with the view it opens with. */
export const classPath = (slug: string, className: string, view: Partial<View> = {}): string =>
  `/apps/${encodeURIComponent(slug)}/browser/${encodeURIComponent(className)}${writeView(view)}`;

/** Props for a link that zuix draws: a real address, and navigation without loading the page. */
export function useLinks() {
  const root = useHref("/").replace(/\/$/, "");
  const navigate = useNavigate();
  return useMemo(() => ({
    href: (to: string) => root + to,
    follow: (to: string) => (event: MouseEvent | { preventDefault(): void }) => {
      const e = event as MouseEvent;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.button ?? 0) !== 0) return;
      e.preventDefault();
      navigate(to);
    },
    go: (to: string) => navigate(to),
  }), [root, navigate]);
}

/** Changes the view of the open class, in the address. A new filter, order or size starts at page one. */
export function useSetView(): (change: Partial<View>, o?: { replace?: boolean }) => void {
  const store = useStore();
  const navigate = useNavigate();
  return useCallback((change, o) => {
    navigate({ search: writeView({ ...store.get(viewAtom), page: 1, ...change }) }, { replace: o?.replace });
  }, [store, navigate]);
}

export const useSlug = (): string => useAtomValue(slugAtom) ?? "";
