/** The dashboard in a real browser, against a real Zenith whose people sign in through engine-auth. */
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
    expect(await page.getByRole("button", { name: "Cancel the invoice" }).count()).toBe(0);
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
      for (const path of ["crm/contacts", "crm/deals", "crm/pipeline/summary", "erp/products", "erp/orders", "erp/series", "erp/invoices/x/payments", "erp/employees"]) {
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
      for (const list of ["deals", "contacts", "accounts", "leads", "activities", "products", "suppliers", "orders", "invoices", "numbering", "employees"]) {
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
    await page.getByText("Signed in with a passkey").first().waitFor();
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
