/**
 * `zen parse import`: the conversion of Parse Server's MongoDB storage (no database), and — with
 * ZENITH_TEST_MONGO — a copy between two databases on that server: dry run, copy, refusal without
 * --merge, an idempotent re-run with it, the engine-auth accounts (a fake), and the engine reading
 * the copied data over HTTP.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { Binary, MongoClient } from "mongodb";
import {
  type AccountImporter,
  authDataIds,
  convertObject,
  convertSchema,
  databaseOf,
  importParse,
  isAnonymousParseUser,
  newStats,
  planClasses,
  redactUri,
  summary,
  zenithField,
} from "../commands/parse.ts";
import { main } from "../zen.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

/** A well-formed bcrypt hash (not of a real password), as Parse Server writes `_hashed_password`. */
const ANA_HASH = "$2b$10$CCCCCCCCCCCCCCCCCCCCCCE5YPO9kmyuRGyh0XouQYb4YMJKvyOeW";

Deno.test("parse import: Parse field types as Zenith declares them", () => {
  assertEquals(zenithField("string"), { type: "String" });
  assertEquals(zenithField("geopoint"), { type: "GeoPoint" });
  assertEquals(zenithField("*_User"), { type: "Pointer", targetClass: "_User" });
  assertEquals(zenithField("relation<Post>"), { type: "Relation", targetClass: "Post" });
  assertEquals(zenithField({ type: "Number" }), { type: "Number" });
  assertEquals(zenithField("weird"), null);
});

Deno.test("parse import: a _SCHEMA entry becomes Zenith's record (fields, CLP, indexes)", () => {
  const clp = { find: { "*": true }, create: { "role:Admin": true } };
  const { record, unknownTypes, skippedIndexes } = convertSchema({
    _id: "GameScore",
    objectId: "string",
    createdAt: "date",
    updatedAt: "date",
    score: "number",
    player: "*_User",
    friends: "relation<_User>",
    odd: "mystery",
    _metadata: {
      class_permissions: clp,
      fields_options: { score: { required: true, defaultValue: 0 } },
      indexes: {
        _id_: { _id: 1 },
        score_1: { score: 1 },
        by_date: { _created_at: -1 },
        p: { _p_player: 1 },
      },
    },
  });
  assertEquals(record.className, "GameScore");
  assertEquals(record.fields.score, { type: "Number", required: true, defaultValue: 0 });
  assertEquals(record.fields.player, { type: "Pointer", targetClass: "_User" });
  assertEquals(record.fields.friends, { type: "Relation", targetClass: "_User" });
  assertEquals(record.fields.ACL, { type: "ACL" });
  // Parse closes what a stored CLP does not name; Zenith would leave it open.
  const closed = { count: {}, get: {}, update: {}, delete: {}, addField: {}, protectedFields: {} };
  assertEquals(record.clp, { ...closed, ...clp });
  assertEquals(record.indexes, { score_1: { score: 1 }, by_date: { createdAt: -1 } });
  assertEquals(unknownTypes, ["odd"]);
  assertEquals(skippedIndexes, ["p"]);
  assert(record.createdAt instanceof Date);
});

Deno.test("parse import: an object as Zenith stores it; internal fields dropped", () => {
  const stats = newStats();
  const created = new Date("2024-01-02T03:04:05.000Z");
  const out = convertObject(
    {
      _id: "u1",
      _created_at: created,
      _updated_at: created,
      _hashed_password: "$2b$10$notarealhashnotarealhashnotarealhashnotarealhashxx",
      _session_token: "r:token",
      _auth_data_facebook: { id: "1" },
      _acl: { "*": { r: true }, u1: { r: true, w: true }, bad: { r: false } },
      _rperm: ["*", "u1"],
      _wperm: ["u1"],
      _p_owner: "_User$u2",
      _p_broken: "nodollar",
      loc: [-3.7, 40.4],
      photo: "abc_photo.jpg",
      area: { type: "Polygon", coordinates: [[[1, 2], [3, 4], [5, 6], [1, 2]]] },
      blob: new Binary(new TextEncoder().encode("hi")),
      nested: {
        when: { __type: "Date", iso: "2024-05-06T00:00:00.000Z" },
        at: { __type: "GeoPoint", latitude: 1, longitude: 2 },
      },
      name: "Ana",
    },
    { loc: "GeoPoint", photo: "File", area: "Polygon" },
    stats,
  );
  assertEquals(out._id, "u1");
  assertEquals(out.createdAt, created);
  assertEquals(out.ACL, { "*": { r: true }, u1: { r: true, w: true } });
  assertEquals(out.owner, { __type: "Pointer", className: "_User", objectId: "u2" });
  assertEquals(out.loc, { type: "Point", coordinates: [-3.7, 40.4] });
  assertEquals(out.photo, { __type: "File", name: "abc_photo.jpg" });
  assertEquals(out.area, {
    __type: "Polygon",
    type: "Polygon",
    coordinates: [[[1, 2], [3, 4], [5, 6], [1, 2]]],
  });
  assertEquals(out.blob, { __type: "Bytes", base64: "aGk=" });
  assertEquals(out.nested.when, new Date("2024-05-06T00:00:00.000Z"));
  assertEquals(out.nested.at, { type: "Point", coordinates: [2, 1] });
  assertEquals(out.name, "Ana");
  for (const k of Object.keys(out)) assert(!k.startsWith("_") || k === "_id", k);
  assertEquals(stats.badPointers, 1);
  assertEquals([...stats.dropped].sort(), ["_auth_data_*", "_hashed_password", "_session_token"]);
  assert(!JSON.stringify(out).includes("$2b$"), "no hash in the copy");

  // Without _acl, the permission arrays; with neither, counted.
  const fromPerms = convertObject({ _id: "x", _rperm: ["*"], _wperm: ["role:Admin"] }, {}, stats);
  assertEquals(fromPerms.ACL, { "*": { r: true }, "role:Admin": { w: true } });
  convertObject({ _id: "y" }, {}, stats);
  assertEquals(stats.withoutAcl, 1);
});

Deno.test("parse import: classes planned, internal ones skipped, --classes checked", () => {
  const all = ["GameScore", "_User", "_Role", "_Session", "_Installation", "_PushStatus"];
  assertEquals(planClasses(all, {}), {
    copy: ["GameScore", "_User", "_Role"],
    skipped: ["_Session", "_Installation", "_PushStatus"],
  });
  assertEquals(planClasses(all, { installations: true }).copy, [
    "GameScore",
    "_User",
    "_Role",
    "_Installation",
  ]);
  assertEquals(planClasses(all, { classes: ["GameScore"] }), { copy: ["GameScore"], skipped: [] });
  let err = "";
  try {
    planClasses(all, { classes: ["Nope"] });
  } catch (e) {
    err = (e as Error).message;
  }
  assertStringIncludes(err, "Nope");
});

Deno.test("parse import: URIs are printed without credentials or query", () => {
  assertEquals(
    redactUri(
      "mongodb://admin:s3cr%40t@db1:27017,db2:27017/parse?authSource=admin&tlsCertificateKeyFilePassword=x",
    ),
    "mongodb://admin:***@db1:27017,db2:27017/parse",
  );
  assertEquals(redactUri("mongodb+srv://h.example.net/app"), "mongodb+srv://h.example.net/app");
  assertEquals(databaseOf("mongodb://h/app?directConnection=true"), "app");
  assertEquals(databaseOf("mongodb://h/"), null);
});

Deno.test("parse import: the command refuses bad input before connecting", async () => {
  const prev = Deno.env.get("ZENITH_DATABASE_URI");
  Deno.env.delete("ZENITH_DATABASE_URI");
  const dir = await Deno.makeTempDir({ prefix: "zen-parse-" });
  const cwd = Deno.cwd();
  Deno.chdir(dir);
  try {
    assertEquals(await main(["parse", "--help"]), 0);
    assertEquals(await main(["parse", "import", "--from", "mongodb://h/a"]), 1, "no target");
    assertEquals(await main(["parse", "nope"]), 1);
    await assertRejects(
      () => importParse({ from: "mongodb://u:pw@h/a", to: "mongodb://u:pw@h/a" }),
      Error,
      "misma base",
    );
    await assertRejects(
      () => importParse({ from: "mongodb://h/a", to: "mongodb://h/" }),
      Error,
      "--to",
    );
    await assertRejects(
      () => importParse({ from: "mongodb://h/a", to: "mongodb://h/b", batch: 0 }),
      Error,
      "--batch",
    );
  } finally {
    Deno.chdir(cwd);
    if (prev !== undefined) Deno.env.set("ZENITH_DATABASE_URI", prev);
  }
});

/** A Parse Server database: schemas, users with hashes and tokens, roles, relations, sessions. */
async function seedParse(client: MongoClient, name: string) {
  const db = client.db(name);
  const t = new Date("2024-03-01T10:00:00.000Z");
  await db.collection("_SCHEMA").insertMany([
    {
      _id: "GameScore",
      objectId: "string",
      createdAt: "date",
      updatedAt: "date",
      score: "number",
      player: "*_User",
      loc: "geopoint",
      photo: "file",
      when: "date",
      friends: "relation<_User>",
      _metadata: {
        class_permissions: {
          find: { "*": true },
          get: { "*": true },
          create: {},
          update: {},
          delete: {},
          count: {},
          addField: {},
          protectedFields: {},
        },
      },
    },
    {
      _id: "_User",
      objectId: "string",
      username: "string",
      email: "string",
      emailVerified: "boolean",
      nickname: "string",
    },
    {
      _id: "_Role",
      objectId: "string",
      name: "string",
      users: "relation<_User>",
      roles: "relation<_Role>",
    },
    { _id: "_Session", objectId: "string", sessionToken: "string", user: "*_User" },
    { _id: "_PushStatus", objectId: "string" },
  ] as never[]);
  await db.collection("_User").insertMany([
    {
      _id: "uAna000001",
      username: "ana",
      email: "ana@example.com",
      emailVerified: true,
      nickname: "A",
      _hashed_password: ANA_HASH,
      _email_verify_token: "tok",
      _auth_data_facebook: { id: "1", access_token: "fb" },
      _created_at: t,
      _updated_at: t,
      _acl: { uAna000001: { r: true, w: true }, "*": { r: true } },
      _rperm: ["*", "uAna000001"],
      _wperm: ["uAna000001"],
    },
    {
      _id: "uBob000002",
      username: "bob",
      _hashed_password: "$2b$10$x",
      // A provider linked and then unlinked: Parse leaves null.
      _auth_data_github: null,
      _created_at: t,
      _updated_at: t,
    },
    // A Parse anonymous user: the random username Parse gives it, no e-mail, no password.
    {
      _id: "uAnon00003",
      username: "k3j4h5g6f7d8s9a0q1w2e3r4t",
      _auth_data_anonymous: { id: "5f2c7a61-0000-4000-8000-000000000003" },
      _created_at: t,
      _updated_at: t,
    },
  ] as never[]);
  await db.collection("GameScore").insertMany(
    Array.from({ length: 7 }, (_, i) => ({
      _id: `g${i}`,
      score: i * 10,
      _p_player: "_User$uAna000001",
      loc: [-3.7, 40.4],
      photo: `f${i}_photo.png`,
      when: t,
      _created_at: t,
      _updated_at: t,
      ...(i === 0 ? {} : { _acl: { "*": { r: true } }, _rperm: ["*"], _wperm: [] }),
    })) as never[],
  );
  await db.collection("_Join:friends:GameScore").insertMany([
    { owningId: "g1", relatedId: "uAna000001" },
    { owningId: "g1", relatedId: "uBob000002" },
  ]);
  await db.collection("_Role").insertOne(
    {
      _id: "rAdmin0001",
      name: "Admin",
      _created_at: t,
      _updated_at: t,
      _acl: { "*": { r: true } },
    } as never,
  );
  await db.collection("_Join:users:_Role").insertOne({
    owningId: "rAdmin0001",
    relatedId: "uAna000001",
  });
  await db.collection("_Session").insertOne(
    { _id: "s1", _session_token: "r:abc", _p_user: "_User$uAna000001" } as never,
  );
  await db.collection("_PushStatus").insertOne({ _id: "p1" } as never);
}

Deno.test({
  name:
    "parse import: copy, dry run, refusal without --merge, idempotent re-run, accounts, read by the engine",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const base = MONGO!.replace(/\/?(\?.*)?$/, "");
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const srcName = `zen_parse_src_${suffix}`;
    const dstName = `zen_parse_dst_${suffix}`;
    const from = `${base}/${srcName}?directConnection=true`;
    const to = `${base}/${dstName}?directConnection=true`;
    const client = await new MongoClient(`${base}/?directConnection=true`).connect();
    try {
      await seedParse(client, srcName);
      const dst = client.db(dstName);
      const lines: string[] = [];
      const log = (l: string) => lines.push(l);

      // Dry run: everything read and converted, nothing written.
      const dry = await importParse({ from, to, dryRun: true, batch: 3, log });
      assertEquals(dry.classes.map((c) => [c.className, c.objects]), [["GameScore", 7], [
        "_User",
        3,
      ], ["_Role", 1]]);
      assertEquals(dry.skipped.sort(), ["_PushStatus", "_Session"]);
      assertEquals((await dst.listCollections().toArray()).length, 0, "dry run writes nothing");
      assert(lines.some((l) => l.includes("GameScore: 3/7")), "progress per batch");

      // The copy.
      const calls: Parameters<AccountImporter["importAccounts"]>[0][] = [];
      const accounts: AccountImporter = {
        importAccounts: (users) => {
          calls.push(users);
          return Promise.resolve({ imported: users.map((u) => u.id), existing: [], conflicts: [] });
        },
      };
      const r = await importParse({ from, to, batch: 3, log, accounts });
      assertEquals(await dst.collection("GameScore").countDocuments(), 7);
      const g1 = await dst.collection("GameScore").findOne({ _id: "g1" } as never);
      assert(g1);
      assertEquals(g1.player, { __type: "Pointer", className: "_User", objectId: "uAna000001" });
      assertEquals(g1.loc, { type: "Point", coordinates: [-3.7, 40.4] });
      assertEquals(g1.photo, { __type: "File", name: "f1_photo.png" });
      assertEquals(g1.ACL, { "*": { r: true } });
      assertEquals(g1.friends, { __type: "Relation", className: "_User" });
      assert(g1.createdAt instanceof Date && g1.when instanceof Date);
      assertEquals(r.classes.find((c) => c.className === "GameScore")?.withoutAcl, 1);

      const users = await dst.collection("_User").find({}).toArray();
      assertEquals(users.length, 3, "the profiles are copied, the anonymous one too");
      const raw = JSON.stringify(users);
      for (
        const secret of [
          "$2b$",
          "_hashed_password",
          "_email_verify_token",
          "access_token",
          "_auth_data",
        ]
      ) {
        assert(!raw.includes(secret), `no ${secret} in _User`);
      }
      assertEquals(r.classes.find((c) => c.className === "_User")?.customFields, ["nickname"]);

      // Schemas: own classes copied, engine classes left to the engine.
      const schema = await dst.collection("_SCHEMA").findOne({ className: "GameScore" });
      assertEquals(schema?.fields.player, { type: "Pointer", targetClass: "_User" });
      assertEquals(schema?.fields.friends, { type: "Relation", targetClass: "_User" });
      assertEquals(schema?.clp.create, {});
      assertEquals(
        await dst.collection("_SCHEMA").countDocuments({ className: { $in: ["_User", "_Role"] } }),
        0,
      );

      // Relations, roles; sessions and Parse internals skipped.
      assertEquals(await dst.collection("_Join:friends:GameScore").countDocuments(), 2);
      assertEquals(await dst.collection("_Join:users:_Role").countDocuments(), 1);
      assertEquals(await dst.collection("_Role").countDocuments(), 1);
      assertEquals(await dst.collection("_Session").countDocuments(), 0);
      assertEquals(await dst.collection("_PushStatus").countDocuments(), 0);

      // Accounts: users with an e-mail or a username, same id, the username and a well-formed bcrypt hash; the hash
      // goes to engine-auth's socket only.
      const sent = calls.flat();
      assertEquals(sent.map((u) => u.id), ["uAna000001", "uBob000002"]);
      assertEquals(sent[0], {
        id: "uAna000001",
        email: "ana@example.com",
        emailVerified: true,
        username: "ana",
        passwordHash: ANA_HASH,
        // Only the provider's id, never its token.
        authData: { facebook: { id: "1" } },
        createdAt: sent[0].createdAt,
      });
      // Bob has no e-mail and a malformed hash: the username only. The anonymous user is not sent at all.
      assertEquals(Object.keys(sent[1]).sort(), ["createdAt", "id", "username"]);
      assertEquals(r.accounts, {
        imported: 2,
        existing: 0,
        conflicts: [],
        withoutLogin: 0,
        anonymousSkipped: 1,
        bcryptImported: 1,
        authDataSent: 1,
        warnings: [],
      });
      assertStringIncludes(summary(r), "Usuarios anónimos de Parse omitidos");

      assert(!lines.join("\n").includes("$2b$"));
      assert(!summary(r).includes("$2b$") && !JSON.stringify(r).includes("$2b$"));
      assertStringIncludes(summary(r), "GameScore: 7 objetos");

      // A second run refuses a target with data; with --merge it gives the same result.
      await assertRejects(() => importParse({ from, to, log }), Error, "--merge");
      await dst.collection("GameScore").updateOne({ _id: "g2" } as never, { $set: { score: -1 } });
      const again = await importParse({ from, to, merge: true, batch: 2, log });
      assertEquals(again.nonEmpty.length > 0, true);
      assertEquals(await dst.collection("GameScore").countDocuments(), 7);
      assertEquals((await dst.collection("GameScore").findOne({ _id: "g2" } as never))?.score, 20);
      assertEquals(await dst.collection("_Join:friends:GameScore").countDocuments(), 2);
      assertEquals(await dst.collection("_SCHEMA").countDocuments({ className: "GameScore" }), 1);

      // The engine serves the copy as Parse values.
      const { createZenithApp } = await import("@zuccadev-labs/zenith");
      const master = crypto.randomUUID() + crypto.randomUUID();
      const { handler } = await createZenithApp({
        appId: dstName,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: to,
        features: {},
      } as never);
      const get = async (path: string) => {
        const req = new Request(`http://zenith.test${path}`, {
          headers: { "X-Parse-Application-Id": dstName, "X-Parse-Master-Key": master },
        });
        (req as unknown as { __socketAddr: unknown }).__socketAddr = { hostname: "127.0.0.1" };
        const res = await handler!(req);
        return { status: res.status, body: await res.json() };
      };
      const one = await get("/classes/GameScore/g1");
      assertEquals(one.status, 200);
      assertEquals(one.body.objectId, "g1");
      assertEquals(one.body.createdAt, "2024-03-01T10:00:00.000Z");
      assertEquals(one.body.loc, { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 });
      assertEquals(one.body.when, { __type: "Date", iso: "2024-03-01T10:00:00.000Z" });
      assertEquals(one.body.player.objectId, "uAna000001");
      const related = await get(
        `/classes/_User?where=${
          encodeURIComponent(JSON.stringify({
            $relatedTo: {
              object: { __type: "Pointer", className: "GameScore", objectId: "g1" },
              key: "friends",
            },
          }))
        }`,
      );
      assertEquals(related.status, 200);
      assertEquals(related.body.results.map((u: { objectId: string }) => u.objectId).sort(), [
        "uAna000001",
        "uBob000002",
      ]);
      const near = await get(
        `/classes/GameScore?where=${
          encodeURIComponent(JSON.stringify({
            loc: {
              $nearSphere: { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 },
              $maxDistanceInKilometers: 1,
            },
          }))
        }`,
      );
      assertEquals(near.status, 200);
      assertEquals(near.body.results.length, 7);
    } finally {
      await client.db(srcName).dropDatabase().catch(() => {});
      await client.db(dstName).dropDatabase().catch(() => {});
      await client.close();
    }
  },
});

Deno.test({
  name:
    "parse import: accounts go to engine-auth's account/import over its socket, with username and hash",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    const { AccountSocketClient } = await import("@zuccadev-labs/zenith");
    const dir = await Deno.makeTempDir({ prefix: "zen-parse-sock-" });
    const path = `${dir}/account.sock`;
    const listener = Deno.listen({ transport: "unix", path });
    const seen: unknown[] = [];
    const serve = (async () => {
      const conn = await listener.accept();
      const buf = new Uint8Array(64 * 1024);
      const n = await conn.read(buf);
      const req = JSON.parse(new TextDecoder().decode(buf.subarray(0, n!)));
      seen.push(req);
      const ids = req.params.users.map((u: { id: string }) => u.id);
      const answer = {
        jsonrpc: "2.0",
        id: req.id,
        result: { imported: ids, existing: [], conflicts: [] },
      };
      await conn.write(new TextEncoder().encode(JSON.stringify(answer) + "\n"));
      conn.close();
    })();
    try {
      const r = await new AccountSocketClient(path).importAccounts([
        {
          id: "uAna000001",
          email: "ana@example.com",
          emailVerified: true,
          createdAt: 1,
          username: "ana",
          passwordHash: ANA_HASH,
        } as never,
      ]);
      await serve;
      assertEquals(r.imported, ["uAna000001"]);
      assertEquals((seen[0] as { method: string }).method, "account/import");
      assertEquals(
        Object.keys((seen[0] as { params: { users: object[] } }).params.users[0]).sort(),
        ["createdAt", "email", "emailVerified", "id", "passwordHash", "username"],
      );
    } finally {
      listener.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test("parse import: a Parse anonymous user is recognised by its anonymous auth data, and reported", () => {
  assert(isAnonymousParseUser({ _id: "u1", _auth_data_anonymous: { id: "x" } }));
  assert(
    !isAnonymousParseUser({ _id: "u2", _auth_data_anonymous: null }),
    "unlinked: not anonymous",
  );
  assert(!isAnonymousParseUser({ _id: "u3", username: "ana", _auth_data_facebook: { id: "1" } }));
  const accounts = {
    imported: 0,
    existing: 0,
    conflicts: [],
    withoutLogin: 0,
    anonymousSkipped: 0,
    bcryptImported: 0,
    authDataSent: 0,
    warnings: [],
  };
  const base = { dryRun: false, classes: [], relations: [], skipped: [], nonEmpty: [] };
  assert(
    !summary({ ...base, accounts }).includes("anónimos"),
    "nothing to say when there are none",
  );
  assertStringIncludes(
    summary({ ...base, accounts: { ...accounts, anonymousSkipped: 4 } }),
    "Usuarios anónimos de Parse omitidos (sin email ni contraseña; Zenith no tiene usuarios anónimos): 4",
  );
});

Deno.test("parse import: the summary lists conflicts and engine-auth's warnings by reason, never a hash", () => {
  const text = summary({
    dryRun: false,
    classes: [],
    relations: [],
    skipped: [],
    nonEmpty: [],
    accounts: {
      imported: 3,
      existing: 1,
      conflicts: [{ id: "u9", reason: "username_taken" }],
      withoutLogin: 2,
      anonymousSkipped: 0,
      bcryptImported: 2,
      authDataSent: 2,
      warnings: [
        { id: "u1", reason: "bad_username", suggestion: "juan-pérez" },
        { id: "u2", reason: "bad_username" },
        { id: "u3", reason: "unsupported_hash" },
        { id: "u4", reason: "authdata_unknown", provider: "facebook" },
      ],
    },
  });
  assertStringIncludes(
    text,
    "3 creadas, 1 ya estaban, 1 en conflicto, 2 con su contraseña de Parse",
  );
  assertStringIncludes(text, "2 sin email ni nombre de usuario");
  assertStringIncludes(text, "En conflicto (username_taken: u9)");
  assertStringIncludes(text, "Aviso de engine-auth (bad_username: u1 → juan-pérez, u2)");
  assertStringIncludes(text, "Aviso de engine-auth (unsupported_hash: u3)");
  assertStringIncludes(text, "Aviso de engine-auth (authdata_unknown: u4 (facebook))");
  assertStringIncludes(text, "proveedores de Parse (authData) para vincular en engine-auth: 2");
});

Deno.test("parse import: authDataIds keeps each provider's id, never anonymous, null or a bad name", () => {
  assertEquals(authDataIds(undefined), undefined);
  assertEquals(authDataIds([]), undefined);
  assertEquals(
    authDataIds([
      { k: "_auth_data_google", id: "g-1" },
      { k: "_auth_data_github", id: 4242 },
      { k: "_auth_data_anonymous", id: "x" },
      { k: "_auth_data_twitter" },
      { k: "_auth_data_apple", id: "" },
      { k: "_auth_data_a b", id: "1" },
    ]),
    { google: { id: "g-1" }, github: { id: "4242" } },
  );
});
