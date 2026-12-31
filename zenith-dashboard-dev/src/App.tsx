import { useAtomValue, useSetAtom } from "jotai";
import { lazy, Suspense, useLayoutEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { EmptyState, Spinner } from "@zuccadev-labs/zuix/zui";
import { sessionAtom } from "@core/state/session";
import { appAtom, locationAtom } from "./state";
import { texts } from "./i18n";
import { AppShell } from "./ui/AppShell";
import { AppLink } from "./ui/AppLink";

const Apps = lazy(() => import("./screens/Apps"));
const Browser = lazy(() => import("./screens/browser/Browser"));
const Cloud = lazy(() => import("./screens/tools/Cloud"));
const Logs = lazy(() => import("./screens/tools/Logs"));
const Config = lazy(() => import("./screens/tools/Config"));
const Console = lazy(() => import("./screens/tools/Console"));
const Push = lazy(() => import("./screens/tools/Push"));
const Security = lazy(() => import("./screens/tools/Security"));
const Settings = lazy(() => import("./screens/tools/Settings"));
const Views = lazy(() => import("./screens/views/Views"));
const Assistant = lazy(() => import("./screens/zenith/Assistant"));
const Health = lazy(() => import("./screens/zenith/Health"));
const Pieces = lazy(() => import("./screens/zenith/Pieces"));
const Keys = lazy(() => import("./screens/zenith/Keys"));
const Webhooks = lazy(() => import("./screens/zenith/Webhooks"));
const Automation = lazy(() => import("./screens/zenith/Automation"));
const Engine = lazy(() => import("./screens/zenith/Engine"));
const Flags = lazy(() => import("./screens/zenith/Flags"));
const Devices = lazy(() => import("./screens/zenith/Devices"));
const Data = lazy(() => import("./screens/zenith/Data"));
const Customers = lazy(() => import("./screens/zenith/Customers"));

function LocationSync() {
  const { pathname, search } = useLocation();
  const set = useSetAtom(locationAtom);
  useLayoutEffect(() => set({ pathname, search }), [pathname, search, set]);
  return null;
}

const loading = (
  <div className="dash-center">
    <Spinner size="lg" />
  </div>
);

function Home() {
  const apps = useAtomValue(sessionAtom)?.apps ?? [];
  return apps.length === 1
    ? <Navigate to={`/apps/${encodeURIComponent(apps[0]!.slug)}/browser`} replace />
    : <Navigate to="/apps" replace />;
}

function InApp() {
  const t = texts.useText();
  const app = useAtomValue(appAtom);
  const { pathname } = useLocation();
  const located = useAtomValue(locationAtom).pathname === pathname;
  if (!app) return located ? <NotFound title={t("appNotFound")} /> : loading;
  return (
    <AppShell>
      <Suspense fallback={loading}>
        <Routes>
          <Route path="browser/:className?" element={<Browser />} />
          <Route path="cloud/:tab?" element={<Cloud />} />
          <Route path="logs" element={<Logs />} />
          <Route path="config" element={<Config />} />
          <Route path="console/:tab?" element={<Console />} />
          <Route path="push/:tab?" element={<Push />} />
          <Route path="security" element={<Security />} />
          <Route path="settings" element={<Settings />} />
          <Route path="views/:name?" element={<Views />} />
          <Route path="assistant" element={<Assistant />} />
          <Route path="health" element={<Health />} />
          <Route path="pieces" element={<Pieces />} />
          <Route path="keys" element={<Keys />} />
          <Route path="webhooks" element={<Webhooks />} />
          <Route path="automation" element={<Automation />} />
          <Route path="engine/:tab?" element={<Engine />} />
          <Route path="flags" element={<Flags />} />
          <Route path="devices" element={<Devices />} />
          <Route path="data/:tab?" element={<Data />} />
          <Route path="customers/:tab?" element={<Customers />} />
          <Route path="" element={<Navigate to="browser" replace />} />
          <Route path="*" element={<NotFound title={t("pageNotFound")} nested />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}

function NotFound({ title, nested }: { title: string; nested?: boolean }) {
  const t = texts.useText();
  const content = (
    <EmptyState
      icon="magnifying-glass"
      title={title}
      headingLevel={2}
      action={<AppLink to="/apps" className="z-btn z-btn--secondary">{t("seeApps")}</AppLink>}
    />
  );
  return nested ? <div className="dash-center">{content}</div> : <main className="dash-center">{content}</main>;
}

export function App() {
  const t = texts.useText();
  return (
    <>
      <LocationSync />
      <Suspense fallback={loading}>
        <Routes>
          <Route index element={<Home />} />
          <Route path="apps" element={<Apps />} />
          <Route path="apps/:slug/*" element={<InApp />} />
          <Route path="*" element={<NotFound title={t("pageNotFound")} />} />
        </Routes>
      </Suspense>
    </>
  );
}
