/**
 * A process that called a real syncbin library exits cleanly. syncbin-ffi keeps the library mapped until the process
 * ends; before 0.3.2 it did not, and about half of these children died with SIGSEGV (139) after their work was done.
 *
 *   ZUTOOL_LIB_DIR=… deno test -A tests/integration/native-feature-exit.test.ts
 */
import { assertEquals } from "@std/assert";

const DIR = Deno.env.get("SYNCBIN_LIB_DIR") ?? Deno.env.get("ZUTOOL_LIB_DIR");
const has = (() => {
  try {
    return !!DIR && Deno.build.os === "linux" && Deno.statSync(`${DIR}/libzutool_sign.so`).isFile;
  } catch {
    return false;
  }
})();

Deno.test({
  name: "native libraries: a process that used one on worker threads exits cleanly",
  ignore: !has,
  fn: async () => {
    const code = `
      const { openFeature } = await import("@zuccadev-labs/syncbin-ffi");
      const f = openFeature("sign", { dir: ${JSON.stringify(DIR)} });
      const keypair = () => f.callAsync("sign.keypair", { alg: "mldsa65-ed25519" });
      await keypair();
      await Promise.all([1, 2, 3, 4].map(keypair));
      f.close();`;
    const config = new URL("../../deno.json", import.meta.url).pathname;
    const codes = await Promise.all(Array.from({ length: 8 }, async () => {
      const out = await new Deno.Command(Deno.execPath(), {
        args: ["eval", "--config", config, "--no-check", code],
        stdout: "null",
        stderr: "null",
      }).output();
      return out.code;
    }));
    assertEquals(codes, Array(8).fill(0));
  },
});
