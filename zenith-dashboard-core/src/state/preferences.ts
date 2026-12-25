import { atom } from "jotai";
import { readPreference, writePreference } from "./storage";

export type Theme = "light" | "dark";
export type Locale = "es" | "en";

const isTheme = (v: unknown): v is Theme => v === "light" || v === "dark";
const isLocale = (v: unknown): v is Locale => v === "es" || v === "en";

const system = window.matchMedia("(prefers-color-scheme: dark)");
const systemDark = atom(system.matches);
systemDark.onMount = (set) => {
  const listen = () => set(system.matches);
  system.addEventListener("change", listen);
  return () => system.removeEventListener("change", listen);
};

/** The theme chosen here, or null to follow the system. */
const chosenTheme = atom<Theme | null>(readPreference("theme", isTheme) ?? null);

/** The theme on screen. Choosing the one the system has goes back to following it. */
export const themeAtom = atom(
  (get): Theme => get(chosenTheme) ?? (get(systemDark) ? "dark" : "light"),
  (get, set, theme: Theme) => {
    const next = theme === (get(systemDark) ? "dark" : "light") ? null : theme;
    set(chosenTheme, next);
    writePreference("theme", next ?? undefined);
  },
);

const chosenLocale = atom<Locale>(
  readPreference("locale", isLocale) ?? (navigator.languages.find((l) => /^(es|en)\b/.test(l))?.startsWith("es") ? "es" : "en"),
);
export const localeAtom = atom(
  (get) => get(chosenLocale),
  (_get, set, locale: Locale) => {
    set(chosenLocale, locale);
    writePreference("locale", locale);
  },
);
