import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@core/ui/icons";
import { DashboardRoot } from "@core/ui/DashboardRoot";
import { App } from "../src/App";

const APP = {
  slug: "shop",
  appId: "a",
  appName: "Shop",
  serverURL: "http://127.0.0.1:1409",
  production: false,
  supportedPushLocales: [],
  preventSchemaEdits: false,
  preventDataExport: false,
  columnPreference: {},
  classPreference: { Product: { filters: [{ name: "Cheap", filter: [{ field: "price", constraint: "lt", compareTo: 5 }] }] } },
  cloudConfigHistoryLimit: 100,
  scripts: [],
  infoPanel: [],
  agent: false,
  mediaHosts: [],
  actionHosts: [],
  settings: null,
  readOnly: false,
};
const SCHEMA = {
  className: "Product",
  fields: {
    objectId: { type: "String" },
    createdAt: { type: "Date" },
    updatedAt: { type: "Date" },
    ACL: { type: "ACL" },
    name: { type: "String" },
    price: { type: "Number" },
  },
  classLevelPermissions: { find: { "*": true } },
};
const ROWS = [
  { objectId: "p1", name: "Lamp", price: 3, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
  { objectId: "p2", name: "Chair", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
];

let root: Root;
let readOnly = false;
const calls: string[] = [];
/** What a route of Zenith answers, for the test that says so. */
let answers: Record<string, unknown> = {};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0;
  answers = {};
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://x");
    calls.push(`${init?.method ?? "GET"} ${url.pathname}${decodeURIComponent(url.search)}`);
    const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));
    if (url.pathname === "/api/session") {
      return reply({ user: "dev", canSignOut: true, csrf: "c", browsingAs: null, apps: [{ ...APP, readOnly }] });
    }
    const route = url.pathname.split("/z")[1] ?? "";
    if (route in answers) return reply(answers[route]);
    if (url.pathname.endsWith("/z/schemas")) return reply({ results: [SCHEMA] });
    if (url.pathname.endsWith("/z/serverInfo")) return reply({ features: {} });
    if (url.searchParams.has("count")) return reply({ results: [], count: 2 });
    return reply({ results: url.pathname.endsWith("/Product") ? ROWS : [] });
  });
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function show(at: string): Promise<void> {
  const box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await act(() =>
    root.render(
      <Provider store={createStore()}>
        <MemoryRouter initialEntries={[at]}>
          <DashboardRoot name="Zenith Dashboard">
            <App />
          </DashboardRoot>
        </MemoryRouter>
      </Provider>,
    )
  );
}
const text = () => document.body.textContent ?? "";
async function settle(check: () => unknown): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await act(() => new Promise((done) => setTimeout(done, 20)));
  expect(check()).toBeTruthy();
}

it("goes from the only app to its first class, with rows, count and the filters of the configuration", async () => {
  readOnly = false;
  await show("/");
  await settle(() => text().includes("Lamp") && text().includes("2 rows"));
  expect(document.querySelector("h1")?.textContent).toBe("Product");
  expect(text()).toContain("Cheap");
  expect(text()).toContain("Add row");
  expect(text()).toContain("Full access");
});

it("asks Zenith for what the address says", async () => {
  readOnly = true;
  const filters = encodeURIComponent('[{"field":"price","constraint":"gt","compareTo":2}]');
  await show(`/apps/shop/browser/Product?filters=${filters}&order=price&page=2&size=50`);
  await settle(() => text().includes("Lamp"));
  expect(calls).toContain('GET /api/apps/shop/z/classes/Product?where={"price":{"$gt":2}}&order=price&limit=50&skip=50');
  expect(text()).toContain("price is greater than 2");
  expect(text()).toContain("Read only");
  expect(text()).not.toContain("Add row");
});

it("says so when the class or the app is not there", async () => {
  await show("/apps/shop/browser/Nothing");
  await settle(() => text().includes("There is no class Nothing"));
  await act(() => root.unmount());
  await show("/apps/other/browser");
  await settle(() => text().includes("your account cannot open it"));
});

it("says when the queue or the groups of a view are cut, and not before", async () => {
  readOnly = false;
  const jobs = (n: number) => ({ jobs: Array.from({ length: n }, (_, i) => ({ jobId: `j${i}`, type: "mail", status: "completed", attempts: 1, maxAttempts: 3, createdAt: "2027-01-01T00:00:00.000Z" })) });
  answers = { "/zen/features": { results: [{ id: "queue", enabled: true }] }, "/queue/jobs": jobs(99) };
  await show("/apps/shop/engine/queue");
  await settle(() => text().includes("mail"));
  expect(text()).not.toContain("Only the latest 100");
  await act(() => root.unmount());
  answers["/queue/jobs"] = jobs(100);
  await show("/apps/shop/engine/queue");
  await settle(() => text().includes("Only the latest 100 are shown."));
  await act(() => root.unmount());

  const view = { id: "v", name: "ByName", className: "Product", show: "table", source: { kind: "group", by: "name", measure: "count" } };
  localStorage.setItem("zenith-dashboard:v1:views:shop", JSON.stringify([view]));
  answers["/aggregate/Product"] = { results: Array.from({ length: 500 }, (_, i) => ({ objectId: `n${i}`, value: 1 })) };
  await show("/apps/shop/views/ByName");
  await settle(() => text().includes("Only the first 500 groups are shown."));
});
