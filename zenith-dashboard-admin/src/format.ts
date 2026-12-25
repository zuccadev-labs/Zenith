import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { localeAtom } from "@core/state/preferences";

/** A date from Zenith: text, or Parse's `{__type: "Date", iso}`. */
export type When = string | { iso: string } | null | undefined;
export const dateOf = (when: When): Date | null => {
  const date = new Date((typeof when === "object" ? when?.iso : when) ?? NaN);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function useFormat() {
  const locale = useAtomValue(localeAtom);
  return useMemo(() => {
    const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
    const number = new Intl.NumberFormat(locale);
    return {
      locale,
      day: (when: When): string => {
        const date = dateOf(when);
        return date ? day.format(date) : "";
      },
      number: (n: number): string => number.format(n),
      /** "December" of "2026-12". */
      month: (ym: string): string => {
        const [y, m] = ym.split("-").map(Number);
        return new Intl.DateTimeFormat(locale, { month: "long" }).format(new Date(y!, m! - 1, 1));
      },
      /** "December 2026" of "2026-12". */
      monthYear: (ym: string): string => {
        const [y, m] = ym.split("-").map(Number);
        return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(new Date(y!, m! - 1, 1));
      },
    };
  }, [locale]);
}
