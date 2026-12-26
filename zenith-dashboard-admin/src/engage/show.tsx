/** What the lists of these areas have in common. */
import type { ReactNode } from "react";
import { useAtomValue } from "jotai";
import { Button, EmptyState } from "@zuccadev-labs/zuix/zui";
import type { IconName } from "@zuccadev-labs/zuix/zicon/core";
import { can } from "../permissions";
import { permissionsAtom } from "../state";
import { useLinks } from "../ui/links";
import { Screen } from "../ui/Screen";
import { type Names, nameIn, type Pointer } from "./data";
import { engageTexts } from "./texts";

/** Nothing to show: because of the filters, which can be removed, or because there is nothing yet. */
export function Nothing({ filtered, clear, icon, title, hint, action }: {
  filtered: boolean;
  clear?: () => void;
  icon: IconName;
  title: string;
  hint: string;
  action?: ReactNode;
}) {
  const t = engageTexts.useText();
  return (
    <EmptyState
      icon={filtered ? "magnifying-glass" : icon}
      headingLevel={2}
      title={filtered ? t("noMatches") : title}
      description={filtered ? t("noMatchesHint") : hint}
      action={filtered && clear ? <Button onClick={clear}>{t("clearFilters")}</Button> : action}
    />
  );
}

export function Gone({ title, icon, to }: { title: string; icon: IconName; to: string }) {
  const t = engageTexts.useText();
  const links = useLinks();
  return (
    <Screen title={title}>
      <EmptyState
        icon={icon}
        headingLevel={2}
        title={t("gone")}
        description={t("goneHint")}
        action={<Button onClick={() => links.go(to)}>{t("goBack")}</Button>}
      />
    </Screen>
  );
}

/** Somebody by their name, and the way to them for whoever may see the people. */
export function Someone({ of, names }: { of: Pointer | null; names: Names | undefined }) {
  const t = engageTexts.useText();
  const links = useLinks();
  const see = can(useAtomValue(permissionsAtom), "users:read");
  const name = nameIn(names, of);
  if (!of || !name) return <span className="quiet">{t("missingAccount")}</span>;
  return see ? <a className="z-link" {...links.to(`people/${encodeURIComponent(of.objectId)}`)}>{name}</a> : <>{name}</>;
}

/** What somebody of the app wrote, as plain text. */
export function Written({ text }: { text: string | undefined }) {
  const t = engageTexts.useText();
  return text?.trim() ? <p className="written">{text}</p> : <p className="quiet">{t("noText")}</p>;
}
