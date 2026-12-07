/**
 * `/admin/apps…` and `/admin/devices…` in a real app, against MongoDB and the real engine-auth: a user given the
 * `developer` role publishes in the catalogue, a `support` user lists every computer and sends an update order, and
 * a user without those roles is refused.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=…
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PASSWORD = "otra frase larga para zenith";
const SHA = "c".repeat(64);

Deno.test({
  name: "admin: the apps catalogue and every user's computers through /admin, by permission",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `adm${Date.now()}`;
    const log = console.log;
    console.log = () => {}; // the admin audit lines
    try {
      const master = crypto.randomUUID() + crypto.randomUUID();
      const { handler } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { admin: true, apps: true, devices: true },
        engineAuth: {
          issuer: ea.url,
          clientId: "zenith",
          audience: AUD,
          libDir: LIB_DIR,
          sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
        },
      } as any);
      const call = async (
        method: string,
        path: string,
        o: { body?: unknown; token?: string; master?: boolean } = {},
      ) => {
        const headers: Record<string, string> = {
          "X-Parse-Application-Id": appId,
          "content-type": "application/json",
        };
        if (o.token) headers["X-Parse-Session-Token"] = o.token;
        if (o.master) headers["X-Parse-Master-Key"] = master;
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers,
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
        });
        (req as any).__socketAddr = { hostname: o.master ? "127.0.0.1" : "198.51.100.41" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json().catch(() => null) };
      };
      const signup = async (name: string) => {
        const r = await call("POST", "/users", {
          body: { username: name, email: `${name}@example.test`, password: PASSWORD },
        });
        assertEquals(r.status, 201, JSON.stringify(r.body));
        return { id: r.body.objectId as string, token: r.body.sessionToken as string };
      };
      const give = async (role: string, userId: string) => {
        let r: any;
        for (let i = 0; i < 50 && !r; i++) {
          r = (await call(
            "GET",
            `/classes/_Role?where=${encodeURIComponent(JSON.stringify({ name: role }))}`,
            {
              master: true,
            },
          )).body?.results?.[0];
          if (!r) await new Promise((ok) => setTimeout(ok, 100)); // base roles are seeded at start
        }
        assert(r, `base role ${role}`);
        const put = await call("PUT", `/classes/_Role/${r.objectId}`, {
          master: true,
          body: {
            users: {
              __op: "AddRelation",
              objects: [{ __type: "Pointer", className: "_User", objectId: userId }],
            },
          },
        });
        assertEquals(put.status, 200, JSON.stringify(put.body));
      };
      const dev = await signup("dev"), sup = await signup("sup"), ana = await signup("ana");
      await give("developer", dev.id);
      await give("support", sup.id);

      // ── catalogue ──────────────────────────────────────────────────────────────
      const app = { appId: "engines/engine-x", name: "X", kind: "engine" };
      assertEquals(
        (await call("POST", "/admin/apps", { token: ana.token, body: app })).status,
        403,
      );
      const created = await call("POST", "/admin/apps", { token: dev.token, body: app });
      assertEquals(created.status, 201, JSON.stringify(created.body));
      assertEquals(created.body.app.createdBy, dev.id);
      const rel = await call("POST", "/admin/apps/releases", {
        token: dev.token,
        body: {
          appId: "engines/engine-x",
          version: "1.2.0",
          platform: "any",
          artifactUrl: "https://example.test/engine-x-1.2.0.tar.gz",
          sha256: SHA,
          notes: "Primera",
        },
      });
      assertEquals([rel.status, rel.body.release.status], [201, "draft"]);
      const pub = await call("PUT", `/admin/apps/releases/${rel.body.release.releaseId}`, {
        token: dev.token,
        body: {},
      });
      assertEquals(pub.body.release.status, "published");
      const list = await call("GET", "/admin/apps", { token: dev.token });
      assertEquals(list.status, 200);
      assertEquals(list.body.results[0].releases[0].version, "1.2.0");
      assertEquals((await call("GET", "/admin/apps", { token: sup.token })).status, 403);

      // ── computers ──────────────────────────────────────────────────────────────
      const reg = await call("POST", "/functions/registerDevice", {
        token: ana.token,
        body: {
          deviceId: "ana-pc-01",
          name: "PC de Ana",
          platform: "linux",
          arch: "x86_64",
          apps: [{ appId: "engines/engine-x", version: "1.0.0" }],
        },
      });
      assertEquals(reg.status, 200, JSON.stringify(reg.body));
      const deviceId = reg.body.result.device.objectId;
      assertEquals((await call("GET", "/admin/devices", { token: dev.token })).status, 403);
      const devices = await call("GET", "/admin/devices?appId=engines/engine-x", {
        token: sup.token,
      });
      assertEquals(devices.status, 200, JSON.stringify(devices.body));
      assertEquals(devices.body.total, 1);
      assertEquals(devices.body.results[0].installedVersion, "1.0.0");
      assertEquals(devices.body.results[0].owner.username, "ana");
      const order = await call("POST", `/admin/devices/${deviceId}/update`, {
        token: sup.token,
        body: { appId: "engines/engine-x" },
      });
      assertEquals(order.status, 201, JSON.stringify(order.body));
      assertEquals(order.body.targeted, 1);
      assertEquals(order.body.commands[0].status, "pending");
    } finally {
      console.log = log;
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
      await ea.stop();
    }
  },
});
