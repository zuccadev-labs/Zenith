import { defineBarritsConfig, parseTraitDescriptorJsDoc } from "@zuccadev-labs/barrits";

/**
 * barrits CLI configuration (`barrits info|build`), run from zenith-backend/:
 *
 *   deno task barrits build .     (deno run -A --frozen jsr:@zuccadev-labs/barrits@~0.3.1/cli)
 *
 * - The CLI anchors on a `barrits/` directory (without one it stops with "barrits directory not found"), so
 *   `barrits/` exists and stays empty; the code is read from `discoveryRoots`.
 * - A trait is an export whose own JSDoc carries `@barrits-trait <name>` and the other `@barrits-*` tags
 *   (`provides`, `consumes`, `tags`, `runtime`…), right above `export const XTrait = …`.
 * - barrits 0.3.1 reads those tags only under a `traits/` folder of a discovery root. The traits that live
 *   elsewhere (`src/adapters/`, `src/core/server.trait.ts`) are passed as `contracts.traits`, built from the
 *   same JSDoc, so there is still one source.
 * - The manifest goes to `.barrits/build-manifest.json` (not versioned).
 */

const SRC = new URL("./src/", import.meta.url);

/** `@barrits-trait` exports outside `src/traits/`, as barrits trait contracts. */
async function traitsOutsideTraitsDir() {
  const contracts = [];
  const queue = [SRC];
  while (queue.length > 0) {
    const dir = queue.shift()!;
    for await (const e of Deno.readDir(dir)) {
      const url = new URL(e.isDirectory ? `${e.name}/` : e.name, dir);
      const rel = url.pathname.slice(SRC.pathname.length);
      if (e.isDirectory) {
        if (rel !== "traits/") queue.push(url);
        continue;
      }
      if (!e.name.endsWith(".ts")) continue;
      const source = await Deno.readTextFile(url);
      for (
        const m of source.matchAll(
          /(\/\*\*(?:(?!\*\/)[\s\S])*?@barrits-trait[\s\S]*?\*\/)\s*\nexport const (\w+)/g,
        )
      ) {
        const meta = parseTraitDescriptorJsDoc(m[1]);
        if (!meta.name) continue;
        contracts.push({
          name: meta.name,
          sourceFile: rel,
          bindingName: m[2],
          factory: "createTraitDescriptor" as const,
          summary: meta.summary,
          requires: meta.requires,
          conflicts: meta.conflicts,
          state: meta.state,
          consumes: meta.consumes,
          provides: meta.provides,
          tags: meta.tags,
          runtimes: meta.runtimes,
        });
      }
    }
  }
  return contracts.sort((a, b) => a.name.localeCompare(b.name));
}

export default defineBarritsConfig({
  runtime: "deno",
  discoveryRoots: ["src"],
  traitConflictStrategy: "throw",
  contracts: { traits: await traitsOutsideTraitsDir() },
});
