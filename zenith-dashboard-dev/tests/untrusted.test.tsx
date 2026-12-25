/** Answers of functions and shared settings are data: none of it may break the page, nor act without the operator. */
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import type { AppInfo, Session } from "@core/api/client";
import { csvOf, planCsv, planJson, toCsv } from "@core/parse/csv";
import { toText } from "@core/parse/values";
import { sessionStateAtom } from "@core/state/session";
import "@core/ui/icons";
import {
  askPanelAtom,
  infoOpenAtom,
  inspectedAtom,
  locationAtom,
  readForm,
  type SavedView,
  viewCountsAtom,
  viewRowsAtom,
  viewsAtom,
  writeOf,
} from "../src/state";
import { InfoPanel } from "../src/screens/browser/InfoPanel";
import { isAllowed, isMedia } from "../src/ui/media-hosts";
import { plainValue } from "../src/ui/RichValue";

const asked: string[] = [];
let panel: unknown;
beforeEach(() => {
  localStorage.clear();
  asked.length = 0;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${new URL(input, "http://x").pathname.replace(/^.*\/z\//, "/")}`);
    const body = input.includes("/functions/panel") ? { result: { panel } } : input.includes("/functions/") ? { result: [{ a: 1 }, { a: 2 }] } : { results: [] };
    return Promise.resolve(new Response(JSON.stringify(body)));
  });
});

function open(pathname: string, more: Partial<AppInfo> = {}) {
  const store = createStore();
  const app = {
    slug: "shop",
    appId: "a",
    appName: "Shop",
    serverURL: "http://zenith.example",
    classPreference: {},
    columnPreference: {},
    scripts: [],
    infoPanel: [{ title: "Card", classes: ["Order"], cloudCodeFunction: "panel" }],
    mediaHosts: [],
    actionHosts: [],
    settings: null,
    readOnly: false,
    ...more,
  } as unknown as AppInfo;
  store.set(sessionStateAtom, { status: "signedIn", session: { user: "dev", apps: [app], browsingAs: null } as unknown as Session });
  store.set(locationAtom, { pathname, search: "" });
  return store;
}
const VIEW: SavedView = { id: "v1", name: "Report", className: "", show: "table", source: { kind: "function", name: "report" }, showCounter: true };

it("never runs the function of a view to count it, and counts it once it is opened", async () => {
  const store = open("/apps/shop/browser/Order");
  store.set(viewsAtom, () => [VIEW]);
  store.sub(viewCountsAtom, () => {});
  await new Promise((r) => setTimeout(r, 20));
  expect(asked.filter((a) => a.includes("report"))).toEqual([]);
  expect(store.get(viewCountsAtom).has("v1")).toBe(false);
  store.set(locationAtom, { pathname: "/apps/shop/views/Report", search: "" });
  await vi.waitFor(() => expect(store.get(viewCountsAtom).get("v1")).toBe(2));
  store.set(locationAtom, { pathname: "/apps/shop/browser/Order", search: "" });
  await vi.waitFor(() => expect(store.get(viewCountsAtom).get("v1")).toBe(2));
  expect(asked.filter((a) => a.includes("report"))).toEqual(["POST /functions/report"]);
});

it("does not ask for a function's view from a read-only operator's page", async () => {
  const store = open("/apps/shop/views/Report", { readOnly: true });
  store.set(viewsAtom, () => [VIEW]);
  store.sub(viewRowsAtom, () => {});
  await new Promise((r) => setTimeout(r, 20));
  expect(asked).toEqual([]);
});

it("reads forms and panels whatever the function answers", async () => {
  const { form } = readForm({ __type: "ScriptResponse", form: { title: { a: 1 }, elements: [null, { element: "dropDown", label: ["x"], items: [null, { title: { b: 2 }, value: 1 }] }] } })!;
  expect([form.title, form.elements]).toMatchObject(['{"a":1}', [{ element: "dropDown", label: '["x"]', items: [{ title: '{"b":2}', value: 1 }] }]]);
  const store = open("/apps/shop/browser/Order");
  panel = { segments: [null, { title: { a: 1 }, items: [null, { type: "text", text: { b: 2 } }, { type: "table", columns: [null, { name: {} }], rows: [null] }] }] };
  expect(await store.set(askPanelAtom, "panel", "1")).toMatchObject([
    { title: '{"a":1}', items: [{ type: "text", text: '{"b":2}' }, { columns: [], rows: [] }] },
  ]);
  for (const v of [{ __type: "Date", iso: {} }, { __type: "Polygon" }, { __type: "Link", url: "x" }]) expect(toText(v)).toBe(JSON.stringify(v));
});

it("shows what a broken panel says without losing the page, and asks before a button writes", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false;
  };
  const store = open("/apps/shop/browser/Order");
  panel = { segments: [{ items: [null, { type: "button", text: "Wipe", action: { url: "http://zenith.example/classes/Order/1", method: "delete" } }] }] };
  store.set(infoOpenAtom, true);
  store.set(inspectedAtom, "Order", "1");
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() => root.render(<MemoryRouter><Provider store={store}>before<InfoPanel /></Provider></MemoryRouter>));
  const button = (text: string) => [...document.querySelectorAll("button")].filter((b) => b.textContent === text);
  await act(() => vi.waitFor(() => expect(button("Wipe").length).toBe(1)));
  await act(() => button("Wipe")[0]!.click());
  expect(asked.some((a) => a.startsWith("DELETE"))).toBe(false);
  expect(document.body.textContent).toContain("DELETE /classes/Order/1");
  await act(() => button("Wipe").at(-1)!.click());
  await act(() => vi.waitFor(() => expect(asked).toContain("DELETE /classes/Order/1")));
  await act(() => root.unmount());
});

it("knows which buttons write in this app's Zenith", () => {
  const at = "http://zenith.example/";
  expect(writeOf({ url: "http://zenith.example/a/../classes/A", method: "put" }, at)).toEqual({ method: "PUT", path: "/classes/A" });
  expect(writeOf({ url: "http://zenith.example/classes/A" }, at)).toBeUndefined();
  expect(writeOf({ url: "http://other.example/classes/A", method: "POST" }, at)).toBeUndefined();
});

it("loads media of this server only from the app's files", () => {
  const app = { slug: "my shop", mediaHosts: ["cdn.example.com"] };
  const here = new URL("api/apps/my%20shop/z/", document.baseURI).href;
  expect(isMedia(`${here}files/a.png`, app)).toBe(true);
  expect(isMedia("https://cdn.example.com/a.png", app)).toBe(true);
  for (const path of ["classes/_User", "files/../classes/_User", "files/%2e%2e/config", "../../other/z/files/a.png"]) expect(isMedia(here + path, app), path).toBe(false);
  expect(isMedia(new URL("/api/session", document.baseURI).href, app)).toBe(false);
  expect(isAllowed(`${here}files/a.png`, [location.host])).toBe(false);
});

it("writes CSV that no spreadsheet runs, and reads columns named like what every object has", () => {
  expect(toCsv([{ objectId: "1", a: "  =1+1" }] as never, ["a", "constructor"])).toBe("a,constructor\r\n'  =1+1,\r\n");
  expect(csvOf([["a"], [plainValue({ __type: "Link", url: "https://x.example/", text: "X" })], [plainValue({ __type: "Image", url: "=cmd" })]])).toBe("a\r\nhttps://x.example/\r\n'=cmd\r\n");
  const fields = { a: { type: "String" } } as never;
  const csv = planCsv("a,constructor,toString\n'  =1+1,x,2\n", fields);
  expect<unknown>([csv.unknown, csv.creatable, csv.rows[0]!.data]).toEqual([["constructor", "toString"], { constructor: { type: "String" }, toString: { type: "Number" } }, { a: "  =1+1" }] as unknown);
  expect(planJson('[{"a":"x"},{"constructor":"y"}]', fields)).toMatchObject({ unknown: ["constructor"], problems: [], creatable: { constructor: { type: "String" } } });
});
