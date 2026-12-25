/** How the content is told: its state, its dates and its languages, in words. */
import { useMemo } from "react";
import { Badge } from "@zuccadev-labs/zuix/zui";
import { dateOf, useFormat, type When } from "../format";
import type { Entry } from "./model";
import { type ContentText, contentTexts } from "./texts";

const TONES = { draft: "neutral", published: "success", modified: "warning" } as const;
export function StatusBadge({ status }: { status: Entry["status"] }) {
  const t = contentTexts.useText();
  return <Badge tone={TONES[status]}>{t(status)}</Badge>;
}

export function useMoment(): (when: When) => string {
  const { locale } = useFormat();
  return useMemo(() => {
    const f = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
    return (when) => {
      const date = dateOf(when);
      return date ? f.format(date) : "";
    };
  }, [locale]);
}

/** "español" of "es". */
export function useLanguage(): (code: string) => string {
  const { locale } = useFormat();
  return useMemo(() => {
    const names = new Intl.DisplayNames(locale, { type: "language" });
    return (code) => {
      const name = names.of(code) ?? code;
      return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
    };
  }, [locale]);
}

export function useBytes(): (n: number | null) => string {
  const { locale } = useFormat();
  return (n) => {
    if (n === null) return "";
    const [size, unit] = n < 1000 ? [n, "byte"] : n < 1e6 ? [n / 1e3, "kilobyte"] : [n / 1e6, "megabyte"];
    return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: size < 10 ? 1 : 0 }).format(size);
  };
}

/** Who did it: a person, the schedule or the server. Empty when it is not known. */
export function whoOf(label: string | null | undefined, names: Record<string, string> | undefined, t: ContentText): string {
  if (!label) return "";
  return names?.[label] ?? (label === "schedule" ? t("bySchedule") : /^(master|cloud)/.test(label) ? t("byServer") : "");
}
