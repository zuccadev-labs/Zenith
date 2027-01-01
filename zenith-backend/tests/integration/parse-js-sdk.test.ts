/**
 * Parse's own SDK for JavaScript (`npm:parse`), unchanged, against an app over HTTP with MongoDB and the real engine-auth:
 * what an application that comes from Parse Server calls.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=… deno test -A --unstable-kv \
 *     --lock=tests/integration/parse-js-sdk.lock tests/integration/parse-js-sdk.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";
import { serve } from "./_ws.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
/** Not a literal in the import: its dependencies stay out of the engine's deno.lock, in parse-js-sdk.lock. */
const PARSE = "npm:parse@8.7.2/node";
const PASSWORD = "otra frase larga para zenith";
// deno-lint-ignore no-explicit-any
type Any = any;

/** The Parse code a call is refused with. */
const code = (p: Promise<unknown>): Promise<number | string> =>
  p.then(() => "not refused", (e) => e?.code ?? String(e));

Deno.test({
  name: "Parse's JS SDK: users, objects, queries, files, config, Cloud Code and LiveQuery",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async (t) => {
    const { default: Parse } = await import(PARSE) as { default: Any };
    const ea = await EngineAuth.start();
    const appId = `sdk${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    let app: Any;
    // The address is in the file URLs, so the port comes before the app.
    const srv = serve((req, info) => {
      (req as Any).__socketAddr = info.remoteAddr;
      return app.handler(req);
    });
    const base = `http://127.0.0.1:${srv.port}`;
    app = await createZenithApp({
      appId,
      masterKey,
      serverURL: base,
      port: srv.port,
      databaseURI: `${MONGO}/${appId}?directConnection=true`,
      features: {},
      rateLimit: { requestsPerMinute: 1000 },
      engineAuth: {
        issuer: ea.url,
        clientId: "zenith",
        audience: AUD,
        libDir: LIB_DIR,
        sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
      },
    } as Any, {
      cloud: (Zen: Any) => {
        Zen.Cloud.define("hello", (r: Any) => `hello ${r.params.name}, ${r.user?.id ?? "nobody"}`, {
          requireUser: true,
        });
        Zen.Cloud.define("made", (_r: Any, response: Any) => {
          response.status(201).header("Location", "/orders/7").header("X-Total", "3");
          return { id: 7 };
        }, { requireUser: true });
        Zen.Cloud.define("twice", () => "ok", {
          requireUser: true,
          rateLimit: { requestCount: 2, requestTimeWindow: 3_600_000, zone: "user" },
        });
        Zen.Cloud.beforeSave("Post", (r: Any) => {
          if (r.object.title === "forbidden") throw new Error("not that title");
        });
      },
    } as Any);

    Parse.initialize(appId, undefined, masterKey);
    Parse.serverURL = base;
    Parse.liveQueryServerURL = `ws://127.0.0.1:${srv.port}/livequery?appId=${appId}`;
    const master = { useMasterKey: true };
    const as = (u: Any) => ({ sessionToken: u.getSessionToken() });
    let ana: Any, bob: Any;
    try {
      await t.step("users: signUp, logIn, verifyPassword, become and logOut", async () => {
        const signUp = (name: string) =>
          new Parse.User({ username: name, email: `${name}@example.test`, password: PASSWORD })
            .signUp();
        bob = await signUp("bob");
        ana = await signUp("ana");
        assert(ana.id && ana.getSessionToken());
        assertEquals((await Parse.User.logIn("ana", PASSWORD)).id, ana.id);
        assertEquals(await code(Parse.User.logIn("ana", "wrong")), 101);
        assertEquals((await Parse.User.verifyPassword("ana", PASSWORD)).objectId, ana.id);
        assertEquals(await code(Parse.User.verifyPassword("ana", "wrong")), 101);
        const again = await Parse.User.logIn("ana", PASSWORD);
        const token = again.getSessionToken();
        assertEquals((await Parse.User.me(token)).id, ana.id);
        await Parse.User.logOut({ sessionToken: token }).catch(() => {});
      });

      await t.step("sessions: each user lists their own, without what is secret", async () => {
        const mine = await new Parse.Query("_Session").withCount().find(as(ana));
        assertEquals(mine.count, mine.results.length);
        assert(mine.count >= 2, "the sign-up and a logIn");
        for (const s of mine.results) {
          assertEquals(s.get("user").id, ana.id);
          assertEquals(
            Object.keys(s.toJSON()).sort(),
            [
              ...["createdAt", "createdWith", "expiresAt", "objectId", "restricted", "updatedAt"],
              ...["installationId", "user"],
            ].sort(),
          );
        }
        const others = new Parse.Query("_Session").equalTo("user", bob);
        assertEquals((await others.find(as(ana))).length, 0);
        assertEquals((await others.find(as(bob))).length, 1);
        assertEquals((await new Parse.Query("_Session").limit(1).find(as(ana))).length, 1);
        const secret = new Parse.Query("_Session").exists("tokenHash");
        assertEquals((await secret.find(as(ana))).length, 0);
        assertEquals(await code(new Parse.Query("_Session").find()), 119);
        const get = (headers: Record<string, string>) =>
          fetch(`${base}/sessions`, { headers: { "X-Parse-Application-Id": appId, ...headers } });
        const rest = await get({ "X-Parse-Session-Token": bob.getSessionToken() });
        assertEquals((await rest.json()).results.length, 1);
        const nobody = await get({});
        await nobody.body?.cancel();
        assertEquals(nobody.status >= 400, true);

        const one = async (method: string, id: string, token: string) => {
          const r = await fetch(`${base}/sessions/${id}`, {
            method,
            headers: { "X-Parse-Application-Id": appId, "X-Parse-Session-Token": token },
          });
          const body = await r.json();
          return [r.status, body.code ?? body.objectId, "tokenHash" in body];
        };
        const again = await Parse.User.logIn("bob", PASSWORD);
        const [other] = await new Parse.Query("_Session").descending("createdAt").find(as(again));
        const bobs = bob.getSessionToken(), anas = ana.getSessionToken();
        assertEquals(await one("GET", other.id, bobs), [200, other.id, false]);
        assertEquals(
          await one("GET", "me", bobs).then((r) => r[0]),
          200,
          "/sessions/me is its own",
        );
        for (const method of ["GET", "DELETE"]) {
          assertEquals(
            await one(method, other.id, anas),
            [404, 101, false],
            `${method}: not ana's`,
          );
        }
        assertEquals((await Parse.User.me(again.getSessionToken())).id, bob.id);
        assertEquals((await one("DELETE", other.id, bobs))[0], 200);
        assertEquals(await code(Parse.User.me(again.getSessionToken())), 209, "its token ended");
        assertEquals((await Parse.User.me(bobs)).id, bob.id);
      });

      await t.step("schema: a class, its permissions and an index", async () => {
        const s = new Parse.Schema("Post");
        s.addString("title").addNumber("likes").addArray("tags").addDate("due").addBoolean("open")
          .addPointer("author", "_User").addRelation("readers", "_User").addFile("cover")
          .addGeoPoint("place").addPointer("parent", "Post").addObject("meta");
        s.addIndex("by_title", { title: 1 });
        s.setCLP({
          find: { "*": true },
          get: { "*": true },
          count: { "*": true },
          create: { requiresAuthentication: true },
          update: { requiresAuthentication: true },
          delete: { requiresAuthentication: true },
          addField: {},
        });
        await s.save(master);
        const schemas = async (body: unknown, key = masterKey) => {
          const res = await fetch(`${base}/schemas`, {
            method: "POST",
            headers: { "X-Parse-Application-Id": appId, "X-Parse-Master-Key": key },
            body: JSON.stringify(body),
          });
          return [res.status, await res.json()] as [number, Any];
        };
        const named = { className: "Named", fields: { n: { type: "Number" } } };
        const [ok, schema] = await schemas(named);
        assertEquals([ok, schema.className, schema.fields.n], [200, "Named", { type: "Number" }]);
        assertEquals((await schemas(named))[1].code, 103);
        assertEquals((await schemas({ fields: {} }))[1].code, 135);
        assertEquals((await schemas({ className: "Other" }, "wrong"))[0], 401);
        assertEquals(
          (await new Parse.Schema("Post").get(master)).fields.author.targetClass,
          "_User",
        );
      });

      const post = (title: string, more = {}) => {
        const p = new Parse.Object("Post", { title, likes: 0, author: ana, ...more });
        const acl = new Parse.ACL(ana);
        acl.setPublicReadAccess(true);
        p.setACL(acl);
        return p;
      };

      await t.step(
        "objects: every type goes and comes back, and the atomic operations",
        async () => {
          const due = new Date("2027-01-02T03:04:05.678Z");
          const p = await post("first", {
            due,
            tags: ["a"],
            open: true,
            place: new Parse.GeoPoint(40, -3),
            meta: { deep: { n: 1 } },
          }).save(null, as(ana));
          p.increment("likes", 2);
          p.addUnique("tags", "a");
          p.addUnique("tags", "b");
          await p.save(null, as(ana));
          const read = await new Parse.Query("Post").include("author").get(p.id);
          assertEquals(read.get("likes"), 2);
          assertEquals(read.get("tags"), ["a", "b"]);
          assertEquals(read.get("due").getTime(), due.getTime());
          assertEquals(read.get("place").latitude, 40);
          assertEquals(read.get("meta"), { deep: { n: 1 } });
          assertEquals(read.get("author").id, ana.id);
          assert(read.createdAt instanceof Date && read.getACL().getPublicReadAccess());
          read.unset("open");
          await read.save(null, as(ana));
          assertEquals((await new Parse.Query("Post").get(p.id)).has("open"), false);

          // Into an Object field: only that part is written, so many at once all count.
          await Promise.all(Array.from({ length: 10 }, () => {
            const same = Parse.Object.extend("Post").createWithoutData(p.id);
            same.increment("meta.deep.n");
            return same.save(null, as(ana));
          }));
          const part = Parse.Object.extend("Post").createWithoutData(p.id);
          part.set("meta.seen", true);
          part.unset("meta.none");
          await part.save(null, as(ana));
          assertEquals((await new Parse.Query("Post").get(p.id)).get("meta"), {
            deep: { n: 11 },
            seen: true,
          });
          const put = async (body: unknown) => {
            const r = await fetch(`${base}/classes/Post/${p.id}`, {
              method: "PUT",
              headers: {
                "X-Parse-Application-Id": appId,
                "X-Parse-Session-Token": ana.getSessionToken(),
              },
              body: JSON.stringify(body),
            });
            return (await r.json()).code;
          };
          assertEquals(await put({ "title.x": 1 }), 111, "title is not an Object");
          assertEquals(await put({ "meta.deep.n.x": 1 }), 111);
          for (
            const bad of [
              "ACL.*",
              "ACL.x",
              "tenantId.x",
              "createdAt.x",
              "meta.__proto__.x",
              "meta.",
            ]
          ) {
            assertEquals(await put({ [bad]: 1 }), 105, bad);
          }
          assertEquals(await put({ meta: {}, "meta.x": 1 }), 105, "which one is the last?");

          assertEquals(
            await code(p.save({ title: "bob's" }, as(bob))),
            101,
            "bob may not write it",
          );
          p.revert();
          assertEquals(await code(post("nobody").save(null, { sessionToken: undefined })), 101);
          assertEquals(await code(post("forbidden").save(null, as(ana))), 142);
          assertEquals(await code(post("x", { likes: "many" }).save(null, as(ana))), 111);

          p.relation("readers").add(bob);
          await p.save(null, as(ana));
          assertEquals(
            (await p.relation("readers").query().find(master)).map((u: Any) => u.id),
            [bob.id],
          );
        },
      );

      await t.step("queries: conditions, subqueries, paging, counts and plans", async () => {
        const parent = await new Parse.Query("Post").equalTo("title", "first").first();
        await Parse.Object.saveAll(
          Array.from({ length: 5 }, (_, i) => post(`n${i}`, { likes: i * 10, parent })),
          as(ana),
        );
        const q = () => new Parse.Query("Post");
        const titles = async (query: Any, o?: Any) =>
          (await query.find(o)).map((x: Any) => x.get("title"));
        assertEquals(
          await titles(q().greaterThan("likes", 10).descending("likes").limit(2)),
          ["n4", "n3"],
        );
        assertEquals(await titles(q().startsWith("title", "n").ascending("title").skip(3)), [
          "n3",
          "n4",
        ]);
        assertEquals(await titles(q().containedIn("title", ["n1", "zz"])), ["n1"]);
        assertEquals(await titles(q().matches("title", /^N2$/i)), ["n2"]);
        assertEquals(await titles(q().doesNotExist("parent")), ["first"]);
        assertEquals(
          await titles(
            Parse.Query.or(q().equalTo("title", "n0"), q().equalTo("likes", 40))
              .ascending("title"),
          ),
          ["n0", "n4"],
        );
        assertEquals(
          (await titles(q().matchesQuery("parent", q().equalTo("title", "first")))).length,
          5,
        );
        // The two posts with most likes, and the posts about them: the subquery keeps its order and its limit.
        const top = q().descending("likes").limit(2).select("title").include("author");
        assertEquals(
          await titles(q().matchesKeyInQuery("title", "title", top).ascending("title")),
          [
            "n3",
            "n4",
          ],
        );
        assertEquals(
          (await titles(q().doesNotMatchKeyInQuery("title", "title", top))).length,
          4,
        );
        await Parse.Object.saveAll([
          post("t1", { tags: ["madera roble", "metal", "a.b"] }),
          post("t2", { tags: ["madera pino"] }),
        ], as(ana));
        const starts = (...p: string[]) => titles(q().containsAllStartingWith("tags", p));
        assertEquals(await starts("mad", "met"), ["t1"]);
        assertEquals(await starts("a."), ["t1"], "the text is literal");
        assertEquals((await starts("mad")).length, 2);
        const when = (op: string, text: unknown) => {
          const w = q().startsWith("title", "t");
          w._addCondition("createdAt", op, { $relativeTime: text });
          return titles(w);
        };
        assertEquals((await when("$gt", "1 hour ago")).length, 2);
        assertEquals(await when("$gt", "in 2 days 3 hours"), []);
        assertEquals((await when("$lte", "in 1 min")).length, 2);
        assertEquals(await code(when("$gt", "yesterday")), 107);
        assertEquals(await code(when("$eq", "now")), 107);
        await Parse.Object.destroyAll(await q().startsWith("title", "t").find(), as(ana));
        assertEquals(
          await titles(q().near("place", new Parse.GeoPoint(41, -3)).limit(1)),
          ["first"],
        );
        assertEquals(await q().equalTo("parent", parent).count(), 5);
        const page = await q().withCount().limit(1).find();
        assertEquals([page.results.length, page.count], [1, 6]);
        const some = await q().equalTo("title", "n1").select("title").first();
        assertEquals([some.get("title"), some.get("likes")], ["n1", undefined]);
        let seen = 0;
        await q().each(() => void seen++);
        assertEquals(seen, 6);
        assertEquals((await q().distinct("likes")).sort((a: number, b: number) => a - b), [
          0,
          2,
          10,
          20,
          30,
          40,
        ]);
        const [sum] = await q().aggregate([
          { $match: { title: { $regex: "^n" } } },
          { $group: { _id: null, total: { $sum: "$likes" } } },
        ]);
        assertEquals(sum.total, 100);
        assertEquals(await titles(q().equalTo("title", "n1").hint("by_title"), master), ["n1"]);
        assertEquals(
          await titles(q().equalTo("title", "n1").readPreference("SECONDARY")),
          [
            "n1",
          ],
        );
        assertEquals(await code(q().readPreference("ELSEWHERE").find()), 102);
        const plan = await q().equalTo("title", "n1").explain().find(master);
        assert(JSON.stringify(plan).includes("by_title"));
        assertEquals(await code(q().equalTo("title", "n1").explain().find()), 119);

        const gone = await q().startsWith("title", "n").find();
        await Parse.Object.destroyAll(gone, as(ana));
        assertEquals(await q().count(), 1);
        assertEquals(await code(q().get(gone[0].id)), 101);
      });

      await t.step("roles: a member reads what the role may", async () => {
        const role = new Parse.Role("editors", new Parse.ACL());
        role.getUsers().add(bob);
        await role.save(null, master);
        const acl = new Parse.ACL();
        acl.setRoleReadAccess("editors", true);
        const secret = await new Parse.Object("Post", { title: "secret" }).setACL(acl)
          .save(null, master);
        assertEquals((await new Parse.Query("Post").get(secret.id, as(bob))).id, secret.id);
        assertEquals(await code(new Parse.Query("Post").get(secret.id, as(ana))), 101);
      });

      await t.step("files, config and Cloud Code", async () => {
        const file = new Parse.File("note.txt", { base64: btoa("hi there") }, "text/plain");
        await file.save(as(ana));
        assertEquals(await (await fetch(file.url())).text(), "hi there");
        const tagged = new Parse.File("ñ.txt", { base64: btoa("x") }, "text/plain", {
          from: "añil",
        }, {
          kind: "note",
        });
        await tagged.save(as(ana));
        const list = await fetch(`${base}/zen/files`, {
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Session-Token": ana.getSessionToken(),
          },
        });
        const [newest] = (await list.json()).results;
        assertEquals([newest.metadata, newest.tags], [{ from: "añil" }, { kind: "note" }]);
        const metadata = async (name: string, headers = {}) => {
          const res = await fetch(
            `${base}/files/${appId}/metadata/${encodeURIComponent(name)}`,
            { headers: { "X-Parse-Application-Id": appId, ...headers } },
          );
          return [res.status, await res.json()];
        };
        assertEquals(
          await metadata(tagged.name(), { "X-Parse-Session-Token": ana.getSessionToken() }),
          [
            200,
            { metadata: { from: "añil" } },
          ],
        );
        assertEquals(await metadata(tagged.name()), [200, {}], "ana's file says nothing to others");
        assertEquals(await metadata("none.txt"), [200, {}]);
        const p = await post("with file", { cover: file }).save(null, as(ana));
        const cover = async (o: Any) =>
          (await new Parse.Query("Post").get(p.id, o)).get("cover").url();
        assertEquals(await cover(as(bob)), undefined, "ana's file: bob gets no address to open it");
        assertEquals(await (await fetch(await cover(as(ana)))).text(), "hi there");

        await Parse.Config.save({ welcome: "hi", hidden: 1 }, { hidden: true });
        const config = await Parse.Config.get();
        assertEquals([config.get("welcome"), config.get("hidden")], ["hi", undefined]);

        assertEquals(
          await Parse.Cloud.run("hello", { name: "ana" }, as(ana)),
          `hello ana, ${ana.id}`,
        );
        assertEquals(await Parse.Analytics.track("AppOpened", { from: "push" }), {});
        assertEquals(await Parse.Cloud.run("made", {}, as(ana)), { id: 7 });
        const made = await fetch(`${base}/functions/made`, {
          method: "POST",
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Session-Token": ana.getSessionToken(),
          },
          body: "{}",
        });
        assertEquals([made.status, await made.json()], [201, { result: { id: 7 } }]);
        assertEquals([made.headers.get("location"), made.headers.get("x-total")], [
          "/orders/7",
          "3",
        ]);
        for (const want of ["ok", "ok"]) {
          assertEquals(await Parse.Cloud.run("twice", {}, as(ana)), want);
        }
        assertEquals(await code(Parse.Cloud.run("twice", {}, as(ana))), 155);
        const over = await fetch(`${base}/functions/twice`, {
          method: "POST",
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Session-Token": ana.getSessionToken(),
          },
          body: "{}",
        });
        assertEquals([over.status, (await over.json()).code], [429, 155]);
        assertEquals(await Parse.Cloud.run("twice", {}, as(bob)), "ok");
        // Parse answers 141: here a function that does not exist looks like one the caller may not run.
        assertEquals(await code(Parse.Cloud.run("missing", {}, as(ana))), 119);
      });

      await t.step("LiveQuery: each user hears what they may read", async () => {
        const q = new Parse.Query("Post").startsWith("title", "live");
        const sub = await q.subscribe(ana.getSessionToken());
        const heard: string[] = [];
        for (const e of ["create", "update", "leave", "delete"]) {
          sub.on(e, (o: Any) => heard.push(`${e} ${o.get("title")}`));
        }
        const onLikes = await new Parse.Query("Post").startsWith("title", "live").watch("likes")
          .subscribe(ana.getSessionToken());
        const watched: number[] = [];
        onLikes.on("update", (o: Any) => watched.push(o.get("likes")));
        const until = async (n: number) => {
          for (let i = 0; i < 100 && heard.length < n; i++) {
            await new Promise((r) => setTimeout(r, 100));
          }
        };
        const p = await post("live 1").save(null, as(ana));
        await until(1);
        await p.save({ title: "live 2" }, as(ana));
        await until(2);
        await p.save({ likes: 7 }, as(ana));
        await until(3);
        const own = new Parse.Object("Post", { title: "live, bob's" });
        own.setACL(new Parse.ACL(bob));
        await own.save(null, as(bob));
        await p.destroy(as(ana));
        await until(4);
        assertEquals(heard, ["create live 1", "update live 2", "update live 2", "delete live 2"]);
        assertEquals(watched, [7], "not told of the title");
        await sub.unsubscribe();
        (await Parse.CoreManager.getLiveQueryController().getDefaultLiveQueryClient()).close();
      });
    } finally {
      await srv.server.shutdown().catch(() => {});
      await dropApp(client, appId, app);
      await client.close();
      await ea.stop();
    }
  },
});
