import { useAtomValue } from "jotai";
import { type MouseEvent, useMemo } from "react";
import { useHref, useNavigate } from "react-router";
import { slugAtom } from "../state";

/** Addresses inside the app on screen, for links that zuix draws: real ones, followed without loading the page. */
export function useLinks() {
  const root = useHref("/").replace(/\/$/, "");
  const navigate = useNavigate();
  const slug = useAtomValue(slugAtom) ?? "";
  return useMemo(() => {
    const path = (to: string) => `/apps/${encodeURIComponent(slug)}/${to}`;
    return {
      go: (to: string, replace = false) => navigate(path(to), { replace }),
      to: (to: string) => ({
        href: root + path(to),
        onClick: (e: MouseEvent) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          navigate(path(to));
        },
      }),
    };
  }, [root, navigate, slug]);
}
