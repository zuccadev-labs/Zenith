import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Button, Menu, type MenuEntry, useToast } from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "../i18n/core";
import { localeAtom, themeAtom } from "../state/preferences";
import { sessionAtom, signOutAtom } from "../state/session";

/** The operator: language, theme and the way out. */
export function AccountMenu() {
  const session = useAtomValue(sessionAtom);
  const signOut = useSetAtom(signOutAtom);
  if (!session) return null;
  return <PersonMenu name={session.user} onSignOut={session.canSignOut ? signOut : undefined} />;
}

/** The menu of whoever is signed in: what `entries` adds, language, theme and the way out. */
export function PersonMenu({ name, entries = [], onSignOut }: {
  name: string;
  entries?: MenuEntry[];
  onSignOut?: () => Promise<unknown>;
}) {
  const t = coreTexts.useText();
  const { toast } = useToast();
  const [theme, setTheme] = useAtom(themeAtom);
  const [locale, setLocale] = useAtom(localeAtom);
  const items: MenuEntry[] = [
    ...entries,
    {
      type: "radio-group",
      id: "locale",
      label: t("language"),
      value: locale,
      onValueChange: (v) => setLocale(v as "es" | "en"),
      items: [{ value: "es", label: "Español" }, { value: "en", label: "English" }],
    },
    {
      type: "radio-group",
      id: "theme",
      label: t("theme"),
      value: theme,
      onValueChange: (v) => setTheme(v as "light" | "dark"),
      items: [{ value: "light", label: t("light") }, { value: "dark", label: t("dark") }],
    },
  ];
  if (onSignOut) {
    items.push({ type: "separator" }, {
      id: "out",
      label: t("signOut"),
      icon: "arrow-left-start-on-rectangle",
      onSelect: () => {
        onSignOut().catch((e) => toast({ title: describeError(e, t), intent: "danger" }));
      },
    });
  }
  return (
    <Menu
      label={name}
      items={items}
      trigger={
        <Button variant="ghost" icon="user-circle" iconRight="chevron-up-down" className="dash-account">
          <span className="dash-clip" translate="no">{name}</span>
        </Button>
      }
    />
  );
}
