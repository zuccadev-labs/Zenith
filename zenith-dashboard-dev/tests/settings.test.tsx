import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import type { AppInfo, Session } from "@core/api/client";
import { sessionStateAtom } from "@core/state/session";
import { writePreference } from "@core/state/storage";
import "@core/ui/icons";
import {
  arrange,
  canShareAtom,
  classPreferencesAtom,
  fixedColumns,
  localCountAtom,
  locationAtom,
  moveToZenithAtom,
  pointerKeysAtom,
  pressed,
  readViews,
  savedFiltersAtom,
  settingFailedAtom,
  settingsAtom,
  type SavedView,
  shortcutOf,
  shortcutsAtom,
  viewsAtom,
} from "../src/state";
import { FormModal } from "../src/screens/browser/dialogs/FormModal";
import { panelStyle } from "../src/screens/browser/panel-style";

/** What the server keeps, and whether it takes a change. */
let shared: Record<string, unknown> = {};
let mine: Record<string, unknown> = {};
let takes = true;
const written: string[] = [];

beforeEach(() => {
  localStorage.clear();
  [shared, mine, takes, written.length] = [{}, {}, true, 0];
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (!input.includes("/settings")) return Promise.resolve(new Response('{"results":[]}'));
    if (init?.method !== "PUT") return Promise.resolve(new Response(JSON.stringify({ shared, mine })));
    if (!takes) return Promise.resolve(new Response('{"error":"no"}', { status: 403 }));
    const { key, value } = JSON.parse(init.body as string) as { key: string; value: unknown };
    written.push(key);
    const where = /^(browser\.columns|settings)\./.test(key) ? mine : shared;
    if (value === null) delete where[key];
    else where[key] = value;
    return Promise.resolve(new Response("{}"));
  });
});

function open(settings: AppInfo["settings"], more: Partial<AppInfo> = {}) {
  const store = createStore();
  const app = { slug: "shop", appId: "a", classPreference: {}, columnPreference: {}, scripts: [], infoPanel: [], settings, readOnly: false, ...more } as unknown as AppInfo;
  store.set(sessionStateAtom, { status: "signedIn", session: { user: "dev", apps: [app], browsingAs: null } as unknown as Session });
  store.set(locationAtom, { pathname: "/apps/shop/browser/Order", search: "" });
  store.sub(settingsAtom, () => {});
  return store;
}
const VIEW: SavedView = { id: "v1", name: "By status", className: "Order", show: "bars", source: { kind: "group", by: "status", measure: "count" } };

it("keeps views, filters and charts in Zenith for everyone, one setting each", async () => {
  const store = open({ editable: true });
  await vi.waitFor(() => expect(store.get(settingsAtom)?.status).toBe("ready"));
  store.set(viewsAtom, (now) => [...now, VIEW]);
  // It shows before the server answers.
  expect(store.get(viewsAtom)).toEqual([VIEW]);
  store.set(savedFiltersAtom, (now) => [...now, { id: "f1", name: "Paid", filters: [{ field: "paid", constraint: "eq", compareTo: true }], match: "all" }]);
  await vi.waitFor(() => expect(written).toEqual(["views.view.v1", "browser.filters.filter.f1"]));
  // As Parse Dashboard reads it.
  expect(shared["views.view.v1"]).toMatchObject({ name: "By status", className: "Order", query: expect.stringContaining("$group") });
  expect(shared["browser.filters.filter.f1"]).toMatchObject({ className: "Order", filter: expect.stringContaining('"paid"') });
  // Another operator's page.
  const other = open({ editable: false });
  await vi.waitFor(() => expect(other.get(viewsAtom)).toEqual([VIEW]));
  expect(other.get(savedFiltersAtom).map((f) => f.name)).toEqual(["Paid"]);
  expect(other.get(canShareAtom)).toBe(false);
  store.set(viewsAtom, () => []);
  await vi.waitFor(() => expect(shared["views.view.v1"]).toBeUndefined());
  expect(localStorage.length).toBe(0);
});

it("sends one change of a setting at a time, and only the last of the ones that wait", async () => {
  const store = open({ editable: true });
  await vi.waitFor(() => expect(store.get(settingsAtom)?.status).toBe("ready"));
  for (const name of ["a", "b", "c"]) store.set(pointerKeysAtom, { Supplier: name });
  await vi.waitFor(() => expect(mine["browser.columns.pointer.keys"]).toEqual({ Supplier: "c" }));
  expect(written.length).toBeLessThan(3);
});

it("puts back what could not be saved, and says why", async () => {
  const store = open({ editable: true });
  store.sub(viewsAtom, () => {});
  await vi.waitFor(() => expect(store.get(settingsAtom)?.status).toBe("ready"));
  takes = false;
  store.set(viewsAtom, (now) => [...now, VIEW]);
  await vi.waitFor(() => expect(store.get(settingFailedAtom)).toMatchObject({ message: "no" }));
  await vi.waitFor(() => expect(store.get(viewsAtom)).toEqual([]));
});

it("reads the views Parse Dashboard keeps", () => {
  const [pipeline, fn, bad] = readViews([
    { id: "a", name: "A", className: "Order", query: '[{"$match":{}}]', showCounter: true },
    { id: "b", name: "B", cloudFunction: "report", requireTextInput: true },
    { id: "c", name: "C", className: "Order", query: "{" },
  ]);
  expect(pipeline).toEqual({ id: "a", name: "A", className: "Order", show: "table", source: { kind: "pipeline", pipeline: [{ $match: {} }] }, showCounter: true });
  expect(fn).toMatchObject({ className: "", source: { kind: "function", name: "report", text: true, file: false } });
  expect(bad).toBeUndefined();
});

it("takes to Zenith what this browser had, and exports it for the configuration", async () => {
  const local = open(null);
  local.set(viewsAtom, () => [{ ...VIEW, id: "By status" }]);
  local.set(savedFiltersAtom, (now) => [...now, { id: "f1", name: "Paid", filters: [{ field: "paid", constraint: "eq", compareTo: true }], match: "all" }]);
  writePreference("columns:shop:Order", [{ name: "paid", visible: false, width: 90 }]);
  expect(open(null).get(classPreferencesAtom)).toEqual({
    classPreference: { Order: { filters: [{ name: "Paid", filter: [{ field: "paid", constraint: "eq", compareTo: true }] }] } },
    columnPreference: { Order: [{ name: "paid", visible: false }] },
  });
  const store = open({ editable: true });
  await vi.waitFor(() => expect(store.get(settingsAtom)?.status).toBe("ready"));
  expect(store.get(localCountAtom)).toBe(2);
  expect(await store.set(moveToZenithAtom)).toBe(true);
  expect(store.get(localCountAtom)).toBe(0);
  // A name is not a key: an old view gets an id.
  expect(Object.keys(shared).every((k) => /^[\w.-]+$/.test(k))).toBe(true);
  expect(store.get(viewsAtom).map((v) => v.name)).toEqual(["By status"]);
  expect(store.get(classPreferencesAtom).classPreference).toHaveProperty("Order");
});

it("keeps in this browser what a read-only operator chooses for itself", async () => {
  const store = open({ editable: false }, { readOnly: true });
  await vi.waitFor(() => expect(store.get(settingsAtom)?.status).toBe("ready"));
  store.set(pointerKeysAtom, { Supplier: "name" });
  expect(store.get(pointerKeysAtom)).toEqual({ Supplier: "name" });
  expect(written).toEqual([]);
  const writer = open({ editable: false });
  writer.set(pointerKeysAtom, { Supplier: "name" });
  await vi.waitFor(() => expect(mine).toEqual({ "browser.columns.pointer.keys": { Supplier: "name" } }));
});

it("fixes the columns up to the chosen one", () => {
  const schema = { className: "A", fields: { objectId: { type: "String" }, a: { type: "String" }, b: { type: "String" } }, classLevelPermissions: {} } as never;
  const columns = arrange(schema, [{ name: "objectId", visible: true }, { name: "a", visible: true, last: true }]);
  expect([...fixedColumns(columns)]).toEqual(["objectId", "a"]);
  expect([...fixedColumns(arrange(schema))]).toEqual(["objectId"]);
  expect([...fixedColumns(columns.map((c) => ({ ...c, visible: c.name !== "a" })))]).toEqual(["objectId"]);
});

it("reads, changes and turns off the shortcuts", () => {
  const store = open(null);
  const key = (key: string, more = {}) => pressed({ key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...more });
  expect(shortcutOf(store.get(shortcutsAtom), key("r")!)).toBe("dataBrowserReloadData");
  expect(shortcutOf(store.get(shortcutsAtom), key("r", { ctrlKey: true })!)).toBeUndefined();
  expect(key("Shift")).toBeNull();
  store.set(shortcutsAtom, "dataBrowserReloadData", key("K", { ctrlKey: true, shiftKey: true }));
  store.set(shortcutsAtom, "dataBrowserToggleInfoPanels", null);
  const again = open(null).get(shortcutsAtom);
  expect(shortcutOf(again, key("k", { ctrlKey: true, shiftKey: true })!)).toBe("dataBrowserReloadData");
  expect(again.dataBrowserToggleInfoPanels).toBeNull();
  store.set(shortcutsAtom, "dataBrowserToggleInfoPanels", undefined);
  expect(store.get(shortcutsAtom).dataBrowserToggleInfoPanels).toEqual({ key: "p" });
});

it("takes from a panel's style only what stays in its box", () => {
  expect(panelStyle({ color: "red", position: "fixed", background: "url(https://x.example)", zIndex: 9, padding: 4 })).toEqual({ color: "red", padding: 4 });
  expect(panelStyle({ background: "\\75rl(https://x.example)", inset: 0 })).toBeUndefined();
  expect(panelStyle("color: red")).toBeUndefined();
});

it("asks before closing a form with changes, and closes at once one without them", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false;
  };
  const store = open(null);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() =>
    root.render(
      <Provider store={store}>
        <FormModal title="Form" action="Save" onSubmit={() => {}}><input aria-label="name" /></FormModal>
      </Provider>,
    )
  );
  const leaves = () => dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(leaves()).toBe(true);
  await act(() => void document.querySelector("input")!.dispatchEvent(new Event("input", { bubbles: true })));
  expect(leaves()).toBe(false);
  const cancel = [...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
  await act(() => cancel.click());
  expect(document.body.textContent).toContain("Leave without saving");
  await act(() => root.unmount());
  expect(leaves()).toBe(true);
});
