/**
 * Accounts of a company's directory: Zenith with engine-auth over ldaps:// to a real 389 Directory Server.
 *
 *   tests/integration/ldap-start.sh <empty dir>   # starts it and prints ZENITH_TEST_LDAP and ZENITH_TEST_LDAP_DIR
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=…
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const LDAP = Deno.env.get("ZENITH_TEST_LDAP");
const DIR = Deno.env.get("ZENITH_TEST_LDAP_DIR");
const BASE = "dc=corp,dc=test";
// deno-lint-ignore no-explicit-any
type Any = any;

const provider = (id: string, over: Any = {}) => ({
  id,
  type: "ldap",
  label: "Directory",
  url: LDAP,
  baseDn: BASE,
  bindDn: `uid=reader,ou=services,${BASE}`,
  bindPasswordFile: `${DIR}/reader.pw`,
  caFile: `${DIR}/tls/ca/ca.crt`,
  directory: {
    usersDn: `ou=people,${BASE}`,
    groupsDn: `ou=groups,${BASE}`,
    userFilter: "(&(objectClass=inetOrgPerson)(uid={login}))",
    idAttr: "nsUniqueId",
    emailAttr: "mail",
    nameAttr: "cn",
    usernameAttr: "uid",
    groupsAttr: "memberOf",
  },
  ...over,
});

Deno.test({
  name:
    "LDAP: people of a directory sign in, their groups are roles, and what the directory refuses",
  ignore: !MONGO || !BIN || !LIB_DIR || !LDAP || !DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const password = await Deno.readTextFile(`${DIR}/person.pw`);
    const ea = await EngineAuth.start({
      providers: [
        provider("corp"),
        provider("down", { url: "ldaps://localhost:1" }),
        provider("untrusted", { caFile: undefined }),
      ],
    }, { socket: true });
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const names: string[] = [];
    const start = async (id: string) => {
      const appId = `ldap_${id}_${Date.now()}`, masterKey = crypto.randomUUID();
      names.push(appId);
      const { handler } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        engineAuth: {
          issuer: ea.url,
          clientId: "zenith",
          audience: AUD,
          libDir: LIB_DIR,
          provider: id,
          accountSocket: ea.socket,
          sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
        },
      } as Any);
      let n = 0;
      return async (method: string, path: string, o: { body?: unknown; token?: string } = {}) => {
        const master = path.startsWith("/schemas") || path.startsWith("/account/users/");
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "content-type": "application/json",
            ...(o.token ? { "X-Parse-Session-Token": o.token } : {}),
            ...(master ? { "X-Parse-Master-Key": masterKey } : {}),
          },
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
        });
        (req as Any).__socketAddr = { hostname: master ? "127.0.0.1" : `198.51.100.${++n}` };
        const r = await handler!(req);
        return { status: r.status, body: await r.json().catch(() => null) as Any };
      };
    };
    try {
      const call = await start("corp");
      const login = (username: string, pass = password) =>
        call("POST", "/login", { body: { username, password: pass } });

      const ana = await login("ana");
      assertEquals(ana.status, 200, JSON.stringify(ana.body));
      assertEquals([ana.body.username, ana.body.email], ["ana", "ana@corp.test"]);
      const bob = await login("bob");
      assertEquals(bob.status, 200, JSON.stringify(bob.body));
      assert(bob.body.objectId !== ana.body.objectId);
      assertEquals((await login("ana")).body.objectId, ana.body.objectId, "the same account again");
      const check = await call("POST", "/verifyPassword", { body: { username: "ana", password } });
      assertEquals([check.status, check.body.objectId], [200, ana.body.objectId]);

      const wrong = await login("ana", "wrong");
      assertEquals([wrong.status, wrong.body.code], [404, 101]);
      // What the directory refuses, all alike; a filter in the name is a name.
      for (
        const [who, pass] of [
          ["ana", "wrong"],
          ["ana", ""],
          ["nobody", password],
          ["locked", password],
          ["*", password],
          ["a*", password],
          ["ana)(uid=*", password],
          ["reader", await Deno.readTextFile(`${DIR}/reader.pw`)],
        ]
      ) {
        const r = await login(who, pass);
        assert(r.status >= 400 && r.status < 500, `${who}: ${r.status} ${JSON.stringify(r.body)}`);
        assertEquals(r.body.sessionToken, undefined);
        if (pass) assertEquals(r.body, wrong.body, `${who}: the answer does not say why`);
      }

      // `role:editors` is met by the directory's group.
      const role = { "role:editors": true };
      const made = await call("POST", "/schemas/Page", {
        body: {
          fields: { title: { type: "String" } },
          classLevelPermissions: { create: role, find: role, get: role },
        },
      });
      assertEquals(made.status, 200, JSON.stringify(made.body));
      const write = (token: string) =>
        call("POST", "/classes/Page", { token, body: { title: "x" } });
      assertEquals((await write(ana.body.sessionToken)).status, 201);
      assertEquals((await write(bob.body.sessionToken)).body.code, 119);

      // engine-auth does not ask the directory again: the way to end the sessions of somebody who left.
      const end = await call("POST", `/account/users/${ana.body.objectId}/sessions/revoke`, {
        body: {},
      });
      assertEquals(end.status, 200, JSON.stringify(end.body));
      const after = await call("GET", "/users/me", { token: ana.body.sessionToken });
      assertEquals(after.body.code, 209, JSON.stringify(after.body));

      // The directory is down, or its certificate is not one we trust: not a wrong password.
      for (const id of ["down", "untrusted"]) {
        const r = await (await start(id))("POST", "/login", {
          body: { username: "ana", password },
        });
        assert(r.status >= 500, `${id}: ${r.status} ${JSON.stringify(r.body)}`);
        assert(!JSON.stringify(r.body).includes(password));
      }
      const log = await Deno.readTextFile(`${ea.dir}/engine.log`);
      assert(!log.includes(password), "the password is not in engine-auth's log");
    } finally {
      for (const name of names) await dropApp(client, name);
      await client.close();
      await ea.stop();
    }
  },
});
