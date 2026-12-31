/** The dashboard in a real browser, against a real Zenith whose people sign in through engine-auth. */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

const url = inject("url");
const masterKey = inject("masterKey");
const PASSWORD = inject("password");
/** With E2E_SHOTS=<folder>, the screens are also saved there. */
const SHOTS = process.env.E2E_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let browser: Browser;
let context: BrowserContext;
let page: Page;
let problems: string[] = [];
let visitor = 0;

beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.E2E_CHROME ?? "/usr/bin/google-chrome" });
});
afterAll(() => browser?.close());

async function open(options: Parameters<Browser["newContext"]>[0] = {}): Promise<void> {
  context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "en-GB",
    acceptDownloads: true,
    // The proxy in front of the dashboard: HTTPS, and somebody else each time.
    extraHTTPHeaders: { "x-forwarded-for": `203.0.113.${++visitor}`, "x-forwarded-proto": "https" },
    ...options,
  });
  context.setDefaultTimeout(8000);
  page = await context.newPage();
  problems = [];
  page.on("pageerror", (e) => problems.push(String(e)));
  // A blocked style or script is how a policy that is too strict shows up. A failed request has its own check.
  page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load") && problems.push(m.text()));
  page.on("response", async (r) => {
    if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`);
    if (!r.url().startsWith(`${url}/api/`)) return;
    const text = await r.text().catch(() => "");
    if (text.includes(masterKey)) problems.push(`the master key is in ${r.url()}`);
    if (/\br:[0-9a-f]{32}|sessionToken|mfaToken/.test(text)) problems.push(`a token is in ${r.url()}`);
  });
}

const signInButton = () => page.getByRole("button", { name: "Sign in", exact: true });
async function give(username: string, password = PASSWORD): Promise<void> {
  await page.locator("input[name=username]").fill(username);
  await page.locator("input[name=password]").fill(password);
  await signInButton().click();
}
const home = () => page.getByRole("heading", { level: 1, name: "Lumen today" }).waitFor();
async function enter(username: string): Promise<void> {
  await page.goto(`${url}/apps/lumen/`);
  await give(username);
  await home();
}
const signOut = async (username: string) => {
  await page.getByRole("button", { name: username }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await signInButton().waitFor();
};
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), animations: "disabled" });
};
const ledger = () => page.locator(".ledger");
/** Calls the dashboard's server from the page, with its cookie and its token, as someone with the console open would. */
const direct = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  page.evaluate(async ([m, p, b, h]) => {
    const { csrf } = await (await fetch("/api/apps/lumen/session")).json();
    const res = await fetch(`/api/apps/lumen/z${p}`, {
      method: m as string,
      headers: { "x-dashboard-csrf": csrf, "content-type": "application/json", ...(h as Record<string, string>) },
      body: b === undefined ? undefined : JSON.stringify(b),
    });
    return { status: res.status, text: await res.text() };
  }, [method, path, body, headers] as const);

/** The code an authenticator app shows for a secret; `ahead` is how many steps later. */
function totp(secret: string, ahead = 0): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/\s/g, "")].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead));
  const mac = createHmac("sha1", key).update(step).digest();
  const at = mac.at(-1)! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** From the secret on screen to the saved recovery codes. */
async function turnOn(): Promise<{ secret: string; codes: string[] }> {
  await page.getByRole("button", { name: "Set it up" }).click();
  const secret = (await page.locator(".secret").innerText()).replace(/\s/g, "");
  await page.locator("input[name=otp]").fill(totp(secret));
  await page.getByRole("button", { name: "Turn it on" }).click();
  await page.locator(".codes li").first().waitFor();
  return { secret, codes: await page.locator(".codes li").allInnerTexts() };
}

afterEach(async ({ task }) => {
  if (SHOTS && task.result?.state === "fail") {
    await page.screenshot({ path: join(SHOTS, `failed-${task.name.replace(/\W+/g, "-").slice(0, 60)}.png`) });
  }
  await context?.close();
  expect(problems).toEqual([]);
});

describe("signing in", () => {
  it("with the account of the app: a wrong password, the right one, a reload and the way out", async () => {
    await open();
    await page.goto(`${url}/`);
    await page.getByRole("link", { name: "Lumen", exact: true }).click();
    await signInButton().waitFor();
    await shot("login");
    await give("sofia", "nope");
    await page.getByRole("alert").getByText("not right").waitFor();
    await give("sofia");
    await home();
    expect(await page.evaluate(() => document.cookie)).toBe("");
    await page.reload();
    await home();
    const [cookie] = await context.cookies();
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Strict" });
    await signOut("sofia");
    // The cookie kept from before opens nothing: the session is closed, not only forgotten.
    await context.addCookies([cookie!]);
    await page.goto(`${url}/apps/lumen/`);
    await signInButton().waitFor();
  });

  it("solves the CAPTCHA that Zenith asks for, once per attempt, or says that it is not set up", async () => {
    const piece = async (enabled: boolean) => {
      const res = await fetch(`${inject("zenith")}/zen/features/captcha`, {
        method: "PUT",
        headers: { "X-Parse-Application-Id": inject("appId"), "X-Parse-Master-Key": masterKey, "content-type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      expect(res.status).toBe(200);
    };
    await open();
    // In place of hCaptcha's script: a button that gives a new answer each time.
    let answers = 0;
    await context.exposeFunction("nextAnswer", () => `solved-${++answers}`);
    await context.route("https://js.hcaptcha.com/**", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body: `window.hcaptcha = { render: (id, o) => {
          const b = document.createElement("button");
          b.textContent = "I am human";
          b.onclick = async () => o.callback(await nextAnswer());
          document.getElementById(id).append(b);
        } }; widgetReady();`,
      }));
    await piece(true);
    try {
      await page.goto(`${url}/apps/lumen/`);
      await give("vera", "not her password");
      const widget = page.frameLocator("iframe").getByRole("button", { name: "I am human" });
      await widget.waitFor();
      // Being asked is no error, and there is nothing to send until it is solved.
      expect(await page.getByRole("alert").count()).toBe(0);
      expect(await signInButton().isDisabled()).toBe(true);
      await shot("login-captcha");
      await widget.click();
      await page.getByText("Check done").waitFor();
      await signInButton().click();
      // The wrong password spent the answer: another is needed.
      await page.getByRole("alert").getByText("not right").waitFor();
      await widget.waitFor();
      expect(await signInButton().isDisabled()).toBe(true);
      await page.locator("input[name=password]").fill(PASSWORD);
      await widget.click();
      await page.getByText("Check done").waitFor();
      await signInButton().click();
      await home();
      expect(answers).toBe(2);

      // The other app has no widget configured.
      await page.goto(`${url}/apps/test/`);
      await give("vera");
      await page.getByRole("alert").getByText("has none set up").waitFor();
      expect(await page.locator("iframe").count()).toBe(0);
    } finally {
      await piece(false);
    }
  });

  it("each app has its own session", async () => {
    await open();
    await enter("vera");
    await page.goto(`${url}/apps/test/`);
    await page.getByRole("heading", { name: "Sign in to Lumen test" }).waitFor();
  });

  it("a session closed in Zenith leaves the dashboard at the next request", async () => {
    await open();
    await enter("vera");
    const master = {
      "X-Parse-Application-Id": inject("appId"),
      "X-Parse-Master-Key": masterKey,
      "content-type": "application/json",
    };
    const where = encodeURIComponent(JSON.stringify({ username: "vera" }));
    const { results } = await (await fetch(`${inject("zenith")}/classes/_User?where=${where}`, { headers: master })).json();
    const closed = await fetch(`${inject("zenith")}/account/users/${results[0].objectId}/sessions/revoke`, {
      method: "POST",
      headers: master,
      body: "{}",
    });
    expect(closed.status).toBe(200);
    expect((await direct("GET", "/zen/notifications")).status).toBe(401);
    await page.getByRole("link", { name: "Notifications" }).click();
    await page.getByText("Your session has ended").waitFor();
  });
});

describe("what each person sees", () => {
  it("everything there is, for full access", async () => {
    await open();
    await enter("sofia");
    await ledger().getByText("3 customers, 1 suspended").waitFor();
    await ledger().getByText("2 active licences").waitFor();
    await ledger().getByText(/^\d+ people with an account$/).waitFor();
    await ledger().getByText(/requests from customers in/).waitFor();
    await page.getByRole("list", { name: "Your open tasks" }).getByText("Call Aceros del Norte").waitFor();
    await page.getByText("Negotiation").waitFor();
    await page.getByText("Order 1042 is ready").waitFor();
    await shot("home-1440-light");
  });

  it("only what billing may read", async () => {
    await open();
    await enter("berta");
    await ledger().getByText("2 active licences").waitFor();
    expect(await ledger().innerText()).not.toMatch(/with an account/);
  });

  it("nothing but the account, for someone without a role", async () => {
    await open();
    await enter("nadia");
    await page.getByText("You do not have access to any area yet").waitFor();
    await shot("no-role");
    await page.getByRole("button", { name: "nadia" }).click();
    await page.getByRole("menuitem", { name: "My account" }).click();
    await page.getByText("nadia@example.test").waitFor();
  });
});

describe("Zenith decides, not the interface", () => {
  it("someone without the permission is refused by calling the server directly", async () => {
    await open();
    await enter("nadia");
    for (const path of ["/admin/tenants", "/admin/licenses", "/admin/usage", "/admin/users"]) {
      expect([path, (await direct("GET", path)).status]).toEqual([path, 403]);
    }
    await signOut("nadia");
    await enter("samuel");
    expect((await direct("GET", "/admin/tenants")).status).toBe(200);
    expect((await direct("GET", "/admin/licenses")).status).toBe(403);
    await signOut("samuel");
    await enter("berta");
    expect((await direct("GET", "/admin/users")).status).toBe(403);
  });

  it("a customer's own administrator sees no customer through here, theirs or another", async () => {
    await open();
    await enter("carla");
    for (const tenant of ["", "acme", "globex"]) {
      const answer = await direct("GET", "/admin/tenants", undefined, tenant ? { "Zen-Tenant-Id": tenant } : {});
      expect(answer.status).toBe(403);
      expect(answer.text).not.toMatch(/Lumen Works|Aceros/);
    }
  });

  it("nobody reaches the rest of the engine, and another person's notifications are not theirs", async () => {
    await open();
    await enter("sofia");
    const { results } = JSON.parse((await direct("GET", "/zen/notifications")).text);
    for (const [method, path] of [["GET", "/classes/_User"], ["GET", "/tenants"], ["POST", "/logout"], ["GET", "/zen/logs"]]) {
      expect([path, (await direct(method!, path!)).status]).toEqual([path, 403]);
    }
    await signOut("sofia");
    await enter("vera");
    expect((await direct("PUT", `/zen/notifications/${results[0].objectId}/read`)).status).toBe(404);
    expect((await direct("DELETE", `/zen/notifications/${results[0].objectId}`)).status).toBe(404);
  });

  it("every request goes with the person's session and nothing else", async () => {
    const seen = async () => await (await fetch(`${inject("witness")}/__seen`)).json() as { path: string; credentials: string[] }[];
    await seen();
    await open();
    await enter("sofia");
    await ledger().getByText("3 customers").waitFor();
    const requests = await seen();
    expect(requests.length).toBeGreaterThan(5);
    for (const { path, credentials } of requests) {
      expect([path, credentials]).toEqual([path, path.startsWith("/login") ? [] : ["x-parse-session-token"]]);
    }
  });
});

describe("notifications", () => {
  it("are read, filtered and deleted after asking", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: /^Notifications/ }).click();
    await page.getByRole("heading", { level: 1, name: "Notifications" }).waitFor();
    await page.getByText("New price list").waitFor();
    await shot("notifications");
    await page.getByRole("button", { name: "Mark as read: New price list" }).click();
    await page.getByRole("radio", { name: "Unread" }).click();
    await page.getByText("New price list").waitFor({ state: "detached" });
    await page.getByText("Order 1042 is ready").waitFor();
    await page.getByRole("button", { name: "Mark all as read" }).click();
    await page.getByText("You are up to date").waitFor();
    await page.getByRole("radio", { name: "All" }).click();
    await page.getByRole("button", { name: "Delete New price list" }).click();
    const ask = page.getByRole("alertdialog");
    await ask.getByRole("button", { name: "Cancel" }).click();
    await page.getByText("New price list").waitFor();
    await page.getByRole("button", { name: "Delete New price list" }).click();
    await ask.getByRole("button", { name: "Delete" }).click();
    await page.getByText("New price list").first().waitFor({ state: "detached" });
    expect(JSON.parse((await direct("GET", "/zen/notifications")).text)).toMatchObject({ total: 2, unreadCount: 0 });
  });
});

describe("sales and operations", () => {
  const visit = async (path: string, title: string) => {
    await page.goto(`${url}/apps/lumen/${path}`);
    await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
  };
  const rowOf = (name: string) => page.getByRole("row").filter({ hasText: name });
  const choose = async (label: string, name: string) => {
    const field = page.getByRole("dialog").getByRole("combobox", { name: label });
    await field.fill(name);
    await page.getByRole("option", { name }).click();
  };
  const find = async (name: string) => {
    await page.locator("search input").first().fill(name);
  };

  it("a contact is created, found, changed and deleted, and the list goes by pages", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Contacts" }).click();
    await rowOf("Elena Ruiz").getByText("Aceros del Norte").waitFor();
    await page.getByText(/of 30/).first().waitFor();
    await shot("contacts-1440-light");
    await page.getByRole("button", { name: /next/i }).click();
    await rowOf("Visitor 27").waitFor();
    // What is searched for is found by the name of the company too.
    await find("aceros");
    await rowOf("Elena Ruiz").waitFor();
    expect(await page.getByRole("row").count()).toBe(2);
    await page.getByRole("button", { name: "New contact" }).click();
    const panel = page.getByRole("dialog");
    await panel.getByRole("button", { name: "Create" }).click();
    await panel.getByText("Fill in this field.").first().waitFor();
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).name)).toBe("name");
    await panel.locator("input[name=name]").fill("Lucía Mora");
    await panel.locator("input[name=email]").fill("lucia@hoteldelta.test");
    await choose("Company", "Hotel Delta");
    await shot("contact-form-1440");
    // Escape does not throw away what was written.
    await page.keyboard.press("Escape");
    await page.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
    expect(await panel.locator("input[name=name]").inputValue()).toBe("Lucía Mora");
    await panel.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { level: 1, name: "Lucía Mora" }).waitFor();
    await page.getByRole("link", { name: "Hotel Delta" }).waitFor();
    await page.getByText("Contact added").waitFor();
    await page.locator("input[name=subject]").fill("Asked for the catalogue");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("link", { name: "Asked for the catalogue" }).waitFor();
    await page.getByRole("button", { name: "Edit" }).click();
    await panel.locator("input[name=title]").fill("Reception");
    await panel.getByRole("button", { name: "Save" }).click();
    await page.getByText("Reception").waitFor();
    await page.getByRole("button", { name: "Delete Lucía Mora" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await page.getByRole("heading", { level: 1, name: "Contacts" }).waitFor();
    await find("lucía");
    await page.getByText("Nothing matches").waitFor();
  });

  it("an opportunity moves from stage to stage on the board, and Zenith keeps it", async () => {
    await open();
    await enter("sofia");
    await visit("deals", "Opportunities");
    await page.getByText("Lamps, spring order").waitFor();
    await page.getByText(/€12,400\.00/).first().waitFor();
    await shot("board-1440-light");
    const card = page.locator(".z-kanban__card").filter({ hasText: "Lamps, spring order" });
    await card.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Space");
    await page.getByText("“Lamps, spring order” is now in Won").first().waitFor();
    await page.reload();
    await page.getByText("Lamps, spring order").waitFor();
    await page.getByRole("radio", { name: "List" }).click();
    await rowOf("Lamps, spring order").getByText("Won").waitFor();
    await shot("deals-list-1440-light");
    await page.getByRole("link", { name: "Shelving for the new hall" }).click();
    await page.getByRole("link", { name: "Visit to measure the hall" }).waitFor();
    await page.getByRole("button", { name: "Mark as done" }).click();
    await page.getByRole("button", { name: "Mark as done" }).waitFor({ state: "detached" });
    await shot("deal-1440-light");
  });

  it("a lead becomes an opportunity with its contact", async () => {
    await open();
    await enter("sofia");
    await visit("leads", "Leads");
    await page.getByRole("link", { name: "Pablo Sáez" }).click();
    await page.getByRole("button", { name: "Turn into an opportunity" }).click();
    await page.getByRole("dialog").getByText("closed as won").waitFor();
    await page.locator("input[name=dealTitle]").fill("Tables for the showroom");
    await page.getByRole("dialog").getByRole("button", { name: "Turn into an opportunity" }).click();
    await page.getByText("It is now an opportunity").first().waitFor();
    await page.waitForURL("**/deals/*");
    await page.getByRole("heading", { level: 1, name: "Tables for the showroom" }).waitFor();
    await page.getByRole("link", { name: "Pablo Sáez", exact: true }).waitFor();
  });

  it("a sale takes units out of the stock once, is invoiced and is paid", async () => {
    await open();
    await enter("sofia");
    await visit("products", "Products");
    await rowOf("Desk lamp Nido").getByText("Low stock").waitFor();
    await shot("products-1440-light");
    await page.getByRole("link", { name: "Steel shelf 200" }).click();
    await page.getByRole("button", { name: "Change the stock" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("There are 120 in stock.").waitFor();
    await dialog.getByRole("radio", { name: "Units go out" }).click();
    await dialog.getByLabel("How many").fill("200");
    await dialog.locator("input[name=reason]").fill("Stock count");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByRole("alert").waitFor();
    await dialog.getByLabel("How many").fill("20");
    await dialog.getByRole("button", { name: "Save" }).click();
    await page.getByText("There are now 100 in stock").waitFor();

    await visit("orders", "Orders");
    await page.getByRole("button", { name: "New order" }).click();
    await choose("Company", "Taller Ribera");
    await choose("Product", "Steel shelf 200");
    await dialog.getByLabel("Quantity").fill("4");
    await dialog.getByLabel("Tax %").fill("21");
    await page.keyboard.press("Tab");
    await dialog.getByText("€626.78").waitFor();
    await shot("order-form-1440");
    await dialog.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("button", { name: "Complete the sale" }).click();
    await dialog.getByRole("button", { name: "Complete the sale" }).click();
    await page.getByRole("button", { name: "Create its invoice" }).waitFor();
    await page.getByText("€626.78").first().waitFor();
    await shot("order-1440-light");
    const product = JSON.parse((await direct("GET", "/admin/erp/products?where=" + encodeURIComponent('{"sku":"S-200"}'))).text);
    expect(product.results[0].stockQty).toBe(96);

    await page.getByRole("button", { name: "Create its invoice" }).click();
    await dialog.getByText("€626.78").waitFor();
    await dialog.getByRole("button", { name: "Create" }).click();
    // Its number comes when it is sent.
    await page.getByRole("heading", { level: 1, name: "Invoice without a number" }).waitFor();
    await page.getByRole("button", { name: "Mark as sent" }).click();
    await dialog.getByText("INV-00001").waitFor();
    await dialog.getByRole("button", { name: "Mark as sent" }).click();
    await page.getByRole("heading", { level: 1, name: "INV-00001" }).waitFor();
    // A part, too much, and the rest.
    await page.getByRole("button", { name: "Record the payment" }).click();
    await dialog.getByText("€626.78 is pending.").waitFor();
    await dialog.getByLabel("Amount").fill("700");
    await dialog.getByRole("button", { name: "Record the payment" }).click();
    await dialog.getByText("It is more than there is.").waitFor();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-invalid"))).toBe("true");
    await dialog.getByLabel("Amount").fill("200.5");
    await shot("payment-1440-light");
    await dialog.getByRole("button", { name: "Record the payment" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.getByText("€426.28").first().waitFor();
    // With something paid, the way out is to give it back.
    await page.getByRole("button", { name: "Cancel the invoice" }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Record the payment" }).click();
    await dialog.getByRole("button", { name: "Record the payment" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.getByText("Paid", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Record a refund" }).click();
    await dialog.getByRole("spinbutton", { name: "Amount" }).fill("26.78");
    await dialog.getByRole("button", { name: "Record a refund" }).click();
    await dialog.getByText("Fill in this field.").waitFor();
    await dialog.locator("input[name=reason]").fill("One shelf came scratched");
    await shot("refund-1440-light");
    await dialog.getByRole("button", { name: "Record a refund" }).click();
    await dialog.waitFor({ state: "detached" });
    await rowOf("One shelf came scratched").getByText("-€26.78").waitFor();
    expect(await page.getByRole("button", { name: "Record the payment" }).count()).toBe(0);
    await shot("invoice-1440-light");
  });

  it("the stock is kept in several warehouses: units go from one to another, and orders say theirs", async () => {
    await open();
    await enter("sofia");
    const dialog = page.getByRole("dialog");
    const item = (name: string) => page.locator(".record__side .z-item").filter({ hasText: name });
    // Without warehouses nothing asks for one.
    await visit("orders", "Orders");
    await page.getByRole("button", { name: "New order" }).click();
    await dialog.getByRole("combobox", { name: "Supplier" }).or(dialog.getByRole("combobox", { name: "Company" })).first().waitFor();
    expect(await dialog.getByRole("combobox", { name: "Warehouse" }).count()).toBe(0);
    await page.getByRole("link", { name: "Warehouses" }).waitFor({ state: "attached" });
    await visit("warehouses", "Warehouses");
    await page.getByText("another called General also appears").waitFor();
    await shot("warehouses-empty-1440-light");
    await page.getByRole("button", { name: "New warehouse" }).first().click();
    await dialog.getByRole("button", { name: "Create" }).click();
    await dialog.getByText("Fill in this field.").waitFor();
    await dialog.locator("input[name=name]").fill("Ruzafa shop");
    await dialog.locator("input[name=code]").fill("T1");
    await dialog.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { level: 1, name: "Ruzafa shop" }).waitFor();
    await page.getByText("It is empty").waitFor();
    // The main one came with it, has everything, takes another name and cannot be switched off.
    await visit("warehouses", "Warehouses");
    await rowOf("General").getByText("Main").waitFor();
    await page.getByRole("combobox", { name: "Status" }).selectOption({ label: "Active" });
    await rowOf("General").waitFor();
    await page.getByRole("link", { name: "General" }).click();
    await rowOf("Steel shelf 200").getByText("96").first().waitFor();
    expect(await page.getByRole("button", { name: "Switch off" }).count()).toBe(0);
    await page.getByRole("button", { name: "Edit" }).click();
    await dialog.locator("input[name=name]").fill("Central store");
    await dialog.getByRole("button", { name: "Save" }).click();
    await page.getByRole("heading", { level: 1, name: "Central store" }).waitFor();

    // More than there is, and then a part.
    await page.getByRole("button", { name: "Take Steel shelf 200 to another warehouse" }).click();
    await dialog.getByLabel("How many").fill("97");
    await dialog.getByRole("button", { name: "Move them" }).click();
    await dialog.getByText("There are only 96.").waitFor();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-invalid"))).toBe("true");
    await dialog.getByLabel("How many").fill("10");
    await dialog.locator("input[name=reason]").fill("Restock the shop");
    await shot("transfer-1440-light");
    await dialog.getByRole("button", { name: "Move them" }).click();
    await page.getByText("10 taken to Ruzafa shop").first().waitFor();
    await rowOf("Steel shelf 200").getByText("86").waitFor();
    await shot("warehouse-1440-light");
    await page.locator(".record search input").fill("s-200");
    await rowOf("Pendant lamp Alba").waitFor({ state: "detached" });
    await page.getByRole("link", { name: "Steel shelf 200" }).click();
    await item("Central store").getByText("86").waitFor();
    await item("Ruzafa shop").getByText("10").waitFor();
    // By hand, in one of them.
    await page.getByRole("button", { name: "Change the stock" }).click();
    await dialog.getByRole("combobox", { name: "Warehouse" }).selectOption({ label: "Ruzafa shop (10)" });
    await dialog.getByRole("radio", { name: "Units go out" }).click();
    await dialog.getByLabel("How many").fill("11");
    await dialog.locator("input[name=reason]").fill("Broken");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByText("There are only 10.").waitFor();
    await dialog.getByLabel("How many").fill("1");
    await shot("stock-by-warehouse-1440-light");
    await dialog.getByRole("button", { name: "Save" }).click();
    await item("Ruzafa shop").getByText("9", { exact: true }).waitFor();
    await shot("product-warehouses-1440-light");
    const shelf = page.url().split("/").at(-1)!;

    // A purchase that comes into the shop.
    await visit("orders", "Orders");
    await page.getByRole("button", { name: "New order" }).click();
    await dialog.getByRole("combobox", { name: "Type" }).selectOption({ label: "Purchase" });
    await choose("Supplier", "Vidrios Levante");
    await choose("Warehouse", "Ruzafa shop");
    await choose("Product", "Steel shelf 200");
    await dialog.getByLabel("Quantity").fill("5");
    await shot("order-warehouse-1440-light");
    await dialog.getByRole("button", { name: "Create" }).click();
    await page.getByRole("link", { name: "Ruzafa shop" }).waitFor();
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("button", { name: "Receive the purchase" }).click();
    await dialog.getByText("come into this warehouse: Ruzafa shop").waitFor();
    await dialog.getByRole("button", { name: "Receive the purchase" }).click();
    await page.getByText("Completed").first().waitFor();
    const places = async () =>
      JSON.parse((await direct("GET", `/admin/erp/products/${shelf}/warehouses`)).text).results
        .map((p: { warehouseName: string; quantity: number }) => [p.warehouseName, p.quantity]);
    expect(await places()).toEqual([["Central store", 86], ["Ruzafa shop", 14]]);

    // What moved, with its filters.
    await page.getByRole("button", { name: "See its movements" }).click();
    await page.getByRole("heading", { level: 1, name: "Stock movements" }).waitFor();
    await rowOf("Purchase").getByText("+5").waitFor();
    expect(await page.getByRole("row").count()).toBe(2);
    await page.getByRole("button", { name: "Remove the filters" }).last().click();
    await rowOf("Restock the shop").getByText("Ruzafa shop").waitFor();
    await rowOf("Restock the shop").getByText("sofia").waitFor();
    await rowOf("Sale").getByText("-4").first().waitFor();
    await shot("movements-1440-light");
    await page.getByRole("combobox", { name: "What happened" }).selectOption({ label: "Between warehouses" });
    await rowOf("Broken").waitFor({ state: "detached" });
    expect(await page.getByRole("row").count()).toBe(2);
    await page.getByRole("button", { name: "Remove the filters" }).click();
    await page.getByRole("combobox", { name: "Warehouse" }).fill("Ruzafa");
    await page.getByRole("option", { name: "Ruzafa shop" }).click();
    await rowOf("Stock count").waitFor({ state: "detached" });
    expect(await page.getByRole("row").count()).toBe(4);

    // More than the shop has: it says what there is, and the order stays as it was.
    await visit("orders", "Orders");
    await page.getByRole("button", { name: "New order" }).click();
    await dialog.getByRole("combobox", { name: "Type" }).selectOption({ label: "Sale" });
    await choose("Warehouse", "Ruzafa shop");
    await choose("Product", "Steel shelf 200");
    await dialog.getByLabel("Quantity").fill("20");
    await dialog.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("button", { name: "Complete the sale" }).click();
    await dialog.getByRole("button", { name: "Complete the sale" }).click();
    await dialog.getByText("There is not enough stock. Steel shelf 200: there are 14 and 20 are needed.").waitFor();
    await shot("order-short-1440-light");
    await dialog.getByRole("button", { name: "Go back" }).click();

    // Switched off, it is not offered and Zenith does not fill it.
    await visit("warehouses", "Warehouses");
    await page.getByRole("link", { name: "Ruzafa shop" }).click();
    const shop = page.url().split("/").at(-1)!;
    await page.getByRole("button", { name: "Switch off" }).click();
    await dialog.getByText("What it has stays there").waitFor();
    await dialog.getByRole("button", { name: "Switch off" }).click();
    await page.getByRole("button", { name: "Switch on" }).waitFor();
    await visit("orders", "Orders");
    await page.getByRole("button", { name: "New order" }).click();
    await dialog.getByRole("combobox", { name: "Warehouse" }).click();
    await page.getByRole("option", { name: "Central store" }).waitFor();
    expect(await page.getByRole("option", { name: "Ruzafa shop" }).count()).toBe(0);
    const body = { fromWarehouseId: "main", toWarehouseId: shop, qty: 1, reason: "x" };
    expect((await direct("POST", `/admin/erp/products/${shelf}/transfer`, body)).status).toBe(400);
    expect((await direct("PUT", "/admin/erp/warehouses/main", { status: "inactive" })).status).toBe(409);
    await page.goto(`${url}/apps/lumen/warehouses/${shop}`);
    await page.getByRole("button", { name: "Switch on" }).click();
    await page.getByRole("button", { name: "Switch off" }).waitFor();
    await signOut("sofia");

    // Who may only look sees where things are, and moves nothing.
    await enter("vera");
    await page.goto(`${url}/apps/lumen/products/${shelf}`);
    await item("Ruzafa shop").getByText("14").waitFor();
    for (const name of ["Take to another warehouse", "Change the stock"]) expect(await page.getByRole("button", { name }).count()).toBe(0);
    await visit("warehouses", "Warehouses");
    expect(await page.getByRole("button", { name: "New warehouse" }).count()).toBe(0);
    for (
      const [method, path, sent] of [
        ["POST", "/admin/erp/warehouses", { name: "x" }],
        ["PUT", `/admin/erp/warehouses/${shop}`, { name: "x" }],
        ["POST", `/admin/erp/products/${shelf}/transfer`, { ...body, toWarehouseId: shop }],
        ["POST", `/admin/erp/products/${shelf}/stock`, { change: 1, reason: "x", warehouseId: shop }],
      ] as const
    ) expect([method, path, (await direct(method, path, sent)).status]).toEqual([method, path, 403]);
    expect(await places()).toEqual([["Central store", 86], ["Ruzafa shop", 14]]);
  });

  it("an amount is kept with the decimals that were typed", async () => {
    await open();
    await enter("sofia");
    await visit("products", "Products");
    await page.getByRole("button", { name: "New product" }).click();
    const form = page.getByRole("dialog");
    await form.locator("input[name=name]").fill("Cable, by the metre");
    await form.locator("input[name=sku]").fill("C-001");
    await form.getByLabel("Sale price").fill("12.34");
    await form.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { level: 1, name: "Cable, by the metre" }).waitFor();
    await page.getByText("12.34").first().waitFor();
    const where = encodeURIComponent(JSON.stringify({ name: "Cable, by the metre" }));
    expect(JSON.parse((await direct("GET", `/admin/erp/products?where=${where}`)).text).results[0].salePrice).toBe(12.34);
  });

  it("only what is running out is asked for to the database, and the numbers follow the project's series", async () => {
    await open();
    await enter("sofia");
    await visit("products", "Products");
    await page.getByRole("combobox", { name: "Show" }).selectOption({ label: "Low stock only" });
    await rowOf("Pendant lamp Alba").waitFor({ state: "detached" });
    await rowOf("Desk lamp Nido").waitFor();
    expect(await page.getByRole("row").count()).toBe(2);

    await page.getByRole("link", { name: "Numbering" }).click();
    await page.getByRole("heading", { level: 1, name: "Numbering" }).waitFor();
    await page.getByRole("button", { name: "New series: Invoices" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("input[name=name]").fill("Year 2027");
    await dialog.locator("input[name=prefix]").fill("2027");
    await dialog.getByRole("button", { name: "Create" }).click();
    await dialog.getByText("cannot end in a number").waitFor();
    await dialog.locator("input[name=prefix]").fill("2027-");
    await dialog.getByLabel("First number").fill("41");
    await dialog.locator("input[name=name]").click();
    await dialog.getByText("The first one will be 2027-00041").waitFor();
    await shot("series-form-1440-light");
    await dialog.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Use Year 2027" }).click();
    await page.getByRole("button", { name: "Use Year 2027" }).waitFor({ state: "detached" });
    await shot("numbering-1440-light");

    const account = JSON.parse((await direct("GET", "/admin/crm/accounts?limit=1")).text).results[0].objectId;
    const made = JSON.parse(
      (await direct("POST", "/admin/erp/invoices", { accountId: account, lines: [{ description: "Fitting", qty: 1, price: 80 }] })).text,
    );
    await page.goto(`${url}/apps/lumen/invoices/${made.objectId}`);
    await page.getByRole("button", { name: "Mark as sent" }).click();
    await shot("send-1440-light");
    await dialog.getByText("2027-00041").waitFor();
    await dialog.getByRole("button", { name: "Mark as sent" }).click();
    await page.getByRole("heading", { level: 1, name: "2027-00041" }).waitFor();
  });

  it("a list goes out to a file and comes in from another, and a bad row does not stop the rest", async () => {
    await open();
    await enter("sofia");
    await visit("products", "Products");
    const more = async (name: string) => {
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    const [file] = await Promise.all([page.waitForEvent("download"), more("Download as CSV")]);
    const chunks: Buffer[] = [];
    for await (const c of await file.createReadStream()) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString();
    expect(text).toContain("Name,Reference,Sale price");
    expect(text).toContain("Pendant lamp Alba,L-100,89.9");
    await more("Import a CSV file");
    await page.locator("input[type=file]").setInputFiles({
      name: "products.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Name,Reference,Sale price\nBracket,B-1,2.5\nNo price,B-2,\nRepeated,L-100,1\n"),
    });
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Row 3").waitFor();
    await shot("import-1440");
    await dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await dialog.getByText("Row 4").waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await find("B-1");
    await rowOf("Bracket").waitFor();
  });

  it("who may read sees the lists and cannot write, not even by calling the server", async () => {
    await open();
    await enter("vera");
    await page.getByRole("link", { name: "Contacts" }).click();
    await rowOf("Elena Ruiz").waitFor();
    expect(await page.getByRole("button", { name: "New contact" }).count()).toBe(0);
    // A salary is not in what a viewer sees, nor is there a way to it.
    expect(await page.getByRole("link", { name: "Employees" }).count()).toBe(0);
    const { results } = JSON.parse((await direct("GET", "/admin/crm/contacts?limit=1")).text);
    const id = results[0].objectId;
    for (
      const [method, path, body] of [
        ["POST", "/admin/crm/contacts", { name: "x", email: "x@x.test" }],
        ["PUT", `/admin/crm/contacts/${id}`, { name: "x" }],
        ["DELETE", `/admin/crm/contacts/${id}`],
        ["GET", "/admin/crm/people"],
        ["POST", "/admin/erp/products", { name: "x", sku: "x", salePrice: 1 }],
        ["GET", "/admin/erp/employees"],
        ["POST", "/admin/erp/invoices/x/payment", { method: "cash", amount: 1 }],
        ["POST", "/admin/erp/invoices/x/refund", { method: "cash", amount: 1, reason: "x" }],
        ["POST", "/admin/erp/series", { kind: "invoice", name: "x", prefix: "x-" }],
        ["PUT", "/admin/erp/series/x", { isDefault: true }],
      ] as const
    ) {
      expect([method, path, (await direct(method, path, body)).status]).toEqual([method, path, 403]);
    }
  });

  it("neither someone without a role nor a customer's administrator reads the business", async () => {
    await open();
    for (const who of ["nadia", "carla"]) {
      await enter(who);
      for (const path of ["crm/contacts", "crm/deals", "crm/pipeline/summary", "erp/products", "erp/warehouses", "erp/warehouses/main/stock", "erp/movements", "erp/orders", "erp/series", "erp/invoices/x/payments", "erp/employees"]) {
        for (const tenant of ["", "acme", "globex"]) {
          const answer = await direct("GET", `/admin/${path}`, undefined, tenant ? { "Zen-Tenant-Id": tenant } : {});
          expect([who, path, tenant, answer.status]).toEqual([who, path, tenant, 403]);
          expect(answer.text).not.toMatch(/Elena|Aceros|Iván/);
        }
      }
      await signOut(who);
    }
  });

  for (const [width, scheme, locale] of [[390, "light", "es-ES"], [390, "dark", "en-GB"], [1440, "dark", "es-ES"]] as const) {
    it(`fits ${width} px, ${scheme}, ${locale}`, async () => {
      await open({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, locale });
      await page.goto(`${url}/apps/lumen/`);
      await page.locator("input[name=username]").fill("sofia");
      await page.locator("input[name=password]").fill(PASSWORD);
      await page.locator("button[type=submit]").click();
      await ledger().waitFor();
      for (const list of ["deals", "contacts", "accounts", "leads", "activities", "products", "warehouses", "movements", "suppliers", "orders", "invoices", "numbering", "employees"]) {
        await page.goto(`${url}/apps/lumen/${list}`);
        await page.locator(".screen h1").waitFor();
        await page.waitForLoadState("networkidle");
        await shot(`${list}-${width}-${scheme}`);
        const cut = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll(".screen")].some((s) => s.scrollWidth > s.clientWidth));
        expect([list, cut]).toEqual([list, false]);
        const first = page.locator(".book tbody a").first();
        if (!await first.count()) continue;
        await first.click();
        await page.locator(".record").waitFor();
        await page.waitForLoadState("networkidle");
        await shot(`${list}-one-${width}-${scheme}`);
        expect([list, await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)]).toEqual([list, false]);
      }
      // What Zenith calls things never reaches the screen.
      expect(await page.locator("main").innerText()).not.toMatch(/objectId|ErpOrder|__type/);
    });
  }
});

describe("customers and money", () => {
  const visit = async (path: string, title: string) => {
    await page.goto(`${url}/apps/lumen/${path}`);
    await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
  };
  const rowOf = (name: string) => page.getByRole("row").filter({ hasText: name });
  const dialog = () => page.getByRole("dialog");
  const confirm = (name: string) => page.getByRole("alertdialog").getByRole("button", { name, exact: true }).click();
  const act = async (button: string, item: string) => {
    await page.getByRole("button", { name: button }).click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  };
  const pick = async (label: string, text: string, option = text) => {
    await dialog().getByRole("combobox", { name: label }).fill(text);
    await page.getByRole("option", { name: option }).first().click();
  };

  it("a customer comes in with its people, is suspended, and its data goes only by writing its name", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Customers", exact: true }).click();
    await rowOf("Taller Ribera").getByText("Suspended").waitFor();
    await shot("customers-1440-light");
    await page.locator("search input").first().fill("norte");
    await rowOf("Lumen Works").waitFor({ state: "detached" });
    expect(await page.getByRole("row").count()).toBe(2);
    await page.getByRole("button", { name: "New customer" }).click();
    await dialog().getByRole("button", { name: "Create the customer" }).click();
    await dialog().getByText("Fill in this field.").first().waitFor();
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).name)).toBe("name");
    await dialog().locator("input[name=name]").fill("Bodegas Peñón");
    expect(await dialog().locator("input[name=address]").inputValue()).toBe("bodegas-penon");
    // One that is taken is told in plain words.
    await dialog().locator("input[name=address]").fill("acme");
    await dialog().getByRole("button", { name: "Create the customer" }).click();
    await dialog().getByRole("alert").getByText("already used").waitFor();
    await dialog().locator("input[name=address]").fill("bodegas-penon");
    await dialog().getByRole("button", { name: "Create the customer" }).click();
    await page.getByRole("heading", { level: 1, name: "Bodegas Peñón" }).waitFor();

    await page.getByRole("button", { name: "Add someone with an account" }).click();
    await pick("Person", "nadia");
    await dialog().getByRole("button", { name: "Add", exact: true }).click();
    await rowOf("nadia@example.test").getByText("Member").waitFor();
    await act("Actions for nadia", "Change the role");
    await dialog().getByRole("combobox").fill("Administrator");
    await page.getByRole("option", { name: "Administrator" }).click();
    await dialog().getByRole("button", { name: "Save" }).click();
    await rowOf("nadia@example.test").getByText("Administrator").waitFor();
    await page.getByRole("button", { name: "Invite" }).click();
    await dialog().locator("input[name=email]").fill("not an email");
    await dialog().getByRole("button", { name: "Invite" }).click();
    await dialog().getByText("Write a full email address.").waitFor();
    await dialog().locator("input[name=email]").fill("lucia@bodegas.test");
    await dialog().getByRole("button", { name: "Invite" }).click();
    await page.getByRole("group", { name: "Invitations waiting" }).or(page.getByLabel("Invitations waiting")).getByText("lucia@bodegas.test").waitFor();
    await shot("customer-one-1440-light");
    await page.getByRole("button", { name: "Withdraw the invitation of lucia@bodegas.test" }).click();
    await page.getByText("lucia@bodegas.test").first().waitFor({ state: "detached" });
    await act("Actions for nadia", "Remove from the customer");
    await confirm("Remove from the customer");
    await page.getByText("Nobody belongs to this customer yet.").waitFor();

    // Zenith refuses to erase one that still works, whoever asks.
    const erase = (name: string) => direct("POST", "/admin/tenants/bodegas-penon/erase", { name });
    expect((await erase("Bodegas Peñón")).status).toBe(409);
    await page.getByRole("button", { name: "Suspend", exact: true }).click();
    await confirm("Suspend");
    await page.getByRole("button", { name: "Reactivate" }).waitFor();
    expect((await erase("Bodegas")).status).toBe(400);
    await page.getByRole("button", { name: "Delete its data" }).click();
    await dialog().locator("input[name=confirm]").fill("Bodegas");
    await dialog().getByRole("button", { name: "Delete for good" }).click();
    await dialog().getByText("It is not the same").waitFor();
    await shot("customer-erase-1440");
    await dialog().locator("input[name=confirm]").fill("Bodegas Peñón");
    await dialog().getByRole("button", { name: "Delete for good" }).click();
    await page.getByRole("heading", { level: 1, name: "Customers" }).waitFor();
    await page.goto(`${url}/apps/lumen/customers/bodegas-penon`);
    await page.getByText("This customer is not here").waitFor();
  });

  it.skipIf(!process.env.ENGINE_LLM_LIB_DIR)("a customer's own AI service: the key goes in, never comes back, and stays only with its service", async () => {
    await open();
    await enter("sofia");
    await visit("customers/globex", "Lumen Works");
    const panel = page.locator("section.panel").filter({ has: page.getByRole("heading", { name: "AI service" }) });
    await panel.getByText("It has not set its own AI service.").waitFor();
    await panel.getByRole("button", { name: "Set it up" }).click();
    const save = () => dialog().getByRole("button", { name: "Save" }).click();
    const key = dialog().locator("input[name=key]");
    expect(await key.getAttribute("type")).toBe("password");
    await dialog().locator("select[name=service]").selectOption("custom");
    await save();
    await dialog().getByText("Fill in this field.").first().waitFor();
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).name)).toBe("address");
    await dialog().locator("input[name=address]").fill("http://ai.example.test/v1");
    await dialog().getByRole("combobox", { name: "Model" }).fill("house-model");
    await key.fill("sk-browser-secret-1");
    await save();
    await dialog().getByText("Write a full https address").waitFor();
    await shot("customer-ai-form-1440");
    await dialog().locator("input[name=address]").fill("https://ai.example.test/v1/");
    await save();
    await panel.getByText(", house-model").waitFor();
    await panel.getByText("https://ai.example.test/v1").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.scrollIntoViewIfNeeded();
    await shot("customer-ai-390");
    await page.setViewportSize({ width: 1440, height: 900 });
    await shot("customer-ai-1440");

    // Another model keeps the key; another address asks for it, here and in Zenith.
    await panel.getByRole("button", { name: "Change" }).click();
    await dialog().getByRole("combobox", { name: "Model" }).fill("second-model");
    await save();
    await panel.getByText(", second-model").waitFor();
    await panel.getByRole("button", { name: "Change" }).click();
    expect(await key.inputValue()).toBe("");
    await dialog().locator("input[name=address]").fill("https://elsewhere.example.test/v1");
    await save();
    await dialog().getByText("Write the key: the one it has only serves").waitFor();
    await dialog().getByRole("button", { name: "Go back" }).click();
    const path = "/admin/tenants/globex/ai";
    const moved = await direct("PUT", path, { service: "custom", model: "m", baseURL: "https://elsewhere.example.test/v1" });
    expect(moved.status).toBe(400);
    const seen = await direct("GET", path);
    expect([seen.status, JSON.stringify(seen).includes("sk-browser-secret")]).toEqual([200, false]);

    await panel.getByRole("button", { name: "Remove" }).click();
    await confirm("Remove");
    await panel.getByText("It has not set its own AI service.").waitFor();
    expect((await direct("GET", path)).status).toBe(404);
  });

  const { ENGINE_STORAGE_LIB_DIR, ZENITH_TEST_S3_URL: s3, ZENITH_TEST_S3_ACCESS_KEY_ID: s3Id = "", ZENITH_TEST_S3_SECRET_ACCESS_KEY: s3Secret = "" } = process.env;
  it.skipIf(!ENGINE_STORAGE_LIB_DIR || !s3)("a customer's own bucket: tried before it is saved, and its key never comes back", async () => {
    const name = `panel-${Date.now()}`;
    const onS3 = (method: string) =>
      execFileSync("curl", ["-sf", "-X", method, "--aws-sigv4", "aws:amz:us-east-1:s3", "--user", `${s3Id}:${s3Secret}`, `${s3}/${name}`]);
    onS3("PUT");
    try {
      await open();
      await enter("sofia");
      await visit("customers/globex", "Lumen Works");
      const panel = page.locator("section.panel").filter({ has: page.getByRole("heading", { name: "File storage" }) });
      await panel.getByText("Its files are kept with the project’s.").waitFor();
      await panel.getByRole("button", { name: "Set it up" }).click();
      const field = (n: string) => dialog().locator(`input[name=${n}]`);
      const save = () => dialog().getByRole("button", { name: "Save" }).click();
      expect(await field("secret").getAttribute("type")).toBe("password");
      await field("address").fill("https://s3.example.test/files");
      await save();
      await dialog().getByText("Write https:// and the host").waitFor();
      expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).name)).toBe("address");
      await shot("customer-bucket-form-1440");
      await page.setViewportSize({ width: 390, height: 844 });
      await shot("customer-bucket-form-390");
      await page.setViewportSize({ width: 1440, height: 900 });
      // This server has no public address: only Zenith's configuration lets it through, and the screen says so in Zenith's words.
      await field("address").fill("https://127.0.0.1");
      await field("bucket").fill(name);
      await field("keyId").fill(s3Id);
      await field("secret").fill(s3Secret);
      await save();
      await dialog().getByRole("alert").getByText("The server’s address is not a public one.").waitFor();
      await shot("customer-bucket-refused-1440");
      await dialog().getByRole("button", { name: "Go back" }).click();

      const path = "/admin/tenants/globex/bucket";
      const set = await direct("PUT", path, { bucket: name, endpoint: s3, accessKeyId: s3Id, secretAccessKey: s3Secret });
      expect(set.status).toBe(200);
      await page.reload();
      await panel.getByText(name).waitFor();
      await shot("customer-bucket-1440");

      // The same bucket keeps the key; another asks for it, here and in Zenith.
      await panel.getByRole("button", { name: "Change" }).click();
      expect([await field("keyId").inputValue(), await field("secret").inputValue()]).toEqual(["", ""]);
      await field("region").fill("us-east-1");
      await save();
      await panel.getByText(", us-east-1").waitFor();
      await panel.getByRole("button", { name: "Change" }).click();
      await field("bucket").fill("another-one");
      await save();
      await dialog().getByText("Write both parts of the key").first().waitFor();
      await dialog().getByRole("button", { name: "Go back" }).click();
      expect((await direct("PUT", path, { bucket: "another-one", endpoint: s3 })).status).toBe(400);
      const seen = await direct("GET", path);
      expect([seen.status, JSON.stringify(seen).includes("secretAccessKey")]).toEqual([200, false]);

      await panel.getByRole("button", { name: "Remove" }).click();
      await confirm("Remove");
      await panel.getByText("Its files are kept with the project’s.").waitFor();
      expect((await direct("GET", path)).status).toBe(404);
    } finally {
      onS3("DELETE");
    }
  });

  it("a licence is given, gets a limit of its own and is withdrawn, and a plan changes for all", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Licences", exact: true }).click();
    await rowOf("Aceros del Norte").getByText("team").waitFor();
    await page.getByRole("button", { name: "New licence" }).click();
    await pick("Customer", "norte", "Aceros del Norte");
    await dialog().getByRole("button", { name: "Give the licence" }).click();
    await dialog().getByRole("alert").getByText("already has a licence of Shop").waitFor();
    await pick("Customer", "ribera", "Taller Ribera");
    await dialog().locator("select[name=plan]").selectOption("solo");
    await dialog().locator("input[name=until]").fill("2030-06-30");
    await dialog().locator("select[name=requestsPerMonth]").selectOption("own");
    await dialog().getByRole("button", { name: "Give the licence" }).click();
    await dialog().getByText("Write an amount.").waitFor();
    await dialog().getByLabel("Amount of requests per month").fill("5000");
    await shot("licence-form-1440");
    await dialog().getByRole("button", { name: "Give the licence" }).click();
    const row = rowOf("Taller Ribera");
    await row.getByText("Own limits").waitFor();
    await row.getByText("Jun 30, 2030").waitFor();
    await shot("licences-1440-light");
    const { results } = JSON.parse((await direct("GET", "/admin/licenses?tenantId=ribera")).text);
    expect(results).toMatchObject([{ plan: "solo", limits: { requestsPerMonth: 5000 }, status: "active" }]);
    await act("Actions for Licence of Shop for Taller Ribera", "Suspend");
    await confirm("Suspend");
    await row.getByText("Suspended").waitFor();
    await act("Actions for Licence of Shop for Taller Ribera", "Withdraw");
    await confirm("Withdraw");
    await row.getByText("Withdrawn").waitFor();

    await page.getByRole("link", { name: "Plans", exact: true }).click();
    await page.getByRole("button", { name: "Change the limits, solo" }).click();
    await dialog().getByText("It reaches the 1 customer on this plan").waitFor();
    await dialog().locator("select[name=requestsPerDay]").selectOption("own");
    await dialog().getByLabel("Amount of requests per day").fill("250");
    await dialog().getByRole("button", { name: "Save" }).click();
    await rowOf("solo").getByText("250").waitFor();
    await rowOf("solo").getByText("Changed here").waitFor();
    await shot("plans-1440-light");
    await page.getByRole("button", { name: "Back to the app’s own, solo" }).click();
    await dialog().getByRole("button", { name: "Back to the app’s own" }).click();
    await rowOf("solo").getByText("100", { exact: true }).waitFor();
  });

  it("the usage of a month is told by customer, and goes out to a file", async () => {
    await open();
    await enter("berta");
    await page.getByRole("link", { name: "Usage", exact: true }).click();
    await rowOf("Aceros del Norte").waitFor();
    await shot("usage-1440-light");
    const saved = async () => {
      const wait = page.waitForEvent("download");
      await page.getByRole("link", { name: "Download for billing" }).click();
      const file = await wait;
      return { name: file.suggestedFilename(), text: await (await import("node:fs/promises")).readFile((await file.path())!, "utf8") };
    };
    const all = await saved();
    expect(all.name).toMatch(/^usage-\d{4}-\d{2}\.csv$/);
    expect(all.text).toContain(",acme,");
    await page.getByRole("link", { name: "Aceros del Norte" }).click();
    await page.getByRole("figure", { name: "Per day" }).or(page.getByText("Per day")).first().waitFor();
    const one = await saved();
    expect(one.name).toMatch(/^usage-acme-/);
    expect(one.text.trim().split("\n").slice(1).every((l) => l.split(",")[1] === "acme")).toBe(true);
    // She bills; the customers themselves are not hers to change.
    expect(await page.getByRole("button", { name: "Suspend", exact: true }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Invite" }).count()).toBe(0);
    await page.getByRole("button", { name: "New licence" }).waitFor();
  });

  it("a person is subscribed to a price, and it is cancelled at the end of what is paid", async () => {
    await open();
    await enter("berta");
    await visit("billing", "Subscriptions");
    await page.getByRole("button", { name: "New subscription" }).first().click();
    await dialog().getByRole("button", { name: "Subscribe" }).click();
    await dialog().getByText("Fill in this field.").waitFor();
    await pick("Person", "carla");
    expect(await dialog().locator("select[name=price]").innerText()).toBe("Team, €29.00 a month\nPro, €59.00 a month");
    await shot("subscription-form-1440");
    await dialog().getByRole("button", { name: "Subscribe" }).click();
    const row = rowOf("carla");
    await row.getByText("Team, €29.00 a month").waitFor();
    await row.getByText(/^Renews/).waitFor();
    await page.getByRole("button", { name: "New subscription" }).click();
    await pick("Person", "carla");
    await dialog().getByRole("button", { name: "Subscribe" }).click();
    await dialog().getByRole("alert").getByText("already has a subscription").waitFor();
    await dialog().getByRole("button", { name: "Go back" }).click();
    await act("Actions for carla", "Bills");
    await dialog().getByText("€29.00").waitFor();
    // Money back, in two parts: the form starts with all that is left.
    await dialog().getByRole("button", { name: "Give money back" }).click();
    const amount = () => dialog().locator("input[inputmode=decimal], input[name=amount]").first();
    expect(await amount().inputValue()).toBe("29.00");
    await amount().fill("30");
    await dialog().getByRole("button", { name: "Give it back" }).click();
    await dialog().getByText("Write more than zero, and €29.00 at most.").waitFor();
    await amount().fill("9.50");
    await shot("refund-1440-light");
    await dialog().getByRole("button", { name: "Give it back" }).click();
    await page.getByText("€9.50 given back to carla").waitFor();
    await dialog().getByText(/€9\.50 given back$/).waitFor();
    await shot("bills-1440-light");
    await dialog().getByRole("button", { name: "Give money back" }).click();
    expect(await amount().inputValue()).toBe("19.50");
    await dialog().getByRole("button", { name: "Give it back" }).click();
    await dialog().getByText(/€29\.00 given back$/).waitFor();
    expect(await dialog().getByRole("button", { name: "Give money back" }).count()).toBe(0);
    await page.keyboard.press("Escape");
    await act("Actions for carla", "Change the price");
    await shot("price-1440-light");
    await dialog().getByRole("button", { name: "Change the price" }).click();
    await page.getByText("carla now pays Pro, €59.00 a month").waitFor();
    await row.getByText("Pro, €59.00 a month").waitFor();
    await act("Actions for carla", "Cancel the subscription");
    await confirm("Cancel the subscription");
    await row.getByText(/^Ends/).waitFor();
    await shot("billing-1440-light");

    // A licence that this subscription pays for: no end to write, and some days of grace.
    await page.getByRole("link", { name: "Licences", exact: true }).click();
    await page.getByRole("button", { name: "New licence" }).first().click();
    await pick("Customer", "ribera", "Taller Ribera");
    await dialog().locator("select[name=plan]").selectOption("solo");
    await dialog().getByLabel("Subscription that pays for it").fill("carla");
    await page.getByRole("option", { name: /^carla/ }).click();
    await dialog().locator("input[name=until]").waitFor({ state: "detached" });
    const grace = dialog().getByLabel("Days it still works after its end");
    await grace.fill("120");
    await dialog().getByRole("button", { name: "Give the licence" }).click();
    await dialog().getByText("Whole days, 90 at most.").waitFor();
    await grace.fill("7");
    await shot("licence-paid-1440-light");
    await dialog().getByRole("button", { name: "Give the licence" }).click();
    const paid = page.getByRole("row").filter({ hasText: "By subscription" });
    await paid.getByText("Taller Ribera").waitFor();
    await shot("licences-paid-1440-light");
    const { results } = JSON.parse((await direct("GET", "/admin/licenses?tenantId=ribera&status=active")).text);
    expect(results).toMatchObject([{ plan: "solo", graceDays: 7 }]);
    expect(Date.parse(results[0].expiresAt)).toBeGreaterThan(Date.now());
    expect((await direct("PUT", `/admin/licenses/${results[0].objectId}`, { status: "revoked" })).status).toBe(200);
  });

  it("each role does what Zenith gives it, also by calling the server directly", async () => {
    await open();
    const writes: [string, string, unknown?][] = [
      ["POST", "/admin/tenants", { tenantId: "mine", name: "Mine" }],
      ["PUT", "/admin/tenants/globex", { status: "suspended" }],
      ["POST", "/admin/tenants/ribera/erase", { name: "Taller Ribera" }],
      ["POST", "/admin/tenants/globex/members", { userId: "x", role: "admin" }],
      ["POST", "/admin/tenants/globex/invitations", { email: "a@example.test" }],
    ];
    const money: [string, string, unknown?][] = [
      ["POST", "/admin/licenses", { tenantId: "globex", app: "store", plan: "team" }],
      ["GET", "/admin/billing/people?q=a"],
      ["POST", "/admin/billing/subscriptions", { userId: "x", priceId: "price_team" }],
      ["POST", "/admin/billing/subscriptions/sub_1/price", { priceId: "price_pro" }],
      ["POST", "/admin/billing/subscriptions/sub_1/invoices/in_1/refund", { amount: 1, refunded: 0 }],
    ];
    const plan: [string, string, unknown?] = ["PUT", "/admin/plans/store/solo", { limits: { requestsPerDay: null } }];
    const reads = ["/admin/tenants", "/admin/tenants/globex", "/admin/tenants/globex/members", "/admin/licenses", "/admin/usage", "/admin/usage.csv", "/admin/billing/subscriptions"];
    const refused = async (who: string, calls: [string, string, unknown?][]) => {
      for (const [method, path, body] of calls) {
        const answer = await direct(method, path, body);
        expect([who, method, path, answer.status]).toEqual([who, method, path, 403]);
        expect(answer.text).not.toMatch(/Lumen Works/);
      }
    };
    // Reads everything and changes nothing.
    await enter("vera");
    await refused("vera", [...writes, ...money, plan]);
    await visit("customers", "Customers");
    expect(await page.getByRole("button", { name: "New customer" }).count()).toBe(0);
    await signOut("vera");
    await enter("berta");
    await refused("berta", [...writes, plan]);
    await signOut("berta");
    // An administrator runs the customers, but a plan, or a licence without limits, is another permission.
    await enter("andres");
    const { results: [own] } = JSON.parse((await direct("GET", "/admin/licenses?tenantId=globex")).text);
    await refused("andres", [plan, ["PUT", `/admin/licenses/${own.objectId}`, { unlimited: true }]]);
    await visit("plans", "Plans");
    await rowOf("solo").waitFor();
    expect(await page.getByRole("button", { name: "Change the limits, solo" }).count()).toBe(0);
    await signOut("andres");
    // Carla administers a customer: that opens neither hers nor another here.
    for (const who of ["nadia", "carla"]) {
      await enter(who);
      await refused(who, [...reads.map((p): [string, string] => ["GET", p]), ...writes, ...money, plan]);
      const across = await direct("GET", "/admin/tenants/globex", undefined, { "Zen-Tenant-Id": "acme" });
      expect(across.status).toBe(403);
      await signOut(who);
    }
  });

  for (const [width, scheme, locale] of [[390, "light", "es-ES"], [390, "dark", "en-GB"], [1440, "dark", "es-ES"]] as const) {
    it(`fits ${width} px, ${scheme}, ${locale}`, async () => {
      await open({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, locale });
      await page.goto(`${url}/apps/lumen/`);
      await page.locator("input[name=username]").fill("sofia");
      await page.locator("input[name=password]").fill(PASSWORD);
      await page.locator("button[type=submit]").click();
      await ledger().waitFor();
      for (const path of ["customers", "customers/acme", "customers/ribera", "licences", "plans", "usage", "billing"]) {
        await page.goto(`${url}/apps/lumen/${path}`);
        await page.locator(".screen h1").waitFor();
        await page.waitForLoadState("networkidle");
        await shot(`${path.replace("/", "-")}-${width}-${scheme}`);
        const cut = await page.evaluate(() =>
          document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll(".screen")].some((s) => s.scrollWidth > s.clientWidth)
        );
        expect([path, cut]).toEqual([path, false]);
        expect(await page.locator("main").innerText()).not.toMatch(/tenantId|objectId|requestsPer|undefined|price_/);
      }
    });
  }
});

describe("people and security", () => {
  const visit = async (path: string, title: string) => {
    await page.goto(`${url}/apps/lumen/${path}`);
    await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
  };
  const rowOf = (name: string) => page.getByRole("row").filter({ hasText: name });
  const dialog = () => page.getByRole("dialog");
  const confirm = (name: string) => page.getByRole("alertdialog").getByRole("button", { name, exact: true }).click();
  /** Its name also has the line under it. */
  const box = (name: string) => page.getByRole("checkbox", { name });
  const area = (name: string) => page.getByRole("group", { name, exact: true });
  const told = (text: string) => page.getByText(text).first().waitFor();
  const idOf = async (name: string): Promise<string> =>
    JSON.parse((await direct("GET", `/admin/users?q=${name}`)).text).results[0].objectId;

  it("a role is made with boxes, given to somebody, taken away and deleted", async () => {
    await open();
    await enter("andres");
    await page.getByRole("link", { name: "Roles", exact: true }).click();
    await rowOf("Only whoever runs the server gives it").getByText("1 person").waitFor();
    await shot("roles-1440-light");
    await page.getByRole("button", { name: "New role" }).click();
    await dialog().locator("input[name=name]").fill("Front desk");
    await dialog().getByRole("button", { name: "Create the role" }).click();
    await dialog().getByText("Use 2 to 64 small letters").waitFor();
    await dialog().locator("input[name=name]").fill("front-desk");
    await dialog().locator("input[name=about]").fill("Looks after who walks in");
    await dialog().getByRole("button", { name: "Create the role" }).click();
    await page.getByRole("heading", { level: 1, name: "front-desk" }).waitFor();

    // An administrator does not change plans, so cannot let anybody else: the box says why, and Zenith refuses it.
    await area("Plans").getByText("You cannot do this, so you cannot give it").waitFor();
    expect(await box("Change what each plan allows, and give more than the plan does").isDisabled()).toBe(true);
    expect(await box("See everything").isDisabled()).toBe(true);
    await box("See the customers and their people").click();
    await area("Sales").getByRole("checkbox", { name: "Everything in this area" }).click();
    expect(await box("See opportunities, contacts, companies and activity").isChecked()).toBe(true);
    await page.getByRole("button", { name: "Save the changes" }).click();
    await told("Role saved");
    await shot("role-1440-light");
    const { roles } = JSON.parse((await direct("GET", "/admin/roles?users=0")).text);
    expect(roles.find((r: { name: string }) => r.name === "front-desk").permissions).toEqual(["tenants:read", "crm:*"]);

    await page.getByRole("button", { name: "Give it to somebody" }).click();
    await dialog().getByRole("combobox", { name: "Person" }).fill("nadia");
    await page.getByRole("option", { name: "nadia" }).click();
    await dialog().getByRole("button", { name: "Give a role" }).click();
    await told("nadia now has the role front-desk");
    await page.getByRole("link", { name: "nadia" }).click();
    await page.getByRole("heading", { level: 1, name: "nadia" }).waitFor();
    await page.getByText("Looks after who walks in").first().waitFor();
    await shot("person-1440-light");
    await signOut("andres");
    await enter("nadia");
    await page.getByRole("link", { name: "Opportunities", exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Roles", exact: true }).count()).toBe(0);
    await signOut("nadia");

    await enter("andres");
    await visit("roles/front-desk", "front-desk");
    await page.getByRole("button", { name: "Take the role front-desk away from nadia" }).click();
    await shot("role-take-1440");
    await confirm("Take the role away");
    await page.getByText("Nobody has this role yet.").waitFor();
    await page.getByRole("button", { name: "Delete the role" }).click();
    await confirm("Delete the role");
    await page.getByRole("heading", { level: 1, name: "Roles" }).waitFor();
    await rowOf("front-desk").waitFor({ state: "detached" });
    // The ones above him are seen, not touched.
    await visit("roles/superadmin", "Full access");
    await page.getByText("It is only given by whoever runs the server.").waitFor();
    expect(await page.getByRole("button", { name: "Give it to somebody" }).count()).toBe(0);
  });

  it("nobody gives or takes what they may not, by calling the server directly", async () => {
    await open();
    await enter("andres");
    const [andres, sofia, nadia] = [await idOf("andres"), await idOf("sofia"), await idOf("nadia")];
    const more: [string, string, unknown?][] = [
      ["POST", "/admin/roles", { name: "mine", permissions: ["*"] }],
      ["POST", "/admin/roles", { name: "mine", permissions: ["plans:manage"] }],
      ["PUT", "/admin/roles/admin", { permissions: ["*"] }],
      ["PUT", "/admin/roles/superadmin", { permissions: [] }],
      ["POST", "/admin/roles/superadmin/users", { userId: andres }],
      ["DELETE", `/admin/roles/superadmin/users/${sofia}`],
      ["PUT", `/admin/users/${sofia}/account`, { disabled: true }],
      ["DELETE", `/admin/users/${sofia}`],
      ["DELETE", `/admin/users/${andres}`],
    ];
    const team: [string, string, unknown?][] = [
      ["POST", "/admin/roles", { name: "mine", permissions: [] }],
      ["POST", "/admin/roles/viewer/users", { userId: nadia }],
      ["DELETE", `/admin/roles/admin/users/${andres}`],
      ["DELETE", "/admin/roles/writer"],
      ["POST", `/admin/users/${andres}/sessions/revoke`],
      ["POST", "/admin/users", { email: "more@example.test" }],
      ["PUT", `/admin/users/${andres}/account`, { disabled: true }],
      ["DELETE", `/admin/users/${andres}`],
    ];
    const reads: [string, string][] = [
      ["GET", "/admin/roles"],
      ["GET", "/admin/roles/admin/users"],
      ["GET", `/admin/users/${andres}/roles`],
      ["GET", `/admin/users/${andres}/sessions`],
      ["GET", "/admin/users"],
      ["GET", "/admin/audit"],
    ];
    const refused = async (who: string, calls: [string, string, unknown?][]) => {
      for (const [method, path, body] of calls) {
        const answer = await direct(method, path, body);
        expect([who, method, path, answer.status]).toEqual([who, method, path, 403]);
        expect(answer.text).not.toMatch(/example.test/);
      }
    };
    await refused("andres", more);
    // Neither the class nor the master route is within the panel's reach.
    for (const path of ["/classes/_Role", "/classes/_AuditLog", "/compliance/audit", `/account/users/${andres}/sessions`]) {
      expect([path, (await direct("GET", path)).status]).toEqual([path, 403]);
    }
    await signOut("andres");
    await enter("vera");
    await refused("vera", [...team, ["GET", "/admin/audit"]]);
    await visit("people", "People");
    expect(await page.getByRole("link", { name: "Activity log" }).count()).toBe(0);
    await signOut("vera");
    for (const who of ["nadia", "carla"]) {
      await enter(who);
      await refused(who, [...team, ...reads]);
      await signOut(who);
    }
  });

  it("another person's sessions are seen with their device, and closing them puts them out", async () => {
    await open();
    await enter("vera");
    const theirs = { context, page };
    await open({ viewport: { width: 1440, height: 900 } });
    await enter("sofia");
    await page.getByRole("link", { name: "People", exact: true }).click();
    await page.locator("search input").first().fill("vera");
    await rowOf("andres").waitFor({ state: "detached" });
    await page.getByRole("link", { name: "vera", exact: true }).click();
    await page.getByText(/^(Chrome on )?Linux$/).first().waitFor();
    await shot("person-sessions-1440-light");
    await page.getByRole("button", { name: "Close them all" }).click();
    await confirm("Close them all");
    await page.getByText("The account is not open anywhere.").waitFor();
    const own = page;
    page = theirs.page;
    await page.goto(`${url}/apps/lumen/customers`);
    await page.getByText("Your session has ended").waitFor();
    await theirs.context.close();
    page = own;
  });

  it("a person is added with an email, blocked, opened again and deleted by writing their name", async () => {
    await open();
    await enter("andres");
    await page.getByRole("link", { name: "People", exact: true }).click();
    await page.getByRole("button", { name: "Add a person" }).click();
    const add = () => dialog().getByRole("button", { name: "Add a person" }).click();
    await dialog().locator("input[name=email]").fill("lucia");
    await add();
    await dialog().getByText("Write a whole address").waitFor();
    expect(await dialog().locator("input[name=email]").evaluate((e) => e === document.activeElement)).toBe(true);
    await dialog().locator("input[name=email]").fill("andres@example.test");
    await add();
    await dialog().getByText("Somebody already has an account with that email.").waitFor();
    await dialog().locator("input[name=email]").fill("lucia@example.test");
    await dialog().locator("input[name=username]").fill("lucia");
    await shot("person-add-1440-light");
    await add();
    await told("Email sent to lucia@example.test");
    await page.getByRole("heading", { level: 1, name: "lucia" }).waitFor();
    await page.getByRole("button", { name: "Send the email again" }).click();
    await told("One was just sent.");

    await page.getByRole("button", { name: "Block the account" }).click();
    await shot("person-block-1440-light");
    await confirm("Block the account");
    await page.getByText("Blocked", { exact: true }).waitFor();
    await shot("person-blocked-1440-light");
    await page.getByRole("button", { name: "Open the account again" }).click();
    await page.getByText("Open", { exact: true }).waitFor();

    await page.getByRole("button", { name: "Delete the account" }).click();
    const erase = () => dialog().getByRole("button", { name: "Delete the account" }).click();
    await dialog().locator("input[name=confirm]").fill("luci");
    await erase();
    await dialog().getByText("It is not the same.").waitFor();
    await shot("person-delete-1440-light");
    await dialog().locator("input[name=confirm]").fill("lucia");
    await erase();
    await told("lucia’s account is deleted");
    await page.getByRole("heading", { level: 1, name: "People" }).waitFor();
    await rowOf("lucia").waitFor({ state: "detached" });

    // Neither one's own account nor that of whoever may do more is touched from here.
    for (const name of ["andres", "sofia"]) {
      await visit(`people/${await idOf(name)}`, name);
      await page.getByRole("heading", { level: 2, name: "Account", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "Block the account" }).count()).toBe(0);
      expect(await page.getByRole("button", { name: "Delete the account" }).count()).toBe(0);
    }
  });

  it("the activity log says who did what, is filtered, and shows a line that was changed", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Activity log" }).click();
    const row = rowOf("Close all of somebody’s sessions").first();
    await row.getByText("vera").waitFor();
    await row.getByText("Checked").waitFor();
    await shot("log-1440-light");
    await page.locator("select[name=outcome]").selectOption("denied");
    await rowOf("Create a role").first().waitFor();
    await rowOf("Close all of somebody’s sessions").getByText("Done").waitFor({ state: "detached" });
    // Nadia has no role: what she tried is in the server's log, not here.
    expect(await page.getByRole("cell", { name: "nadia", exact: true }).count()).toBe(0);
    await page.locator("select[name=resource]").selectOption("roles");
    await rowOf("Close all of somebody’s sessions").first().waitFor({ state: "detached" });
    await rowOf("Create a role").first().waitFor();
    await page.getByRole("button", { name: "Remove the filters" }).last().click();
    await page.locator("input[name=to]").fill("2020-01-01");
    await page.getByText("Nothing matches your search").waitFor();
    await page.getByRole("button", { name: "Remove the filters" }).last().click();
    await page.getByRole("combobox", { name: "Who" }).fill("andres");
    await page.getByRole("option", { name: "andres" }).click();
    await rowOf("Delete a role").first().waitFor();
    const { results } = JSON.parse((await direct("GET", "/admin/audit?limit=100&count=1")).text);
    expect(results.length).toBeGreaterThan(20);
    expect(new Set(results.map((e: { check: string }) => e.check))).toEqual(new Set(["valid"]));
  });

  for (const [width, scheme, locale] of [[390, "light", "es-ES"], [390, "dark", "en-GB"], [1440, "dark", "es-ES"]] as const) {
    it(`fits ${width} px, ${scheme}, ${locale}`, async () => {
      await open({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, locale });
      await page.goto(`${url}/apps/lumen/`);
      await page.locator("input[name=username]").fill("sofia");
      await page.locator("input[name=password]").fill(PASSWORD);
      await page.locator("button[type=submit]").click();
      await ledger().waitFor();
      for (const path of ["people", `people/${await idOf("sofia")}`, "roles", "roles/admin", "activity-log"]) {
        await page.goto(`${url}/apps/lumen/${path}`);
        await page.locator(".screen h1").waitFor();
        await page.waitForLoadState("networkidle");
        await shot(`team-${path.replace(/people\/.*/, "person").replace("/", "-")}-${width}-${scheme}`);
        const cut = await page.evaluate(() =>
          document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll(".screen")].some((s) => s.scrollWidth > s.clientWidth)
        );
        expect([path, cut]).toEqual([path, false]);
        expect(await page.locator("main").innerText()).not.toMatch(/objectId|undefined|:read|:manage|\/admin\/|[a-z]_[a-z]/);
      }
    });
  }
});

describe("my account", () => {
  const account = async () => {
    await page.goto(`${url}/apps/lumen/account`);
    await page.getByRole("heading", { level: 1, name: "My account" }).waitFor();
  };

  it("a role that needs a second factor sets it up before anything else, and then enters with it", async () => {
    await open();
    await page.goto(`${url}/apps/lumen/`);
    await give("mario");
    await page.getByRole("heading", { name: "Protect your account first" }).waitFor();
    await shot("second-factor-required");
    expect((await direct("GET", "/admin/users")).status).toBe(403);
    const { secret, codes } = await turnOn();
    await shot("recovery-codes");
    expect(codes.length).toBeGreaterThanOrEqual(8);
    await page.getByRole("button", { name: "sign in again" }).click();
    await give("mario");
    await page.getByRole("heading", { name: "One more step" }).waitFor();
    await shot("second-factor");
    await page.locator("input[name=otp]").fill("000000");
    await page.getByRole("button", { name: "Verify code" }).click();
    await page.getByRole("alert").waitFor();
    // A code works once: the one that turned it on is spent.
    await page.locator("input[name=otp]").fill(totp(secret, 1));
    await page.getByRole("button", { name: "Verify code" }).click();
    await home();
    await signOut("mario");
    await give("mario");
    await page.getByRole("button", { name: "Use a recovery code" }).click();
    await page.locator("input[name=recovery]").fill(codes[0]!);
    await page.getByRole("button", { name: "Verify code" }).click();
    await home();
  });

  it("the second factor is turned on and off by its owner", async () => {
    await open();
    await enter("tomas");
    await account();
    await page.getByRole("button", { name: "Turn on" }).click();
    const { secret } = await turnOn();
    await page.getByRole("button", { name: "I have saved them" }).click();
    await page.getByText("10 recovery codes left").waitFor();
    await page.getByRole("button", { name: "Turn off" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("input[name=otp]").fill(totp(secret, 1));
    await dialog.getByRole("button", { name: "Turn off" }).click();
    await page.getByRole("button", { name: "Turn on" }).waitFor();
  });

  it("a passkey is added, opens the account without a password, and is deleted", async () => {
    await open();
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    await enter("pilar");
    await account();
    await page.getByRole("button", { name: "Add a passkey" }).click();
    await page.getByText("Added on").waitFor();
    await shot("account-1440");
    await signOut("pilar");
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await page.getByRole("heading", { level: 1, name: "My account" }).waitFor();
    await page.getByText("With a passkey").first().waitFor();
    await page.getByRole("button", { name: /^Delete / }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await page.getByText("You have none yet.").waitFor();
  });

  it("the password changes, and the other sessions close", async () => {
    await open();
    await enter("pilar");
    const other = context;
    const elsewhere = page;
    await open();
    await enter("pilar");
    await account();
    await page.getByLabel("Current password").fill("not this one");
    await page.getByLabel("New password").fill("otra frase larga y nueva");
    await page.getByRole("button", { name: "Change password" }).click();
    await page.getByRole("alert").waitFor();
    await shot("wrong-current-password");
    await page.getByLabel("Current password").fill(PASSWORD);
    await page.getByRole("button", { name: "Change password" }).click();
    await page.getByText("Password changed").waitFor();
    await elsewhere.goto(`${url}/apps/lumen/`);
    await elsewhere.getByRole("button", { name: "Sign in", exact: true }).waitFor();
    await other.close();
    await signOut("pilar");
    await give("pilar", "otra frase larga y nueva");
    await page.getByRole("heading", { level: 1, name: "My account" }).waitFor();
  });

  it("another open session is closed after asking", async () => {
    await open();
    await enter("samuel");
    const other = context;
    const elsewhere = page;
    await open();
    await enter("samuel");
    await account();
    await page.getByText("This session").waitFor();
    await page.getByRole("button", { name: "Close all the others" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();
    await page.getByText("The other sessions are closed").waitFor();
    await elsewhere.goto(`${url}/apps/lumen/`);
    await elsewhere.getByRole("button", { name: "Sign in", exact: true }).waitFor();
    await other.close();
  });
});

describe("content", () => {
  const go = async (path: string, title: string) => {
    await page.goto(`${url}/apps/lumen/${path}`);
    await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
  };
  const told = (text: string) => page.getByText(text, { exact: true }).first().waitFor();
  const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const paper = () => page.getByRole("textbox", { name: "Text", exact: false }).and(page.locator(".paper"));
  /** What a reader gets, straight from Zenith and with no account. */
  const published = async (query = "") => {
    const res = await fetch(`${inject("zenith")}/zen/cms/content/article?limit=100${query}`, {
      headers: { "X-Parse-Application-Id": inject("appId"), "x-forwarded-for": "203.0.113.251" },
    });
    return (await res.json()).results as { objectId: string; slug: string; fields: Record<string, any> }[];
  };
  const entryNamed = async (title: string) =>
    JSON.parse((await direct("GET", `/zen/cms/entries?type=article&q=${encodeURIComponent(title)}`)).text).results[0];

  it("an article is written with its picture, goes out, changes and comes down", async () => {
    await open();
    await enter("sofia");
    const picture = await page.screenshot({ clip: { x: 0, y: 0, width: 640, height: 400 } });
    await go("content", "Entries");
    await shot("content-1440-light");
    await press("New entry");
    await page.getByRole("menuitem", { name: "Article" }).click();
    await page.getByRole("heading", { level: 1, name: "New: Article" }).waitFor();
    // What is required is asked for, in its place and with the focus on it.
    await press("Publish");
    await page.getByText("Fill in this field.").first().waitFor();
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).labels?.[0]?.textContent)).toMatch(/^Title/);
    await page.getByLabel(/^Title/).fill("Lamps that last");
    await paper().click();
    await page.keyboard.type("Buy fewer, and ");
    await press("Bold");
    await page.keyboard.type("better");
    await press("Bold");
    await page.keyboard.press("Enter");
    await press("Heading");
    await page.keyboard.type("What to look for");
    await page.keyboard.press("Enter");
    await page.keyboard.type("guide");
    await page.keyboard.press("Shift+Home");
    await press("Link");
    await page.getByLabel("Link address").fill("javascript:alert(1)");
    await press("Apply");
    await page.getByText("Write a link that starts with").waitFor();
    await page.getByLabel("Link address").fill("https://example.test/guide");
    await press("Apply");
    await paper().getByRole("link", { name: "guide" }).waitFor();
    await page.locator("input[type=file]").setInputFiles({ name: "Lámpara de pie.png", mimeType: "image/png", buffer: picture });
    await page.locator(".chosen img").waitFor();
    await page.waitForFunction(() => (document.querySelector(".chosen img") as HTMLImageElement).naturalWidth === 640);
    await page.getByRole("combobox", { name: "Author" }).fill("Rosa");
    await page.getByRole("option", { name: "Rosa Pla" }).click();
    await page.getByLabel("Notes for the team").fill("Ask Rosa for a second picture");
    await shot("entry-new-1440-light");
    await press("Publish");
    await page.waitForURL(/content\/(?!new)[^/]+$/);
    await page.getByText("Readers see it as it is here.").waitFor();
    await shot("entry-1440-light");
    const [first] = (await published()).filter((e) => e.slug === "lamps-that-last");
    expect(first!.fields.notes).toBeUndefined();
    expect(first!.fields.body.content[0].content[1]).toEqual({ type: "text", text: "better", marks: [{ type: "bold" }] });
    expect(first!.fields.body.content[1]).toEqual({
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "What to look for" }],
    });
    expect(first!.fields.body.content[2].content).toEqual([
      { type: "text", text: "guide", marks: [{ type: "link", attrs: { href: "https://example.test/guide" } }] },
    ]);
    // Anyone may open the picture of something published.
    expect((await fetch(first!.fields.cover.url)).status).toBe(200);

    // In another language, and only as a draft.
    await page.getByRole("radio", { name: "Spanish" }).click();
    await page.getByText("Empty, readers get it in English.").first().waitFor();
    await page.getByLabel(/^Title/).fill("Lámparas que duran");
    await page.getByText("You have changes that are not saved.").waitFor();
    // Looking at another page loses nothing.
    await page.getByRole("link", { name: "Library" }).click();
    await page.getByRole("heading", { level: 1, name: "Library" }).waitFor();
    await page.goBack();
    await page.getByRole("radio", { name: "Spanish" }).click();
    expect(await page.getByLabel(/^Title/).inputValue()).toBe("Lámparas que duran");
    await press("Save the draft");
    await told("Draft saved");
    await page.getByText(/^Readers see the version of/).waitFor();
    const out = async () => (await published("&locale=es")).find((e) => e.objectId === first!.objectId);
    expect((await out())!.fields.title).toBe("Lamps that last");
    await press("Publish");
    await page.getByText("Readers see it as it is here.").waitFor();
    expect((await out())!.fields.title).toBe("Lámparas que duran");

    // The first version comes back, as a draft.
    await page.getByRole("button", { name: /^Copy to the draft:/ }).last().click();
    await page.getByRole("dialog").getByRole("button", { name: "Copy to the draft" }).click();
    await told("The draft is now that version");
    await page.getByRole("radio", { name: "Spanish" }).click();
    expect(await page.getByLabel(/^Title/).inputValue()).toBe("");
    expect((await out())!.fields.title).toBe("Lámparas que duran");

    await press("Take down");
    await shot("take-down-1440-light");
    await page.getByRole("dialog").getByRole("button", { name: "Take down" }).click();
    await page.getByText("Nobody outside the team sees it.").waitFor();
    expect(await out()).toBeUndefined();
  });

  it("a draft waits for its date, and is shared with somebody without an account", async () => {
    await open();
    await enter("sofia");
    const { objectId } = await entryNamed("Catalogue note 01");
    await go(`content/${objectId}`, "Catalogue note 01");
    await press("Schedule");
    const dialog = page.getByRole("dialog");
    await dialog.locator("input[name=publishAt]").fill("2020-01-01T10:00");
    await dialog.getByRole("button", { name: "Schedule" }).click();
    await dialog.getByText("Choose a date still to come.").waitFor();
    const next = new Date().getFullYear() + 1;
    await dialog.locator("input[name=publishAt]").fill(`${next}-03-01T10:00`);
    await dialog.locator("input[name=unpublishAt]").fill(`${next}-02-01T10:00`);
    await dialog.getByText("It has to come down after it goes out.").waitFor();
    await dialog.locator("input[name=unpublishAt]").fill(`${next}-04-01T10:00`);
    await shot("schedule-1440-light");
    await dialog.getByRole("button", { name: "Schedule" }).click();
    await page.getByText(/^Goes out on .* 1, /).or(page.getByText(/^Goes out on 1 Mar/)).first().waitFor();
    await press("Share the draft");
    await dialog.getByRole("button", { name: "Create the link" }).click();
    const link = await dialog.getByLabel(/^Link, until/).inputValue();
    await shot("preview-link-1440-light");
    // From an address of its own: the seed has spent the requests of this one.
    const visit = () => fetch(link, { headers: { "x-forwarded-for": "203.0.113.250" } });
    expect((await (await visit()).json()).fields.title).toBe("Catalogue note 01");
    await dialog.getByRole("checkbox").click();
    await dialog.getByRole("button", { name: "Create the link" }).click();
    await told("Earlier links no longer open");
    expect((await visit()).status).toBe(404);
  });

  it("two people on the same entry do not write over each other", async () => {
    await open();
    await enter("sofia");
    const { objectId, rev } = await entryNamed("Catalogue note 02");
    await go(`content/${objectId}`, "Catalogue note 02");
    await page.getByLabel("Summary").fill("Mine");
    expect((await direct("PUT", `/zen/cms/entries/${objectId}`, { fields: { summary: { en: "Theirs" } }, rev })).status).toBe(200);
    await press("Save the draft");
    await page.getByText("Somebody else has changed this entry").waitFor();
    await shot("conflict-1440-light");
    await page.getByRole("dialog").getByRole("button", { name: "Go back" }).click();
    expect(await page.getByLabel("Summary").inputValue()).toBe("Mine");
    await press("Save the draft");
    await page.getByRole("dialog").getByRole("button", { name: "Load the latest version" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    expect(await page.getByLabel("Summary").inputValue()).toBe("Theirs");
  });

  it("what this editor cannot write is shown and stays as it was", async () => {
    await open();
    await enter("sofia");
    const { objectId, fields } = await entryNamed("Opening hours");
    await go(`content/${objectId}`, "Opening hours at Christmas");
    await page.getByText("This text was written with another tool").waitFor();
    await page.getByText("We close on the 25th.").waitFor();
    await shot("other-text-1440-light");
    await page.getByLabel("Summary").fill("Short days");
    await press("Save the draft");
    await told("Draft saved");
    const after = JSON.parse((await direct("GET", `/zen/cms/entries/${objectId}`)).text);
    expect(after.fields.body).toEqual(fields.body);
    expect(after.fields.summary).toEqual({ en: "Short days" });
  });

  it("the library keeps what is in use, and asks before deleting", async () => {
    await open();
    await enter("samuel");
    await go("media", "Library");
    await page.locator("input[type=file]").setInputFiles({
      name: "price list.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n%%EOF"),
    });
    await told("1 file uploaded");
    await signOut("samuel");
    // It is the whole team's, whoever uploaded it.
    await enter("sofia");
    const picture = await page.screenshot({ clip: { x: 0, y: 0, width: 640, height: 400 } });
    await go("media", "Library");
    await page.locator("input[type=file]").setInputFiles([
      { name: "bench.png", mimeType: "image/png", buffer: picture },
      { name: "plan.png", mimeType: "image/png", buffer: picture },
    ]);
    await told("2 files uploaded");
    await page.getByRole("button", { name: "Open bench.png" }).waitFor();
    await shot("media-1440-light");
    await page.getByRole("button", { name: "Open price list.pdf" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Only the team").waitFor();
    await dialog.getByLabel("Name").fill("Price list 2027");
    await dialog.getByRole("button", { name: "Save the name" }).click();
    await page.getByRole("button", { name: "Open Price list 2027" }).waitFor();

    const { objectId } = await entryNamed("Catalogue note 03");
    await go(`content/${objectId}`, "Catalogue note 03");
    await press("Choose from the library");
    await dialog.getByRole("button", { name: "Choose bench.png" }).click();
    await page.locator(".chosen img").waitFor();
    await press("Save the draft");
    await told("Draft saved");
    await go("media", "Library");
    await page.getByRole("button", { name: "Open bench.png" }).click();
    await dialog.getByText("Anyone with its link").waitFor();
    await shot("file-1440-light");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await dialog.getByText("It is used in some entry. Take it out of there first.").waitFor();
    await dialog.getByRole("button", { name: "Go back" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Open Price list 2027" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await told("“Price list 2027” has been deleted");
    await page.getByRole("button", { name: "Open Price list 2027" }).waitFor({ state: "detached" });
  });

  it("a type is made without knowing how it is kept", async () => {
    await open();
    await enter("sofia");
    await go("content-types", "Types");
    await shot("types-1440-light");
    await press("New type");
    await page.getByLabel(/^Name/).first().fill("Oferta de otoño");
    await press("Add a field");
    const second = page.getByRole("group", { name: "Field 2" });
    await press("Save");
    await second.getByText("Write a name.").waitFor();
    await second.getByLabel(/^Name/).fill("Tipo de mesa");
    const table = page.getByRole("group", { name: "Tipo de mesa" });
    await table.getByLabel("What it holds").selectOption({ label: "One option" });
    await table.getByLabel(/^Options/).fill("Extensible");
    await page.keyboard.press("Enter");
    await table.getByLabel(/^Options/).fill("De café");
    await page.keyboard.press("Enter");
    await shot("type-new-1440-light");
    await press("Save");
    await told("Type saved");
    const { results } = JSON.parse((await direct("GET", "/zen/cms/types")).text);
    const made = results.find((x: { label: string }) => x.label === "Oferta de otoño");
    expect(made).toMatchObject({ name: "oferta-de-otono", slug: true, slugFrom: "title", public: true });
    expect(made.fields[1]).toEqual({
      name: "tipoDeMesa",
      type: "Select",
      label: "Tipo de mesa",
      options: [{ value: "extensible", label: "Extensible" }, { value: "de-cafe", label: "De café" }],
    });
    // One with entries keeps its shape; the rest of it can change.
    await page.getByRole("link", { name: "Article" }).click();
    await page.getByText("There are entries of this type").waitFor();
    expect(await page.getByRole("group", { name: "Title" }).getByLabel("What it holds").isDisabled()).toBe(true);
    expect(await page.getByRole("button", { name: "Delete" }).count()).toBe(0);
    await page.getByRole("group", { name: "Topic" }).getByLabel("Help for whoever writes").fill("Only one");
    await shot("type-used-1440-light");
    await press("Save");
    await told("Type saved");
    const again = JSON.parse((await direct("GET", "/zen/cms/types")).text).results.find((x: { name: string }) => x.name === "article");
    expect(again.fields.find((f: { name: string }) => f.name === "topic")).toMatchObject({ description: "Only one", options: [{ value: "advice" }, { value: "news" }] });
    expect(again.fields[0].maxLength).toBe(120);
  });

  it("each one does what their role says, also by calling the server directly", async () => {
    await open();
    await enter("sofia");
    const { objectId, rev } = await entryNamed("Catalogue note 04");
    await signOut("sofia");
    // Who writes does not publish.
    await enter("samuel");
    await go(`content/${objectId}`, "Catalogue note 04");
    expect(await page.getByRole("button", { name: "Publish", exact: true }).count()).toBe(0);
    expect(await page.getByRole("link", { name: "Types" }).count()).toBe(0);
    await page.getByLabel("Summary").fill("By Samuel");
    await press("Save the draft");
    await told("Draft saved");
    expect((await direct("POST", `/zen/cms/entries/${objectId}/publish`, { rev: rev + 1 })).status).toBe(403);
    expect((await direct("POST", "/zen/cms/types", { name: "x", fields: [] })).status).toBe(403);
    expect((await direct("GET", "/admin/crm/deals")).status).toBe(403);
    await signOut("samuel");
    // Who only looks changes nothing.
    await enter("vera");
    await go(`content/${objectId}`, "Catalogue note 04");
    await page.getByText("By Samuel").waitFor();
    expect(await page.getByLabel("Summary").isDisabled()).toBe(true);
    expect(await page.getByRole("button", { name: /Save the draft|Publish|Delete/ }).count()).toBe(0);
    await shot("entry-read-1440-light");
    for (const [method, path, body] of [
      ["PUT", `/zen/cms/entries/${objectId}`, { fields: {} }],
      ["DELETE", `/zen/cms/entries/${objectId}`, undefined],
      ["POST", "/zen/cms/entries", { type: "article", fields: {} }],
      ["POST", "/zen/cms/media", { name: "x" }],
    ] as const) expect([method, path, (await direct(method, path, body)).status]).toEqual([method, path, 403]);
    await signOut("vera");
    // Without the permission there is no area, and no answer.
    await enter("berta");
    expect(await page.getByRole("link", { name: "Entries" }).count()).toBe(0);
    for (const path of ["/zen/cms/entries", "/zen/cms/types", "/zen/cms/media", `/zen/cms/entries/${objectId}`]) {
      expect([path, (await direct("GET", path)).status]).toEqual([path, 403]);
    }
  });

  it("a customer's content stays in the customer, in both directions", async () => {
    await open();
    await enter("sofia");
    await go("content", "Entries");
    await page.getByRole("searchbox", { name: "Search the content" }).fill("Aceros");
    await page.getByText("Nothing matches your search").waitFor();
    for (const headers of [{}, { "Zen-Tenant-Id": "acme" }, { "zen-tenant-id": "globex" }]) {
      expect((await direct("GET", "/zen/cms/entries?q=Plans", undefined, headers as Record<string, string>)).text).not.toMatch(/Plans of Aceros/);
    }
    await signOut("sofia");
    await enter("carla");
    for (const headers of [{}, { "Zen-Tenant-Id": "acme" }]) {
      const answer = await direct("GET", "/zen/cms/entries", undefined, headers as Record<string, string>);
      expect(answer.status).toBe(403);
      expect(answer.text).not.toMatch(/Catalogue/);
    }
  });

  it("a customer's editor works in the engine's own panel, with a library of their own", async () => {
    // Straight to Zenith, which has no HTTPS here: without the header of the proxy.
    await open({ extraHTTPHeaders: { "x-forwarded-for": "203.0.113.252" } });
    const picture = await page.screenshot({ clip: { x: 0, y: 0, width: 64, height: 40 } });
    await page.goto(`${inject("zenith")}/zen/cms/panel`);
    await page.locator("input[name=username]").fill("carla");
    await page.locator("input[name=password]").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByText("Plans of Aceros").click();
    const shared = page.waitForResponse((r) => r.url().endsWith("/zen/cms/media") && r.request().method() === "POST");
    await page.locator("input[type=file]").first().setInputFiles({ name: "aceros.png", mimeType: "image/png", buffer: picture });
    expect((await shared).status()).toBe(201);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Saved.").first().waitFor();
    await shot("engine-panel-1440-light");
    // The project's team does not have it in theirs.
    await context.close();
    await open();
    await enter("sofia");
    expect((await direct("GET", "/zen/cms/media")).text).not.toMatch(/aceros/);
  });

  for (const [width, scheme, locale] of [[390, "light", "es-ES"], [390, "dark", "en-GB"], [1440, "dark", "es-ES"]] as const) {
    it(`fits ${width} px, ${scheme}, ${locale}`, async () => {
      await open({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, locale });
      await page.goto(`${url}/apps/lumen/`);
      await page.locator("input[name=username]").fill("sofia");
      await page.locator("input[name=password]").fill(PASSWORD);
      await page.locator("button[type=submit]").click();
      await ledger().waitFor();
      const { objectId } = await entryNamed("workshop");
      for (const [name, path] of Object.entries({
        content: "content",
        entry: `content/${objectId}`,
        media: "media",
        types: "content-types",
        type: "content-types/article",
      })) {
        await page.goto(`${url}/apps/lumen/${path}`);
        await page.locator("h1").waitFor();
        await page.waitForLoadState("networkidle");
        await shot(`${name}-${width}-${scheme}`);
        expect([name, await page.evaluate(() => [...document.querySelectorAll(".screen")].every((s) => s.scrollWidth <= s.clientWidth))]).toEqual([name, true]);
      }
      expect(await page.locator("body").innerText()).not.toMatch(/undefined|\[object|NaN/);
    });
  }
});

describe("automation, messages and community", () => {
  const visit = async (path: string, title: string) => {
    await page.goto(`${url}/apps/lumen/${path}`);
    await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
  };
  const dialog = () => page.getByRole("dialog");
  const confirm = (name: string) => page.getByRole("alertdialog").getByRole("button", { name, exact: true }).click();
  const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const told = (text: string) => page.getByText(text).first().waitFor();
  const rowOf = (name: string) => page.getByRole("row").filter({ hasText: name });
  const json = async (path: string) => JSON.parse((await direct("GET", path)).text);

  it("an automation gives somebody a task when an opportunity is won, and the task opens it", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Automations", exact: true }).click();
    await rowOf("Tell the warehouse").waitFor();
    await press("New automation");
    await dialog().getByRole("button", { name: "Create the automation" }).click();
    expect(await dialog().getByText("Fill in this field.").count()).toBe(3);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("name"))).toBe("name");
    await dialog().locator("input[name=name]").fill("Thank whoever buys");
    await dialog().getByRole("button", { name: "Add a condition" }).click();
    const condition = dialog().getByRole("group", { name: "Condition 1" });
    expect(await condition.getByLabel("Compared").locator("option").allTextContents()).toEqual(["is"]);
    await condition.getByLabel("With").selectOption({ label: "Won" });
    const step = dialog().getByRole("group", { name: "Step 1" });
    await step.getByRole("combobox", { name: "For whom" }).fill("sofia");
    await page.getByRole("option", { name: "sofia" }).click();
    await step.getByLabel(/^Task/).fill("Write to thank them");
    await step.getByLabel("Days to do it").fill("2");
    await dialog().getByRole("button", { name: "Add another step" }).click();
    const second = dialog().getByRole("group", { name: "Step 2" });
    await second.getByLabel("What to do").selectOption({ label: "Notify somebody" });
    await second.getByRole("combobox", { name: "For whom" }).fill("andres");
    await page.getByRole("option", { name: "andres" }).click();
    await second.getByLabel(/^Title/).fill("Another one won");
    await second.getByLabel(/^What it says/).fill("Ring the bell.");
    await shot("rule-form-1440-light");
    await dialog().getByRole("button", { name: "Create the automation" }).click();
    await page.getByRole("heading", { level: 1, name: "Thank whoever buys" }).waitFor();
    await page.getByText("Give sofia the task “Write to thank them”").waitFor();
    await page.getByText("It has not run yet.").waitFor();

    const [deal] = (await json("/admin/crm/deals?limit=1")).results;
    expect((await direct("PUT", `/admin/crm/deals/${deal.objectId}`, { stage: "won" })).status).toBe(200);
    await expect.poll(async () => (await json("/admin/automations?q=Thank")).results[0].runCount, { timeout: 8000 }).toBe(1);
    await page.reload();
    await page.getByRole("cell", { name: "Done" }).waitFor();
    await shot("rule-1440-light");
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await page.getByRole("link", { name: "Write to thank them" }).click();
    await page.getByRole("heading", { level: 1, name: deal.name }).waitFor();

    // It is written again without losing anything, turned off, and deleted after asking.
    await visit("automations", "Automations");
    await shot("automations-1440-light");
    await page.getByRole("link", { name: "Thank whoever buys" }).click();
    await press("Edit");
    await dialog().locator("input[name=name]").fill("Thank the buyer");
    await dialog().getByRole("button", { name: "Save the changes" }).click();
    await page.getByRole("heading", { level: 1, name: "Thank the buyer" }).waitFor();
    const [rule] = (await json("/admin/automations?q=Thank")).results;
    expect(rule.conditions).toEqual([{ field: "stage", op: "eq", value: "won" }]);
    expect(rule.actions.map((a: { type: string }) => a.type)).toEqual(["create_task", "send_notification"]);
    await press("Turn off");
    await told("“Thank the buyer” is off");
    await press("Delete");
    await confirm("Delete");
    await told("Automation deleted");

    // What it does on the server is not told, only that it is there.
    await page.getByRole("link", { name: "Tell the warehouse" }).click();
    await page.getByText("Made on the server").waitFor();
    await page.getByText("Tell another system").waitFor();
    expect(await page.getByRole("button", { name: "Edit" }).count()).toBe(0);
    expect((await direct("GET", "/admin/automations")).text).not.toMatch(/not-to-be-seen|\/hook/);
  });

  it("a process that failed is tried again and run by hand", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Processes", exact: true }).click();
    await rowOf("close-the-day").getByText("At set times").waitFor();
    await shot("workflows-1440-light");
    await page.getByRole("link", { name: "close-the-day" }).click();
    await page.getByText("It stopped at step 1: Run code of the app").waitFor();
    await page.getByText("The till has not answered").waitFor();
    await shot("workflow-1440-light");
    await page.getByRole("button", { name: /^Try again the one of/ }).click();
    await told("“close-the-day” finished well");
    await press("Run it now");
    await confirm("Run it now");
    await expect.poll(async () => (await json("/admin/workflows/close-the-day/runs")).count).toBe(2);
    await press("Turn off");
    await confirm("Turn off");
    await told("“close-the-day” is off");
    await press("Turn on");
    await told("“close-the-day” is on");
    // One that waits for something to happen is not run by hand.
    await visit("workflows/welcome", "welcome");
    expect(await page.getByRole("button", { name: "Run it now" }).count()).toBe(0);
  });

  it("a message to the phones is reviewed, goes out once, and a scheduled one is cancelled", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Messages to phones", exact: true }).click();
    await page.getByText("No message has been sent yet").waitFor();
    await press("New message");
    await dialog().getByRole("button", { name: "Review" }).click();
    await dialog().getByText("Fill in this field.").waitFor();
    await dialog().locator("input[name=title]").fill("Open this Sunday");
    await dialog().locator("textarea[name=message]").fill("From ten to two, with coffee.");
    await dialog().getByRole("radio", { name: "A saved audience" }).click();
    await dialog().locator("select[name=audience]").selectOption({ label: "People in Vigo" });
    await shot("campaign-1440-light");
    await dialog().getByRole("button", { name: "Review" }).click();
    await dialog().getByText("Send it to 2 phones?").waitFor();
    await shot("campaign-review-1440-light");
    await dialog().getByRole("button", { name: "Send it" }).click();
    await told("The message is going out");
    await expect.poll(async () => (await json("/admin/push")).results[0].status).toBe("succeeded");

    await press("New message");
    await dialog().locator("textarea[name=message]").fill("The sale ends today.");
    await dialog().getByRole("radio", { name: "On a date" }).click();
    await dialog().locator("input[name=sendAt]").fill("2020-01-01T10:00");
    await dialog().getByRole("button", { name: "Review" }).click();
    await dialog().getByText("Choose a moment from now on.").waitFor();
    await dialog().locator("input[name=sendAt]").fill(`${new Date().getFullYear() + 1}-03-01T10:00`);
    await dialog().getByRole("button", { name: "Review" }).click();
    await dialog().getByText("3 phones would get it now").waitFor();
    await dialog().getByRole("button", { name: "Schedule it" }).click();
    await told("The message is scheduled");
    await rowOf("The sale ends today.").getByText("Scheduled").waitFor();
    await shot("campaigns-1440-light");
    await page.getByRole("button", { name: "Cancel it: The sale ends today." }).click();
    await confirm("Cancel it");
    await told("The message will not go out");
    await rowOf("The sale ends today.").waitFor({ state: "detached" });
    const once = { message: "x", everyone: true, requestId: "the same one" };
    expect((await direct("POST", "/admin/push", once)).status).toBe(201);
    expect((await direct("POST", "/admin/push", once)).status).toBe(409);
  });

  it("the blog and the forum are looked after, whoever wrote in them", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Blog", exact: true }).click();
    await rowOf("Notes for a second part").getByText("Draft").waitFor();
    await shot("blog-1440-light");
    await page.getByRole("link", { name: "A darker workshop" }).click();
    await page.getByText("This is what we changed, bench by bench.").waitFor();
    await page.getByRole("link", { name: "carla" }).waitFor();
    await shot("post-1440-light");
    await press("Withdraw");
    await confirm("Withdraw");
    await told("The post is withdrawn");
    await press("Publish");
    await told("The post is published");

    await page.getByRole("link", { name: "Forum", exact: true }).click();
    await shot("forum-1440-light");
    await page.getByRole("link", { name: "Which screws for a plaster wall?" }).click();
    await page.getByText("BUY CHEAP WATCHES").waitFor();
    await shot("thread-1440-light");
    await page.getByRole("button", { name: "Delete the answer by carla" }).last().click();
    await confirm("Delete");
    await told("Answer deleted");
    await page.getByText("BUY CHEAP WATCHES").waitFor({ state: "detached" });
    await page.getByText("Eight millimetre plugs.").waitFor();
    await page.locator(".screen").getByRole("button", { name: "Close", exact: true }).click();
    await told("Nobody can answer it now");
    await page.getByRole("button", { name: /^Actions for/ }).click();
    await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
    await told("It goes first in the list");
    await visit("forum", "Forum");
    await rowOf("Which screws").getByText("Pinned").waitFor();

    await press("Categories");
    await press("New category");
    await dialog().locator("input[name=name]").fill("Ideas");
    await dialog().getByRole("button", { name: "Create the category" }).click();
    await told("Category saved");
    await rowOf("Ideas").waitFor();
    await shot("categories-1440-light");

    await page.getByRole("link", { name: "Paid access", exact: true }).click();
    await press("Give access");
    await dialog().getByRole("combobox", { name: "Person" }).fill("nadia");
    await page.getByRole("option", { name: /^nadia/ }).click();
    await dialog().locator("input[name=note]").fill("Writes for the trade magazine");
    await dialog().getByRole("button", { name: "Give access" }).click();
    await told("nadia now has access");
    await rowOf("Writes for the trade magazine").waitFor();
    await shot("premium-1440-light");
    await page.getByRole("button", { name: "Take the access away: nadia" }).click();
    await confirm("Take the access away");
    await told("Nobody has been given access");
  });

  it("a screen that does not download says so, with the menu in place", async () => {
    await open();
    await enter("sofia");
    await page.route("**/assets/ForumPage*", (r) => r.abort());
    await page.getByRole("link", { name: "Forum", exact: true }).click();
    await page.getByText("This screen could not be opened").waitFor();
    await shot("broken-1440-light");
    await page.unroute("**/assets/ForumPage*");
    await page.getByRole("button", { name: "Load it again" }).click();
    await page.getByRole("heading", { level: 1, name: "Forum" }).waitFor();
    problems = problems.filter((p) => !p.includes("ForumPage"));
  });

  it("a workspace gains and loses people, and always keeps an administrator", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Workspaces", exact: true }).click();
    await page.getByRole("link", { name: "showroom" }).click();
    await page.getByText("marco@example.test").waitFor();
    await shot("workspace-1440-light");
    await page.getByRole("button", { name: "Actions for carla" }).click();
    await page.getByRole("menuitem", { name: "Take out" }).click();
    await confirm("Take out");
    await told("It is the only active administrator.");
    await press("Add somebody");
    await dialog().getByRole("combobox", { name: "Person" }).fill("nadia");
    await page.getByRole("option", { name: /^nadia/ }).click();
    await dialog().locator("select[name=role]").selectOption({ label: "Administrator" });
    await dialog().getByRole("button", { name: "Add", exact: true }).click();
    await told("nadia is now in the workspace");
    await page.getByRole("button", { name: "Actions for nadia" }).click();
    await page.getByRole("menuitem", { name: "Change" }).click();
    await dialog().locator("select[name=status]").selectOption({ label: "Suspended" });
    await dialog().getByRole("button", { name: "Save the changes" }).click();
    await rowOf("nadia").getByText("Suspended").waitFor();
    await page.getByRole("button", { name: "Withdraw the invitation to marco@example.test" }).click();
    await page.getByText("marco@example.test").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Actions for nadia" }).click();
    await page.getByRole("menuitem", { name: "Take out" }).click();
    await confirm("Take out");
    await rowOf("nadia").waitFor({ state: "detached" });
  });

  it("who only looks changes nothing, who has no role sees nothing, and nobody closes the sessions of whoever may do more", async () => {
    await open();
    await enter("vera");
    for (
      const [path, title] of [
        ["automations", "Automations"],
        ["workflows/close-the-day", "close-the-day"],
        ["campaigns", "Messages to phones"],
        ["forum", "Forum"],
        ["workspaces/showroom", "showroom"],
      ]
    ) {
      await visit(path!, title!);
      await page.waitForLoadState("networkidle");
      expect([path, await page.getByRole("button", { name: /^(New|Run|Turn|Add|Delete|Close|Actions for)/ }).count()]).toEqual([path, 0]);
    }
    const { objectId } = (await json("/admin/community/threads")).results[0];
    const refused = async (list: (readonly [string, string, unknown?])[]) => {
      for (const [method, path, body] of list) expect([method, path, (await direct(method, path, body)).status]).toEqual([method, path, 403]);
    };
    await refused([
      ["POST", "/admin/push", { message: "x", everyone: true, requestId: "y" }],
      ["GET", "/admin/push/reach?everyone=1"],
      ["PUT", `/admin/community/threads/${objectId}`, { closed: true }],
      ["POST", "/admin/workflows/close-the-day/run"],
      ["PUT", "/admin/workflows/welcome", { enabled: true }],
      ["POST", "/admin/workspaces/showroom/members", { userId: "x", role: "admin" }],
    ]);
    await signOut("vera");
    await enter("samuel");
    expect(await page.getByRole("link", { name: "Forum" }).count()).toBe(0);
    await refused(["automations", "workflows", "push", "community/posts", "workspaces"].map((a) => ["GET", `/admin/${a}`] as const));
    await signOut("samuel");
    await enter("andres");
    const { results: [sofia] } = await json("/admin/users?q=sofia");
    await visit(`people/${sofia.objectId}`, "sofia");
    await page.getByText("Only somebody who may do as much as this person can close them.").waitFor();
    expect(await page.getByRole("button", { name: /^Close/ }).count()).toBe(0);
    await refused([["POST", `/admin/users/${sofia.objectId}/sessions/revoke`]]);
  });

  for (const [width, scheme, locale] of [[390, "light", "es-ES"], [390, "dark", "en-GB"], [1440, "dark", "es-ES"]] as const) {
    it(`fits ${width} px, ${scheme}, ${locale}`, async () => {
      const es = locale === "es-ES";
      await open({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, locale });
      await page.goto(`${url}/apps/lumen/`);
      await page.locator("input[name=username]").fill("sofia");
      await page.locator("input[name=password]").fill(PASSWORD);
      await page.locator("button[type=submit]").click();
      await ledger().waitFor();
      const [post] = (await json("/admin/community/posts")).results;
      const [thread] = (await json("/admin/community/threads")).results;
      const [rule] = (await json("/admin/automations")).results;
      const fits = () => page.evaluate(() => [...document.querySelectorAll(".screen, [role=dialog]")].every((s) => s.scrollWidth <= s.clientWidth));
      const looks = async (name: string) => {
        await page.waitForLoadState("networkidle");
        await shot(`${name}-${width}-${scheme}`);
        expect([name, await fits()]).toEqual([name, true]);
      };
      for (
        const [name, path] of Object.entries({
          automations: "automations",
          rule: `automations/${rule.objectId}`,
          workflows: "workflows",
          workflow: "workflows/close-the-day",
          campaigns: "campaigns",
          blog: "blog",
          post: `blog/${post.objectId}`,
          forum: "forum",
          thread: `forum/${thread.objectId}`,
          categories: "forum/categories",
          premium: "paid-access",
          workspaces: "workspaces",
          workspace: "workspaces/showroom",
        })
      ) {
        await page.goto(`${url}/apps/lumen/${path}`);
        await page.locator("h1").waitFor();
        await looks(name);
      }
      await page.goto(`${url}/apps/lumen/automations`);
      await press(es ? "Nueva automatización" : "New automation");
      await dialog().getByRole("button", { name: es ? "Añadir una condición" : "Add a condition" }).click();
      await looks("rule-form");
      await page.goto(`${url}/apps/lumen/campaigns`);
      await press(es ? "Nuevo mensaje" : "New message");
      await looks("campaign");
      expect(await page.locator("body").innerText()).not.toMatch(/undefined|\[object|NaN/);
    });
  }
});

describe("the server", () => {
  const dialog = () => page.getByRole("alertdialog");
  const told = (text: string) => page.getByText(text).first().waitFor();
  const rowOf = (name: string) => page.getByRole("row").filter({ hasText: name });

  it("says how it is, what failed is tried again, and a scheduled job runs", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "State and traffic", exact: true }).click();
    await told("It answers and reaches everything it needs.");
    await page.getByText(/^Answers in \d+ ms$/).first().waitFor();
    await rowOf("POST /classes/:className").or(rowOf("/admin/me")).first().waitFor();
    await shot("server-1440-light");
    await page.getByLabel("Show").selectOption({ label: "The slowest" });
    await page.waitForLoadState("networkidle");
    await page.getByRole("link", { name: "1 job gave up" }).click();
    await page.getByRole("heading", { level: 1, name: "Background jobs" }).waitFor();
    await rowOf("print-invoice").getByText("The printer has no paper").waitFor();
    await rowOf("tidyUp").getByText("Deletes what nobody uses.").waitFor();
    await shot("background-1440-light");
    await page.getByRole("button", { name: /^Try again: print-invoice/ }).click();
    await dialog().getByRole("button", { name: "Try again" }).click();
    await told("It is back in the queue");
    await expect.poll(async () => JSON.parse((await direct("GET", "/admin/system/jobs?status=completed")).text).count, { timeout: 8000 }).toBe(1);
    await page.getByRole("button", { name: "Run now: tidyUp" }).click();
    await dialog().getByRole("button", { name: "Run it now" }).click();
    await told("“tidyUp” is under way");
    await expect.poll(async () => JSON.parse((await direct("GET", "/admin/system/runs?status=succeeded")).text).count).toBe(1);
    await page.getByRole("button", { name: "Read it again" }).click();
    await page.getByText("Nothing to tidy up").waitFor();
    expect((await direct("GET", "/admin/system/jobs")).text + (await direct("GET", "/admin/system/schedules")).text).not.toContain("not-to-be-seen");
  });

  it("a version is published for some computers and withdrawn, and a computer is told to update", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Versions", exact: true }).click();
    await rowOf("1.2.0").getByText("Draft").waitFor();
    await shot("apps-1440-light");
    await page.getByRole("button", { name: "Publish 1.2.0 for linux-x64" }).click();
    await page.getByRole("dialog").getByLabel("Reaches (%)").fill("130");
    await page.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await page.getByRole("dialog").getByText("A whole number from 0 to 100").waitFor();
    await page.getByRole("dialog").getByLabel("Reaches (%)").fill("25");
    await page.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await told("1.2.0 is published");
    await rowOf("1.2.0").getByText("25 %").waitFor();
    await page.getByRole("button", { name: "Withdraw 1.1.0 for linux-x64" }).click();
    await page.getByRole("dialog").getByLabel("Why").fill("It did not print");
    await page.getByRole("dialog").getByRole("button", { name: "Withdraw" }).click();
    await rowOf("1.1.0").getByText("Withdrawn").waitFor();
    expect(await rowOf("1.1.0").getByRole("button").count()).toBe(0);
    const { results: [{ releases }] } = JSON.parse((await direct("GET", "/admin/apps")).text);
    expect(releases.map((r: { version: string; status: string; yanked: boolean; rolloutPercent: number }) => [r.version, r.status, r.yanked, r.rolloutPercent]).sort())
      .toEqual([["1.0.0", "published", false, 100], ["1.1.0", "published", true, 100], ["1.2.0", "published", false, 25]]);
    await page.getByRole("link", { name: "Devices", exact: true }).click();
    await rowOf("Showroom till").getByText("lumen-desk 1.0.0").waitFor();
    await shot("devices-1440-light");
    await page.getByRole("button", { name: "Update Showroom till" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Update" }).click();
    await told("The order is waiting for Showroom till");
  });

  it("who sees everything publishes nothing and orders nothing", async () => {
    await open();
    await enter("vera");
    await page.getByRole("link", { name: "Versions", exact: true }).click();
    await rowOf("1.0.0").waitFor();
    expect(await page.getByRole("button", { name: /^(Publish|Change|Withdraw)/ }).count()).toBe(0);
    for (const [m, p] of [["PUT", "/admin/apps/releases/x"], ["DELETE", "/admin/apps/releases/x"], ["POST", "/admin/devices/x/update"]] as const) {
      expect([p, (await direct(m, p)).status]).toEqual([p, 403]);
    }
  });

  it("the log is searched, without credentials", async () => {
    await open();
    await enter("sofia");
    await page.getByRole("link", { name: "Server log", exact: true }).click();
    await rowOf("The till of the showroom is offline").getByText("Warning").waitFor();
    await rowOf("Payment refused").getByText("Error").waitFor();
    await shot("log-1440-light");
    await page.getByLabel("Show").selectOption({ label: "Only errors" });
    await rowOf("The till of the showroom is offline").waitFor({ state: "detached" });
    await page.getByRole("searchbox").fill("nothing says this");
    await page.getByText("Nothing to show").waitFor();
    await page.getByRole("button", { name: "Remove the filters" }).first().click();
    await rowOf("Payment refused").waitFor();
    expect((await direct("GET", "/admin/logs?search=Payment")).text).not.toContain("not-to-be-seen");
  });

  it("who sees everything does not read the log nor run anything, and who has no role sees none of it", async () => {
    await open();
    await enter("vera");
    await page.getByRole("link", { name: "Background jobs", exact: true }).click();
    await rowOf("tidyUp").first().waitFor();
    expect(await page.getByRole("button", { name: /^(Run now|Try again)/ }).count()).toBe(0);
    expect(await page.getByRole("link", { name: "Server log", exact: true }).count()).toBe(0);
    for (const [m, p] of [["GET", "/admin/logs"], ["POST", "/admin/system/jobs/x/retry"], ["POST", "/admin/system/schedules/x/run"]] as const) {
      expect([p, (await direct(m, p)).status]).toEqual([p, 403]);
    }
    await signOut("vera");
    await enter("samuel");
    expect(await page.getByRole("link", { name: "State and traffic" }).count()).toBe(0);
    for (const p of ["system", "system/traffic", "system/jobs", "logs"]) expect([p, (await direct("GET", `/admin/${p}`)).status]).toEqual([p, 403]);
  });

  for (const [width, scheme, locale] of [[390, "light", "es-ES"], [390, "dark", "en-GB"], [1440, "dark", "es-ES"]] as const) {
    it(`fits ${width} px, ${scheme}, ${locale}`, async () => {
      await open({ viewport: { width, height: 900 }, colorScheme: scheme, locale });
      await page.goto(`${url}/apps/lumen/`);
      await page.locator("input[name=username]").fill("sofia");
      await page.locator("input[name=password]").fill(PASSWORD);
      await page.locator("button[type=submit]").click();
      await ledger().waitFor();
      for (const path of ["server", "background", "server-log", "app-versions", "devices"]) {
        await page.goto(`${url}/apps/lumen/${path}`);
        await page.locator("h1").waitFor();
        await page.waitForLoadState("networkidle");
        await shot(`${path}-${width}-${scheme}`);
        expect([path, await page.evaluate(() => [...document.querySelectorAll(".screen")].every((s) => s.scrollWidth <= s.clientWidth))]).toEqual([path, true]);
        expect(await page.locator("body").innerText()).not.toMatch(/undefined|\[object|NaN/);
      }
    });
  }
});

describe("on every screen size, language and theme", () => {
  for (const [width, scheme, locale] of [[390, "light", "es-ES"], [390, "dark", "en-GB"], [1440, "dark", "es-ES"]] as const) {
    it(`${width} px, ${scheme}, ${locale}: nothing is cut and the menu works`, async () => {
      const es = locale === "es-ES", name = `${width}-${scheme}`;
      await open({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, locale });
      await page.goto(`${url}/apps/lumen/`);
      await shot(`login-${name}`);
      await page.locator("input[name=username]").fill("sofia");
      await page.locator("input[name=password]").fill(PASSWORD);
      await page.locator("button[type=submit]").click();
      await ledger().getByText(es ? "3 clientes, 1 suspendido" : "3 customers, 1 suspended").waitFor();
      await page.getByText("Aceros del Norte").first().waitFor();
      await shot(`home-${name}`);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".screen")].every((s) => s.scrollWidth <= s.clientWidth));
      expect(await fits()).toBe(true);
      if (width === 390) {
        await page.getByRole("button", { name: es ? "Abrir el menú" : "Open menu" }).click();
        await shot(`menu-${name}`);
      }
      await page.getByRole("link", { name: es ? /^Avisos/ : /^Notifications/ }).click();
      await page.getByRole("heading", { level: 1, name: es ? "Avisos" : "Notifications" }).waitFor();
      await page.goto(`${url}/apps/lumen/account`);
      await page.getByText("sofia@example.test").waitFor();
      await page.waitForLoadState("networkidle");
      await shot(`account-${name}`);
      expect(await fits()).toBe(true);
      expect(await page.locator("html").getAttribute("lang")).toBe(es ? "es" : "en");
    });
  }

  it("works with the keyboard alone, and the way to the content comes first", async () => {
    await open();
    await page.goto(`${url}/apps/lumen/`);
    await page.locator("input[name=username]").waitFor();
    await page.keyboard.type("sofia");
    await page.keyboard.press("Tab");
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press("Enter");
    await home();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Skip to content");
  });
});
