// The file `zen types` writes (zenith-cli/tests/types.test.ts keeps it) compiles against the SDK, and test/types/use.ts
// says what a program may and may not do with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("types of an app: fields, pointers and queries are checked, and code without types is not", () => {
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const tsc = spawnSync("npx", ["--no-install", "tsc", "-p", "test/types/tsconfig.json"], { cwd, encoding: "utf8" });
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
});
