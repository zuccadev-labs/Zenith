import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { formatMessage } from "@zuccadev-labs/zuix/zui";
import { type Locale, localeAtom } from "../state/preferences";

export type Values = Record<string, string | number>;
export type Translate<K extends string> = (key: K, values?: Values) => string;

/** Texts in both languages. English fixes the keys, so a missing Spanish text does not compile. */
export function defineTexts<const T extends Record<string, string>>(en: T, es: { [K in keyof T]: string }) {
  type Key = keyof T & string;
  const packs: Record<Locale, Record<string, string>> = { en, es };
  const translate = (locale: Locale): Translate<Key> => (key, values) =>
    values ? formatMessage(packs[locale][key]!, values, { locale }) : packs[locale][key]!;
  return {
    translate,
    useText(): Translate<Key> {
      const locale = useAtomValue(localeAtom);
      return useMemo(() => translate(locale), [locale]);
    },
  };
}
