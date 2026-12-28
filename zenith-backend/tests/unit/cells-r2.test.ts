/**
 * The buckets of the cells (cells/r2-store.ts) when several replicas write at once or one stops half way, and the
 * frame of a content (cells/r2.ts). What a cell sees is in tests/integration/cells-parity.test.ts.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { cellFrame, cellUnframe, type R2UploadedPart } from "../../src/traits/cells/r2.ts";
import {
  afterPrefix,
  conditionHolds,
  OBJECT_UPLOAD_CLASS,
  R2Store,
  rangeOf,
} from "../../src/traits/cells/r2-store.ts";
import { CellError } from "../../src/traits/cells/types.ts";
import type { ContentStore } from "../../src/traits/storage/content-store.ts";
import { fakeDb } from "./_fake_db.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const SPACE = { appId: "app", tenant: "acme", bucket: "FILES", prefix: "" };
const stream = (body: string | Uint8Array<ArrayBuffer>) => new Blob([body]).stream();

/** Two replicas on one database and one storage. */
function world() {
  const db = fakeDb() as Any;
  const kept = new Map<string, Uint8Array<ArrayBuffer>>();
  const store = {
    kind: "disk",
    async put(key: string, body: ReadableStream) {
      const bytes = new Uint8Array(await new Response(body as Any).arrayBuffer());
      kept.set(key, bytes);
      return bytes.length;
    },
    size: (key: string) => Promise.resolve(kept.get(key)?.length ?? null),
    read: (key: string, start: number, length: number) =>
      Promise.resolve(kept.has(key) ? stream(kept.get(key)!.slice(start, start + length)) : null),
    remove: (key: string) => Promise.resolve(void kept.delete(key)),
  } as unknown as ContentStore;
  const replica = () =>
    new R2Store({
      db: () => db,
      contents: () => ({ current: () => store, of: () => store }),
      maxBytes: () => 20 * 1024 * 1024,
    });
  const replicas = [replica(), replica()];
  const run = async (
    n: number,
    op: string,
    args: unknown[],
    body?: string | Uint8Array<ArrayBuffer>,
  ) =>
    (await replicas[n % 2].run(op, SPACE, args, body === undefined ? null : stream(body))) as Any;
  const text = async (key: string) => await new Response((await run(0, "get", [key])).body).text();
  return { db, kept, run, text };
}

Deno.test("cells R2: writes of two replicas leave one object and its content, never a mix", async () => {
  const { kept, run, text } = world();
  const many = await Promise.all(
    Array.from(
      { length: 20 },
      (_, i) => run(i, "put", ["k", { onlyIf: { etagDoesNotMatch: ["*"] } }], `v${i}`),
    ),
  );
  assertEquals(many.filter((r) => r.value).length, 1);
  assertEquals(kept.size, 1);
  await Promise.all(Array.from({ length: 20 }, (_, i) => run(i, "put", ["k", {}], `w${i}`)));
  assertEquals(kept.size, 1);
  assert(/^w\d+$/.test(await text("k")));
  // Read while it is written: always one of them, whole.
  const reads = await Promise.all(Array.from({ length: 20 }, async (_, i) => {
    await run(i, "put", ["k", {}], `x${i}`.padEnd(10, "."));
    return await text("k");
  }));
  assert(reads.every((t) => t.length === 10), reads.join());
  await Promise.all([run(0, "delete", [["k"]]), run(1, "delete", [["k"]])]);
  assertEquals(kept.size, 0);
});

Deno.test("cells R2: a write the database refuses leaves the object and its content as they were", async () => {
  const { db, kept, run, text } = world();
  await run(0, "put", ["k", {}], "old");
  const real = db.updateIf;
  db.updateIf = () => Promise.reject(new Error("database away"));
  await assertRejects(() => run(0, "put", ["k", {}], "new"), Error, "database away");
  assertEquals([kept.size, await text("k")], [1, "old"]);
  // The write arrived and its answer did not: the object has the new content, so it stays.
  db.updateIf = async (...args: Any[]) => {
    await real(...args);
    throw new Error("cut");
  };
  await run(0, "put", ["k", {}], "new");
  db.updateIf = real;
  assertEquals([kept.size, await text("k")], [1, "new"]);
});

Deno.test("cells R2: parts, complete and abort at once, and a complete that is repeated", async () => {
  const { db, kept, run, text } = world();
  const start = async () => (await run(0, "create", ["k", {}])).value as string;
  const part = async (n: number, id: string, body: string, i = 1) =>
    (await run(n, "part", ["k", id, i], body)).value as R2UploadedPart;
  for (let round = 0; round < 10; round++) {
    const id = await start();
    const first = await part(0, id, "aaa");
    // The part is written again while it is completed: one of the two, and nothing left over.
    const [done] = await Promise.allSettled([
      run(0, "complete", ["k", id, [first]]),
      part(1, id, "bbb"),
    ]);
    if (done.status === "rejected") {
      assertEquals(done.reason.code, "bad_request"); // the part had changed already
      await run(1, "abort", ["k", id]);
    } else {
      assertEquals(await text("k"), "aaa");
      const again = await run(1, "complete", ["k", id, [first]]);
      assertEquals(again.value.version, done.value.value.version);
    }
    assertEquals(kept.size, (await run(0, "head", ["k"])).value ? 1 : 0);
    assertEquals(db.rows[OBJECT_UPLOAD_CLASS].length, 0);
  }
  // Another key or customer cannot use an upload.
  const id = await start();
  await assertRejects(() => run(0, "part", ["other", id, 1], "x"), CellError, "(10024)");
  await assertRejects(() => run(0, "part", ["k", `${id}x`, 1], "x"), CellError, "(10024)");
  await assertRejects(() => run(0, "part", ["k", { $ne: "" }, 1], "x"), CellError, "(10024)");
  const wrong = { partNumber: 1, etag: "x" };
  await part(0, id, "x");
  await assertRejects(() => run(0, "complete", ["k", id, [wrong]]), CellError, "(10025)");
  // A complete that was refused does not close the upload.
  await run(0, "complete", ["k", id, [await part(0, id, "y")]]);
  assertEquals(await text("k"), "y");
});

Deno.test("cells R2: a content without its end throws, both ways", async () => {
  const whole = new Uint8Array(
    await new Response(cellFrame({ a: 1 }, new Blob(["x".repeat(70_000)])) as BodyInit)
      .arrayBuffer(),
  );
  for (const cut of [whole.length, whole.length - 1, whole.length - 4, 100]) {
    const { head, body } = await cellUnframe(stream(whole.slice(0, cut)));
    assertEquals(head, { a: 1 });
    const read = new Response(body as BodyInit).text();
    if (cut === whole.length) assertEquals((await read).length, 70_000);
    else await assertRejects(() => read, Error, "cut before its end");
  }
  // Byte by byte.
  const slow = ReadableStream.from(Array.from(whole.slice(0, 40), (b) => Uint8Array.of(b)));
  assertEquals((await cellUnframe(slow)).head, { a: 1 });
  await assertRejects(() => cellUnframe(stream("x".repeat(70_000))), Error, "64 KiB");
  await assertRejects(() => cellUnframe(stream("{\n")), Error, "not JSON");
  await assertRejects(() => cellUnframe(null), Error, "cut");
});

Deno.test("cells R2: conditions, ranges and the end of a prefix", () => {
  const row = { etag: "e", uploaded: 1_000_500 };
  const at = (ms: number) => new Date(ms);
  for (
    const [condition, holds] of [
      [{ etagMatches: ["e"] }, true],
      [{ etagMatches: ["x"] }, false],
      [{ etagDoesNotMatch: ["*"] }, false],
      [{ uploadedBefore: at(1_000_501) }, true],
      [{ uploadedBefore: at(1_000_500) }, false],
      [{ uploadedAfter: at(1_000_499) }, true],
      [{ uploadedAfter: at(1_000_500) }, false],
      // In a header the date has no milliseconds: its own is not after it.
      [{ uploadedAfter: at(1_000_000), seconds: true }, false],
      [{ uploadedBefore: at(1_000_000), seconds: true }, true],
      // With an etag, its date does not count.
      [{ etagMatches: ["e"], uploadedBefore: at(1) }, true],
      [{ etagDoesNotMatch: ["x"], uploadedAfter: at(2_000_000) }, true],
    ] as Array<[Any, boolean]>
  ) assertEquals(conditionHolds(condition, row), holds, JSON.stringify(condition));
  assert(conditionHolds({ etagDoesNotMatch: ["*"] }, null));
  assert(!conditionHolds({ etagMatches: ["*"] }, null));

  assertEquals(rangeOf({ suffix: 50 }, 10), { offset: 0, length: 10 });
  assertEquals(rangeOf(undefined, 0), { offset: 0, length: 0 });
  for (const bad of [{ offset: 10 }, { header: "bytes=10-" }, { offset: 1.5 }, {}, { x: 1 }]) {
    assertThrows(() => rangeOf(bad, 10), CellError);
  }
  assertEquals([afterPrefix("a/"), afterPrefix("a\u{10ffff}"), afterPrefix("\u{10ffff}")], [
    ...["a0", "b", null],
  ]);
});

Deno.test("cells R2: a customer whose content cannot be deleted keeps its record, and is asked again", async () => {
  const { db, kept, run } = world();
  await run(0, "put", ["k", {}], "acme's");
  const own = db.rows["_CellObject"][0];
  let fail = true;
  const store = {
    remove: (key: string) =>
      fail
        ? Promise.reject(new Error("the storage is down"))
        : Promise.resolve(void kept.delete(key)),
  } as unknown as ContentStore;
  const r2 = new R2Store({
    db: () => db,
    contents: () => ({ current: () => store, of: () => store }),
    maxBytes: () => 1,
  });
  await assertRejects(() => r2.eraseTenant("acme"), Error, "the storage is down");
  assertEquals([db.rows["_CellObject"], kept.size], [[own], 1]);
  fail = false;
  assertEquals(await r2.eraseTenant("acme"), 1);
  assertEquals([db.rows["_CellObject"], kept.size], [[], 0]);
});

Deno.test("cells R2: a database without conditional deletes is refused before anything is stored", async () => {
  const { db, kept, run } = world();
  // As db.trait.ts over ScyllaDB: the method is there, and throws.
  db.supports = (name: string) => name !== "deleteIf";
  db.deleteIf = () => {
    throw new Error("db.deleteIf: this database adapter has no conditional deletes");
  };
  const e = await assertRejects(() => run(0, "put", ["k", {}], "x"), CellError, "need MongoDB");
  assertEquals([(e as CellError).code, kept.size], ["unsupported", 0]);
  const r2 = new R2Store({ db: () => db, contents: () => undefined, maxBytes: () => 1 });
  assertEquals(await r2.eraseTenant("acme"), 0, "its customers can still be deleted");
});
