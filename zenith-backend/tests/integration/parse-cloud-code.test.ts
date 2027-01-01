/**
 * Cloud Code written for Parse Server (_parse_cloud/main.js), unchanged, with `useParse` and the real `npm:parse`:
 * functions, triggers, queries and saves inside them, against MongoDB and the real engine-auth. In production mode, where
 * the master key is not accepted over HTTP: `useMasterKey` inside Cloud Code has to work all the same.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=… deno test -A --unstable-kv \
 *     --lock=tests/integration/parse-js-sdk.lock tests/integration/parse-cloud-code.test.ts
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { useParse } from "../../src/parse/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PARSE = "npm:parse@8.7.2/node";
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "Parse Server's Cloud Code runs unchanged with useParse",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async (t) => {
    const { default: Parse } = await import(PARSE) as { default: Any };
    const ea = await EngineAuth.start();
    const appId = `pcc${Date.now()}`;
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const config = (appId: string) => ({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        masterKeyOverHttp: false,
        serverURL: "http://localhost:1",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: {},
        engineAuth: {
          issuer: ea.url,
          clientId: "zenith",
          audience: AUD,
          libDir: LIB_DIR,
          sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
        },
      } as Any);
      const app = await createZenithApp(config(appId), {
        cloud: async (Zen: Any) => {
          for (
            const [name, fields] of Object.entries({
              Movie: { name: "String", hidden: "Boolean", reviews: "Number", shown: "String" },
              Review: {
                ...{ movie: "String", stars: "Number", comment: "String", isNew: "Boolean" },
                ...{ dirty: "Array", before: "Number", remove: "String" },
              },
            })
          ) {
            const all = { "*": true };
            Zen.Cloud.defineSchema(name, {
              ...Object.fromEntries(Object.entries(fields).map(([k, type]) => [k, { type }])),
              ...(name === "Review" ? { author: { type: "Pointer", targetClass: "_User" } } : {}),
            }, {
              clp: { find: all, get: all, count: all, create: all, update: all, delete: all },
            });
          }
          useParse(Parse, { openFunctions: true });
          Object.assign(globalThis, { Parse });
          await import("./_parse_cloud/main.js");
        },
      } as Any);
      const send = async (method: string, path: string, body?: unknown, token?: string) => {
        const req = Object.assign(
          new Request(`http://z.test${path}`, {
            method,
            headers: {
              "X-Parse-Application-Id": appId,
              "content-type": "application/json",
              ...(token ? { "X-Parse-Session-Token": token } : {}),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
          { __socketAddr: { hostname: "203.0.113.9" } },
        );
        const r = await app.handler!(req as Any);
        return { status: r.status, body: await r.json() as Any };
      };
      const fn = async (name: string, params: unknown = {}, token?: string) =>
        (await send("POST", `/functions/${name}`, params, token)).body;
      const db = client.db(appId);
      const signUp = async (username: string) =>
        (await send("POST", "/users", {
          username,
          email: `${username}@example.test`,
          password: "otra frase larga para zenith",
        })).body;
      const ana = await signUp("ana"), bob = await signUp("bob");
      assert(ana.sessionToken && bob.sessionToken, JSON.stringify(ana));
      await db.collection("Movie").insertMany([
        { name: "Dune", reviews: 0, ACL: { "*": { r: true } } },
        { name: "Secret", hidden: true, reviews: 0, ACL: { "*": { r: true } } },
      ]);

      await t.step("functions: open, closed, the user, the parameters and the errors", async () => {
        assertEquals(await fn("hello"), { result: "hi" });
        assertEquals((await fn("closed")).code, 209);
        assertEquals((await fn("whoami", {}, ana.sessionToken)).result, {
          id: ana.objectId,
          name: "ana",
          isUser: true,
          master: false,
        });
        assertEquals(
          (await fn("params", {
            when: { __type: "Date", iso: "2020-01-01T00:00:00.000Z" },
            item: { __type: "Pointer", className: "Movie", objectId: "m1" },
            deep: { list: [{ __type: "Date", iso: "2020-01-01T00:00:00.000Z" }] },
          })).result,
          [true, "m1", true],
        );
        assertEquals(await fn("fails"), { code: 1234, error: "my own code" });
        assertEquals(await fn("legacy"), {
          result: { __type: "Date", iso: "1970-01-01T00:00:00.000Z" },
        });
      });

      let review: Any;
      await t.step("beforeSave and afterSave: what they change is stored", async () => {
        const created = await send("POST", "/classes/Review", {
          movie: "Dune",
          stars: 4,
          comment: "a comment that is long",
          remove: "x",
        }, ana.sessionToken);
        assertEquals(created.status, 201, JSON.stringify(created.body));
        review = created.body;
        const [row] = await db.collection("Review").find().toArray();
        assertEquals([row.comment, row.isNew, row.before, row.remove], [
          "a comme...",
          true,
          null,
          undefined,
        ]);
        assertEquals(row.author, {
          __type: "Pointer",
          className: "_User",
          objectId: ana.objectId,
        });
        assertEquals((await db.collection("Movie").findOne({ name: "Dune" }))?.reviews, 1);
        const five = await send(
          "POST",
          "/classes/Review",
          { movie: "Dune", stars: 6 },
          ana.sessionToken,
        );
        assertEquals([five.status, five.body], [400, { code: 777, error: "at most 5 stars" }]);
        const up = await send(
          "PUT",
          `/classes/Review/${review.objectId}`,
          { stars: 2 },
          ana.sessionToken,
        );
        assertEquals(up.status, 200, JSON.stringify(up.body));
        const [after] = await db.collection("Review").find().toArray();
        assertEquals([after.stars, after.before, after.dirty], [2, 4, ["stars"]]);
        assertEquals((await db.collection("Movie").findOne({ name: "Dune" }))?.reviews, 1);
      });

      await t.step("beforeSave: an ACL set with Parse.ACL counts", async () => {
        const made = await send(
          "POST",
          "/classes/Review",
          { movie: "Dune", stars: 5 },
          ana.sessionToken,
        );
        assertEquals(made.status, 201, JSON.stringify(made.body));
        const path = `/classes/Review/${made.body.objectId}`;
        assertEquals((await send("GET", path, undefined, bob.sessionToken)).body.stars, 5);
        assertEquals((await send("PUT", path, { stars: 1 }, bob.sessionToken)).status, 404);
        assertEquals((await send("DELETE", path, undefined, ana.sessionToken)).status, 200);
      });

      await t.step("queries: as nobody, as the caller and with the master key", async () => {
        assertEquals((await fn("average", { movie: "Dune" })).result, 2);
        const mine = (await fn("mine", {}, ana.sessionToken)).result;
        assertEquals(mine, { nobody: 0, me: 1, server: 1, token: "zenith:caller-session" });
        assertEquals((await fn("mine", {}, bob.sessionToken)).result.me, 0);
        // The mark is worth nothing outside, and a client cannot put credentials in what a function forwards.
        assertEquals(
          (await send("GET", "/users/me", undefined, "zenith:caller-session")).body.code,
          209,
        );
        for (const _MasterKey of ["x", true]) {
          assertEquals(
            (await fn("forward", { _MasterKey, _SessionToken: ana.sessionToken })).code,
            209,
          );
        }
      });

      await t.step("beforeFind and afterFind", async () => {
        const seen =
          (await send("GET", "/classes/Movie", undefined, ana.sessionToken)).body.results;
        assertEquals(seen.map((m: Any) => [m.name, m.shown]), [["Dune", "DUNE"]]);
        const one = await send(
          "GET",
          `/classes/Movie/${seen[0].objectId}`,
          undefined,
          ana.sessionToken,
        );
        assertEquals(one.body.shown, "DUNE");
        const full = (await fn("full")).result;
        assertEquals([full.movie.__type, full.movie.className, full.movie.name], [
          "Object",
          "Movie",
          "Dune",
        ]);
      });

      await t.step(
        "Parse.Config triggers, a rate limit by zone, and a function without code",
        async () => {
          assertEquals(await fn("setLimit", { limit: 5 }), { result: ["setLimit", 5] });
          assertEquals(await fn("setLimit", { limit: 3 }), { code: 777, error: "from 5 to 3" });
          assert(await db.collection("Movie").findOne({ name: "limit 5" }));
          await db.collection("Movie").deleteMany({ name: /^limit/ });
          const codes = [];
          for (let i = 0; i < 3; i++) codes.push((await fn("twice")).code);
          assertEquals(codes, [undefined, undefined, 155]);
          for (const on of ["define", "job", "beforeSave", "afterFind"]) {
            assertThrows(
              () => Parse.Cloud[on]("Nothing", undefined),
              TypeError,
              `Parse.Cloud.${on}`,
            );
          }
        },
      );

      await t.step("beforeLogin and afterLogout", async () => {
        const password = "otra frase larga para zenith";
        const refused = await send("POST", "/login", { username: "bob", password });
        assertEquals([refused.status, refused.body.error], [400, "bob is not welcome"]);
        const { body } = await send("POST", "/login", { username: "ana", password });
        assertEquals((await send("POST", "/logout", {}, body.sessionToken)).status, 200);
        assert(await db.collection("Movie").findOne({ name: `bye ${ana.objectId}`, hidden: true }));
      });

      await t.step(
        "beforeDelete with a text, a file, a job and a function that calls itself",
        async () => {
          await db.collection("Movie").updateOne({ name: "Dune" }, {
            $set: { ACL: { "*": { r: true, w: true } } },
          });
          const dune =
            (await send("GET", "/classes/Movie", undefined, ana.sessionToken)).body.results[0];
          const del = await send(
            "DELETE",
            `/classes/Movie/${dune.objectId}`,
            undefined,
            ana.sessionToken,
          );
          assertEquals([del.status, del.body.error], [400, "it still has 1 reviews"]);
          assert(String((await fn("file")).result).endsWith("hola.txt"));
          const { jobStatusId } = await (app.engine as Any).cloud.startJob("recount", {});
          for (let i = 0; i < 50; i++) {
            const run = await db.collection("_JobStatus").findOne({});
            if (run && run.status !== "running") break;
            await new Promise((r) => setTimeout(r, 50));
          }
          assert(jobStatusId);
          assert(await db.collection("Movie").findOne({ name: "total 1" }));
          const loop = await fn("loop");
          assertEquals(loop.code, 141);
          assert(loop.error.includes("nested calls"), loop.error);
        },
      );

      await t.step(
        "a sign-in made by a function counts for the address of who calls it",
        async () => {
          const params = { username: "ana", password: "not hers" };
          const codes = [];
          for (let i = 0; i < 12; i++) codes.push((await fn("login", params)).code);
          assertEquals([codes[0], codes.at(-1)], [101, 155], JSON.stringify(codes));
        },
      );

      await t.step("two apps in one process: each call goes to its own", async () => {
        const two = `${appId}b`;
        const second = await createZenithApp(config(two), {
          cloud: () => {
            useParse(Parse, { openFunctions: true });
            Parse.Cloud.define("hello", () => "two");
            Parse.Cloud.define("relay", async () => [
              await Parse.Cloud.run("hello"),
              await Parse.Cloud.run("average").catch((e: Any) => e.code),
            ]);
          },
        } as Any);
        try {
          const r = await second.handler!(
            new Request("http://z.test/functions/relay", {
              method: "POST",
              headers: { "X-Parse-Application-Id": two, "content-type": "application/json" },
              body: "{}",
            }) as Any,
          );
          assertEquals((await r.json()).result, ["two", 209]);
          assertEquals(await fn("hello"), { result: "hi" });
          assertEquals((await fn("average", { movie: "Dune" })).result, 2);
        } finally {
          await client.db(two).dropDatabase();
          await dropApp(client, two).catch(() => {});
        }
      });
    } finally {
      await client.db(appId).dropDatabase();
      await dropApp(client, appId).catch(() => {});
      await client.close();
      await ea.stop();
    }
  },
});
