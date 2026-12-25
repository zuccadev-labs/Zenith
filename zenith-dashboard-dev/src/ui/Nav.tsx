import { useAtomValue } from "jotai";
import { Sidebar, SidebarItem } from "@zuccadev-labs/zuix/zout";
import type { ComponentProps } from "react";
import { sectionAtom, type SectionId, sectionsAtom } from "../state";
import { tools } from "../i18n/tools";
import { useLinks, useSlug } from "./navigation";

const ICONS: Record<SectionId, ComponentProps<typeof SidebarItem>["icon"]> = {
  browser: "table-cells",
  cloud: "bolt",
  logs: "list-bullet",
  config: "adjustments-horizontal",
  console: "command-line",
  push: "bell",
  security: "shield-check",
};

/** The sections of an app. The classes go under it, while the browser is open. */
export function Nav() {
  const t = tools.useText();
  const slug = useSlug();
  const links = useLinks();
  const sections = useAtomValue(sectionsAtom);
  const current = useAtomValue(sectionAtom);
  return (
    <Sidebar aria-label={t("sections")} className="side__sections">
      {sections.map((id) => {
        const to = `/apps/${encodeURIComponent(slug)}/${id}`;
        return (
          <SidebarItem
            key={id}
            icon={ICONS[id]}
            label={t(`section_${id}`)}
            href={links.href(to)}
            onClick={links.follow(to)}
            active={id === current}
          />
        );
      })}
    </Sidebar>
  );
}
