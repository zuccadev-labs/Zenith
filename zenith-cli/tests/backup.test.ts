/**
 * `zen backup` and `zen restore` between two engines on MongoDB: everything is copied, and compared document by
 * document in the database, not by what the commands say.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Decimal128, MongoClient } from "mongodb";
import { createZenithApp } from "@zuccadev-labs/zenith";
import { openBlocks, sealBlocks } from "@zuccadev-labs/zenith/backup";
import { run as backup } from "../commands/backup.ts";
import { run as restore } from "../commands/restore.ts";

// deno-lint-ignore no-explicit-any
type Doc = Record<string, any>;
const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const KEY = "k".repeat(32);

const collect = async (s: AsyncIterable<Uint8Array>) =>
  new Uint8Array(await new Response(ReadableStream.from(s) as ReadableStream).arrayBuffer());
async function* once(b: Uint8Array) {
  yield b;
}

Deno.test("blocks of a backup: any size comes back, and a change, a cut or another name do not", async () => {
  for (const n of [0, 1, 1024 * 1024, 1024 * 1024 + 1, 3_000_000]) {
    const plain = new Uint8Array(n).map((_, i) => i * 31);
    const sealed = await collect(sealBlocks(KEY, once(plain), "a"));
    assertEquals(await collect(openBlocks(KEY, once(sealed), "a")), plain);
    await assertRejects(() => collect(openBlocks(KEY, once(sealed), "b")));
    await assertRejects(() => collect(openBlocks(KEY + "x", once(sealed), "a")));
    const changed = sealed.slice();
    changed[changed.length - 1] ^= 1;
    await assertRejects(() => collect(openBlocks(KEY, once(changed), "a")));
    await assertRejects(() => collect(openBlocks(KEY, once(sealed.slice(0, -1)), "a")));
  }
  // Cut exactly between two blocks.
  const sealed = await collect(sealBlocks(KEY, once(new Uint8Array(2 * 1024 * 1024)), "a"));
  const first = 4 + new DataView(sealed.buffer).getUint32(0);
  await assertRejects(() => collect(openBlocks(KEY, once(sealed.slice(0, first)), "a")));
});

Deno.test("zen backup: sensitive fields do not go out in the clear unless told", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zen-backup-" });
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen() {} },
    () =>
      Response.json({
        format: 1,
        sensitive: ["Patient.ssn"],
        classes: [],
        schemas: [],
        excluded: [],
      }),
  );
  Deno.env.set("ZENITH_SERVER_URL", `http://127.0.0.1:${server.addr.port}`);
  Deno.env.set("ZENITH_MASTER_KEY", "m");
  try {
    await assertRejects(() => said(() => backup([dir])), Error, "Patient.ssn");
    assertEquals([...Deno.readDirSync(dir)].length, 0);
    await assertRejects(() => said(() => backup([dir, "--key", "short"])), Error, "32 caracteres");
    await said(() => backup([dir, "--allow-plain"]));
  } finally {
    Deno.env.delete("ZENITH_SERVER_URL");
    Deno.env.delete("ZENITH_MASTER_KEY");
    await server.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
});

/** Runs `fn` with the output of the commands kept, and answers it. */
async function said(fn: () => Promise<void>): Promise<string> {
  const { log, warn } = console;
  const out: string[] = [];
  console.log = console.warn = (...a: unknown[]) => {
    const line = a.join(" ");
    if (!line.startsWith("{")) out.push(line); // not the engines' own log
  };
  try {
    await fn();
  } finally {
    Object.assign(console, { log, warn });
  }
  return out.join("\n");
}

Deno.test({
  name: "zen backup and zen restore: an app comes back whole in another one",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async (t) => {
    const work = await Deno.makeTempDir({ prefix: "zen-backup-" });
    Deno.env.set("ZENITH_FILES_DIR", join(work, "contents"));
    const uri = `${MONGO}/?directConnection=true`;
    const mongo = await new MongoClient(uri).connect();
    const servers: Deno.HttpServer[] = [];
    const apps: string[] = [];
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const stamp = Date.now();
    const boot = async (name: string) => {
      const appId = `${name}${stamp}`;
      apps.push(appId);
      const { handler } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: uri,
        allowCustomObjectId: true,
        // deno-lint-ignore no-explicit-any
      } as any);
      // deno-lint-ignore no-explicit-any
      const s = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, handler as any);
      servers.push(s as Deno.HttpServer);
      return { appId, url: `http://127.0.0.1:${(s.addr as Deno.NetAddr).port}` };
    };
    const use = (app: { appId: string; url: string }, url = app.url) => {
      Deno.env.set("ZENITH_SERVER_URL", url);
      Deno.env.set("ZENITH_APP_ID", app.appId);
      Deno.env.set("ZENITH_MASTER_KEY", masterKey);
    };
    const call = async (
      app: { appId: string; url: string },
      method: string,
      path: string,
      body?: unknown,
      type = "application/json",
    ): Promise<Doc> => {
      const res = await fetch(app.url + path, {
        method,
        headers: {
          "X-Parse-Application-Id": app.appId,
          "X-Parse-Master-Key": masterKey,
          "Content-Type": type,
        },
        body: body === undefined
          ? undefined
          : body instanceof Uint8Array
          ? body as BodyInit
          : JSON.stringify(body),
      });
      const text = await res.text();
      assert(res.ok, `${method} ${path}: ${res.status} ${text}`);
      return text ? JSON.parse(text) : {};
    };
    /** Every document of the collections that travel, as BSON types print. */
    const dump = async (appId: string) => {
      const db = mongo.db(appId);
      const out: Record<string, string[]> = {};
      for (const { name } of await db.listCollections().toArray()) {
        if (
          !/^(_User|_Role|_File|_Installation|_CmsEntry|Post|Author|Raw|Empty|_Join:.*)$/.test(name)
        ) continue;
        const docs = await db.collection(name).find().sort({ _id: 1 }).toArray();
        if (!docs.length) continue;
        out[name] = docs.map(({ storageKey: _k, ...d }) => Deno.inspect(d, { depth: 20 }));
      }
      return out;
    };

    const a = await boot("bka");
    const db = mongo.db(a.appId);
    const big = crypto.getRandomValues(new Uint8Array(65_536));
    const content = new Uint8Array(3 * 1024 * 1024).map((_, i) => 32 + big[i % big.length] % 90);
    try {
      await call(a, "POST", "/schemas/Author", {
        fields: { name: { type: "String", required: true } },
        classLevelPermissions: { find: { requiresAuthentication: true }, get: {}, create: {} },
      });
      const author = await call(a, "POST", "/classes/Author", { name: "Ada" });
      await call(a, "POST", "/schemas/Post", {
        fields: {
          title: { type: "String" },
          at: { type: "Date" },
          place: { type: "GeoPoint" },
          author: { type: "Pointer", targetClass: "Author" },
          readers: { type: "Relation", targetClass: "Author" },
          state: { type: "String", defaultValue: "draft" },
          cover: { type: "File" },
        },
        indexes: { byTitle: { title: 1, at: -1 } },
      });
      await call(a, "POST", "/schemas/Empty", { fields: { x: { type: "Number" } } });
      const file = await call(a, "POST", "/files/a%20b.txt", content, "text/plain");
      const pointer = { __type: "Pointer", className: "Author", objectId: author.objectId };
      await call(a, "POST", "/classes/Post", {
        title: "ñandú 🦆",
        at: { __type: "Date", iso: "2020-02-29T10:00:00.123Z" },
        place: { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 },
        author: pointer,
        readers: { __op: "AddRelation", objects: [pointer] },
        cover: { __type: "File", name: file.name },
        ACL: { "*": { read: true }, "role:editors": { write: true } },
        deep: {
          list: [1, { when: { __type: "Date", iso: "2021-01-01T00:00:00.000Z" } }],
          no: null,
        },
      });
      // More than a page, with the two kinds of id, and what only somebody who writes in MongoDB can store.
      await db.collection("Post").insertMany(
        Array.from({ length: 1300 }, (_, i) => ({
          ...(i % 2 ? { _id: `p${i}` } : {}),
          title: `t${i}`,
          createdAt: new Date(1e12 + i),
          updatedAt: new Date(1e12 + i * 2),
          // deno-lint-ignore no-explicit-any
        })) as any[],
      );
      await db.collection("Raw").insertMany([
        { n: NaN, d: Decimal128.fromString("1.10"), when: new Date(5) },
        { b: new Uint8Array([1, 2, 3]), inf: -Infinity },
      ]);
      // A row older than the `required` of its class, with no dates.
      await db.collection("Author").insertOne({ old: true });
      await db.collection("_User").insertOne({
        // deno-lint-ignore no-explicit-any
        _id: "user1" as any,
        username: "ada",
        email: "ada@example.com",
        createdAt: new Date(1),
      });
      await call(a, "POST", "/roles", {
        name: "editors",
        ACL: { "*": { read: true } },
        users: {
          __op: "AddRelation",
          objects: [{ __type: "Pointer", className: "_User", objectId: "user1" }],
        },
      });
      await call(a, "PUT", "/schemas/_User", { fields: { nick: { type: "String" } } });
      await call(a, "PUT", "/config", {
        params: { hello: "world", limits: { max: 3 }, hidden: "x" },
        masterKeyOnly: { hidden: true },
      });
      const secret = await call(a, "POST", "/zen/api-keys", {
        name: "k",
        scopes: ["data:read"],
      });
      await db.collection("_Session").insertOne({ sessionHash: "abcdefsession" });
      await db.collection("_Mystery").insertOne({ token: "unknownclass" });
      const before = await dump(a.appId);

      const plain = join(work, "plain");
      await t.step("a backup says what it leaves out, and holds no key nor session", async () => {
        use(a);
        const out = await said(() => backup([plain]));
        assertStringIncludes(out, "_Session (1)");
        assertStringIncludes(out, "_Mystery (1): a server class the backup does not know");
        const m = JSON.parse(await Deno.readTextFile(join(plain, "manifest.json")));
        assertEquals(m.classes.find((c: Doc) => c.className === "Post").rows, 1301);
        assertEquals(m.files.count, 1);
        const names = m.classes.map((c: Doc) => c.className);
        assert(!names.some((n: string) => /Session|Mystery|api_keys/.test(n)), names.join());
        let all = "";
        for (const part of [m.schemas, m.config, ...m.classes.flatMap((c: Doc) => c.parts)]) {
          const f = await Deno.open(join(plain, part.path));
          all += await new Response(f.readable.pipeThrough(new DecompressionStream("gzip"))).text();
        }
        assert(all.includes("ñandú"));
        for (const s of ["abcdefsession", "unknownclass", masterKey, secret.value ?? secret.key]) {
          assert(s && !all.includes(s), "a secret is in the backup");
        }
        assertEquals((await Deno.stat(join(plain, "manifest.json"))).mode! & 0o777, 0o600);
        await assertRejects(() => said(() => backup([plain])), Error, "ya tiene una copia entera");
      });

      const b = await boot("bkb");
      await t.step("--dry-run writes nothing", async () => {
        use(b);
        assertStringIncludes(await said(() => restore([plain, "--dry-run"])), "Se puede restaurar");
        assertEquals(Object.keys(await dump(b.appId)), ["_Role"]);
      });

      await t.step("restored, every document, index, CLP and file is the same", async () => {
        use(b);
        assertStringIncludes(await said(() => restore([plain])), "Comprobado");
        assertEquals(await dump(b.appId), before);
        for (const c of ["Post", "Author", "Empty", "_User"]) {
          const [x, y] = [
            await call(a, "GET", `/schemas/${c}`),
            await call(b, "GET", `/schemas/${c}`),
          ];
          for (const k of ["fields", "classLevelPermissions", "indexes"]) assertEquals(y[k], x[k]);
        }
        const indexes = async (id: string) =>
          await Promise.all(
            ["Post", "_Join:readers:Post", "_Join:users:_Role"].map(async (c) =>
              (await mongo.db(id).collection(c).indexes()).map((i) => [i.name, !!i.unique]).sort()
            ),
          );
        assertEquals(await indexes(b.appId), await indexes(a.appId));
        assertEquals(await call(b, "GET", "/config"), await call(a, "GET", "/config"));
        const post = (await call(
          b,
          "GET",
          "/classes/Post?where=%7B%22place%22%3A%7B%22%24exists%22%3Atrue%7D%7D",
        )).results[0];
        const got = await (await fetch(post.cover.url.replace("http://localhost:1/parse", b.url)))
          .arrayBuffer();
        assertEquals(new Uint8Array(got), content);
        const related = encodeURIComponent(JSON.stringify({
          $relatedTo: {
            object: { __type: "Pointer", className: "Post", objectId: post.objectId },
            key: "readers",
          },
        }));
        const readers = await call(b, "GET", `/classes/Author?where=${related}`);
        assertEquals(readers.results.map((r: Doc) => r.objectId), [author.objectId]);
        // The files of the two apps are apart, though their directory is one.
        await call(b, "DELETE", `/files/${post.cover.name}`).catch(() => {});
        assertEquals(await mongo.db(b.appId).collection("_File").countDocuments(), 0);
        const still = await fetch(`${a.url}/files/${post.cover.name}`, {
          headers: { "X-Parse-Application-Id": a.appId, "X-Parse-Master-Key": masterKey },
        });
        assertEquals((await still.arrayBuffer()).byteLength, content.byteLength);
      });

      await t.step(
        "an app with rows is refused; --merge leaves what differs, --overwrite takes it",
        async () => {
          use(b);
          await assertRejects(() => said(() => restore([plain])), Error, "no está vacía");
          const posts = mongo.db(b.appId).collection<{ _id: string } & Doc>("Post");
          await posts.updateOne({ _id: "p1" }, { $set: { title: "mine", extra: 1 } });
          await posts.deleteOne({ _id: "p3" });
          await call(b, "PUT", "/config", { params: { hello: "mine" } });
          const e = await assertRejects(() => said(() => restore([plain, "--merge"])), Error);
          assertStringIncludes(e.message, "Post, distintas en la app: 1 (p1)");
          assertStringIncludes(e.message, "hello");
          assertEquals((await posts.findOne({ _id: "p1" }))!.title, "mine");
          assert(await posts.findOne({ _id: "p3" }), "what was missing is there");
          await said(() => restore([plain, "--merge", "--overwrite"]));
          const canon = (d: Record<string, string[]>) => d; // same order of keys: only `title` was changed
          assertEquals(canon(await dump(b.appId)), before);
          assertEquals((await call(b, "GET", "/config")).params.hello, "world");
        },
      );

      await t.step("a damaged backup is refused before anything is written", async () => {
        const c = await boot("bkc");
        use(c);
        const m = JSON.parse(await Deno.readTextFile(join(plain, "manifest.json")));
        const path = join(plain, m.classes.find((x: Doc) => x.className === "Post").parts[0].path);
        const good = await Deno.readFile(path);
        const bad = good.slice();
        bad[100] ^= 1;
        await Deno.writeFile(path, bad);
        await assertRejects(() => said(() => restore([plain])), Error, "está dañado");
        await Deno.writeFile(path, good);
        const f = join(plain, "files/00000001");
        const data = await Deno.readFile(f);
        await Deno.writeFile(f, data.slice(1));
        await assertRejects(() => said(() => restore([plain])), Error, "está dañado");
        await Deno.writeFile(f, data);
        assertEquals(Object.keys(await dump(c.appId)), ["_Role"]);
      });

      await t.step(
        "encrypted, cut again and again, both go on and nothing is lost",
        async () => {
          const d = await boot("bkd");
          // Between zen and the server: it lets a few requests through and then drops them all.
          let left = Infinity;
          let target = a.url;
          const proxy = Deno.serve(
            { port: 0, hostname: "127.0.0.1", onListen() {} },
            async (req) => {
              const u = new URL(req.url);
              if (left-- <= 0) return new Response('{"error":"cut"}', { status: 500 });
              const res = await fetch(target + u.pathname + u.search, {
                method: req.method,
                headers: req.headers,
                body: req.body,
              });
              return res;
            },
          );
          servers.push(proxy as Deno.HttpServer);
          const via = `http://127.0.0.1:${proxy.addr.port}`;
          const dir = join(work, "sealed");
          Deno.env.set("ZENITH_BACKUP_KEY", KEY);
          const untilDone = async (step: (n: number) => Promise<string>, budget: number) => {
            for (let n = 0;; n++) {
              left = budget + n;
              try {
                await step(n);
                return n;
              } catch (e) {
                assertStringIncludes((e as Error).message, "cut");
                assert(n < 60, "it never ends");
              }
            }
          };
          try {
            use(a, via);
            const cuts = await untilDone(
              (n) => said(() => backup(n && hasManifest(dir) ? [dir, "--resume"] : [dir])),
              2,
            );
            assert(cuts > 2, `${cuts} cuts`);
            const text = await Deno.readTextFile(join(dir, "manifest.json"));
            assertEquals([...Deno.readDirSync(dir)].map((e) => e.name).sort(), [
              "config.json.gz",
              "data",
              "files",
              "files.ndjson.gz",
              "manifest.json",
              "schemas.json.gz",
            ]);
            assert(JSON.parse(text).encrypted);
            const stored = await Deno.readFile(join(dir, "files/00000001"));
            assert(
              !new TextDecoder("latin1").decode(stored).includes(
                new TextDecoder("latin1").decode(content.slice(0, 32)),
              ),
            );

            target = d.url;
            use(d, via);
            const again = await untilDone(
              (n) => said(() => restore(n ? [dir, "--merge"] : [dir])),
              6,
            );
            assert(again > 2, `${again} cuts`);
            left = Infinity;
            assertEquals(await dump(d.appId), before);

            // Another key, or a manifest somebody changed.
            Deno.env.set("ZENITH_BACKUP_KEY", KEY + "x");
            await assertRejects(
              () => said(() => restore([dir, "--merge"])),
              Error,
              "La clave no es",
            );
            Deno.env.set("ZENITH_BACKUP_KEY", KEY);
            await Deno.writeTextFile(join(dir, "manifest.json"), text.replace("1301", "1300"));
            await assertRejects(() => said(() => restore([dir, "--merge"])), Error, "manifiesto");
          } finally {
            Deno.env.delete("ZENITH_BACKUP_KEY");
          }
        },
      );

      await t.step("only the whole master key reaches the routes", async () => {
        const callers: Record<string, string>[] = [
          {},
          { "Zen-Api-Key": String(secret.value ?? secret.key) },
        ];
        for (const headers of callers) {
          for (
            const [method, path] of [
              ["GET", "/zen/backup"],
              ["GET", "/zen/backup/rows/Post"],
              ["GET", "/zen/backup/files/x"],
              ["POST", "/zen/restore/rows/Post"],
              ["PUT", "/zen/restore/files/x"],
            ]
          ) {
            const res = await fetch(a.url + path, {
              method,
              headers: { "X-Parse-Application-Id": a.appId, ...headers },
              body: method === "GET" ? undefined : "{}",
            });
            await res.body?.cancel();
            assert(res.status === 401 || res.status === 403, `${method} ${path}: ${res.status}`);
          }
        }
        for (const c of ["_Session", "api_keys", "_SCHEMA", "_Join:x:_Session", "../x"]) {
          const res = await fetch(`${a.url}/zen/backup/rows/${encodeURIComponent(c)}`, {
            headers: { "X-Parse-Application-Id": a.appId, "X-Parse-Master-Key": masterKey },
          });
          assertEquals(res.status, 403, c);
          await res.body?.cancel();
        }
      });
    } finally {
      for (const v of ["SERVER_URL", "APP_ID", "MASTER_KEY", "FILES_DIR"]) {
        Deno.env.delete(`ZENITH_${v}`);
      }
      await Promise.all(servers.map((s) => s.shutdown()));
      for (const id of apps) await mongo.db(id).dropDatabase();
      await mongo.close();
      await Deno.remove(work, { recursive: true });
    }
  },
});

const hasManifest = (dir: string) => {
  try {
    return Deno.statSync(join(dir, "manifest.json")).isFile;
  } catch {
    return false;
  }
};
