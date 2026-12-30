/**
 * Parse Server's typed GraphQL schema on real servers: engine-auth for the sessions, MongoDB for the data. The last
 * test needs a real engine-auth too.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=… \
 *     deno test -A --unstable-kv tests/integration/graphql-parse-mongo.test.ts
 */
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { isMongo } from "./_mongo.ts";
import { createZenithApp } from "../../src/mod.ts";
import { toGlobalId } from "../../src/traits/graphql/parse-values.ts";
import { MAX_CONNECTIONS } from "../../src/traits/graphql/parse-operations.ts";
import { dropApp } from "./_drop_app.ts";
import { AUD, EngineAuth, engineAuthAtLeast, LIB_DIR, PASSWORD } from "./_engine_auth_lab.ts";

type Doc = Record<string, any>;
interface By {
  token?: string;
  master?: boolean;
  ip?: string;
  headers?: Record<string, string>;
  files?: Record<string, File>;
}

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const MASTER = `m-${crypto.randomUUID()}`;
const ANYONE = { "*": true };
const OPEN = { find: ANYONE, get: ANYONE, count: ANYONE, create: ANYONE, update: ANYONE };

async function boot(appId: string, extra: Doc = {}) {
  const app: any = await createZenithApp({
    appId,
    masterKey: MASTER,
    serverURL: "http://localhost:1/parse",
    port: 1,
    databaseURI: `${MONGO}/${appId}?directConnection=true`,
    features: {},
    ...extra,
  } as any);
  let address = 0;
  const send = async (method: string, path: string, body: BodyInit | undefined, by: By = {}) => {
    const headers: Record<string, string> = { "X-Parse-Application-Id": appId, ...by.headers };
    if (!(body instanceof FormData)) headers["content-type"] = "application/json";
    if (by.token) headers["X-Parse-Session-Token"] = by.token;
    if (by.master) headers["X-Parse-Master-Key"] = MASTER;
    const req = new Request(`http://zenith.test${path}`, { method, headers, body });
    // Each call from its own address, so the sign-ups of a test do not meet the limit per address.
    (req as any).__socketAddr = {
      hostname: by.master ? "127.0.0.1" : by.ip ?? `198.51.100.${++address % 250}`,
    };
    const r: Response = await app.handler(req);
    return { status: r.status, body: await r.json().catch(() => null) as any };
  };
  const rest = (method: string, path: string, body?: unknown, by?: By) =>
    send(method, path, body === undefined ? undefined : JSON.stringify(body), by);
  const gql = async (query: string, by: By = {}, variables: Doc = {}) => {
    if (!by.files) return (await rest("POST", "/graphql", { query, variables }, by)).body;
    // graphql-multipart-request-spec: the paths are the keys of `files`.
    const form = new FormData();
    form.set("operations", JSON.stringify({ query, variables }));
    form.set(
      "map",
      JSON.stringify(
        Object.fromEntries(Object.keys(by.files).map((path, i) => [i, [`variables.${path}`]])),
      ),
    );
    Object.values(by.files).forEach((f, i) => form.set(String(i), f));
    return (await send("POST", "/graphql", form, by)).body;
  };
  const define = async (className: string, fields: Doc, clp?: Doc) => {
    const r = await rest("POST", `/schemas/${className}`, {
      fields,
      ...(clp ? { classLevelPermissions: clp } : {}),
    }, { master: true });
    assertEquals(r.status, 200, JSON.stringify(r.body));
  };
  return { app, rest, gql, define };
}

const databases = async (appId: string, ...apps: any[]) => {
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
  await dropApp(client, appId, ...apps);
  await client.close();
};
/** Only MongoDB tells capitals apart in a text search. */
const caseSensitive = async () => {
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
  try {
    return await isMongo(client.db("gqlparse_probe"));
  } finally {
    await client.close();
  }
};
const CLOSED = { find: {}, get: {}, count: {}, create: {}, update: {}, delete: {} };
const codeOf = (r: Doc) => r.errors?.[0]?.extensions?.code;
const string = { type: "String" };

Deno.test({
  name:
    "graphql: every kind of field, a page and a relation, and a class changed on another replica",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `gqlparse${Date.now()}`;
    const a = await boot(appId);
    const b = await boot(appId);
    const master = { master: true };
    try {
      // Before the class exists, on the replica that will not define it.
      assertStringIncludes((await b.gql("{ posts { count } }", master)).errors[0].message, "posts");

      await a.define("Author", { name: { ...string, required: true } });
      await a.define("Tag", { label: string });
      await a.define("Post", {
        title: { ...string, required: true },
        score: { type: "Number" },
        live: { type: "Boolean" },
        at: { type: "Date" },
        place: { type: "GeoPoint" },
        area: { type: "Polygon" },
        raw: { type: "Bytes" },
        meta: { type: "Object" },
        list: { type: "Array" },
        photo: { type: "File" },
        author: { type: "Pointer", targetClass: "Author" },
        tags: { type: "Relation", targetClass: "Tag" },
      });
      // The replica that changed it serves it at once.
      const fields = {
        title: "one",
        score: 1.5,
        live: true,
        at: "2020-01-02T03:04:05.000Z",
        place: { latitude: 1, longitude: 2 },
        area: [[0, 0], [0, 1], [1, 1]].map(([latitude, longitude]) => ({ latitude, longitude })),
        raw: "aGk=",
        meta: { a: 1 },
        list: [1, "x", { b: 2 }],
        photo: { upload: null },
        author: { createAndLink: { name: "Ann" } },
        tags: { createAndAdd: [{ label: "t1" }, { label: "t2" }, { label: "t3" }] },
      };
      const made = await a.gql(
        `mutation ($input: CreatePostInput!) {
          createPost(input: $input) {
            clientMutationId
            post {
              id objectId title score live at raw meta
              place { latitude longitude }
              area { latitude longitude }
              list { ... on Element { value } }
              photo { name url }
              author { id name }
              tags(order: [label_DESC], first: 2) {
                count
                edges { cursor node { label } }
                pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
              }
              ACL { public { read write } }
            }
          }
        }`,
        { ...master, files: { "input.fields.photo.upload": new File(["hello"], "a.txt") } },
        { input: { fields, clientMutationId: "m1" } },
      );
      assertEquals(made.errors, undefined);
      const { clientMutationId, post } = made.data.createPost;
      assertEquals(clientMutationId, "m1");
      assertEquals(post.id, toGlobalId("Post", post.objectId));
      const { title, score, live, at, raw, meta, place } = post;
      assertEquals({ title, score, live, at, raw, meta, place }, {
        title: fields.title,
        score: fields.score,
        live: fields.live,
        at: fields.at,
        raw: fields.raw,
        meta: fields.meta,
        place: fields.place,
      });
      assertEquals(post.area.slice(0, 3), fields.area);
      assertEquals(post.list, [{ value: 1 }, { value: "x" }, { value: { b: 2 } }]);
      assertEquals(post.author.name, "Ann");
      assertMatch(post.photo.name, /a\.txt$/);
      assertStringIncludes(post.photo.url, "/files/");
      assertEquals(post.tags, {
        count: 3,
        edges: [
          { cursor: btoa("arrayconnection:0"), node: { label: "t3" } },
          { cursor: btoa("arrayconnection:1"), node: { label: "t2" } },
        ],
        pageInfo: {
          hasNextPage: true,
          hasPreviousPage: false,
          startCursor: btoa("arrayconnection:0"),
          endCursor: btoa("arrayconnection:1"),
        },
      });
      // What GraphQL wrote is what REST reads.
      const stored =
        (await a.rest("GET", `/classes/Post/${post.objectId}`, undefined, master)).body;
      assertEquals(stored.at, { __type: "Date", iso: fields.at });
      assertEquals(stored.raw, { __type: "Bytes", base64: fields.raw });

      // The next page, by cursor, and the last ones.
      const page = await a.gql(
        `query ($after: String) {
          next: tags(after: $after, order: [label_DESC]) { edges { node { label } } }
          last: tags(last: 2, order: [label_ASC]) {
            edges { cursor node { label } } pageInfo { hasNextPage hasPreviousPage }
          }
        }`,
        master,
        { after: post.tags.pageInfo.endCursor },
      );
      assertEquals(page.data, {
        next: { edges: [{ node: { label: "t1" } }] },
        last: {
          edges: [
            { cursor: btoa("arrayconnection:1"), node: { label: "t2" } },
            { cursor: btoa("arrayconnection:2"), node: { label: "t3" } },
          ],
          pageInfo: { hasNextPage: false, hasPreviousPage: true },
        },
      });

      // Each constraint finds the post, and its opposite does not.
      const count = async (where: string) => {
        const r = await a.gql(`{ posts(where: ${where}) { count } }`, master);
        assertEquals(r.errors, undefined, where);
        return r.data.posts.count;
      };
      for (
        const [yes, no] of [
          [`{ title: { equalTo: "one" } }`, `{ title: { notEqualTo: "one" } }`],
          [`{ title: { matchesRegex: "^ON", options: "i" } }`, `{ title: { in: ["two"] } }`],
          [`{ score: { greaterThan: 1, lessThan: 2 } }`, `{ score: { greaterThan: 2 } }`],
          [`{ live: { equalTo: true } }`, `{ live: { exists: false } }`],
          [
            `{ at: { lessThan: "2021-01-01T00:00:00Z" } }`,
            `{ at: { greaterThan: "2021-01-01T00:00:00Z" } }`,
          ],
          [
            `{ meta: { equalTo: { key: "a", value: 1 } } }`,
            `{ meta: { equalTo: { key: "a", value: 2 } } }`,
          ],
          [
            `{ meta: { in: [{ key: "a", value: 1 }] } }`,
            `{ meta: { notIn: [{ key: "a", value: 1 }] } }`,
          ],
          [`{ list: { contains: [1, "x"] } }`, `{ list: { contains: [9] } }`],
          [
            `{ place: { nearSphere: { latitude: 1, longitude: 2 }, maxDistanceInKilometers: 1 } }`,
            `{ place: { geoWithin: { centerSphere: { distance: 0.01, center: { latitude: 50, longitude: 2 } } } } }`,
          ],
          [
            `{ author: { have: { name: { equalTo: "Ann" } } } }`,
            `{ author: { haveNot: { name: { equalTo: "Ann" } } } }`,
          ],
          [
            `{ tags: { have: { label: { equalTo: "t1" } } } }`,
            `{ tags: { haveNot: { label: { equalTo: "t1" } } } }`,
          ],
          [`{ tags: { exists: true } }`, `{ tags: { exists: false } }`],
          [`{ author: { exists: true } }`, `{ author: { exists: false } }`],
          [`{ id: { equalTo: "${post.id}" } }`, `{ id: { notEqualTo: "${post.id}" } }`],
          [
            `{ objectId: { in: ["${post.objectId}"] } }`,
            `{ NOR: [{ objectId: { equalTo: "${post.objectId}" } }] }`,
          ],
          [
            `{ OR: [{ title: { equalTo: "x" } }, { score: { equalTo: 1.5 } }] }`,
            `{ AND: [{ title: { equalTo: "x" } }, { score: { equalTo: 1.5 } }] }`,
          ],
          [
            `{ title: { notInQueryKey: { key: "label", query: { className: "Tag", where: {} } } } }`,
            `{ title: { inQueryKey: { key: "label", query: { className: "Tag", where: { label: { equalTo: "t1" } } } } } }`,
          ],
        ]
      ) assertEquals([await count(yes), await count(no)], [1, 0], yes);

      // The same for REST: a subquery on a Relation looks at its members.
      for (const [op, found] of [["$inQuery", 1], ["$notInQuery", 0]] as const) {
        const where = { tags: { [op]: { className: "Tag", where: { label: "t1" } } } };
        const path = `/classes/Post?where=${encodeURIComponent(JSON.stringify(where))}`;
        assertEquals((await a.rest("GET", path, undefined, master)).body.results.length, found, op);
      }
      // By area, by text and by the values of a list.
      for (
        const [yes, no] of [
          [
            `{ area: { geoIntersects: { point: { latitude: 0.2, longitude: 0.6 } } } }`,
            `{ area: { geoIntersects: { point: { latitude: 0.6, longitude: 0.2 } } } }`,
          ],
          [
            `{ title: { text: { search: { term: "ONE" } } } }`,
            await caseSensitive()
              ? `{ title: { text: { search: { term: "ONE", caseSensitive: true } } } }`
              : `{ title: { text: { search: { term: "other" } } } }`,
          ],
          [`{ list: { containedBy: [1, "x", { b: 2 }] } }`, `{ list: { containedBy: [1] } }`],
        ]
      ) assertEquals([await count(yes), await count(no)], [1, 0], yes);
      assertEquals(
        codeOf(await a.gql(`{ posts(where: { area: { geoIntersects: {} } }) { count } }`, master)),
        107,
      );

      // A write with a plain objectId, null removes, and a relation loses a member.
      const t1 = (await a.gql(
        `{ tags(where: { label: { equalTo: "t1" } }) { edges { node { id } } } }`,
        master,
      ))
        .data.tags.edges[0].node.id;
      const updated = await a.gql(
        `mutation ($id: ID!, $tag: ID!) {
          updatePost(input: { id: $id, fields: { score: null, author: null, tags: { remove: [$tag] } } }) {
            post { title score author { id } tags { count } }
          }
        }`,
        master,
        { id: post.objectId, tag: t1 },
      );
      assertEquals(updated.data.updatePost.post, {
        title: "one",
        score: null,
        author: null,
        tags: { count: 2 },
      });
      const node = await a.gql(`{ node(id: "${post.id}") { id ... on Post { title } } }`, master);
      assertEquals(node.data.node, { id: post.id, title: "one" });

      // Classes and config, by the routes of the master key.
      const klass = await a.gql(
        `mutation { createClass(input: { name: "Car", schemaFields: {
          addStrings: [{ name: "plate" }], addPointers: [{ name: "of", targetClassName: "Author" }]
        } }) { class { name schemaFields { name __typename ... on SchemaPointerField { targetClassName } } } } }`,
        master,
      );
      const of = klass.data.createClass.class.schemaFields.find((f: Doc) => f.name === "of");
      assertEquals(of, {
        name: "of",
        __typename: "SchemaPointerField",
        targetClassName: "Author",
      });
      const car = await a.gql(
        `mutation { updateClass(input: { name: "Car", schemaFields: {
          addNumbers: [{ name: "doors" }], remove: [{ name: "plate" }]
        } }) { class { schemaFields { name } } } }`,
        master,
      );
      const names = car.data.updateClass.class.schemaFields.map((f: Doc) => f.name);
      assert(names.includes("doors") && !names.includes("plate"));
      assertEquals((await a.gql(`{ cars { count } }`, master)).data, { cars: { count: 0 } });
      await a.gql(`mutation { deleteClass(input: { name: "Car" }) { class { name } } }`, master);
      assertStringIncludes((await a.gql(`{ cars { count } }`, master)).errors[0].message, "cars");
      const config = await a.gql(
        `mutation { updateCloudConfig(input: { paramName: "p", value: "v", isMasterKeyOnly: true }) {
          cloudConfig { value isMasterKeyOnly } } }`,
        master,
      );
      assertEquals(config.data.updateCloudConfig.cloudConfig, {
        value: "v",
        isMasterKeyOnly: true,
      });
      assertEquals(
        (await a.gql(`{ cloudConfig(paramName: "p") { value isMasterKeyOnly } }`, master)).data,
        { cloudConfig: { value: "v", isMasterKeyOnly: true } },
      );

      // The other replica: within its refresh, without a restart and without building per request.
      const { typed } = b.app.engine["graphql"];
      typed.refreshMs = 50;
      await new Promise((r) => setTimeout(r, 60));
      const seen = await b.gql(`{ post(id: "${post.id}") { title } }`, master);
      assertEquals(seen.data, { post: { title: "one" } });
      const { builds } = typed.stats;
      await new Promise((r) => setTimeout(r, 60));
      for (let i = 0; i < 3; i++) await b.gql(`{ posts { count } }`, master);
      assertEquals(typed.stats.builds, builds, "nothing changed: nothing is built");
      await a.rest("PUT", "/schemas/Post", { fields: { extra: string } }, master);
      await new Promise((r) => setTimeout(r, 60));
      assertEquals((await b.gql(`{ posts { edges { node { extra } } } }`, master)).data, {
        posts: { edges: [{ node: { extra: null } }] },
      });
      assertEquals(typed.stats.builds, builds + 1);

      // The generic operations, as always.
      const generic = await a.gql(`{ health find(className: "Post") { results } }`, master);
      assertEquals([generic.data.health, generic.data.find.results.length], ["ok", 1]);
    } finally {
      await databases(appId, a.app, b.app);
    }
  },
});

Deno.test({
  name: "graphql: the CAPTCHA that POST /login asks for is asked for in logIn, and is spent once",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    Deno.env.set("CAPTCHA_GQL_SECRET", "s");
    const appId = `gqlcaptcha${Date.now()}`;
    const s = await boot(appId, {
      features: { captcha: true },
      captcha: {
        provider: {
          name: "double",
          verify: () => Promise.resolve({ result: "passed", hostname: "www.example.com" }),
        },
        hostnames: ["www.example.com"],
        routes: ["login"],
        secretEnv: "CAPTCHA_GQL_SECRET",
      },
    });
    try {
      const logIn = async (token?: string) =>
        (await s.gql(
          `mutation { logIn(input: { username: "a", password: "b" }) { viewer { sessionToken } } }`,
          { headers: token ? { "Zen-Captcha-Token": token } : {} },
        )).errors[0].extensions.reason;
      assertEquals(await logIn(), "missing");
      // Past it: this server has no engine-auth, which is the route's own answer.
      assertEquals([await logIn("once"), await logIn("once")], [undefined, "rejected"]);
    } finally {
      await databases(appId, s.app);
    }
  },
});

Deno.test({
  name: "graphql: sign up, sign in and use the typed schema as a user, never past what REST allows",
  ignore: !MONGO || !engineAuthAtLeast("0.3.0"),
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const appId = `gqluser${Date.now()}`;
    const s = await boot(appId, {
      engineAuth: {
        issuer: ea.url,
        clientId: "zenith",
        audience: AUD,
        libDir: LIB_DIR,
        sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
      },
    });
    const master = { master: true };
    try {
      const user = { type: "Pointer", targetClass: "_User" };
      await s.define("Secret", { code: string }, CLOSED);
      await s.define("Note", {
        text: string,
        hidden: { ...string, required: true },
        owner: user,
        secret: { type: "Pointer", targetClass: "Secret" },
        others: { type: "Relation", targetClass: "Note" },
      }, { ...OPEN, protectedFields: { "*": ["hidden"] } });
      await s.rest("PUT", "/schemas/_User", { fields: { nick: string } }, master);

      // ── Without a session: the sign-in mutations and nothing else ──
      const signUp = `mutation ($f: CreateUserFieldsInput) { signUp(input: { fields: $f }) {
        viewer { sessionToken user { id objectId username email nick ACL { users { userId read write } } } } } }`;
      const account = (name: string) => ({
        username: name,
        email: `${name}@example.test`,
        password: PASSWORD,
      });
      const ann = await s.gql(signUp, {}, { f: { ...account("ann"), nick: "A" } });
      assertEquals(ann.errors, undefined, JSON.stringify(ann));
      const { sessionToken: token, user: me } = ann.data.signUp.viewer;
      assertEquals([me.username, me.email, me.nick], ["ann", "ann@example.test", "A"]);
      assertEquals(me.id, toGlobalId("_User", me.objectId));
      const bob = await s.gql(signUp, {}, { f: account("bob") });
      const bobToken = bob.data.signUp.viewer.sessionToken;

      for (
        const query of [
          "{ health }",
          "{ notes { count } }",
          "{ __schema { queryType { name } } }",
          "{ viewer { sessionToken } }",
          `mutation { createNote(input: { fields: { hidden: "x" } }) { note { id } } }`,
          `mutation { logOut(input: {}) { ok } }`,
          `mutation { callCloudCode(input: { functionName: hello }) { result } }`,
          `mutation { createUser(input: { fields: { username: "x" } }) { user { id } } }`,
          // A sign-in does not carry anything else in, by any spelling.
          `mutation { logIn(input: { username: "ann", password: "x" }) { viewer { sessionToken } }
            createNote(input: { fields: { hidden: "x" } }) { note { id } } }`,
          `mutation { a: logIn(input: { username: "ann", password: "x" }) { viewer { sessionToken } }
            b: logIn(input: { username: "ann", password: "y" }) { viewer { sessionToken } } }`,
          `mutation { ...F ...F } fragment F on Mutation {
            logIn(input: { username: "ann", password: "x" }) { viewer { sessionToken } } }`,
        ]
      ) {
        const r = await s.rest("POST", "/graphql", { query });
        assertEquals([r.status, r.body.code], [401, 209], query);
      }
      const nested = await s.gql(
        `mutation { signUp(input: { fields: { username: "eve", email: "eve@example.test",
          password: "${PASSWORD}", pet: { createAndLink: { hidden: "x" } } } }) { viewer { sessionToken } } }`,
      );
      assert(nested.errors, "no such field");
      await s.rest("PUT", "/schemas/_User", {
        fields: { pet: { type: "Pointer", targetClass: "Note" } },
      }, master);
      const writes = await s.gql(
        `mutation { signUp(input: { fields: { username: "eve", email: "eve@example.test",
          password: "${PASSWORD}", pet: { createAndLink: { hidden: "x" } } } }) { viewer { sessionToken } } }`,
      );
      assertEquals(codeOf(writes), 209);
      const notes = `{ notes { count } }`;
      assertEquals((await s.gql(notes, master)).data.notes.count, 0);

      // The rules of POST /users and POST /login, by their own routes.
      const { email: _e, ...noEmail } = account("mal");
      assertEquals(codeOf(await s.gql(signUp, {}, { f: noEmail })), 204);
      const anonymous = await s.gql(
        `mutation { logInWith(input: { authData: { anonymous: { id: "1" } } }) {
          viewer { sessionToken } } }`,
      );
      assertEquals(anonymous.data.logInWith, null);
      assertEquals(
        codeOf(anonymous),
        (await s.rest("POST", "/users", { authData: { anonymous: { id: "1" } } })).body.code,
      );
      const logIn = (password: string, by: By = {}) =>
        s.gql(
          `mutation ($p: String!) { logIn(input: { username: "ann", password: $p }) {
            viewer { sessionToken user { username nick } } } }`,
          by,
          { p: password },
        );
      assertEquals((await logIn(PASSWORD)).data.logIn.viewer.user, { username: "ann", nick: "A" });
      const from = { ip: "203.0.113.9" };
      // The clock of this process stands still, so that the limit's minute does not turn half way.
      const clock = Date.now;
      const now = clock();
      Date.now = () => now;
      try {
        const answers = [];
        for (let i = 0; i < 12; i++) answers.push((await logIn("wrong", from)).errors[0]);
        const codes = answers.map((e) => e.extensions.code);
        assertEquals(codes.slice(0, 10), Array(10).fill(101));
        assertEquals(codes.slice(10), [155, 155], "ten sign-ins a minute per address, as REST");
        const login = () => s.rest("POST", "/login", { username: "ann", password: "x" }, from);
        const rest = await login();
        assertEquals([rest.status, rest.body.code], [429, 155], "and the same count");
        // A minute later Zenith asks again, and it is engine-auth that has had enough of this account.
        Date.now = () => now + 60_000;
        const later = (await logIn("wrong", from)).errors[0];
        assertEquals(later.extensions.code, 155, "too many attempts, not a failed connection");
        assertStringIncludes(later.message, "Too many failed attempts");
        assert(answers[11].message !== later.message, "the limit before was Zenith's own");
        const held = await login();
        assertEquals([held.status, held.body.code], [429, 155]);
      } finally {
        Date.now = clock;
      }
      const cookie = await logIn(PASSWORD, { headers: { "Zen-Session-Mode": "cookie" } });
      assertEquals(codeOf(cookie), 119, "a cookie session is not handed over in the body");

      // ── As a user ──
      const A = { token };
      const viewer = await s.gql(`{ viewer { sessionToken user { username } } }`, A);
      assertEquals(viewer.data.viewer, { sessionToken: token, user: { username: "ann" } });
      const secret =
        (await s.rest("POST", "/classes/Secret", { code: "42" }, master)).body.objectId;
      const note = await s.gql(
        `mutation ($o: ID!, $s: ID!) { createNote(input: { fields: {
          text: "mine", hidden: "h", owner: { link: $o }, secret: { link: $s }
          others: { createAndAdd: [{ text: "other", hidden: "h" }] }
        } }) { note { id hidden owner { username } secret { id } ACL { public { read } users { userId } }
          others { edges { node { text } } } } } }`,
        A,
        { o: me.id, s: secret },
      );
      assertEquals(note.errors, undefined);
      const made = note.data.createNote.note;
      assertEquals(made.hidden, null, "a protected field, although the class requires it");
      assertEquals(made.owner.username, "ann");
      assertEquals(made.secret, { id: toGlobalId("Secret", secret) });
      assertEquals(made.ACL, { public: null, users: [{ userId: me.id }] });
      assertEquals(made.others.edges, [{ node: { text: "other" } }]);

      // Another user: nothing of it, by any way in.
      const B = { token: bobToken };
      assertEquals((await s.gql(notes, B)).data.notes.count, 0);
      for (
        const query of [
          `{ note(id: "${made.id}") { text } }`,
          `{ node(id: "${made.id}") { id } }`,
          `mutation { updateNote(input: { id: "${made.id}", fields: { text: "x" } }) { note { id } } }`,
          `mutation { deleteNote(input: { id: "${made.id}" }) { note { id } } }`,
          `{ user(id: "${me.id}") { username } }`,
        ]
      ) assertEquals(codeOf(await s.gql(query, B)), 101, query);
      // A pointer to what they cannot read is its id; the relation of an object that they cannot read, an error.
      const bobs = await s.gql(
        `mutation { createNote(input: { fields: { text: "b", hidden: "h", owner: { link: "${me.id}" } } }) {
          note { owner { id username } } } }`,
        B,
      );
      assertEquals(bobs.data.createNote.note.owner, { id: me.id, username: null });

      // A class closed to the caller: not there by any name, only as the pointer that REST shows.
      const unknown = (await s.gql(`{ nothings { count } }`, A)).errors[0].message;
      const closed = (await s.gql(`{ secrets { count } }`, A)).errors[0].message;
      assertEquals(closed, unknown.replace("nothings", "secrets"));
      for (
        const query of [
          `{ notes { edges { node { secret { code } } } } }`,
          `{ roles { count } }`,
          `mutation { createSecret(input: {}) { secret { id } } }`,
          `{ notes(where: { secret: { have: { code: { equalTo: "42" } } } }) { count } }`,
        ]
      ) assert(!(await s.gql(query, A)).data, query);
      const guess = await s.gql(
        `{ notes(where: { secret: { have: { objectId: { equalTo: "${secret}" } } } }) { count } }`,
        A,
      );
      assertEquals(codeOf(guess), 119);
      const byKey = await s.gql(
        `{ notes(where: { text: { inQueryKey: { key: "code", query: { className: "Secret", where: {} } } } }) {
          count } }`,
        A,
      );
      assertEquals(codeOf(byKey), 119);
      const guarded = await s.gql(`{ notes(where: { hidden: { equalTo: "h" } }) { count } }`, A);
      assertEquals(codeOf(guarded), 119, "a protected field does not answer to a where either");

      // Introspection: the generic schema, that names no class; suggestions name none either.
      const types = await s.gql(`{ __schema { types { name } } }`, A);
      const seen = types.data.__schema.types.map((t: Doc) => t.name);
      assert(seen.includes("FindResult") && !seen.includes("Note") && !seen.includes("Secret"));
      assertEquals(
        (await s.gql(`{ __type(name: "Note") { name } notes { count } }`, A)).errors[0].message,
        "Introspection is not allowed",
      );
      assert(!/did you mean/i.test((await s.gql(`{ note_ { id } }`, A)).errors[0].message));
      const all = await s.gql(`{ __schema { types { name } } }`, master);
      const every = all.data.__schema.types.map((t: Doc) => t.name);
      assert(every.includes("Note") && every.includes("Secret") && every.includes("FindResult"));
      assert(!every.includes("SCHEMA"), "the engine's own collections, not even to the master key");

      // The master key's operations, refused by their own routes.
      for (
        const query of [
          `{ classes { name } }`,
          `mutation { createClass(input: { name: "X" }) { class { name } } }`,
          `mutation { deleteClass(input: { name: "Note" }) { class { name } } }`,
          `mutation { updateCloudConfig(input: { paramName: "p", value: "v" }) { cloudConfig { value } } }`,
          `mutation { createUser(input: { fields: { username: "zed" } }) { user { id } } }`,
        ]
      ) assertEquals(codeOf(await s.gql(query, A)), 119, query);

      // The work of nested connections is bounded for the whole request.
      const many = Array.from({ length: MAX_CONNECTIONS / 4 }, (_, i) => `n${i}`);
      const create = `mutation { ${
        many.map((n) => `${n}: createNote(input: { fields: { hidden: "h" } }) { clientMutationId }`)
          .join(" ")
      } }`;
      assertEquals((await s.gql(create, A)).errors, undefined);
      const wide = await s.gql(
        `{ notes { edges { node { ${
          ["a", "b", "c", "d", "e"].map((n) => `${n}: others { count }`).join(" ")
        } } } } }`,
        A,
      );
      assertStringIncludes(wide.errors[0].message, `At most ${MAX_CONNECTIONS} connections`);
      const fifty = Array.from({ length: 50 }, () => `{ hidden: "h" }`).join(" ");
      const nestedWrites = await s.gql(
        `mutation { createNote(input: { fields: { hidden: "h", others: { createAndAdd: [${fifty}] } } }) {
          note { id } } }`,
        A,
      );
      assertStringIncludes(nestedWrites.errors[0].message, "At most 50 operations");

      // Out: the token is dead, as after POST /logout.
      assertEquals((await s.gql(`mutation { logOut(input: {}) { ok } }`, A)).data.logOut.ok, true);
      assertEquals((await s.rest("POST", "/graphql", { query: notes }, A)).status, 401);
    } finally {
      await ea.stop();
      await databases(appId, s.app);
    }
  },
});
