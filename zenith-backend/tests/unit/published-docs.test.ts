// What JSR and npm show of each package: no default Zenith left behind, and examples that compile.
import { assert, assertEquals } from "@std/assert";
import { walk } from "@std/fs/walk";
import { fromFileUrl } from "@std/path";
import { DEFAULT_PORT } from "../../src/core/defaults.ts";

const ROOT = new URL("../../../", import.meta.url);
const OLD_PORTS = /\b(23614|27614)\b/;

Deno.test("no published source or guide names the ports Zenith used before 1409", async () => {
  const stale: string[] = [];
  for (
    const dir of ["zenith-backend/src", "zenith-cli", "create-zenith", "sdk/Typescript", "docs"]
  ) {
    const walker = walk(fromFileUrl(new URL(dir, ROOT)), {
      includeDirs: false,
      exts: [".ts", ".tsx", ".mjs", ".js", ".md", ".mdx"],
      skip: [/node_modules/, /[\\/]dist[\\/]/],
    });
    for await (const file of walker) {
      if (OLD_PORTS.test(await Deno.readTextFile(file.path))) stale.push(file.path);
    }
  }
  for (
    const name of [
      "README.md",
      "README.es.md",
      "zenith-backend/README.md",
      "zenith-backend/README.es.md",
    ]
  ) {
    if (OLD_PORTS.test(await Deno.readTextFile(new URL(name, ROOT)))) stale.push(name);
  }
  assertEquals(stale, []);
});

Deno.test("the engine's front page on JSR uses the default port and its examples compile", async () => {
  const source = await Deno.readTextFile(new URL("zenith-backend/src/mod.ts", ROOT));
  const front = source.slice(0, source.indexOf(" * @module\n"));
  assert(front.includes(`localhost:${DEFAULT_PORT}`));
  const examples = [...front.matchAll(/^ \* ```ts\n([\s\S]*?)^ \* ```/gm)]
    .map((m) => m[1].replace(/^ \* ?/gm, ""));
  assertEquals(examples.length, 3);

  const dir = await Deno.makeTempDir({ dir: fromFileUrl(new URL("zenith-backend/tests/", ROOT)) });
  try {
    const files = await Promise.all(examples.map(async (code, i) => {
      const file = `${dir}/example${i}.ts`;
      await Deno.writeTextFile(
        file,
        code.replaceAll('"@zuccadev-labs/zenith"', '"../../src/mod.ts"'),
      );
      return file;
    }));
    const { success, stderr } = await new Deno.Command(Deno.execPath(), {
      args: ["check", "--frozen", ...files],
      cwd: fromFileUrl(new URL("zenith-backend/", ROOT)),
      env: { NO_COLOR: "1" },
    }).output();
    assert(success, new TextDecoder().decode(stderr));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
