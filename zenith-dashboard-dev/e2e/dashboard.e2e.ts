import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

const url = inject("url");
const masterKey = inject("masterKey");
/** With E2E_SHOTS=<folder>, the screens are also saved there. */
const SHOTS = process.env.E2E_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let browser: Browser;
let context: BrowserContext;
let page: Page;
let problems: string[] = [];

beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.E2E_CHROME ?? "/usr/bin/google-chrome" });
});
afterAll(() => browser?.close());

async function open(options: Parameters<Browser["newContext"]>[0] = {}): Promise<void> {
  context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "en-GB",
    acceptDownloads: true,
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
  });
}

async function enter(user = "dev", pass = `${user}-password`): Promise<void> {
  await page.goto(url);
  await page.locator("input[name=username]").fill(user);
  await page.locator("input[name=password]").fill(pass);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Apps" }).waitFor();
}

const browse = async (className: string, search = "") => {
  await page.goto(`${url}/apps/Shop/browser/${className}${search}`);
  await page.getByRole("heading", { level: 1, name: className }).waitFor();
  await page.locator(".browser__grid tbody tr").first().waitFor();
};
const cell = (row: number, column: string) =>
  page.locator(".browser__grid tbody tr[data-row-key]").nth(row).locator(`td[data-col="${column}"]`);
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

afterEach(async () => {
  await context?.close();
  expect(problems).toEqual([]);
});

describe("signing in", () => {
  it("refuses a wrong password, keeps the session in a cookie the page cannot read, and signs out", async () => {
    await open();
    await page.goto(url);
    await page.locator("input[name=username]").fill("dev");
    await page.locator("input[name=password]").fill("nope");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("alert").getByText("not right").waitFor();
    await enter();
    expect(await page.evaluate(() => document.cookie)).toBe("");
    await page.reload();
    await page.getByRole("heading", { name: "Apps" }).waitFor();
    await page.getByRole("button", { name: "dev" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.getByRole("button", { name: "Sign in" }).waitFor();
  });

  it("remembers language and theme", async () => {
    await open({ colorScheme: "light" });
    await page.goto(url);
    await page.getByRole("button", { name: "Español" }).click();
    await page.getByRole("button", { name: "Tema: Oscuro" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Iniciar sesión" }).waitFor();
    const root = page.locator("html");
    expect(await root.getAttribute("lang")).toBe("es");
    expect(await root.getAttribute("data-theme")).toBe("dark");
  });
});

describe("the class browser", () => {
  it("sorts, pages and filters, all of it in the address", async () => {
    await open();
    await enter();
    await browse("Product");
    await page.getByText("230 rows").waitFor();
    await page.locator('th[data-key="price"] .z-table__sort').click();
    await page.waitForURL(/order=/);
    await page.getByRole("button", { name: "Page 3" }).click();
    await page.waitForURL(/page=3/);
    await page.getByText("201 to 230").waitFor();

    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("textbox", { name: "Value" }).fill("Desk lamp");
    await page.getByRole("combobox", { name: "Condition" }).click();
    await page.getByRole("option", { name: "starts with" }).click();
    await page.getByRole("button", { name: "Apply filter" }).click();
    await page.getByText(/^\d\d rows match$/).waitFor();
    const filtered = page.url();
    expect(filtered).toContain("filters=");
    expect(filtered).not.toContain("page=");
    await page.goto(filtered);
    await page.getByText(/^\d\d rows match$/).waitFor();
  });

  it("edits a cell, and Zenith has the new value", async () => {
    await open();
    await enter();
    await browse("Tag");
    await cell(0, "label").dblclick();
    await page.locator(".z-table__input").fill("edited here");
    await page.keyboard.press("Enter");
    await cell(0, "label").getByText("edited here").waitFor();
    await page.reload();
    await page.getByText("edited here").waitFor();
  });

  it("adds, clones, changes and deletes rows", async () => {
    await open();
    await enter();
    await browse("Supplier");
    await page.getByText("3 rows").waitFor();
    await page.getByRole("button", { name: "Add row" }).click();
    const form = page.getByRole("dialog");
    await form.getByLabel("name").first().fill("Nueva");
    await form.getByRole("button", { name: "Add row" }).click();
    await page.getByText("4 rows").waitFor();

    await cell(0, "name").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Clone row" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Add row" }).click();
    await page.getByText("5 rows").waitFor();
    expect(await page.locator('td[data-col="name"]', { hasText: "Nueva" }).count()).toBe(2);

    for (const n of [0, 1]) await page.locator("tbody tr[data-row-key]").nth(n).getByRole("checkbox").click();
    await page.getByRole("button", { name: "Change a field" }).click();
    await page.getByRole("dialog").getByRole("combobox").first().click();
    await page.getByRole("option", { name: "country" }).click();
    await page.getByRole("dialog").getByLabel("New value").last().fill("PT");
    await page.getByRole("button", { name: "Change 2 rows" }).click();
    await cell(1, "country").getByText("PT").waitFor();

    for (const n of [0, 1]) await page.locator("tbody tr[data-row-key]").nth(n).getByRole("checkbox").click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByRole("button", { name: "Delete 2 rows" }).click();
    await page.getByText("3 rows").waitFor();
  });

  it("follows a pointer and a relation", async () => {
    await open();
    await enter();
    await browse("Product", "?order=createdAt");
    await cell(0, "supplier").getByRole("link").click();
    await page.getByRole("heading", { level: 1, name: "Supplier" }).waitFor();
    await page.getByText("1 row matches").waitFor();
    await page.goBack();
    await cell(0, "tags").getByRole("link").click();
    await page.getByRole("heading", { level: 1, name: "tags" }).waitFor();
    await expect.poll(() => page.locator("tbody tr[data-row-key]").count()).toBe(2);
    await page.locator("tbody tr[data-row-key]").first().getByRole("checkbox").click();
    await page.getByRole("button", { name: "Remove from relation" }).click();
    await expect.poll(() => page.locator("tbody tr[data-row-key]").count()).toBe(1);
  });

  it("shows files from its own address", async () => {
    await open();
    await enter();
    await browse("Product", "?order=createdAt");
    const link = cell(0, "photo").getByRole("link");
    const href = await link.getAttribute("href");
    expect(href).toMatch(/^\/api\/apps\/Shop\/z\/files\//);
    const file = await page.request.get(url + href);
    expect(file.status()).toBe(200);
    expect(file.headers()["content-type"]).toContain("image/png");
  });

  it("creates a class with fields, sets its permissions, imports, exports and deletes it", async () => {
    await open();
    await enter();
    await browse("Supplier");
    await page.getByRole("button", { name: "New class" }).click();
    await page.getByRole("dialog").getByLabel("Name").fill("Invented");
    await page.getByRole("button", { name: "Create class" }).click();
    await page.getByRole("heading", { level: 1, name: "Invented" }).waitFor();

    const more = async (name: string) => {
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    await more("Edit fields");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill("title");
    await dialog.getByRole("button", { name: "Add field" }).click();
    await dialog.getByRole("listitem").getByText("title").waitFor();
    await dialog.getByLabel("Name").fill("units");
    await dialog.getByRole("combobox", { name: "Type" }).click();
    await page.getByRole("option", { name: "Number" }).click();
    await dialog.getByRole("button", { name: "Add field" }).click();
    await dialog.getByRole("listitem").getByText("units").waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await more("Class permissions");
    const everyone = dialog.getByRole("checkbox", { name: "Everyone: Delete" });
    if (await everyone.isChecked()) await everyone.click();
    await dialog.getByRole("checkbox", { name: "Any signed-in user: Delete" }).click();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Permissions saved").waitFor();

    await more("Import data");
    const file = (text: string) => ({ name: "rows.csv", mimeType: "text/csv", buffer: Buffer.from(text) });
    await dialog.locator("input[type=file]").setInputFiles(file("title,units\none,x\n"));
    await dialog.getByText("Row 1, units").waitFor();
    await dialog.locator("input[type=file]").setInputFiles(file('title,units\n"one, more",1\n=2+2,2\n'));
    await dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await page.getByText("2 rows", { exact: true }).waitFor();

    await more("Export data");
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Export" }).click();
    const text = readFileSync(await (await download).path(), "utf8");
    expect(text).toContain('"one, more",1');
    expect(text).toContain("'=2+2,2");

    // The file goes back in as it came out: the same objects, with an old one that was never here.
    await more("Import data");
    const old = "neverHere1,2020-01-02T03:04:05.000Z,back,7\n";
    await dialog.locator("input[type=file]").setInputFiles(file(`objectId,createdAt,title,units\n${old}`));
    await dialog.getByText("0 without an id, 1 with one.").waitFor();
    await dialog.getByRole("button", { name: "Import 1 row" }).click();
    await page.getByText("3 rows", { exact: true }).waitFor();
    await page.locator("tbody tr").filter({ hasText: "neverHere1" }).filter({ hasText: "2020" }).waitFor();

    await more("Delete class");
    await dialog.getByRole("textbox").fill("Invented");
    await dialog.getByRole("button", { name: "Delete class" }).click();
    await expect.poll(() => page.getByRole("link", { name: "Invented" }).count()).toBe(0);
  });
});

describe("less than full access", () => {
  it("offers a read-only account nothing that writes, and its server refuses it anyway", async () => {
    await open();
    await enter("viewer");
    await browse("Supplier");
    await page.getByRole("button", { name: "Read only" }).waitFor();
    expect(await page.getByRole("button", { name: "Add row" }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "New class" }).count()).toBe(0);
    const status = await page.evaluate(async () => {
      const { csrf } = await (await fetch("/api/session")).json();
      const answer = await fetch("/api/apps/Shop/z/classes/Supplier", {
        method: "POST",
        headers: { "content-type": "application/json", "x-dashboard-csrf": csrf },
        body: '{"name":"x"}',
      });
      return answer.status;
    });
    expect(status).toBe(403);
    // The engine itself gives it no secrets and no way around the list.
    const [config, own] = await page.evaluate(async () => {
      const get = async (path: string) => (await fetch(`/api/apps/Shop/z${path}`)).status;
      return [await get("/config"), await get("/aggregate/_GlobalConfig")];
    });
    expect([config, own]).toEqual([200, 403]);
  });

  it.runIf(inject("withUsers"))("browses as a user, who sees fewer rows", async () => {
    await open();
    await enter();
    await browse("Product");
    await page.getByText("230 rows").waitFor();
    await page.getByRole("button", { name: "Full access", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Username").fill("ana");
    await dialog.getByLabel("Password", { exact: true }).fill("una frase larga y fácil");
    const seen = async () => (await (await fetch(`${inject("witness")}/__seen`)).json()) as { path: string; credentials: string[] }[];
    const ofRows = async () => (await seen()).filter((r) => r.path.startsWith("/classes/Product")).map((r) => r.credentials);
    expect(new Set((await ofRows()).flat())).toEqual(new Set(["x-parse-master-key"]));
    await dialog.getByRole("button", { name: "Browse as this user" }).click();
    await page.getByRole("button", { name: /^As ana/ }).waitFor();
    await page.getByText("184 rows").waitFor();
    await shot("as-user");
    // Rows, a count and a refused write: each goes with the user's session and no master credential of any kind.
    const refused = await page.evaluate(async () => {
      const { csrf } = await (await fetch("/api/session")).json();
      const answer = await fetch("/api/apps/Shop/z/schemas/Product", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-dashboard-csrf": csrf, "x-dashboard-as-user": "1" },
        body: '{"fields":{"x":{"type":"String"}}}',
      });
      return answer.status;
    });
    expect(refused).toBeGreaterThanOrEqual(400);
    const asUser = (await seen()).filter((r) => /^\/(classes|schemas)\/Product/.test(r.path));
    expect(asUser.length).toBeGreaterThan(1);
    for (const r of asUser) expect(r.credentials, r.path).toEqual(["x-parse-session-token"]);
    await page.getByRole("button", { name: /^As ana/ }).click();
    await page.getByText("230 rows").waitFor();
  });
});

describe.each([
  [1440, 900, "light"],
  [1440, 900, "dark"],
  [390, 844, "light"],
  [390, 844, "dark"],
] as const)("at %i × %i, %s", (width, height, colorScheme) => {
  it("fits: nothing makes the page itself scroll sideways", async () => {
    const small = width < 700;
    await open({ viewport: { width, height }, colorScheme, hasTouch: small, isMobile: small });
    const name = (screen: string) => `${screen}-${width}-${colorScheme}`;
    const fits = async () => {
      const [content, room] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      expect(content).toBeLessThanOrEqual(room!);
    };
    await page.goto(url);
    await page.getByRole("button", { name: "Sign in" }).waitFor();
    await fits();
    await shot(name("login"));
    await enter();
    await fits();
    await shot(name("apps"));
    await browse("Product", "?order=createdAt");
    await fits();
    await shot(name("browser"));
    await page.getByRole("button", { name: /^Edit / }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Save changes" }).waitFor();
    await fits();
    await shot(name("object"));
  });
});
