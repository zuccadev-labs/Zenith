import { useAtomValue, useSetAtom } from "jotai";
import { lazy, type ReactNode, Suspense, useEffect, useLayoutEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { Button, EmptyState, ErrorBoundary, ErrorState, Spinner } from "@zuccadev-labs/zuix/zui";
import { whenSignedOut } from "@core/api/client";
import { coreTexts } from "@core/i18n/core";
import { BOOKS } from "./books/definitions";
import { texts, useDescribe } from "./i18n";
import { AppsPage } from "./screens/Apps";
import { LoginPage } from "./screens/Login";
import { accessAtom, appAtom, appsAtom, loadSessionAtom, pathAtom, sessionEndedAtom, sessionStateAtom, slugAtom, slugOf } from "./state";
import { AppShell } from "./ui/AppShell";
import { useLinks } from "./ui/links";

const Home = lazy(() => import("./screens/Home"));
const Notifications = lazy(() => import("./screens/Notifications"));
const Book = lazy(() => import("./books/BookPage"));
const Record = lazy(() => import("./books/RecordPage"));
const Numbering = lazy(() => import("./books/NumberingPage"));
const Movements = lazy(() => import("./books/MovementsPage"));
const Content = lazy(() => import("./content/ContentPage"));
const Entry = lazy(() => import("./content/EntryPage"));
const Media = lazy(() => import("./content/MediaPage"));
const Types = lazy(() => import("./content/TypesPage"));
const Type = lazy(() => import("./content/TypePage"));
const Customers = lazy(() => import("./customers/CustomersPage"));
const Customer = lazy(() => import("./customers/CustomerPage"));
const Licences = lazy(() => import("./customers/LicencesPage"));
const Plans = lazy(() => import("./customers/PlansPage"));
const Usage = lazy(() => import("./customers/UsagePage"));
const Subscriptions = lazy(() => import("./customers/SubscriptionsPage"));
const Automations = lazy(() => import("./engage/AutomationsPage"));
const Automation = lazy(() => import("./engage/AutomationPage"));
const Workflows = lazy(() => import("./engage/WorkflowsPage"));
const Workflow = lazy(() => import("./engage/WorkflowPage"));
const Campaigns = lazy(() => import("./engage/CampaignsPage"));
const Blog = lazy(() => import("./engage/BlogPage"));
const Post = lazy(() => import("./engage/PostPage"));
const Forum = lazy(() => import("./engage/ForumPage"));
const Thread = lazy(() => import("./engage/ThreadPage"));
const ForumCategories = lazy(() => import("./engage/CategoriesPage"));
const Premium = lazy(() => import("./engage/PremiumPage"));
const Workspaces = lazy(() => import("./engage/WorkspacesPage"));
const Workspace = lazy(() => import("./engage/WorkspacePage"));
const Server = lazy(() => import("./operate/ServerPage"));
const Background = lazy(() => import("./operate/BackgroundPage"));
const ServerLog = lazy(() => import("./operate/LogPage"));
const AppVersions = lazy(() => import("./apps/AppsPage"));
const Devices = lazy(() => import("./apps/DevicesPage"));
const People = lazy(() => import("./team/PeoplePage"));
const Person = lazy(() => import("./team/PersonPage"));
const Roles = lazy(() => import("./team/RolesPage"));
const Role = lazy(() => import("./team/RolePage"));
const Audit = lazy(() => import("./team/AuditPage"));
const Account = lazy(() => import("./screens/account/Account"));
const SetUp = lazy(() => import("./screens/account/SetUp"));

const loading = (
  <div className="dash-center">
    <Spinner size="lg" />
  </div>
);

function Failed({ error, retry }: { error: unknown; retry: () => void }) {
  const c = coreTexts.useText();
  const describe = useDescribe();
  return (
    <main className="dash-center">
      <ErrorState title={c("loadFailed")} message={describe(error)} retryLabel={c("retry")} onRetry={retry} />
    </main>
  );
}

function NotFound({ title, action }: { title: string; action: ReactNode }) {
  return (
    <div className="dash-center">
      <EmptyState icon="magnifying-glass" title={title} headingLevel={2} action={action} />
    </div>
  );
}

/** What the person may open once Zenith has said who they are. */
function InApp() {
  const t = texts.useText();
  const links = useLinks();
  const access = useAtomValue(accessAtom);
  const reload = useSetAtom(accessAtom);
  if (!access.data) return access.status === "error" ? <Failed error={access.error} retry={reload} /> : loading;
  if (access.data.kind === "secondFactor") return <Suspense fallback={loading}><SetUp /></Suspense>;
  return (
    <AppShell>
      <Guarded><Suspense fallback={loading}>
        <Routes>
          <Route index element={<Home />} />
          <Route path="notifications" element={<Notifications />} />
          {Object.values(BOOKS).map((book) => (
            <Route key={book.id} path={book.id}>
              <Route index element={<Book key={book.id} book={book} />} />
              <Route path=":id" element={<Record book={book} />} />
            </Route>
          ))}
          <Route path="numbering" element={<Numbering />} />
          <Route path="movements" element={<Movements />} />
          <Route path="content">
            <Route index element={<Content />} />
            <Route path="new/:type" element={<Entry />} />
            <Route path=":id" element={<Entry />} />
          </Route>
          <Route path="media" element={<Media />} />
          <Route path="content-types">
            <Route index element={<Types />} />
            <Route path=":name" element={<Type />} />
          </Route>
          <Route path="customers">
            <Route index element={<Customers />} />
            <Route path=":id" element={<Customer />} />
          </Route>
          <Route path="licences" element={<Licences />} />
          <Route path="plans" element={<Plans />} />
          <Route path="usage" element={<Usage />} />
          <Route path="billing" element={<Subscriptions />} />
          <Route path="automations">
            <Route index element={<Automations />} />
            <Route path=":id" element={<Automation />} />
          </Route>
          <Route path="workflows">
            <Route index element={<Workflows />} />
            <Route path=":name" element={<Workflow />} />
          </Route>
          <Route path="app-versions" element={<AppVersions />} />
          <Route path="devices" element={<Devices />} />
          <Route path="campaigns" element={<Campaigns />} />
          <Route path="blog">
            <Route index element={<Blog />} />
            <Route path=":id" element={<Post />} />
          </Route>
          <Route path="forum">
            <Route index element={<Forum />} />
            <Route path="categories" element={<ForumCategories />} />
            <Route path=":id" element={<Thread />} />
          </Route>
          <Route path="paid-access" element={<Premium />} />
          <Route path="workspaces">
            <Route index element={<Workspaces />} />
            <Route path=":id" element={<Workspace />} />
          </Route>
          <Route path="server" element={<Server />} />
          <Route path="background" element={<Background />} />
          <Route path="server-log" element={<ServerLog />} />
          <Route path="people">
            <Route index element={<People />} />
            <Route path=":id" element={<Person />} />
          </Route>
          <Route path="roles">
            <Route index element={<Roles />} />
            <Route path=":name" element={<Role />} />
          </Route>
          <Route path="activity-log" element={<Audit />} />
          <Route path="account" element={<Account />} />
          <Route
            path="*"
            element={<NotFound title={t("pageNotFound")} action={<Button onClick={() => links.go("")}>{t("goHome")}</Button>} />}
          />
        </Routes>
      </Suspense></Guarded>
    </AppShell>
  );
}

/** A screen that does not open leaves the menu in place, and says it. Its file is asked for again only with the page. */
function Guarded({ children }: { children: ReactNode }) {
  const t = texts.useText();
  const { pathname } = useLocation();
  return (
    <ErrorBoundary
      resetKey={pathname}
      fallback={() => (
        <div className="dash-center">
          <ErrorState title={t("screenBroken")} message={t("screenBrokenHint")} retryLabel={t("reloadPage")} onRetry={() => window.location.reload()} />
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

/** The sign-in in front of an app. */
function Gate() {
  const slug = useAtomValue(slugAtom);
  const app = useAtomValue(appAtom);
  const state = useAtomValue(sessionStateAtom);
  const load = useSetAtom(loadSessionAtom);
  const known = !!app;
  useEffect(() => {
    if (known) void load();
  }, [slug, known, load]);
  if (!app) return <Navigate to="/apps" replace state={{ missing: slug }} />;
  switch (state.status) {
    case "loading":
      return loading;
    case "signedOut":
      return <LoginPage key={slug} app={app} ended={state.ended} />;
    case "error":
      return <Failed error={state.error} retry={() => void load()} />;
    case "signedIn":
      return <InApp />;
  }
}

function First() {
  const apps = useAtomValue(appsAtom).data!;
  return <Navigate to={apps.length === 1 ? `/apps/${encodeURIComponent(apps[0]!.slug)}/` : "/apps"} replace />;
}

export function App() {
  const { pathname } = useLocation();
  const path = useAtomValue(pathAtom);
  const setPath = useSetAtom(pathAtom);
  const ended = useSetAtom(sessionEndedAtom);
  const apps = useAtomValue(appsAtom);
  const reload = useSetAtom(appsAtom);
  useLayoutEffect(() => setPath(pathname), [pathname, setPath]);
  useEffect(() => whenSignedOut(ended), [ended]);
  if (apps.status === "error") return <Failed error={apps.error} retry={reload} />;
  // The state goes one step behind the address: nothing of the previous app is drawn for the next one.
  if (!apps.data || path === null || slugOf(path) !== slugOf(pathname)) return loading;
  return (
    <Routes>
      <Route path="apps" element={<AppsPage />} />
      <Route path="apps/:slug/*" element={<Gate />} />
      <Route path="*" element={<First />} />
    </Routes>
  );
}
