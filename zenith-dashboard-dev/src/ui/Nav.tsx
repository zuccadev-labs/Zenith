import { useAtomValue } from "jotai";
import { Sidebar, SidebarItem, SidebarSection } from "@zuccadev-labs/zuix/zout";
import type { ComponentProps } from "react";
import { placeNameAtom, sectionAtom, type SectionId, sectionsAtom, viewCountsAtom, viewsAtom } from "../state";
import { tools, type ToolsKey } from "../i18n/tools";
import { insight } from "../i18n/insight";
import { zen, type ZenKey } from "../i18n/zenith";
import { useLinks, useSlug } from "./navigation";

const ICONS: Record<SectionId, ComponentProps<typeof SidebarItem>["icon"]> = {
  browser: "table-cells",
  cloud: "bolt",
  logs: "list-bullet",
  config: "adjustments-horizontal",
  console: "command-line",
  push: "bell",
  security: "shield-check",
  views: "chart-bar",
  settings: "wrench",
  assistant: "chat-bubble-left-right",
  health: "signal",
  pieces: "puzzle-piece",
  keys: "key",
  webhooks: "paper-airplane",
  automation: "arrow-path",
  engine: "cpu-chip",
  flags: "power",
  devices: "computer-desktop",
  data: "archive-box",
  customers: "building-office",
};

/** The sections of an app. The classes go under it, while the browser is open. */
export function Nav() {
  const t = tools.useText();
  const z = zen.useText();
  const slug = useSlug();
  const links = useLinks();
  const sections = useAtomValue(sectionsAtom);
  const current = useAtomValue(sectionAtom);
  const item = (id: SectionId, label: string) => {
    const to = `/apps/${encodeURIComponent(slug)}/${id}`;
    return (
      <SidebarItem key={id} icon={ICONS[id]} label={label} href={links.href(to)} onClick={links.follow(to)} active={id === current && !(id === "views" && open)} />
    );
  };
  const views = useAtomValue(viewsAtom);
  const open = useAtomValue(placeNameAtom);
  const counts = useAtomValue(viewCountsAtom);
  /** The views go under their section, as Parse Dashboard lists them, while it is open; with a counter, always. */
  const listed = views.filter((v) => current === "views" || v.showCounter);
  const view = ({ id, name }: (typeof views)[number]) => {
    const to = `/apps/${encodeURIComponent(slug)}/views/${encodeURIComponent(name)}`;
    return (
      <SidebarItem
        key={`view:${id}`}
        className="nav__view"
        label={name}
        badge={counts.get(id)}
        href={links.href(to)}
        onClick={links.follow(to)}
        active={current === "views" && open === name}
      />
    );
  };
  const i = insight.useText();
  return (
    <Sidebar aria-label={t("sections")} className="side__sections">
      {sections.parse.map((id) => id === "views" ? [item(id, z("section_views")), ...listed.map(view)] : item(id, id === "settings" ? i("settings") : t(`section_${id}` as ToolsKey)))}
      <SidebarSection title={z("groupZenith")}>
        {sections.zenith.map((id) => item(id, z(`section_${id}` as ZenKey)))}
      </SidebarSection>
    </Sidebar>
  );
}
