import { useAtomValue, useSetAtom } from "jotai";
import { type ReactNode, useEffect, useLayoutEffect } from "react";
import { ErrorState, LocaleProvider, Spinner, ToastProvider } from "@zuccadev-labs/zuix/zui";
import es from "@zuccadev-labs/zuix/zui/locales/es";
import esLayouts from "@zuccadev-labs/zuix/zout/locales/es";
import { whenSignedOut } from "../api/client";
import { coreTexts, describeError } from "../i18n/core";
import { localeAtom, themeAtom } from "../state/preferences";
import { loadSessionAtom, sessionStateAtom } from "../state/session";
import { LoginPage } from "./LoginPage";

const MESSAGES = [es, esLayouts];

/** What every dashboard shares, whatever its sign-in is: language, theme and notices. */
export function DashboardFrame({ children }: { children: ReactNode }) {
  const locale = useAtomValue(localeAtom);
  const theme = useAtomValue(themeAtom);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    root.lang = locale;
    // The browser's own bars take the colour of the page, which only the theme's styles know.
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]') ?? document.createElement("meta");
    meta.name = "theme-color";
    meta.content = getComputedStyle(document.body).backgroundColor;
    document.head.append(meta);
  }, [theme, locale]);
  return (
    <LocaleProvider locale={locale} messages={MESSAGES}>
      <ToastProvider position="bottom-right">
        {children}
      </ToastProvider>
    </LocaleProvider>
  );
}

/** The same with the sign-in of the dashboard's own users in front of everything. */
export function DashboardRoot({ name, children }: { name: string; children: ReactNode }) {
  return (
    <DashboardFrame>
      <Gate name={name}>{children}</Gate>
    </DashboardFrame>
  );
}

function Gate({ name, children }: { name: string; children: ReactNode }) {
  const state = useAtomValue(sessionStateAtom);
  const load = useSetAtom(loadSessionAtom);
  const setState = useSetAtom(sessionStateAtom);
  const t = coreTexts.useText();
  useEffect(() => {
    whenSignedOut(() => setState({ status: "signedOut" }));
    void load();
  }, [load, setState]);
  switch (state.status) {
    case "loading":
      return (
        <div className="dash-center">
          <Spinner size="lg" />
        </div>
      );
    case "signedOut":
      return <LoginPage name={name} />;
    case "error":
      return (
        <main className="dash-center">
          <ErrorState
            title={t("loadFailed")}
            message={describeError(state.error, t)}
            retryLabel={t("retry")}
            onRetry={() => void load()}
          />
        </main>
      );
    case "signedIn":
      return children;
  }
}
