/** The CMS editing panel: off unless asked for, its policy lets only its own script run, and who sees what. */
import { assert, assertEquals, assertMatch } from "@std/assert";
import { PANEL_CLIENT } from "../../src/traits/cms/panel-client.ts";
import { PANEL_STYLE } from "../../src/traits/cms/panel-style.ts";
import { panelPage } from "../../src/traits/cms/panel.ts";
import { ANON, as, BOSS, inTenant, NOBODY, rig, WRITER } from "./_cms_rig.ts";

const MASTER = { masterKey: true };
const sha = async (text: string) =>
  btoa(String.fromCharCode(
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  ));

const between = (text: string, open: string, close: string) => {
  const parts = text.split(open);
  assertEquals(parts.length, 2, `one ${open}`);
  return parts[1].slice(0, parts[1].indexOf(close));
};

Deno.test("cms panel - off by default, a page of its own when on", async () => {
  const get = async (r: Awaited<ReturnType<typeof rig>>) =>
    await r.dispatch(new Request("http://x/zen/cms/panel"), { appId: "a" } as never);
  const off = await get(await rig());
  assertEquals(off.status, 404);
  await off.body?.cancel();
  const on = await get(await rig(undefined, { panel: true }));
  assertEquals(on.status, 200);
  const html = await on.text();
  // What runs is exactly what the policy names, and nothing comes from outside.
  const style = between(html, "<style>", "</style>");
  const script = between(html, "<script>", "</script>");
  assertEquals([script, style], [PANEL_CLIENT, PANEL_STYLE]);
  const csp = on.headers.get("content-security-policy")!;
  assert(csp.includes(`script-src 'sha256-${await sha(script)}';`));
  assert(csp.includes(`style-src 'sha256-${await sha(style)}';`));
  for (const d of ["default-src 'none'", "connect-src 'self'", "frame-ancestors 'none'"]) {
    assert(csp.includes(d), d);
  }
  assert(!csp.includes("unsafe"));
  assertEquals(html.match(/(?:src|href)=/g), null);
});

Deno.test("cms panel - the app id cannot break out of the page, and the script writes no HTML", async () => {
  const html = await (await panelPage(`"><script>alert(1)</script>`)).text();
  assertEquals(html.toLowerCase().split("<script").length - 1, 1);
  assert(
    !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(
      PANEL_CLIENT,
    ),
  );
  assertMatch(PANEL_CLIENT, /textContent/);
  new Function(PANEL_CLIENT); // it parses
  assert(!html.includes("data-passkeys"), "no passkey button unless the app has them");
  assert((await (await panelPage("a", true)).text()).includes('data-app="a" data-passkeys="on"'));
});

Deno.test("cms me - what each editor can do, and the customers they can read", async () => {
  const r = await rig();
  const me = async (who: Record<string, unknown>, headers = {}) => {
    const { status, body } = await r.call(who, "GET", "/zen/cms/me", undefined, headers);
    return status === 200
      ? [body.read, body.edit, body.publish, body.types, body.places.map((p: any) => p.tenantId)]
      : status;
  };
  assertEquals(await me(BOSS), [true, true, true, true, [null]]);
  assertEquals(await me(WRITER), [true, true, false, false, [null]]);
  assertEquals(await me(NOBODY), [false, false, false, false, []]);
  assertEquals(await me(ANON), 401);
  for (const [t, name] of [["acme", "Acme"], ["beta", "Beta"], ["gone", "Gone"]]) {
    await r.call(MASTER, "POST", "/tenants", { tenantId: t, name });
    await r.call(MASTER, "POST", `/tenants/${t}/members`, {
      userId: "eva",
      role: t === "beta" ? "viewer" : "editor",
    });
  }
  await r.db.update("_Tenant", { tenantId: "gone" }, { status: "suspended" });
  const eva = as("eva");
  assertEquals(await me(eva), [false, false, false, false, ["acme"]], "only where the role reads");
  assertEquals(await me(eva, inTenant("acme")), [true, true, false, false, ["acme"]]);
  assertEquals(await me(eva, inTenant("beta")), [false, false, false, false, ["acme"]]);
  assertEquals(await me(eva, inTenant("nope")), 403);
});
