import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { localeAtom } from "@core/state/preferences";

/** Dates as the operator reads them. An empty one is a dash. */
export function useDates() {
  const locale = useAtomValue(localeAtom);
  return useMemo(() => {
    const full = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    return {
      date: (iso: string | null | undefined) => {
        const at = iso ? new Date(iso) : null;
        return at && !Number.isNaN(at.getTime()) ? full.format(at) : "–";
      },
      took: (from?: string, to?: string) => {
        if (!from || !to) return "–";
        const ms = Date.parse(to) - Date.parse(from);
        return ms < 1000 ? `${ms} ms` : `${number.format(ms / 1000)} s`;
      },
    };
  }, [locale]);
}

/** A JSON object typed by hand. Empty is `{}`; anything else that is not an object is undefined. */
export function readObject(text: string): Record<string, unknown> | undefined {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/** A path for the REST console: its address and its query, or null when it is not one of this app's. */
export function splitPath(text: string): { route: string; query: Record<string, string> } | null {
  const clean = text.trim();
  if (!clean || /^[a-z]+:/i.test(clean) || clean.startsWith("//")) return null;
  const [path = "", search = ""] = clean.split(/\?(.*)/s);
  const route = `/${path.replace(/^\/+/, "")}`;
  return route === "/" ? null : { route, query: Object.fromEntries(new URLSearchParams(search)) };
}
