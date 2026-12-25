/**
 * Sets a package's version everywhere it is written, before a release (docs/package/README.md):
 *
 *   deno run -A tools/bump-version.ts zenith 0.3.0
 *   deno run -A tools/bump-version.ts zenith-client 0.2.1
 *
 * - every package: its manifest (deno.json or package.json) and its row in docs/package/README.md;
 * - zenith (the engine) also: ZENITH_VERSION in src/version.ts, ENGINE_VERSION in zenith-cli/zen.ts, the Helm chart's
 *   appVersion, the engine range in zenith-cli/deno.json, and CHANGELOG.md's "## Unreleased" becomes "## [x.y.z] — today" (a new empty Unreleased on top), the
 *   section the release workflow puts in the GitHub Release.
 * - zenith-cli also: VERSION in zenith-cli/zen.ts; zenith-client also: its package-lock.json.
 *
 * It only edits files; committing, the PR and the tag are yours.
 */
const PACKAGES: Record<string, { manifest: string; name: string }> = {
  zenith: {
    manifest: "zenith-backend/deno.json",
    name: "@zuccadev-labs/zenith",
  },
  "zenith-cli": {
    manifest: "zenith-cli/deno.json",
    name: "@zuccadev-labs/zenith-cli",
  },
  "zenith-client": {
    manifest: "sdk/Typescript/package.json",
    name: "@zuccadev-labs/zenith-client",
  },
  "create-zenith": {
    manifest: "create-zenith/package.json",
    name: "@zuccadev-labs/create-zenith",
  },
};
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const [key, version] = Deno.args;
const pkg = PACKAGES[key ?? ""];
if (!pkg || !SEMVER.test(version ?? "")) {
  console.error(
    `usage: bump-version.ts <${Object.keys(PACKAGES).join("|")}> <x.y.z>`,
  );
  Deno.exit(2);
}
const root = new URL("../", import.meta.url).pathname;
const edit = async (path: string, change: (s: string) => string) => {
  const before = await Deno.readTextFile(root + path);
  const after = change(before);
  if (after === before) {
    throw new Error(`${path}: nothing to change (is the pattern still there?)`);
  }
  await Deno.writeTextFile(root + path, after);
  console.log(`✓ ${path}`);
};
const replaceOnce = (s: string, re: RegExp, to: string) => {
  if (!re.test(s)) throw new Error(`pattern not found: ${re}`);
  return s.replace(re, to);
};

const old = JSON.parse(await Deno.readTextFile(root + pkg.manifest))
  .version as string;
if (old === version) {
  console.error(`${pkg.manifest} is already ${version}`);
  Deno.exit(1);
}
await edit(
  pkg.manifest,
  (s) => replaceOnce(s, /("version":\s*")[^"]+(")/, `$1${version}$2`),
);
await edit("docs/package/README.md", (s) =>
  replaceOnce(
    s,
    new RegExp(
      `(\\| \`${pkg.name.replace("/", "\\/")}\`\\s*\\| )${
        old.replaceAll(".", "\\.")
      }(\\s*\\|)`,
    ),
    `$1${version}$2`,
  ));

if (key === "zenith") {
  await edit(
    "zenith-backend/src/version.ts",
    (s) =>
      replaceOnce(
        s,
        /(export const ZENITH_VERSION = ")[^"]+(")/,
        `$1${version}$2`,
      ),
  );
  await edit(
    "zenith-cli/zen.ts",
    (s) =>
      replaceOnce(
        s,
        /(export const ENGINE_VERSION = ")[^"]+(")/,
        `$1${version}$2`,
      ),
  );
  await edit(
    "k8s/helm/zenith/Chart.yaml",
    (s) => replaceOnce(s, /(appVersion: ")[^"]+(")/, `$1${version}$2`),
  );
  // zen runs on this engine; `deno check zen.ts mod.ts` in zenith-cli then refreshes its lock.
  await edit(
    "zenith-cli/deno.json",
    (s) =>
      s.replace(
        /(jsr:@zuccadev-labs\/zenith@\^)\d+\.\d+\.\d+/,
        `$1${version}`,
      ),
  );
  const today = new Date().toISOString().slice(0, 10);
  await edit(
    "CHANGELOG.md",
    (s) =>
      replaceOnce(
        s,
        /^## Unreleased$/m,
        `## Unreleased\n\n## [${version}] — ${today}`,
      ),
  );
}
if (key === "zenith-cli") {
  await edit(
    "zenith-cli/zen.ts",
    (s) =>
      replaceOnce(s, /(export const VERSION = ")[^"]+(")/, `$1${version}$2`),
  );
}
if (key === "zenith-client") {
  // Its own version, twice at the top of the lock.
  await edit("sdk/Typescript/package-lock.json", (s) => {
    const at = s.indexOf('"dependencies"');
    return s.slice(0, at).replaceAll(`"version": "${old}"`, `"version": "${version}"`) + s.slice(at);
  });
}
console.log(
  `\n${pkg.name} ${old} → ${version}. Run deno fmt --config deno.docs.json on the docs, commit, open the PR.`,
);
