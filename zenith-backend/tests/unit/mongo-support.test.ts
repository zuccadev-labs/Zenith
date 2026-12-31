import { assertEquals, assertRejects } from "@std/assert";
import { retryDeadlock } from "../../src/adapters/database/mongo-support.ts";

Deno.test("retryDeadlock: runs again what PostgreSQL undid, until its time ends, and nothing else", async () => {
  let n = 0;
  const failing = (times: number, message: string) => () =>
    ++n <= times ? Promise.reject(new Error(message)) : Promise.resolve(n);
  assertEquals(await retryDeadlock(failing(2, "ERROR: deadlock detected")), 3);
  n = 0;
  await assertRejects(
    () => retryDeadlock(failing(1e9, "deadlock detected"), 200),
    Error,
    "deadlock",
  );
  n = 0;
  await assertRejects(() => retryDeadlock(failing(1, "E11000 duplicate key")), Error, "E11000");
  assertEquals(n, 1);
});

Deno.test("retryDeadlock: what was undone comes back when the others are out, one at a time", async () => {
  const freed = Promise.withResolvers<string>();
  let inside = 0, most = 0;
  const write = () => {
    let first = true;
    return async () => {
      if (first) {
        first = false;
        throw new Error("deadlock detected");
      }
      most = Math.max(most, ++inside);
      await new Promise((r) => setTimeout(r, 20));
      inside--;
      return "again";
    };
  };
  const others = retryDeadlock(() => freed.promise);
  const undone = [1, 2, 3].map(() => retryDeadlock(write()));
  await new Promise((r) => setTimeout(r, 900));
  assertEquals(most, 0, "one of the first round is still inside");
  freed.resolve("first");
  assertEquals(await Promise.all([others, ...undone]), ["first", "again", "again", "again"]);
  assertEquals(most, 1);
});
