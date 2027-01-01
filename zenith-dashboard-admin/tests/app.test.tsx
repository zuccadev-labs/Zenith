/** The interface against a stand-in of its server: what each person sees, and what it asks for. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DashboardFrame } from "@core/ui/DashboardRoot";
import "../src/icons";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
window.matchMedia ??= ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as never;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as never;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};

type Answer = [status: number, body: unknown | ((query: URLSearchParams) => unknown)];
let answers: Record<string, Answer>;
let asked: string[];
let root: Root;
let screen: HTMLElement;

const ME = { userId: "u1", username: "berta", roles: ["billing"], permissions: ["licenses:*", "usage:read", "tenants:read"] };
const signedIn: Record<string, Answer> = {
  "GET /apps": [200, { apps: [{ slug: "store", appName: "Lumen", production: false }] }],
  "GET /apps/store/session": [200, { userId: "u1", username: "berta", csrf: "c" }],
  "GET /apps/store/z/admin/me": [200, ME],
  "GET /apps/store/z/admin/tenants": [200, (q: URLSearchParams) => ({
    results: q.get("limit") === "0" ? [] : [{ tenantId: "acme", name: "Aceros" }, { tenantId: "x", name: "Otra" }],
    count: q.get("status") === "suspended" ? 1 : 2,
  })],
  "GET /apps/store/z/admin/licenses": [200, { results: [], count: 1 }],
  "GET /apps/store/z/admin/usage": [200, {
    month: "2026-12",
    names: { acme: "Aceros" },
    byTenant: { acme: { ok: 30, error: 2, denied: 5 }, "-": { ok: 1, error: 0, denied: 0 } },
  }],
  "GET /apps/store/z/zen/notifications": [200, { results: [], unreadCount: 0, total: 0 }],
};

beforeEach(() => {
  asked = [];
  answers = { ...signedIn };
  localStorage.setItem("zenith-dashboard:v1:locale", '"en"');
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url, "http://x");
    const key = `${init.method ?? "GET"} ${pathname.replace(/^\/api/, "")}`;
    asked.push(key);
    const [status, body] = answers[key] ?? [404, { error: "Not found." }];
    return new Response(JSON.stringify(typeof body === "function" ? body(searchParams) : body), { status });
  });
  screen = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  screen.remove();
  vi.unstubAllGlobals();
});

async function open(path: string): Promise<void> {
  const { App } = await import("../src/App");
  root = createRoot(screen);
  const tree: ReactNode = (
    <Provider>
      <MemoryRouter initialEntries={[path]}>
        <DashboardFrame><App /></DashboardFrame>
      </MemoryRouter>
    </Provider>
  );
  await act(async () => root.render(tree));
}
const see = (text: string | RegExp) => vi.waitFor(async () => {
  await act(async () => {});
  expect(screen.textContent).toMatch(text);
});

it("shows only the figures of the person's permissions, and does not ask for the others", async () => {
  await open("/");
  await see(/2 customers, 1 suspended/);
  await see(/1 active licence/);
  await see(/32 requests from customers in December/);
  await see(/Aceros\s*32/);
  expect(asked).not.toContain("GET /apps/store/z/admin/users");
  expect(screen.textContent).not.toMatch(/person with an account|people with an account/);
});

it("says that nobody gave a role yet, and leaves the account", async () => {
  answers["GET /apps/store/z/admin/me"] = [200, { ...ME, roles: [], permissions: [] }];
  await open("/apps/store/");
  await see(/You do not have access to any area yet/);
  expect(asked.filter((a) => a.includes("/admin/"))).toEqual(["GET /apps/store/z/admin/me"]);
});

it("explains that the admin piece is off", async () => {
  delete answers["GET /apps/store/z/admin/me"];
  await open("/apps/store/");
  await see(/The admin area is not turned on in this app/);
});

it("a figure that fails says why, and the others stay", async () => {
  answers["GET /apps/store/z/admin/licenses"] = [502, { error: "x", reason: "unreachable" }];
  await open("/apps/store/");
  await see(/server is not answering/);
  await see(/2 customers/);
});

it("a role that needs a second factor opens nothing but its set-up", async () => {
  answers["GET /apps/store/z/admin/me"] = [403, { code: 210, error: "x", mfaSetupRequired: true }];
  await open("/apps/store/notifications");
  await see(/Protect your account first/);
  expect(asked).not.toContain("GET /apps/store/z/zen/notifications");
});

it("a session that ends goes to the sign-in and says so", async () => {
  await open("/apps/store/");
  await see(/2 customers/);
  answers["GET /apps/store/z/zen/notifications"] = [401, { error: "x", reason: "signed_out" }];
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await see(/Your session has ended/);
});

it("notifications are on the menu, unless this Zenith does not have them", async () => {
  const menu = () => act(async () => screen.querySelector<HTMLElement>('[aria-label="Open menu"]')!.click());
  await open("/apps/store/");
  await see(/2 customers/);
  await menu();
  await see(/Home.*Notifications/);
  await act(async () => root.unmount());
  delete answers["GET /apps/store/z/zen/notifications"];
  await open("/apps/store/");
  await see(/2 customers/);
  await menu();
  await see(/Home/);
  expect(screen.textContent).not.toMatch(/Notifications/);
});

const CRM_ME = { ...ME, permissions: ["*:read"], pieces: ["crm", "erp"] };
const CONTACTS = "GET /apps/store/z/admin/crm/contacts";

it("the menu has the lists of the person's permissions, of the pieces that are on", async () => {
  answers["GET /apps/store/z/admin/me"] = [200, { ...CRM_ME, pieces: ["erp"] }];
  await open("/apps/store/");
  await see(/2 customers/);
  await act(async () => screen.querySelector<HTMLElement>('[aria-label="Open menu"]')!.click());
  await see(/Operations.*Orders.*Suppliers/);
  // The CRM is off, and a pattern does not open the salaries.
  expect(screen.textContent).not.toMatch(/Contacts|Employees/);
});

it("who may only read finds no way to change a list, and Zenith's refusal is told", async () => {
  answers["GET /apps/store/z/admin/me"] = [200, CRM_ME];
  answers[CONTACTS] = [200, {
    results: [{ objectId: "c1", name: "Eva", account: { __type: "Pointer", className: "Account", objectId: "a1" } }],
    count: 1,
    names: { Account: { a1: "Aceros" } },
  }];
  await open("/apps/store/contacts");
  await see(/Eva.*Aceros/);
  expect(screen.textContent).not.toMatch(/New contact|objectId|a1/);
  await act(async () => root.unmount());
  answers[CONTACTS] = [403, { code: 119, error: "x" }];
  await open("/apps/store/contacts");
  await see(/Your role does not allow this/);
});

it("an address of no app says so and offers the ones there are", async () => {
  await open("/apps/nothing/");
  await see(/There is no app at this address/);
  await see(/Lumen/);
});

it("a search by name that leaves linked records out says so", async () => {
  answers["GET /apps/store/z/admin/me"] = [200, CRM_ME];
  answers[CONTACTS] = [200, { results: Array.from({ length: 201 }, (_, i) => ({ objectId: `c${i}` })), count: 201, names: {} }];
  answers["GET /apps/store/z/admin/crm/leads"] = [200, { results: [], count: 0, names: {} }];
  await open("/apps/store/leads");
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(screen.querySelector("search input")).toBeTruthy();
  });
  expect(screen.textContent).not.toMatch(/linked records have that name/);
  const input = screen.querySelector<HTMLInputElement>("search input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "eva");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await see(/More than 200 linked records have that name/);
});

it("the licences of a customer come page by page", async () => {
  answers["GET /apps/store/z/admin/me"] = [200, { ...ME, permissions: ["licenses:*", "tenants:read"] }];
  answers["GET /apps/store/z/admin/tenants/acme"] = [200, { tenantId: "acme", name: "Aceros", status: "active" }];
  answers["GET /apps/store/z/admin/licenses/apps"] = [200, { results: [] }];
  answers["GET /apps/store/z/admin/licenses"] = [200, (q: URLSearchParams) => ({
    results: Array.from({ length: 30 }, (_, i) => ({ objectId: `l${i}`, app: "shop", plan: `plan-${i}`, status: "revoked" }))
      .slice(Number(q.get("skip")), Number(q.get("skip")) + Number(q.get("limit"))),
    ...(q.get("count") ? { count: 30 } : {}),
    names: {},
  })];
  await open("/apps/store/customers/acme");
  await see(/plan-24/);
  expect(screen.textContent).not.toMatch(/plan-25/);
  await act(async () => [...screen.querySelectorAll<HTMLElement>("nav button, nav a")].find((b) => b.textContent === "2")!.click());
  await see(/plan-29/);
});
