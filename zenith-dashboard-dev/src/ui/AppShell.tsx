import { useAtom, useAtomValue } from "jotai";
import { lazy, type ReactNode, Suspense, useCallback, useMemo, useState } from "react";
import { useLocation } from "react-router";
import { Alert, Button, IconButton, Menu, type MenuEntry } from "@zuccadev-labs/zuix/zui";
import { Shell } from "@zuccadev-labs/zuix/zout";
import { AccountMenu } from "@core/ui/AccountMenu";
import { coreTexts, describeError } from "@core/i18n/core";
import { sessionAtom } from "@core/state/session";
import { texts } from "../i18n";
import { appAtom, dialogAtom, sectionAtom, settingFailedAtom, settingsAtom } from "../state";
import { insight } from "../i18n/insight";
import { AppColours } from "./AppColours";
import { ClassList } from "./ClassList";
import { Nav } from "./Nav";
import { ShellMenuContext } from "./shell-menu";
import { useLinks } from "./navigation";

const Dialogs = lazy(() => import("../screens/browser/dialogs/Dialogs"));

function AppSwitcher() {
  const t = texts.useText();
  const links = useLinks();
  const app = useAtomValue(appAtom)!;
  const apps = useAtomValue(sessionAtom)?.apps ?? [];
  const items = useMemo<MenuEntry[]>(() => [
    {
      type: "radio-group",
      id: "app",
      label: t("apps"),
      value: app.slug,
      onValueChange: (slug) => links.go(`/apps/${encodeURIComponent(slug)}/browser`),
      items: apps.map((a) => ({ value: a.slug, label: a.appName, badge: a.production ? t("production") : undefined })),
    },
    { type: "separator" },
    { type: "item", id: "all", label: t("seeApps"), icon: "table-cells", onSelect: () => links.go("/apps") },
  ], [app.slug, apps, links, t]);
  const face = (
    <span className="app-face">
      <span className="dash-clip" translate="no">{app.appName}</span>
      {app.production ? <span className="app-face__production">{t("production")}</span> : null}
    </span>
  );
  if (apps.length < 2) return <div className="app-name">{face}</div>;
  return (
    <Menu
      label={t("changeApp")}
      align="start"
      items={items}
      trigger={<Button variant="ghost" iconRight="chevron-up-down" className="app-switcher">{face}</Button>}
    />
  );
}

/** Views, filters and preferences could not be read from Zenith, or the last change was not saved there. */
function SettingsProblem() {
  const c = coreTexts.useText();
  const t = insight.useText();
  const [settings, reload] = useAtom(settingsAtom);
  const failed = useAtomValue(settingFailedAtom);
  const error = failed ?? (settings?.status === "error" ? settings.error : undefined);
  if (!error) return null;
  return (
    <div className="shell__alert">
      <Alert
        tone="danger"
        role="alert"
        title={t(failed ? "settingFailed" : "settingsUnread")}
        actions={<Button size="sm" onClick={() => reload()}>{c("retry")}</Button>}
      >
        {describeError(error, c)}
      </Alert>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const t = texts.useText();
  const c = coreTexts.useText();
  const [open, setOpen] = useState(true);
  const [overlay, setOverlay] = useState(false);
  const section = useAtomValue(sectionAtom);
  const app = useAtomValue(appAtom)!;
  const { pathname } = useLocation();
  // Going to another class from the drawer closes it.
  const [seen, setSeen] = useState(pathname);
  if (seen !== pathname) {
    setSeen(pathname);
    if (overlay) setOpen(false);
  }
  const show = useCallback(() => setOpen(true), []);
  const menu = useMemo(
    () => overlay ? <IconButton icon="bars-3" label={t("openClasses")} onClick={show} /> : null,
    [overlay, show, t],
  );
  const dialog = useAtomValue(dialogAtom);
  return (
    <>
      <Shell
        skipLinkLabel={c("skip")}
        surface="solid"
        closeWhenOverlay
        onModeChange={(m) => setOverlay(m.sidebar === "overlay")}
        sidebar={{
          label: t("classes"),
          open,
          onOpenChange: setOpen,
          content: (
            <div className="side">
              <div className="side__head">
                <AppColours app={app} />
                <AppSwitcher />
              </div>
              <Nav />
              {section === "browser" ? <ClassList /> : <div className="grow" />}
              <div className="side__foot"><AccountMenu /></div>
            </div>
          ),
        }}
      >
        <ShellMenuContext value={menu}>
          <SettingsProblem />
          {children}
        </ShellMenuContext>
      </Shell>
      {dialog ? <Suspense fallback={null}><Dialogs /></Suspense> : null}
    </>
  );
}
