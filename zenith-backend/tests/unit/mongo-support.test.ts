import { assertEquals, assertRejects } from "@std/assert";
import { retryDeadlock } from "../../src/adapters/database/mongo-support.ts";

Deno.test("retryDeadlock: runs again what PostgreSQL undid, until its time ends, and nothing else", async () => {
  let n = 0;
  const failing = (times: number, message: string) => () =>
    ++n <= times ? Promise.reject(new Error(message)) : Promise.resolve(n);
  assertEquals(await retryDeadlock(failing(7, "ERROR: deadlock detected")), 8);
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
