/**
 * Customers' own buckets without a server: how many calls go out at once, what a failure tells, and what a customer may
 * not write. The real engine and a real bucket: tests/integration/files-tenant-bucket.test.ts.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  engineStorageStore,
  type StorageEngine,
  TenantStoreError,
} from "../../src/adapters/storage/engine-storage.adapter.ts";
import { bytesOf } from "../../src/traits/storage/content-store.ts";
import {
  FILE_CONNECTION_CLASS,
  openTenantStorage,
  tenantFiles,
} from "../../src/traits/storage/tenant-connections.ts";
import { fakeDb } from "./_fake_db.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const at = { bucket: "own", accessKeyId: "ID", secretAccessKey: "SECRET-1" };

/** engine-storage over a map: the calls it needs, with files as the real one. */
function fakeEngine(before: (op: string, args: Any) => unknown = () => {}) {
  const objects = new Map<string, Uint8Array>();
  const engine = {
    callAsync: async (op: string, args: Any) => {
      await before(op, args);
      const id = `${args.connection.prefix ?? ""}${args.scope}/${args.key}`;
      const found = objects.get(id);
      switch (op) {
        case "upload":
          objects.set(id, await Deno.readFile(args.file));
          return {};
        case "delete":
          for (const k of args.keys) {
            objects.delete(`${args.connection.prefix ?? ""}${args.scope}/${k}`);
          }
          return { failed: [] };
        case "head":
        case "download":
          if (!found) throw new Error("not_found: there is no such object");
          if (op === "head") return { size: found.byteLength };
          await Deno.writeFile(args.file, found.slice(args.offset, args.offset + args.length));
          return {};
      }
      throw new Error(`unsupported: ${op}`);
    },
  } as unknown as StorageEngine;
  return { engine, objects };
}

Deno.test("tenant bucket: four calls at once for a customer, twelve in all, and the rest wait their turn", async () => {
  const now = new Map<string, number>();
  let all = 0;
  const most = { tenant: 0, all: 0 };
  const { engine } = fakeEngine(async (_op, { scope }) => {
    now.set(scope, (now.get(scope) ?? 0) + 1);
    most.all = Math.max(most.all, ++all);
    most.tenant = Math.max(most.tenant, now.get(scope)!);
    await new Promise((r) => setTimeout(r, 5));
    now.set(scope, now.get(scope)! - 1);
    all--;
  });
  const sizes = await Promise.all(
    ["a", "b", "c", "d"].flatMap((t) => {
      const store = engineStorageStore(engine, t, () => Promise.resolve(at));
      return Array.from({ length: 10 }, () => store.size("k"));
    }),
  );
  assertEquals([sizes.length, new Set(sizes)], [40, new Set([null])]);
  assertEquals(most, { tenant: 4, all: 12 });
});

Deno.test("tenant bucket: a failure gives the engine's word and never the secret; a cut content is an error", async () => {
  const refuse = fakeEngine(() => {
    throw new Error("bad_key: SECRET-1 is not accepted");
  });
  const store = engineStorageStore(refuse.engine, "a", () => Promise.resolve(at));
  const e = await assertRejects(() => store.size("k"), TenantStoreError);
  assertEquals([e.reason, e.message.includes("SECRET-1")], ["bad_key", false]);

  const { engine, objects } = fakeEngine();
  const own = engineStorageStore(engine, "a", () => Promise.resolve(at));
  objects.set("a/k", new Uint8Array(9 * 1024 * 1024).fill(7));
  const read = await bytesOf((await own.read("k", 1, 9 * 1024 * 1024 - 1))!);
  assert(read.byteLength === 9 * 1024 * 1024 - 1 && read.every((b) => b === 7));
  const cut = (await own.read("k", 0, 10 * 1024 * 1024))!;
  await assertRejects(() => bytesOf(cut), TenantStoreError, "cut short");
});

Deno.test("tenant bucket: what a customer may not write, whose key is kept, and a bucket in use", async () => {
  const name = "ZENITH_CHANNEL_SECRETS_KEY";
  const before = Deno.env.get(name);
  Deno.env.set(name, "x".repeat(40));
  try {
    const db = fakeDb();
    const { engine, objects } = fakeEngine();
    const files = tenantFiles(db, engine, { allowHosts: ["http://10.0.0.5:9000"] }, "my app");
    const good = { ...at, endpoint: "https://s3.example.com" };
    for (
      const wrong of [
        { ...good, endpoint: "http://s3.example.com" },
        { ...good, endpoint: "https://u:p@s3.example.com" },
        { ...good, endpoint: "https://s3.example.com/x" },
        { ...good, bucket: "../other" },
        { ...good, bucket: "UPPER" },
        { ...good, secretAccessKey: undefined },
        { ...good, prefix: "other/" },
        { ...good, allowHosts: ["http://127.0.0.1"] },
        at, // AWS without a region
      ]
    ) {
      await assertRejects(() => files.api.set("a", wrong as Any), Error, undefined, wrong.bucket);
    }
    assertEquals(await files.current("a"), null);
    assertEquals((await files.api.set("a", good)).hasKey, true);
    assertEquals(objects.size, 0);
    assertEquals(
      JSON.stringify(await db.find(FILE_CONNECTION_CLASS, {})).includes("SECRET-1"),
      false,
    );
    const { accessKeyId: _a, secretAccessKey: _s, ...place } = good;
    await files.api.set("a", { ...place, region: "eu-west-1" });
    // The stored key never goes to another address.
    await assertRejects(
      () => files.api.set("a", { ...place, endpoint: "https://elsewhere.example.com" }),
      Error,
      "required",
    );
    await files.api.set("b", { ...at, endpoint: "http://10.0.0.5:9000" });

    await (await files.current("a"))!.put("k", new Blob(["x"]).stream(), "text/plain", 1);
    assertEquals([...objects.keys()], ["my_app/a/k"]);
    await db.create("_File", { name: "f", tenantId: "a", store: "tenant", storageKey: "k" });
    await assertRejects(() => files.api.set("a", { ...good, bucket: "other" }), Error, "files in");
    await assertRejects(() => files.api.remove("a"), Error, "files in");
    await files.api.set("a", { ...good, secretAccessKey: "SECRET-2" });
    assertEquals([await files.api.forget("a"), await files.api.remove("a")], [true, false]);
    await assertRejects(() => files.store("a").size("k"), Error, "no bucket");
  } finally {
    before === undefined ? Deno.env.delete(name) : Deno.env.set(name, before);
  }
  assertThrows(() => openTenantStorage({ allowHosts: ["10.0.0.5"] }), Error, "allowHosts");
});
