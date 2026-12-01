/**
 * The business routes opened to users in a real app, against MongoDB and the real engine-auth: collaboration and
 * timeline follow the CLP and ACL of the record they hang off (the schema trait and the CRUD rules, not a fake),
 * views are their owner's, blog drafts their author's, and E2EE keys are public keys the client uploads.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=…
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PASSWORD = "otra frase larga para zenith";

Deno.test({
  name:
    "business routes for users: collaboration, timeline, views, blog, E2EE keys, search, csv, graphql, tags and forum",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `biz${Date.now()}`;
    try {
      const master = crypto.randomUUID() + crypto.randomUUID();
      const { handler } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { e2ee_media: true },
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
      const ana = await signup("ana"), bob = await signup("bob");

      // Records: a Project only ana reads, a public Project, and a class whose CLP closes `get`.
      for (const [cls, clp] of [["Project", {}], ["Vault", { get: {}, find: {} }]] as const) {
        assertEquals(
          (await call("POST", `/schemas/${cls}`, {
            master: true,
            body: { fields: { name: { type: "String" } }, clp },
          })).status,
          200,
        );
      }
      const mine =
        (await call("POST", "/classes/Project", { token: ana.token, body: { name: "a" } }))
          .body.objectId;
      const open = (await call("POST", "/classes/Project", {
        token: ana.token,
        body: { name: "b", ACL: { "*": { read: true } } },
      })).body.objectId;
      const vault = (await call("POST", "/classes/Vault", { master: true, body: { name: "v" } }))
        .body.objectId;

      // ── collaboration and timeline ────────────────────────────────────────────
      const note = await call("POST", "/zen/notes", {
        token: ana.token,
        body: { title: "n", targetClassName: "Project", targetId: mine },
      });
      assertEquals(note.status, 201, JSON.stringify(note.body));
      assertEquals(note.body.author.objectId, ana.id);
      assertEquals(
        (await call("GET", `/zen/notes/Project/${mine}`, { token: bob.token })).status,
        404,
      );
      assertEquals(
        (await call("GET", `/zen/timeline/Project/${mine}`, { token: bob.token })).status,
        404,
      );
      assertEquals(
        (await call("POST", "/zen/comments", {
          token: ana.token,
          body: { body: "x", targetClassName: "Vault", targetId: vault },
        })).status,
        404,
        "a class whose CLP closes get",
      );
      // A trait's own collection (Note, here) is not a target either: its CLP is closed.
      assertEquals(
        (await call("GET", `/zen/comments/Note/${note.body.objectId}`, { token: ana.token }))
          .status,
        404,
      );
      const c = await call("POST", "/zen/comments", {
        token: bob.token,
        body: { body: "hola", targetClassName: "Project", targetId: open },
      });
      assertEquals(c.status, 201);
      assertEquals(
        (await call("PUT", `/zen/comments/${c.body.objectId}`, {
          token: ana.token,
          body: { body: "x" },
        })).status,
        403,
      );
      const tl = await call("GET", `/zen/timeline/Project/${open}`, { token: ana.token });
      assertEquals(tl.body.results.map((x: any) => x._timelineType), ["Comment"]);

      // ── views ─────────────────────────────────────────────────────────────────
      const view = await call("POST", "/zen/views", {
        token: ana.token,
        body: { name: "v", objectType: "Project", sorts: [{ fieldName: "name" }] },
      });
      assertEquals(view.status, 201);
      assertEquals(view.body.owner.objectId, ana.id);
      assertEquals(
        (await call("GET", `/zen/views/${view.body.objectId}`, { token: bob.token })).status,
        404,
      );

      // ── blog ──────────────────────────────────────────────────────────────────
      await call("POST", "/zen/blog/posts", { token: ana.token, body: { title: "borrador" } });
      await call("POST", "/zen/blog/posts", {
        token: ana.token,
        body: { title: "publicado", status: "published" },
      });
      const posts = await call("GET", "/zen/blog/posts", { token: bob.token });
      assertEquals(posts.body.results.map((p: any) => p.title), ["publicado"]);

      // ── E2EE keys ─────────────────────────────────────────────────────────────
      const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
        "deriveBits",
      ]) as CryptoKeyPair;
      const spki = btoa(
        String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey))),
      );
      const up = await call("POST", "/e2ee/keys", {
        token: ana.token,
        body: { publicKey: spki, algorithm: "ECDH-P256", deviceId: "web" },
      });
      assertEquals(up.status, 201, JSON.stringify(up.body));
      const got = await call("GET", `/e2ee/keys/${ana.id}`, { token: bob.token });
      assertEquals(got.body.publicKey, spki);
      const stored = await client.db(appId).collection("_E2EEKey").findOne({ userId: ana.id });
      assert(stored && !("privateKey" in stored) && stored.status === "active");

      // ── search, csv export and graphql: through the CRUD, as /classes ─────────
      const searched = async (token: string, q: string) =>
        (await call("GET", `/zen/search?types=Project,Vault&q=${q}`, { token })).body.results
          .map((r: any) => r.objectId).sort();
      assertEquals(await searched(bob.token, ""), [open], "bob reads only the public project");
      assertEquals(await searched(ana.token, ""), [mine, open].sort());
      assertEquals(await searched(ana.token, "B"), [open], "case-insensitive $regex in MongoDB");
      const csv = await handler!(
        Object.assign(
          new Request(`http://zenith.test/zen/csv/export/Project?fields=name`, {
            headers: { "X-Parse-Application-Id": appId, "X-Parse-Session-Token": bob.token },
          }),
          { __socketAddr: { hostname: "198.51.100.41" } },
        ),
      );
      assertEquals((await csv.text()).trim().split("\n"), ["name", "b"]);
      const gql = await call("POST", "/graphql", {
        token: bob.token,
        body: { query: `{ find(className: "Project") { results } }` },
      });
      assertEquals(gql.body.data.find.results.map((r: any) => r.objectId), [open]);
      const gqlVault = await call("POST", "/graphql", {
        token: bob.token,
        body: { query: `{ find(className: "Vault") { results } }` },
      });
      assertEquals(gqlVault.body.errors[0].extensions.code, 119, "CLP find closed");

      // ── tags ──────────────────────────────────────────────────────────────────
      const tag = await call("POST", "/zen/tags", { token: ana.token, body: { name: "mine" } });
      assertEquals(tag.body.scope, "personal");
      assertEquals(
        (await call("POST", `/zen/tags/${tag.body.objectId}/assign`, {
          token: ana.token,
          body: { targetClassName: "Project", targetId: mine },
        })).status,
        201,
      );
      assertEquals(
        (await call("GET", `/zen/tags/record/Project/${mine}`, { token: bob.token })).status,
        404,
      );
      assertEquals((await call("GET", "/zen/tags", { token: bob.token })).body.results, []);

      // ── premium posts and private categories ─────────────────────────────────
      const premium = await call("POST", "/zen/blog/posts", {
        token: ana.token,
        body: { title: "premium", status: "published", body: { t: 1 } },
      });
      await call("PUT", `/zen/blog/posts/${premium.body.objectId}`, {
        master: true,
        body: { isPremium: true },
      });
      assertEquals(
        (await call("GET", "/zen/blog/posts/premium", { token: bob.token })).body.locked,
        true,
      );
      await call("PUT", `/zen/blog/premium/grants/${bob.id}`, { master: true, body: {} });
      assertEquals(
        (await call("GET", "/zen/blog/posts/premium", { token: bob.token })).body.body,
        { t: 1 },
      );
      const staff = await call("POST", "/zen/forum/categories", {
        master: true,
        body: { name: "Staff", isPrivate: true },
      });
      const catIds = async (token: string) =>
        (await call("GET", "/zen/forum/categories", { token })).body.results.map((c: any) =>
          c.name
        );
      assertEquals(await catIds(bob.token), []);
      await call("POST", `/zen/forum/categories/${staff.body.objectId}/members`, {
        master: true,
        body: { userId: bob.id },
      });
      assertEquals(await catIds(bob.token), ["Staff"]);
      assertEquals(await catIds(ana.token), []);
    } finally {
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
      await ea.stop();
    }
  },
});
