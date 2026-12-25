import { useAtom } from "jotai";
import { Button, IconButton } from "@zuccadev-labs/zuix/zui";
import { coreTexts } from "../i18n/core";
import { localeAtom, themeAtom } from "../state/preferences";

/** Language and theme where there is no account menu yet. */
export function PreferenceButtons() {
  const t = coreTexts.useText();
  const [theme, setTheme] = useAtom(themeAtom);
  const [locale, setLocale] = useAtom(localeAtom);
  const other = locale === "es" ? "en" : "es";
  return (
    <span className="dash-row">
      <Button variant="ghost" size="sm" icon="language" lang={other} onClick={() => setLocale(other)}>
        {other === "es" ? "Español" : "English"}
      </Button>
      <IconButton
        size="sm"
        icon={theme === "dark" ? "sun" : "moon"}
        label={`${t("theme")}: ${theme === "dark" ? t("light") : t("dark")}`}
        onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
      />
    </span>
  );
}
