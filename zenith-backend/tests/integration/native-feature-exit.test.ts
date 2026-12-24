/**
 * A process that called a real syncbin library exits cleanly (src/core/native-feature.ts). Without the pin, most of
 * these children die with SIGSEGV (139) after their work is done.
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
    const mod = new URL("../../src/core/native-feature.ts", import.meta.url).href;
    const code = `
      const { openPinnedFeature } = await import(${JSON.stringify(mod)});
      const f = openPinnedFeature("sign", { dir: ${JSON.stringify(DIR)} });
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
