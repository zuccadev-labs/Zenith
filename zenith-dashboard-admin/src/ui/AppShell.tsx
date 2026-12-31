import { useAtomValue, useSetAtom } from "jotai";
import { type ReactNode, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Button, IconButton, Menu, useToast } from "@zuccadev-labs/zuix/zui";
import { Shell, Sidebar, SidebarItem, SidebarSection } from "@zuccadev-labs/zuix/zout";
import { coreTexts } from "@core/i18n/core";
import { PersonMenu } from "@core/ui/AccountMenu";
import { texts } from "../i18n";
import { appAtom, appsAtom, moduleAtom, modulesAtom, sessionAtom, signOutAtom, unreadAtom } from "../state";
import type { GroupId, Module } from "../modules";
import { useLinks } from "./links";

const GROUPS: readonly GroupId[] = ["customersGroup", "sales", "operations", "contentGroup", "community", "reach", "appsGroup", "team", "serverGroup"];

/** Whose dashboard this is: the app's name, and the way to another one. */
function AppName() {
  const t = texts.useText();
  const navigate = useNavigate();
  const app = useAtomValue(appAtom)!;
  const apps = useAtomValue(appsAtom).data ?? [];
  const face = (
    <span className="brand__face">
      <span className="brand__name" translate="no">{app.appName}</span>
      {app.production ? <span className="brand__note">{t("production")}</span> : null}
    </span>
  );
  if (apps.length < 2) return <div className="brand">{face}</div>;
  return (
    <Menu
      label={t("changeApp")}
      align="start"
      items={[{
        type: "radio-group",
        id: "app",
        label: t("changeApp"),
        value: app.slug,
        onValueChange: (slug) => navigate(`/apps/${encodeURIComponent(slug)}/`),
        items: apps.map((a) => ({ value: a.slug, label: a.appName })),
      }]}
      trigger={<Button variant="ghost" iconRight="chevron-up-down" className="brand">{face}</Button>}
    />
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const t = texts.useText();
  const c = coreTexts.useText();
  const links = useLinks();
  const { toast } = useToast();
  const [open, setOpen] = useState(true);
  const [overlay, setOverlay] = useState(false);
  const app = useAtomValue(appAtom)!;
  const session = useAtomValue(sessionAtom)!;
  const modules = useAtomValue(modulesAtom);
  const current = useAtomValue(moduleAtom);
  const unread = useAtomValue(unreadAtom).data;
  const refreshUnread = useSetAtom(unreadAtom);
  const signOut = useSetAtom(signOutAtom);
  const { pathname } = useLocation();
  // Going to another area from the drawer closes it.
  const [seen, setSeen] = useState(pathname);
  if (seen !== pathname) {
    setSeen(pathname);
    if (overlay) setOpen(false);
  }
  useEffect(() => {
    // What arrived while the person was in another tab.
    const look = () => document.visibilityState === "visible" && refreshUnread();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [refreshUnread]);
  const item = (m: Module) => (
    <SidebarItem
      key={m.id}
      icon={m.icon}
      label={t(m.id)}
      active={m.id === current}
      badge={m.id === "notifications" && unread ? unread : undefined}
      {...links.to(m.path)}
    />
  );
  return (
    <Shell
      skipLinkLabel={c("skip")}
      surface="solid"
      closeWhenOverlay
      onModeChange={(m) => setOverlay(m.sidebar === "overlay")}
      header={overlay
        ? (
          <div className="topbar">
            <IconButton icon="bars-3" label={t("openMenu")} onClick={() => setOpen(true)} />
            <span className="dash-clip" translate="no">{app.appName}</span>
          </div>
        )
        : undefined}
      sidebar={{
        label: t("navigation"),
        open,
        onOpenChange: setOpen,
        content: (
          <div className="side">
            <AppName />
            <Sidebar aria-label={t("navigation")} className="side__nav">
              {modules.filter((m) => !m.group).map(item)}
              {GROUPS.map((group) => {
                const inside = modules.filter((m) => m.group === group);
                return inside.length ? <SidebarSection key={group} title={t(group)}>{inside.map(item)}</SidebarSection> : null;
              })}
            </Sidebar>
            <div className="side__foot">
              <PersonMenu
                name={session.username}
                entries={[
                  { id: "account", label: t("account"), icon: "user", onSelect: () => links.go("account") },
                  { type: "separator" },
                ]}
                onSignOut={async () => {
                  const { closedInZenith } = await signOut();
                  if (!closedInZenith) toast({ title: t("signedOutHereOnly"), intent: "warning" });
                }}
              />
            </div>
          </div>
        ),
      }}
    >
      {children}
    </Shell>
  );
}
