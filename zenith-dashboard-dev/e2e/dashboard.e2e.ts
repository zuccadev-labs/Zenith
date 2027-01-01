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
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), animations: "disabled" });
};

const dialog = () => page.getByRole("dialog");
/** What Zenith itself answers, asked through the dashboard's proxy. */
const zenith = (path: string) =>
  page.evaluate(async (u) => await (await fetch(u)).json(), `${url}/api/apps/Shop/z${path}`);

afterEach(async ({ task }) => {
  if (SHOTS && task.result?.state === "fail") {
    await page.screenshot({ path: join(SHOTS, `failed-${task.name.replace(/\W+/g, "-").slice(0, 60)}.png`) });
  }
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
  it("offers first the columns the team filters by", async () => {
    await open();
    await enter();
    await page.goto(`${url}/apps/test/browser/Product`);
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Field" }).click();
    expect(await page.getByRole("listbox").getByRole("option").first().textContent()).toContain("price");
  });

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
    await page.getByRole("combobox", { name: "Condition", exact: true }).click();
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

    await more("Indexes");
    await dialog.getByText("No indexes of its own").waitFor();
    await dialog.getByRole("combobox", { name: "Fields" }).click();
    await page.getByRole("option", { name: "units" }).click();
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Add index" }).click();
    await dialog.getByRole("listitem").getByText("units_asc").waitFor();
    await dialog.getByRole("button", { name: "Delete the index units_asc" }).click();
    await expect.poll(() => dialog.getByText("units_asc", { exact: true }).count()).toBe(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();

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

    // With other choices: a new column, and the row that is already here stays as it was.
    const choose = async (label: string, option: string) => {
      await dialog.getByRole("combobox", { name: label }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    await more("Import data");
    await dialog.locator("input[type=file]").setInputFiles(file("objectId,title,shade\nneverHere1,changed,red\nneverHere2,new,blue\n"));
    await choose("Columns the class does not have", "Create them");
    await dialog.getByText("shade (String)").waitFor();
    await choose("Rows whose id is already here", "Import nothing");
    await shot("import-options");
    await dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await dialog.getByText("1 id is already here, so nothing was imported: neverHere1").waitFor();
    await choose("Rows whose id is already here", "Skip them");
    await dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await page.getByText("4 rows", { exact: true }).waitFor();
    await page.locator("tbody tr").filter({ hasText: "neverHere2" }).filter({ hasText: "blue" }).waitFor();
    expect(await page.locator("tbody tr").filter({ hasText: "changed" }).count()).toBe(0);
    await more("Import data");
    await dialog.locator("input[type=file]").setInputFiles(file("objectId,title\nneverHere1,copy\n"));
    await choose("Ids", "Give new ones");
    await dialog.getByRole("button", { name: "Import 1 row" }).click();
    await page.getByText("5 rows", { exact: true }).waitFor();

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
    expect(await page.getByRole("link", { name: "Logs" }).count()).toBe(0);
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

  it.runIf(inject("withUsers"))("solves the CAPTCHA that Zenith asks for, once per attempt, or says that it is not set up", async () => {
    await open();
    // In place of hCaptcha's script: a button that gives a new answer each time, with a challenge that opens over the page.
    let answers = 0;
    await context.exposeFunction("nextAnswer", () => `solved-${++answers}`);
    await context.route("https://js.hcaptcha.com/**", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body: `window.hcaptcha = { render: (id, o) => {
          const challenge = document.createElement("iframe");
          challenge.style.cssText = "border:0;position:absolute;top:0;left:0;width:400px;height:300px;visibility:hidden";
          const b = document.createElement("button");
          b.textContent = "I am human";
          b.onclick = () => { challenge.style.visibility = "visible"; setTimeout(async () => { challenge.remove(); o.callback(await nextAnswer()); }, 2500); };
          document.getElementById(id).append(b);
          document.body.append(challenge);
        } }; widgetReady();`,
      }));
    await enter();
    const piece = (enabled: boolean) =>
      page.evaluate(async (on) => {
        const { csrf } = await (await fetch("/api/session")).json();
        const headers = { "content-type": "application/json", "x-dashboard-csrf": csrf };
        return (await fetch("/api/apps/test/z/zen/features/captcha", { method: "PUT", headers, body: JSON.stringify({ enabled: on }) })).status;
      }, enabled);
    expect(await piece(true)).toBe(200);
    try {
      await browse("Product");
      await page.getByRole("button", { name: "Full access", exact: true }).click();
      const go = dialog().getByRole("button", { name: "Browse as this user" });
      const secret = dialog().getByLabel("Password", { exact: true });
      await dialog().getByLabel("Username").fill("ana");
      await secret.fill("not her password");
      await go.click();
      const widget = dialog().frameLocator("iframe").getByRole("button", { name: "I am human" });
      await widget.waitFor();
      expect(await go.isDisabled()).toBe(true);
      expect(await dialog().getByRole("alert").count()).toBe(0);
      // Its height in the layout: the dialog may still be growing as it opens.
      const height = () => dialog().locator("iframe").evaluate((e) => (e as HTMLIFrameElement).offsetHeight);
      expect(await height()).toBe(78);
      await widget.click();
      await expect.poll(height).toBe(300);
      await dialog().getByText("Check done").waitFor();
      await expect.poll(height).toBe(78);
      await go.click();
      // The wrong password spent the answer: another is needed, and the first one is not sent again.
      await dialog().getByRole("alert").waitFor();
      await widget.waitFor();
      expect(await go.isDisabled()).toBe(true);
      await shot("captcha");
      await secret.fill("una frase larga y fácil");
      await widget.click();
      await dialog().getByText("Check done").waitFor();
      await go.click();
      await page.getByRole("button", { name: /^As ana/ }).waitFor();
      expect(answers).toBe(2);
      await page.getByRole("button", { name: /^As ana/ }).click();
      await page.getByRole("button", { name: "Full access", exact: true }).waitFor();

      // The other app has no widget configured.
      await page.goto(`${url}/apps/test/browser/Product`);
      await page.getByRole("button", { name: "Full access", exact: true }).click();
      await dialog().getByLabel("Username").fill("ana");
      await dialog().getByLabel("Password", { exact: true }).fill("una frase larga y fácil");
      await dialog().getByRole("button", { name: "Browse as this user" }).click();
      await dialog().getByText("this dashboard has none set up").waitFor();
      await shot("captcha-not-configured");
    } finally {
      await piece(false);
    }
  });
});

describe("the other sections", () => {
  const section = async (name: string, path: string) => {
    await page.goto(`${url}/apps/Shop/${path}`);
    await page.getByRole("heading", { level: 1, name }).waitFor();
  };
  const choose = async (label: string, option: string) => {
    await dialog().getByRole("combobox", { name: label }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };

  it("runs a function and shows what Cloud Code wrote in the log", async () => {
    await open();
    await enter();
    await section("Cloud Code", "cloud");
    await page.getByRole("button", { name: "Run greet" }).click();
    await dialog().getByLabel("Parameters").fill('{"name":"Ada"}');
    await dialog().getByRole("button", { name: "Run", exact: true }).click();
    await dialog().getByText("Hello, Ada").waitFor();
    await section("Logs", "logs");
    await page.getByRole("log").or(page.locator(".logs")).first().waitFor();
  });

  it("shows what Cloud Code registers, and its source", async () => {
    await open();
    await enter();
    await section("Cloud Code", "cloud/code");
    await page.getByText("Supplier.afterSave").waitFor();
    await page.getByText("Nothing to clean").waitFor();
    await shot("cloud-code");
  });

  it("sends a push to an audience, schedules another and cancels it", async () => {
    await open();
    await enter();
    const asked = () => page.getByRole("dialog").or(page.getByRole("alertdialog"));
    await section("Push", "push/audiences");
    await page.getByRole("button", { name: "New audience" }).click();
    await dialog().getByLabel("Name").fill("Android");
    await dialog().getByLabel("Query").fill('{"deviceType":"android"}');
    await dialog().getByRole("button", { name: /audience/i }).last().click();
    // It closes once the audience is stored; "Android" alone also matches the query typed in the dialog.
    await dialog().waitFor({ state: "detached" });
    await page.getByText("Android").first().waitFor();
    await section("Push", "push/send");
    await page.getByRole("combobox").first().click();
    await page.getByRole("option", { name: /audience/i }).click();
    await page.getByRole("combobox", { name: "Audience" }).click();
    await page.getByRole("option", { name: "Android" }).click();
    await page.getByText("1 device").first().waitFor();
    await page.getByLabel("Text", { exact: true }).fill("Hello from the panel");
    await page.getByRole("button", { name: "Send notification" }).click();
    await asked().getByRole("button").last().click();
    await page.locator("tbody tr").filter({ hasText: "Hello from the panel" }).filter({ hasText: "Succeeded" }).waitFor();
    await page.getByRole("tab", { name: "Sent", selected: true }).waitFor();
    await shot("push-sent");
    await section("Push", "push/send");
    await page.getByLabel("Text", { exact: true }).fill("Later one");
    await page.locator('input[type="datetime-local"]').first().fill(`${new Date().getFullYear() + 1}-01-02T10:00`);
    await page.getByRole("button", { name: /notification|schedule/i }).last().click();
    await asked().getByRole("button").last().click();
    const later = page.locator("tbody tr").filter({ hasText: "Later one" });
    await later.filter({ hasText: "Scheduled" }).waitFor();
    await later.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => later.filter({ hasText: "Scheduled" }).count()).toBe(0);
  });

  it("schedules a job, runs it, pauses it and deletes it", async () => {
    await open();
    await enter();
    await section("Cloud Code", "cloud/schedules");
    await page.getByRole("button", { name: "New schedule" }).click();
    await dialog().getByLabel("Expression").fill("0 3 * * *");
    await dialog().getByRole("button", { name: "Create schedule" }).click();
    const row = page.locator("tbody tr").filter({ hasText: "cleanup" });
    await row.getByText("0 3 * * *").waitFor();
    const act = async (name: string) => {
      await row.getByRole("button", { name: "Actions for cleanup" }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    await act("Run now");
    await page.getByText("cleanup is running").waitFor();
    await act("Pause");
    await row.getByText("Paused").waitFor();
    await act("Delete");
    await dialog().getByRole("button", { name: "Delete" }).click();
    await page.getByText("Nothing scheduled").waitFor();
    await page.getByRole("tab", { name: "Runs" }).click();
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.locator("tbody tr").filter({ hasText: "Succeeded" }).getByText("Nothing to clean").waitFor();
  });

  it("creates, changes and deletes a hook", async () => {
    await open();
    await enter();
    await section("Cloud Code", "cloud/hooks");
    await page.getByRole("button", { name: "New hook" }).click();
    await choose("It answers", "A class trigger");
    await choose("Class", "Tag");
    await dialog().getByLabel("URL").fill("https://example.com/before-save");
    await dialog().getByRole("button", { name: "Create hook" }).click();
    const row = page.locator("tbody tr").filter({ hasText: "Tag.beforeSave" });
    await row.getByText("https://example.com/before-save").waitFor();
    await row.getByRole("button", { name: "Actions for Tag.beforeSave" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog().getByRole("button", { name: "Delete" }).click();
    await page.getByText("No hooks").waitFor();
  });

  it("changes a Config parameter and goes back to its earlier value", async () => {
    await open();
    await enter();
    await section("Config", "config");
    const edit = async () => {
      await page.getByRole("button", { name: "Edit welcome" }).click();
      return dialog();
    };
    await (await edit()).getByLabel("Value").fill("Hi there");
    await dialog().getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("cell", { name: "Hi there" }).waitFor();
    await (await edit()).getByRole("button", { name: "Use this value" }).click();
    await dialog().getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("cell", { name: "Hello" }).waitFor();
  });

  it("answers REST, GraphQL and JavaScript with Parse's SDK", async () => {
    await open();
    await enter();
    await section("Console", "console");
    await page.getByLabel("Path").fill('/classes/Tag?where={"label":"sale"}');
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByText('"label": "sale"').waitFor();
    await page.getByRole("tab", { name: "GraphQL" }).click();
    await page.getByRole("button", { name: "Run" }).click();
    await page.getByText('"queryType"').last().waitFor();
    await page.getByRole("tab", { name: "JavaScript" }).click();
    await page.getByLabel("Code").fill('new Parse.Query("Tag").equalTo("label", "sale").count()');
    await page.getByRole("button", { name: "Run" }).click();
    await page.locator('.lines [data-level="result"]').getByText("1", { exact: true }).waitFor();
    await page.getByLabel("Code").fill(
      'const t = new Parse.Object("Tag"); t.set("label", "from sdk"); await t.save(); await t.destroy(); return t.id ? "saved" : "no";',
    );
    await page.getByRole("button", { name: "Run" }).click();
    await page.getByText("saved", { exact: true }).waitFor();
  });

  it("keeps what runs in the JavaScript console away from the page and the network", async () => {
    await open();
    await enter();
    await section("Console", "console/js");
    const run = async (code: string) => {
      await page.getByLabel("Code").fill(code);
      await page.getByRole("button", { name: "Run" }).click();
      const last = page.locator(".lines li").last();
      await page.locator('.lines li:last-child:not([data-level="debug"])').waitFor();
      const text = await last.textContent();
      await page.getByRole("button", { name: "Clear" }).click();
      return text;
    };
    expect(await run('fetch("/api/session").then(() => "reached", () => "blocked")')).toBe("blocked");
    expect(await run("(() => { try { return parent.document.title } catch { return 'blocked' } })()")).toBe("blocked");
    expect(await run("(() => { try { return localStorage.length } catch { return 'blocked' } })()")).toBe("blocked");
    expect(await run('rest("GET", "https://example.com/")')).toContain("Invalid path");
    // The policy says so in the console of the browser, and that is what this test wants.
    problems = problems.filter((p) => !/Content Security Policy|Refused|violates/.test(p));
  });

  it("points at the classes anyone can write in, and at nothing the engine guards", async () => {
    await open();
    await enter();
    await section("Security", "security");
    await page.getByRole("heading", { name: "Anyone can write in Product" }).waitFor();
    expect(await page.getByRole("heading", { name: /in _User/ }).count()).toBe(0);
    await page.getByRole("heading", { name: "Zenith's report" }).waitFor();
    await page.getByText(/\d+ checks pass/).waitFor();
    await shot("security-report");
  });

  it("works the same with tokens signed per request instead of the master key", async () => {
    await open();
    await enter();
    await page.goto(`${url}/apps/test/browser/Tag`);
    await page.getByText("5 rows").waitFor();
    await page.goto(`${url}/apps/test/config`);
    await page.getByText("welcome").first().waitFor();
  });

  it.runIf(inject("withSessions"))("lists a user's sessions and closes them", async () => {
    await open();
    await enter();
    await browse("_User");
    const row = page.locator(".browser__grid tbody tr[data-row-key]").filter({ hasText: "luis" });
    await row.locator("td").nth(2).click({ button: "right" });
    await page.getByRole("menuitem", { name: "See sessions" }).click();
    await dialog().getByRole("button", { name: "Close", exact: true }).first().waitFor();
    await dialog().getByRole("button", { name: "Close them all" }).click();
    await dialog().getByText("No open sessions").waitFor();
  });

  it("offers a read-only account nothing that writes", async () => {
    await open();
    await enter("viewer");
    for (const [name, path] of [["Cloud Code", "cloud"], ["Cloud Code", "cloud/hooks"], ["Config", "config"], ["Console", "console"]]) {
      await section(name!, path!);
      await page.waitForTimeout(400);
      for (const action of [/^Run greet/, /^New /, /^Edit/, /^Delete/]) {
        expect(await page.getByRole("button", { name: action }).count()).toBe(0);
      }
    }
    expect(await page.getByRole("tab", { name: "GraphQL" }).count()).toBe(0);
  });
});

describe("Zenith's own sections", () => {
  const section = async (path: string) => {
    await page.goto(`${url}/apps/Shop/${path}`);
    await page.getByRole("heading", { level: 1 }).waitFor();
  };

  it("draws the traffic from /metrics", async () => {
    await open();
    await enter();
    await section("health");
    await page.getByText("Ready", { exact: true }).waitFor();
    await page.getByText("GET /ready").waitFor();
    // Two readings, five seconds apart.
    await page.getByRole("figure").first().waitFor({ timeout: 12_000 });
  });

  it("turns a piece off and on, and Zenith answers accordingly", async () => {
    await open();
    await enter();
    await section("pieces");
    await page.getByRole("searchbox").fill("blogForum");
    await page.getByRole("switch", { name: "blogForum" }).click();
    await dialog().getByRole("button", { name: "Turn off blogForum" }).click();
    await dialog().waitFor({ state: "detached" });
    const state = async () => (await zenith("/zen/features")).results.find((p: { id: string }) => p.id === "blogForum").enabled;
    expect(await state()).toBe(false);
    await page.getByRole("switch", { name: "blogForum" }).click();
    await page.getByText("blogForum is on").first().waitFor();
    expect(await state()).toBe(true);
  });

  it("creates an API key that works, shows it once and revokes it", async () => {
    await open();
    await enter();
    await section("keys");
    await page.getByRole("button", { name: "New API key" }).first().click();
    await dialog().getByLabel("Name").fill("reports");
    await dialog().getByRole("checkbox", { name: "data:read" }).click();
    await dialog().getByRole("button", { name: "New API key" }).click();
    const key = (await dialog().locator("pre").innerText()).match(/sk_live_\w+/)![0];
    await dialog().getByRole("button", { name: "Done" }).click();
    const list = await zenith("/zen/api-keys");
    expect(list.results).toMatchObject([{ name: "reports", scopes: ["data:read"] }]);
    // Who made it is on screen, for the day that person leaves.
    await page.locator("tbody tr").filter({ hasText: "reports" }).getByText("dev", { exact: true }).waitFor();
    expect(await page.content()).not.toContain(key);
    await page.getByRole("button", { name: "Actions for reports" }).click();
    await page.getByRole("menuitem", { name: "Revoke" }).click();
    await dialog().getByRole("button", { name: "Revoke" }).click();
    await page.getByText("Revoked").waitFor();
    expect((await zenith("/zen/api-keys")).results[0].revokedAt).toBeTruthy();
  });

  it("registers a webhook endpoint, sends a test and shows the delivery", async () => {
    await open();
    await enter();
    await section("webhooks");
    await page.getByRole("button", { name: "New endpoint" }).first().click();
    await dialog().getByLabel("Name").fill("Orders");
    await dialog().getByLabel("Address").fill("https://example.com/zenith");
    await dialog().getByLabel("Events").fill("Order.created, Product.*");
    await dialog().getByRole("button", { name: "New endpoint" }).click();
    await dialog().getByText("whsec_").waitFor();
    await dialog().getByRole("button", { name: "Done" }).click();
    expect((await zenith("/zen/webhooks")).results).toMatchObject([{ events: ["Order.created", "Product.*"], status: "unverified" }]);
    const act = async (name: string) => {
      await page.getByRole("button", { name: "Actions for Orders" }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    await act("Verify");
    await page.getByText(/It did not verify/).first().waitFor();
    await act("Send a test");
    await page.getByText("Test on its way").first().waitFor();
    await act("See deliveries");
    await dialog().getByText("webhook.test").waitFor();
    await dialog().getByRole("button", { name: "Close" }).first().click();
    await act("Delete");
    await dialog().getByRole("button", { name: "Delete" }).click();
    await page.getByText("No endpoints").waitFor();
  });

  it("changes an automation, tries it and shows the run", async () => {
    await open();
    await enter();
    await section("automation");
    await page.getByRole("switch", { name: "Tag every new supplier" }).click();
    await page.getByRole("switch", { name: "Tag every new supplier", checked: false }).waitFor();
    await page.getByRole("button", { name: "Actions for Tag every new supplier" }).click();
    await page.getByRole("menuitem", { name: "Try it" }).click();
    await dialog().getByLabel("Sample record").fill('{"objectId": "x1"}');
    await dialog().getByRole("button", { name: "Try it" }).click();
    await dialog().getByRole("status").waitFor();
    await dialog().getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Actions for Tag every new supplier" }).click();
    await page.getByRole("menuitem", { name: "See runs" }).click();
    await dialog().getByText("__test__").waitFor();
  });

  it("makes a feature flag, tries it for a person and turns it on", async () => {
    await open();
    await enter();
    await section("flags");
    await page.getByRole("button", { name: "New flag" }).first().click();
    await dialog().getByLabel("Name").fill("new-cart");
    await dialog().getByLabel("Percentage of people").fill("0");
    await dialog().getByLabel("People", { exact: true }).fill("ana1, bob2");
    await dialog().getByLabel("Roles").fill("Early birds, staff");
    await dialog().getByRole("button", { name: "New flag" }).click();
    await page.getByText("0 %, 2 people, Early birds, staff").waitFor();
    await page.getByRole("switch", { name: "new-cart" }).click();
    await page.getByRole("switch", { name: "new-cart", checked: true }).waitFor();
    expect((await zenith("/zen/flags")).results).toMatchObject([
      { name: "new-cart", enabled: true, rolloutPercentage: 0, targeting: { users: ["ana1", "bob2"], roles: ["Early birds", "staff"] }, clientVisible: false },
    ]);
    const act = async (name: string) => {
      await page.getByRole("button", { name: "Actions for new-cart" }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    await act("Try it for someone");
    await dialog().getByLabel("Person").fill("ana1");
    await dialog().getByRole("button", { name: "Try it for someone" }).click();
    await dialog().getByText("Yes", { exact: true }).waitFor();
    await dialog().getByLabel("Person").fill("someone");
    await dialog().getByRole("button", { name: "Try it for someone" }).click();
    await dialog().getByText("They fall outside the percentage.").waitFor();
    await dialog().getByRole("button", { name: "Cancel" }).click();
    await shot("flags");
    await act("Edit");
    await dialog().getByLabel("Percentage of people").fill("100");
    await dialog().getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Everyone", { exact: true }).waitFor();
    await act("Delete");
    await dialog().getByRole("button", { name: "Delete" }).click();
    await page.getByText("No feature flags").waitFor();
  });

  it("registers a device and changes its token", async () => {
    await open();
    await enter();
    await section("devices");
    await page.getByRole("button", { name: "New device" }).first().click();
    await dialog().getByLabel("Identifier").fill("cellar-1");
    await dialog().getByLabel("Name").fill("Cellar");
    await dialog().getByLabel("Type").fill("thermometer");
    await dialog().getByRole("button", { name: "New device" }).click();
    const first = await dialog().locator("pre").innerText();
    await dialog().getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Actions for Cellar" }).click();
    await page.getByRole("menuitem", { name: "New token" }).click();
    await dialog().getByRole("button", { name: "New token" }).click();
    await dialog().getByText("Device token").first().waitFor();
    expect(await dialog().locator("pre").innerText()).not.toBe(first);
    await dialog().getByRole("button", { name: "Done" }).click();
    await shot("devices");
  });

  it("says what a copy takes and what it leaves out", async () => {
    await open();
    await enter();
    await section("data");
    await page.locator("tbody tr").filter({ hasText: "Supplier" }).first().waitFor();
    await shot("backup");
  });

  it("makes a segment by rules, sees who is in it, changes it and deletes it", async () => {
    await open();
    await enter();
    await section("data/segments");
    await page.getByRole("button", { name: "New segment" }).click();
    await dialog().getByLabel("Name").fill("team:vip");
    await dialog().getByLabel("Field of rule 1").fill("username");
    await dialog().getByLabel("Value of rule 1").fill("nobody-has-this");
    await dialog().getByRole("button", { name: "Add a rule" }).click();
    await dialog().getByLabel("Comparison of rule 2").click();
    await page.getByRole("option", { name: "has the role" }).click();
    await dialog().getByLabel("Value of rule 2").fill("staff");
    await shot("segment-form");
    await dialog().getByRole("button", { name: "New segment" }).click();
    await page.getByText("username is nobody-has-this").waitFor();
    await page.getByText("has the role staff").waitFor();
    expect((await zenith("/segments")).results).toMatchObject([
      { name: "team:vip", rules: [{ field: "username", op: "==", value: "nobody-has-this" }, { field: "$role", op: "has", value: "staff" }] },
    ]);
    await shot("segments");
    const act = async (name: string) => {
      await page.getByRole("button", { name: "Actions for team:vip" }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    await act("See who is in it");
    await dialog().getByText("Nobody is in it.").waitFor();
    await dialog().getByRole("button", { name: "Done" }).click();
    await act("Edit");
    await dialog().getByRole("button", { name: "Remove rule 2" }).click();
    await dialog().getByLabel("Value of rule 1").fill("5");
    await dialog().getByRole("button", { name: "Save changes" }).click();
    await page.getByText("username is 5").waitFor();
    expect((await zenith("/segments")).results[0].rules).toEqual([{ field: "username", op: "==", value: 5 }]);
    await act("Delete");
    await dialog().getByRole("button", { name: "Delete" }).click();
    await page.getByText("No segments").waitFor();
  });

  it("makes a class with its fields while the server runs", async () => {
    await open();
    await enter();
    await section("data/objects");
    await page.getByRole("button", { name: "New class" }).click();
    await dialog().getByLabel("Class").fill("SiteVisit");
    await dialog().getByLabel("Name on screen, in plural").fill("Site visits");
    await dialog().getByRole("button", { name: "New class" }).click();
    await page.getByRole("heading", { name: "Site visits" }).waitFor();
    await page.getByRole("button", { name: "New field in SiteVisit" }).click();
    await dialog().getByLabel("Name", { exact: true }).fill("state");
    await dialog().getByLabel("Type").click();
    await page.getByRole("option", { name: "Select", exact: true }).click();
    await dialog().getByLabel("Name on screen").fill("State");
    await dialog().getByLabel("Options").fill("open = Open\ndone = Finished");
    await dialog().getByRole("checkbox", { name: "Required" }).click();
    await shot("field-form");
    await dialog().getByRole("button", { name: "New field" }).click();
    await page.getByText("Open, Finished").waitFor();
    await shot("objects");
    const field = async () => (await zenith("/zen/metadata/objects/SiteVisit")).fields.find((f: { name: string }) => f.name === "state");
    expect(await field()).toMatchObject({ type: "Select", label: "State", required: true, options: [{ value: "open", label: "Open" }, { value: "done", label: "Finished" }] });
    await page.getByRole("button", { name: "Actions for state" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await dialog().getByRole("checkbox", { name: "Required" }).click();
    await dialog().getByRole("button", { name: "Save changes" }).click();
    await dialog().waitFor({ state: "detached" });
    expect(await field()).toMatchObject({ type: "Select", required: false });
    // The class too, not only its description.
    expect((await zenith("/schemas/SiteVisit")).fields.state.required ?? false).toBe(false);
    await page.getByRole("button", { name: "Actions for state" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog().getByRole("button", { name: "Delete" }).click();
    await page.getByText("No fields yet").waitFor();
    await page.getByRole("button", { name: "Actions for SiteVisit" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog().getByRole("button", { name: "Delete" }).click();
    await page.getByText("No custom classes").waitFor();
  });

  it("applies the pending migrations, and reads the rest of the engine", async () => {
    await open();
    await enter();
    await section("engine/migrations");
    await page.getByRole("button", { name: "Apply the pending ones" }).click();
    await dialog().getByRole("button", { name: "Apply the pending ones" }).click();
    await dialog().waitFor({ state: "detached" });
    expect((await zenith("/zen/migrations/status")).pending).toBe(0);
    await section("engine/queue");
    await page.getByText("The queue is empty").waitFor();
    await section("engine/cells");
    await page.getByText("ZenithAgentSession").first().waitFor();
    await section("engine/limits");
    await page.getByLabel("Rate limit key").fill("127.0.0.1");
    await page.getByRole("button", { name: "Look up" }).first().click();
    await page.getByText(/requests? in the current minute/).waitFor();
    await section("engine/audit");
    await page.getByText("Nothing recorded").waitFor();
  });

  // After the engine's, which expects an empty audit trail: this leaves its trace there.
  it.runIf(inject("withUsers"))("downloads and erases a person", async () => {
    await open();
    await enter();
    const zoe = () => zenith(`/classes/_User?where=${encodeURIComponent('{"username":"zoe"}')}`);
    const { objectId } = (await zoe()).results[0];
    await section("data/person");
    await page.getByLabel("Person").fill(objectId);
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download their data" }).click()]);
    expect(file.suggestedFilename()).toBe(`${objectId}.json`);
    await shot("person");
    await page.getByRole("button", { name: "Erase them" }).click();
    const erase = dialog().getByRole("button", { name: "Erase them" });
    expect(await erase.isDisabled()).toBe(true);
    await dialog().getByLabel(/^Type /).fill(objectId);
    await erase.click();
    await page.getByText(`${objectId} is erased`).first().waitFor();
    expect((await zoe()).results).toEqual([]);
  });

  it("suspends a customer and changes its licence", async () => {
    await open();
    await enter();
    await section("customers");
    await page.getByRole("button", { name: "Actions for Acme SA" }).click();
    await page.getByRole("menuitem", { name: "Suspend" }).click();
    await dialog().getByRole("button", { name: "Suspend" }).click();
    await page.getByText("Suspended").waitFor();
    expect((await zenith("/tenants/acme")).status).toBe("suspended");
    await section("customers/licenses");
    await page.getByRole("button", { name: "Actions for acme store" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await dialog().getByLabel("Ends").fill("2030-01-31");
    await dialog().getByRole("button", { name: "Save changes" }).click();
    await dialog().waitFor({ state: "detached" });
    expect((await zenith("/licenses")).results[0]).toMatchObject({ plan: "team", expiresAt: "2030-01-31T23:59:59.000Z" });
    await section("customers/usage");
    await page.getByRole("button", { name: /Download for billing/ }).waitFor();
  });

  it("lets a read-only account look and change nothing", async () => {
    await open();
    await enter("viewer");
    for (const path of ["pieces", "keys", "webhooks", "flags", "devices", "data", "data/segments", "automation", "engine/migrations", "customers"]) {
      await section(path);
      await page.waitForTimeout(400);
      expect(await page.getByRole("button", { name: /^(New |Apply )/ }).count()).toBe(0);
      for (const s of await page.getByRole("switch").all()) expect(await s.isDisabled()).toBe(true);
    }
  });
});

describe("views, scripts and the assistant", () => {
  const go = async (path: string) => {
    await open();
    await enter();
    await page.goto(`${url}/apps/Shop/${path}`);
    await page.getByRole("heading", { level: 1 }).waitFor();
  };

  it("counts a class by a field, and keeps the view in this browser", async () => {
    await go("views");
    await page.getByRole("button", { name: "New view" }).click();
    await dialog().getByLabel("Name").fill("Suppliers per country");
    const choose = async (label: string, option: string) => {
      await dialog().getByRole("combobox", { name: label }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    await choose("Class", "Supplier");
    await choose("For each", "country");
    await dialog().getByRole("button", { name: "Save" }).click();
    const row = page.locator("tbody tr").filter({ hasText: "PT" });
    await row.getByText("1", { exact: true }).waitFor();
    await shot("view-table");
    await page.getByRole("button", { name: "Edit" }).click();
    await dialog().getByText("Bars", { exact: true }).click();
    await dialog().getByRole("button", { name: "Save" }).click();
    await page.getByRole("figure").first().waitFor();
    // The bars grow into place.
    await page.waitForTimeout(1200);
    await shot("view-bars");
    await page.reload();
    await page.getByRole("heading", { level: 1, name: "Suppliers per country" }).waitFor();
  });

  it("does not draw what belongs to Zenith", async () => {
    await go("views");
    await page.getByRole("button", { name: "New view" }).click();
    await dialog().getByLabel("Name").fill("Tokens");
    await dialog().getByText("Aggregation pipeline", { exact: true }).click();
    await dialog().getByLabel("Pipeline").fill('[{"$lookup": {"from": "_Session", "as": "s"}}]');
    await dialog().getByRole("button", { name: "Save" }).click();
    await page.getByText("Sessions can only be read as rows").waitFor();
    problems = problems.filter((p) => !/403/.test(p));
  });

  it("runs a script on a row, and shows what Cloud Code says about it without unsafe links", async () => {
    await go("browser/Product?order=createdAt");
    await cell(0, "name").click();
    await page.getByRole("button", { name: "Information" }).click();
    const info = page.getByRole("complementary", { name: "Information" });
    await info.getByRole("heading", { name: "Product card" }).waitFor();
    await info.getByText("no link").waitFor();
    expect(await info.getByRole("link").allTextContents()).toEqual(["suppliers", "and tags"]);
    expect(await info.getByRole("link").first().getAttribute("href")).toBe("/apps/Shop/browser/Supplier");
    const marked = info.getByText("Marked");
    expect(await marked.evaluate((e) => [getComputedStyle(e).fontWeight, getComputedStyle(e).position, getComputedStyle(e).backgroundImage])).toEqual(["700", "static", "none"]);
    const photo = info.getByRole("img", { name: "Its photo" });
    await expect.poll(() => photo.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(10);

    // A button calls the server allowed without this page's cookies, Zenith as the operator, and no other.
    await info.getByRole("button", { name: "Call out" }).click();
    await info.getByText('"cookie": false').waitFor();
    // The witness forgets what it has told.
    const calls = async () =>
      ((await (await fetch(`${inject("witness")}/__seen`)).json()) as { path: string }[]).filter((r) => r.path.includes("whichField")).length;
    await calls();
    await info.getByRole("button", { name: "Ask Zenith" }).click();
    const asks = page.getByRole("alertdialog").or(dialog());
    await asks.getByText("POST /functions/whichField").waitFor();
    await shot("button-writes");
    expect(await calls()).toBe(0);
    await asks.getByRole("button", { name: "Ask Zenith" }).click();
    await info.getByText("asked on a button").waitFor();
    await info.getByRole("button", { name: "Call elsewhere" }).click();
    await info.getByText("not-allowed.example is not in this app's actionHosts.").waitFor();
    expect(await info.getByText("Only when opened").count()).toBe(0);
    await info.getByRole("button", { name: "More", exact: true }).click();
    await info.getByText("Only when opened").waitFor();
    await shot("info-panel");

    // Going down row by row, the panel of the next ones is asked for before they are on screen.
    const asked: string[] = [];
    page.on("request", (r) => r.url().includes("/functions/productCard") && asked.push(r.postDataJSON().object.objectId));
    const ids = await page.locator("tbody tr[data-row-key]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-row-key")));
    await cell(1, "name").click();
    await cell(2, "name").click();
    await expect.poll(() => asked).toEqual(expect.arrayContaining([ids[3], ids[4]]));
    await info.getByText(ids[2]!).first().waitFor();

    await info.getByRole("combobox", { name: "Rows at a time" }).click();
    await page.getByRole("option", { name: "2 rows" }).click();
    await info.getByText(ids[3]!, { exact: true }).first().waitFor();
    await shot("info-panel-rows");

    await page.setViewportSize({ width: 1440, height: 420 });
    const top = () => info.evaluate((e) => e.scrollTop);
    await info.getByRole("button", { name: "Auto-scroll" }).click();
    await cell(2, "name").focus();
    await expect.poll(top, { timeout: 6000 }).toBeGreaterThan(50);
    await page.keyboard.press("Escape");
    expect(await info.getByRole("button", { name: "Auto-scroll" }).getAttribute("aria-pressed")).toBe("false");
    await info.getByRole("combobox", { name: "Rows at a time" }).click();
    await page.getByRole("option", { name: "1 row" }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await cell(0, "name").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Restock" }).click();
    await dialog().getByRole("button", { name: "Run" }).click();
    await dialog().getByText('"restocked": "Desk lamp 100"').waitFor();
  });

  it("offers a script by field and value, and asks once for the form of several rows", async () => {
    await go("browser/Product?order=createdAt");
    const offered = async (row: number) => {
      await cell(row, "releasedAt").click({ button: "right" });
      const item = page.getByRole("menuitem", { name: "Old release" });
      await item.waitFor();
      return item;
    };
    // January, and the eighth row, of August.
    await (await offered(0)).click();
    await dialog().getByText("asked on releasedAt").waitFor();
    await page.keyboard.press("Escape");
    const item = await offered(7);
    await page.waitForTimeout(300);
    expect(await item.getAttribute("aria-disabled")).toBe("true");
    // The rule asked before never answered in time: its script is not offered, and it did not hold the other's.
    await page.waitForTimeout(4500);
    expect(await page.getByRole("menuitem", { name: "Slow rule" }).getAttribute("aria-disabled")).toBe("true");
    await page.keyboard.press("Escape");
    await cell(0, "price").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Set price" }).waitFor();
    expect(await page.getByRole("menuitem", { name: "Old release" }).count()).toBe(0);
    await page.keyboard.press("Escape");

    for (const n of [0, 1, 2]) await page.locator("tbody tr[data-row-key]").nth(n).getByRole("checkbox").click();
    await page.getByRole("button", { name: "Scripts" }).click();
    await page.getByRole("menuitem", { name: "Set price" }).click();
    await dialog().getByRole("heading", { name: "New price" }).waitFor();
    await dialog().getByRole("combobox", { name: "Reason" }).click();
    await page.getByRole("option", { name: "Mistake" }).click();
    await dialog().getByLabel("Price", { exact: true }).fill("77.5");
    await shot("script-form");
    await dialog().getByRole("button", { name: "Send" }).click();
    await dialog().getByText('"reason": "mistake"').first().waitFor();
    const { results } = await zenith("/classes/Product?order=createdAt&limit=4");
    expect(results.map((r: { price: number }) => r.price === 77.5)).toEqual([true, true, true, false]);
  });

  it("filters through the class it points to, and lists the different values of a field", async () => {
    await go("browser/Product");
    await page.getByText("230 rows").waitFor();
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    const choose = async (label: string, option: string) => {
      await page.getByRole("combobox", { name: label }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    await choose("Class of the condition", "Supplier");
    await choose("Field", "country");
    await page.getByRole("textbox", { name: "Value" }).fill("DE");
    await shot("filter-related");
    await page.getByRole("button", { name: "Apply filter" }).click();
    await page.getByText("77 rows match").waitFor();
    await page.getByText("Supplier.country equals DE").waitFor();
    // The other way round: suppliers of a product.
    const filters = JSON.stringify([{ class: "Product", field: "name", constraint: "eq", compareTo: "Desk lamp 100" }]);
    await page.goto(`${url}/apps/Shop/browser/Supplier?filters=${encodeURIComponent(filters)}`);
    await page.getByText("1 row matches").waitFor();
    await page.goto(`${url}/apps/Shop/browser/Supplier?filters=${encodeURIComponent('[{"field":"country","constraint":"unique"}]')}`);
    await page.getByText("3 different values of country").waitFor();
    await page.getByRole("button", { name: "PT" }).click();
    await page.getByText("1 row matches").waitFor();
  });

  it("draws the rows on screen with a formula, and keeps the chart", async () => {
    await go("browser/Product?order=createdAt");
    await page.getByRole("button", { name: "Charts of these rows" }).click();
    await page.getByRole("button", { name: "New chart" }).click();
    const choose = async (label: string, option: string) => {
      await dialog().getByRole("combobox", { name: label }).first().click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    await dialog().getByRole("textbox", { name: /^Title/ }).first().fill("Margin by availability");
    await choose("Horizontal axis", "available");
    await dialog().getByRole("button", { name: "Add a calculated value" }).click();
    await dialog().getByLabel("Name", { exact: true }).fill("margin");
    await dialog().getByLabel("Formula", { exact: true }).fill("round(prize - costPrice");
    await dialog().getByText("It does not read from").waitFor();
    await dialog().getByLabel("Formula", { exact: true }).fill("prize - costPrice");
    await dialog().getByText("There is no field named prize").waitFor();
    await dialog().getByLabel("Formula", { exact: true }).fill("round(price - costPrice, 2)");
    await shot("graph-dialog");
    await dialog().getByRole("button", { name: "Save" }).click();
    const panel = page.getByRole("complementary", { name: "Charts of these rows" });
    await panel.getByRole("figure", { name: /Margin by availability/ }).waitFor();
    await page.waitForTimeout(1200);
    await shot("graph-panel");
    await page.reload();
    await panel.getByRole("figure", { name: /Margin by availability/ }).waitFor();
  });

  it("opens a view of a function with what it asks for, and shows media only from the hosts allowed", async () => {
    await go("views");
    await page.getByRole("button", { name: "New view" }).click();
    await dialog().getByLabel("Name").fill("Stock report");
    await dialog().getByText("Cloud Code function", { exact: true }).click();
    await dialog().getByRole("combobox", { name: "Function" }).click();
    await page.getByRole("option", { name: "stockReport" }).click();
    await dialog().getByRole("checkbox", { name: "Ask for a text when it opens" }).click();
    await dialog().getByRole("checkbox", { name: "Ask for a file when it opens" }).click();
    await dialog().getByRole("button", { name: "Save" }).click();
    const picture = `${inject("witness")}/__media.png`;
    await page.getByLabel("Text", { exact: true }).fill(picture);
    await page.locator("input[type=file]").setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("counted") });
    await page.getByRole("button", { name: "See the view" }).click();
    await page.getByText("a.txt: counted").waitFor();
    const image = page.getByRole("img", { name: "A photo" });
    await expect.poll(() => image.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(10);
    expect(await page.getByRole("link", { name: "Elsewhere" }).count()).toBe(1);
    expect(await page.getByRole("link", { name: "No link" }).count()).toBe(0);
    expect(await page.getByRole("link", { name: "Suppliers" }).last().getAttribute("href")).toBe("/apps/Shop/browser/Supplier?size=50");
    await shot("view-function");
  });

  it("counts a view in the menu, and groups by a pointer as a pie", async () => {
    await go("views");
    await page.getByRole("button", { name: "New view" }).click();
    await dialog().getByLabel("Name").fill("Per supplier");
    const choose = async (label: string, option: string) => {
      await dialog().getByRole("combobox", { name: label }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    await choose("Class", "Product");
    await choose("For each", "supplier");
    await dialog().getByRole("checkbox", { name: "Show how many rows it gives in the menu" }).click();
    await dialog().getByRole("button", { name: "Save" }).click();
    await expect.poll(() => page.locator("tbody tr").getByRole("link").count()).toBe(3);
    await page.locator(".nav__view").getByRole("link", { name: /Per supplier.*3/ }).waitFor();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await dialog().getByText("Pie", { exact: true }).click();
    await dialog().getByRole("button", { name: "Save" }).click();
    await page.getByRole("figure", { name: /Per supplier/ }).waitFor();
    await page.waitForTimeout(1200);
    await shot("view-pie");
  });

  it("keeps a column in place, shows a name in pointers, and warns before losing a form", async () => {
    await go("browser/Supplier");
    await page.getByRole("columnheader", { name: "name" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show name where something points to Supplier" }).click();
    await page.goto(`${url}/apps/Shop/browser/Product?order=createdAt`);
    await cell(0, "supplier").getByText(/Aceros del Norte|Lumen Works|Taller Ribera/).waitFor();
    await page.getByRole("columnheader", { name: "name" }).click({ button: "right" });
    await shot("column-menu");
    await page.getByRole("menuitem", { name: "Keep in place up to name" }).click();
    await expect.poll(() => cell(0, "name").getAttribute("data-pinned")).toBe("");
    // The header stays over its column.
    const apart = async () => Math.abs((await page.getByRole("columnheader", { name: "name" }).boundingBox())!.x - (await cell(0, "name").boundingBox())!.x);
    expect(await apart()).toBeLessThan(2);
    const left = () => cell(0, "name").evaluate((e) => Math.round(e.getBoundingClientRect().x));
    const before = await left();
    await page.locator(".browser__grid .z-table-wrap").first().evaluate((e) => e.scrollBy({ left: 400 }));
    await expect.poll(left).toBeLessThanOrEqual(before);
    expect(await left()).toBeGreaterThan(200);
    expect(await apart()).toBeLessThan(2);
    await shot("fixed-columns");

    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("button", { name: "Apply filter" }).waitFor();
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.locator("tbody tr[data-row-key]").first().getByRole("checkbox").click();
    await page.getByRole("button", { name: "Change a field" }).click();
    await dialog().getByRole("combobox").first().click();
    await page.getByRole("option", { name: "price", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("alertdialog").or(dialog()).getByRole("button", { name: "Leave without saving" }).waitFor();
    await shot("unsaved");
    await page.getByRole("button", { name: "Keep editing" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Leave without saving" }).click();
    await expect.poll(() => dialog().count()).toBe(0);
  });

  it("answers to its shortcuts, and to the ones chosen in Settings", async () => {
    await go("settings");
    await page.getByRole("button", { name: /^Open or close the information panel: P/ }).click();
    await page.keyboard.press("r");
    await page.getByText("Those keys are taken: Refresh the rows").waitFor();
    await page.keyboard.press("i");
    await page.getByRole("button", { name: /^Open or close the information panel: I/ }).waitFor();
    await shot("settings");
    await page.goto(`${url}/apps/Shop/browser/Product`);
    await page.getByText("230 rows").waitFor();
    const info = page.getByRole("complementary", { name: "Information" });
    const wasOpen = await info.count();
    await page.keyboard.press("p");
    expect(await info.count()).toBe(wasOpen);
    await page.keyboard.press("i");
    await expect.poll(() => info.count()).toBe(1 - wasOpen);
    const again = page.waitForRequest((r) => r.url().includes("/classes/Product"));
    await page.keyboard.press("r");
    await again;
    // Writing is not a shortcut.
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Field" }).focus();
    await page.keyboard.press("i");
    expect(await info.count()).toBe(1 - wasOpen);
  });

  it("leaves room for the rows on a phone, with both panels open", async () => {
    await go("browser/Product?order=createdAt");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Charts of these rows" }).click();
    await page.getByRole("complementary", { name: "Charts of these rows" }).waitFor();
    await page.keyboard.press("p");
    await page.getByRole("complementary", { name: "Information" }).waitFor();
    await cell(0, "name").waitFor();
    expect((await page.locator(".browser__grid").boundingBox())!.height).toBeGreaterThan(250);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await shot("panels-390");
  });

  it("shares the views of an app through Zenith, changed only by its editors", async () => {
    await go("views");
    await page.goto(`${url}/apps/test/views`);
    // What the browser had from before can be shared; here there is nothing.
    await page.getByRole("button", { name: "New view" }).click();
    await dialog().getByLabel("Name").fill("Shared view");
    await dialog().getByRole("combobox", { name: "Class" }).click();
    await page.getByRole("option", { name: "Supplier", exact: true }).click();
    await dialog().getByRole("button", { name: "Save" }).click();
    await page.getByRole("heading", { level: 1, name: "Shared view" }).waitFor();
    // The page shows it before Zenith has it.
    await expect.poll(async () => (await zenith("/classes/DashboardConfig")).results).toMatchObject([
      { object: { name: "Shared view", className: "Supplier" } },
    ]);
    const { results } = await zenith("/classes/DashboardConfig");
    // Without the master key nobody reads it nor adds one.
    const app = { "x-parse-application-id": results[0].appId, "content-type": "application/json" };
    const direct = (init: RequestInit) => fetch(`${inject("witness")}/classes/DashboardConfig`, { headers: app, ...init });
    expect((await direct({})).ok).toBe(false);
    expect((await direct({ method: "POST", body: '{"key":"views.view.x"}' })).ok).toBe(false);
    // What gets there some other way, as a hook or a rule could, has no signature of the dashboard: it is not used.
    const master = (path: string, method: string, body: unknown) =>
      fetch(`${inject("witness")}/classes/DashboardConfig${path}`, { method, headers: { ...app, "x-parse-master-key": inject("masterKey") }, body: JSON.stringify(body) });
    const parse = { appId: results[0].appId, key: "views.view.parse", object: { name: "From Parse", className: "Supplier", query: "[]" } };
    expect((await master("", "POST", parse)).ok).toBe(true);
    const swapped = { ...results[0].object, name: "Swapped" };
    expect((await master(`/${results[0].objectId}`, "PUT", { object: swapped })).ok).toBe(true);
    await page.reload();
    await page.goto(`${url}/apps/test/views`);
    await page.getByText("No views yet").first().waitFor();
    expect((await master(`/${results[0].objectId}`, "PUT", { object: results[0].object })).ok).toBe(true);
    await page.goto(`${url}/apps/test/settings`);
    await page.getByRole("button", { name: "Review" }).click();
    await dialog().getByText("From Parse").first().waitFor();
    await shot("unsigned");
    await dialog().getByRole("checkbox", { name: "From Parse" }).click();
    await dialog().getByRole("button", { name: "Use the ones chosen" }).click();
    await expect.poll(() => dialog().count()).toBe(0);
    await page.goto(`${url}/apps/test/views`);
    await page.getByRole("link", { name: "From Parse" }).first().waitFor();
    await page.getByRole("link", { name: "Shared view" }).first().waitFor();
    await context.close();

    await open();
    await enter("mate");
    await page.goto(`${url}/apps/test/views`);
    await page.getByRole("link", { name: "Shared view" }).first().waitFor();
    expect(await page.getByRole("button", { name: "New view" }).count()).toBe(0);
    await page.goto(`${url}/apps/test/settings`);
    await page.getByText("cannot change them").waitFor();
    await page.goto(`${url}/apps/test/browser/Supplier`);
    await page.getByRole("columnheader", { name: "country" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Hide country" }).click();
    await expect.poll(() => page.getByRole("columnheader", { name: "country" }).count()).toBe(0);
    await context.close();

    // Another browser of the same operator has its columns, and the others do not.
    await open();
    await enter("mate");
    await page.goto(`${url}/apps`);
    await page.getByRole("link", { name: /Shop test/ }).first().waitFor();
    await shot("app-colours");
    await page.goto(`${url}/apps/test/browser/Supplier`);
    await page.getByRole("columnheader", { name: "name" }).waitFor();
    await expect.poll(() => page.getByRole("columnheader", { name: "country" }).count()).toBe(0);
    await context.close();
    await open();
    await enter("viewer");
    await page.goto(`${url}/apps/test/browser/Supplier`);
    await page.getByRole("columnheader", { name: "country" }).waitFor();
    await page.goto(`${url}/apps/test/views`);
    await page.getByRole("link", { name: "Shared view" }).first().waitFor();
    const colour = () => page.evaluate(() => [document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content, getComputedStyle(document.body).backgroundColor]);
    const [meta, body] = await colour();
    expect(meta).toBe(body);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(async () => (await colour())[0]).not.toBe(meta);
  });

  it.runIf(inject("withAssistant"))("asks the model with the names of the classes, and none of their rows", async () => {
    await go("assistant");
    await page.getByLabel("Your question").fill("How do I list suppliers?");
    await page.getByRole("button", { name: "Ask" }).click();
    const said = page.locator(".talk__text").last();
    await said.getByText("I was told").waitFor();
    const told = await said.innerText();
    expect(told).toContain("Supplier(");
    expect(told).toContain("Product(");
    expect(told).toContain("How do I list suppliers?");
    for (const secret of ["Aceros del Norte", "Desk lamp", "welcome", masterKey]) expect(told).not.toContain(secret);
    await shot("assistant");
  });

  it.runIf(inject("withAssistant"))("changes nothing the operator has not accepted, whatever the model asks for", async () => {
    await open();
    await enter();
    const tags = async () => (await zenith("/classes/Tag?count=1&limit=0")).count;
    const ask = async () => {
      await page.goto(`${url}/apps/test/assistant`);
      await page.getByText("goes to the model provider").waitFor();
      await page.getByLabel("Your question").fill("Tidy up the tags");
      await page.getByRole("button", { name: "Ask" }).click();
      await page.getByRole("heading", { name: "Delete 5 rows of Tag" }).waitFor();
    };
    await ask();
    await shot("agent");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Decline" }).click();
    await page.getByText("declined this change").waitFor();
    expect(await tags()).toBe(5);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await ask();
    await shot("agent-390-dark");
    await page.getByRole("button", { name: "Delete 5 rows of Tag" }).click();
    await page.locator(".change").getByText("Done", { exact: true }).waitFor();
    expect(await tags()).toBe(0);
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
    for (const path of ["cloud/schedules", "logs", "config", "console", "security", "health", "pieces", "keys", "automation", "engine/migrations", "customers", "views"]) {
      await page.goto(`${url}/apps/Shop/${path}`);
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.waitForTimeout(600);
      await fits();
      await shot(name(path.split("/")[0]!));
    }
  });
});
