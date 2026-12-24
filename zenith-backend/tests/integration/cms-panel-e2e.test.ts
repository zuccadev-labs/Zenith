/**
 * What the CMS panel does, through a real HTTP server with MongoDB and the real engine-auth: the page (no app header,
 * its own policy), sign-in, what the editor may do, a file uploaded and opened to readers, search, and a preview link
 * opened without an account.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=…/bin/engine-auth ZUTOOL_LIB_DIR=…/features
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { invalidateRoleCaches } from "../../src/security/roles.ts";
import { AUD, BIN, EngineAuth, LIB_DIR, PASSWORD } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

Deno.test({
  name: "e2e cms panel: page, sign-in, file, publish, search and preview link",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const appId = `cmsp${Date.now()}`;
    const [ea, client] = await Promise.all([
      EngineAuth.start(),
      new MongoClient(`${MONGO}/?directConnection=true`).connect(),
    ]);
    const { engine, handler } = await createZenithApp({
      appId,
      masterKey: crypto.randomUUID() + crypto.randomUUID(),
      serverURL: "http://localhost:1/parse",
      port: 1,
      databaseURI: `${MONGO}/${appId}?directConnection=true`,
      features: { cms: true },
      cms: { panel: true },
      engineAuth: {
        clientId: "zenith",
        audience: AUD,
        libDir: LIB_DIR,
        issuer: ea.url,
        sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
      },
    } as any);
    const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, (req, info) => {
      (req as any).__socketAddr = info.remoteAddr;
      return handler!(req);
    });
    const base = `http://127.0.0.1:${server.addr.port}`;
    let token = "";
    const call = async (method: string, path: string, body?: unknown, status = 200) => {
      const raw = body instanceof Uint8Array;
      const r = await fetch(base + path, {
        method,
        headers: {
          "Zen-Application-Id": appId,
          ...(token ? { "Zen-Session-Token": token } : {}),
          "content-type": raw ? "image/png" : "application/json",
        },
        body: body === undefined ? undefined : raw ? body as BodyInit : JSON.stringify(body),
      });
      const text = await r.text();
      assertEquals(r.status, status, `${method} ${path}: ${text}`);
      return text ? JSON.parse(text) : null;
    };
    try {
      const page = await fetch(`${base}/zen/cms/panel`);
      assertEquals(page.status, 200);
      assert((await page.text()).includes(`data-app="${appId}"`));
      const csp = page.headers.get("content-security-policy") ?? "";
      assert(csp.includes("script-src 'sha256-") && !csp.includes("sandbox"), csp);
      assertEquals(page.headers.get("x-frame-options"), "DENY");

      const name = `edit${Date.now()}`;
      await call("POST", "/users", {
        username: name,
        password: PASSWORD,
        email: `${name}@example.test`,
      }, 201);
      const db = (engine as any).db;
      const signIn = async () => {
        const s = await call("POST", "/login", { username: name, password: PASSWORD });
        token = s.sessionToken;
        return await call("GET", "/zen/cms/me");
      };
      assertEquals((await signIn()).read, false, "an account without the permission edits nothing");
      const id = (await db.find("_User", { username: name }))[0].objectId;
      await db.create("_Role", {
        name: "cms-boss",
        permissions: ["cms:*"],
        users: [{ __type: "Pointer", className: "_User", objectId: id }],
      });
      invalidateRoleCaches();
      const me = await signIn();
      assertEquals([me.username, me.userId, me.edit, me.publish, me.types], [
        name,
        id,
        true,
        true,
        true,
      ]);

      await call("POST", "/zen/cms/types", {
        name: "post",
        public: true,
        slugFrom: "title",
        fields: [{ name: "title", type: "String" }, { name: "cover", type: "File" }, {
          name: "notes",
          type: "String",
          private: true,
        }],
      }, 201);
      const file = await call("POST", "/files/foto.png", PNG, 201);
      await call("PUT", `/zen/files/${encodeURIComponent(file.name)}/acl`, {
        ACL: { "*": { read: true }, [id]: { read: true, write: true } },
      });
      const e = await call("POST", "/zen/cms/entries", {
        type: "post",
        fields: { title: "Canción", notes: "interno", cover: { __type: "File", name: file.name } },
      }, 201);
      const E = `/zen/cms/entries/${e.objectId}`;
      const link = await call("POST", `${E}/preview-link`, undefined, 201);

      token = "";
      assertEquals((await call("GET", "/zen/cms/content/post?q=cancion")).results.length, 0);
      const r = await fetch(link.url); // as whoever got the link: no headers, no account
      assertEquals(r.status, 200, link.url);
      assertEquals(r.headers.get("cache-control"), "private, no-store");
      const shown = await r.json();
      assertEquals([shown.fields.title, "notes" in shown.fields], ["Canción", false]);
      const img = await fetch(shown.fields.cover.url);
      assertEquals(new Uint8Array(await img.arrayBuffer()), PNG);

      await signIn();
      await call("POST", `${E}/publish`, { rev: e.rev });
      token = "";
      const [found] = (await call("GET", "/zen/cms/content/post?q=cancion")).results;
      assertEquals([found.objectId, "notes" in found.fields], [e.objectId, false]);
    } finally {
      await server.shutdown();
      await (engine as any).shutdown?.().catch?.(() => {});
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
      await ea.stop();
    }
  },
});
