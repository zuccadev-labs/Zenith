/**
 * Fails when a test file would never run in the CI: no job of `.github/workflows/ci.yml` runs it, or the ones that do lack
 * a variable it asks for (`Deno.env.get("…")`, in it or in the helpers it imports), so its tests are always ignored.
 *
 * What stays out on purpose is in `OUT`, with its reason. A variable that only changes how a test runs is in `OPTIONAL`.
 *
 * Usage: deno run -A --frozen --config zenith-backend/deno.json tools/ci-tests.ts
 */
import { dirname, globToRegExp, join, normalize } from "@std/path";

/** A file, or a file and the variable of some of its tests: why the CI does not run them. */
const OUT: Record<string, string> = {
  "zenith-backend/tests/integration/billing-stripe-real.test.ts": "a Stripe account in test mode",
  "zenith-backend/tests/integration/captcha.test.ts ZENITH_TEST_CAPTCHA":
    "the servers of Cloudflare, hCaptcha and Google: a failure of theirs would stop every pull request",
  "zenith-backend/tests/integration/engine-auth.test.ts ENGINE_AUTH_PURGE_WAIT":
    "waits five minutes for the sweep of engine-auth",
  "zenith-backend/tests/unit/cells-workerd.test.ts WORKERD_BIN":
    "it hides the variable, does not need it",
  "tests/e2e/crm_erp.test.ts":
    "tests the doubles written in the file itself, nothing of the engine",
  "tests/e2e/phase1.test.ts": "the same",
  "tests/e2e/phase2.test.ts": "the same",
  "tests/e2e/phase3.test.ts": "the same",
};

const OPTIONAL = new Set([
  ...["ZENITH_MASTER_KEY", "ZENITH_API_KEY", "ZENITH_SERVER_URL", "ZENITH_PORT"],
  ...["ZENITH_ALLOW_INSECURE_HTTP"],
  ...["ENGINE_AUTH_LIB_DIR", "ENGINE_PUSH_SOCKET", "SYNCBIN_KEYRING_MASTER", "VAULT_ADDR"],
  ...["XDG_RUNTIME_DIR", "NOPE_X", "UPDATE_GOLDEN", "PORT", "ZENITH_APP_ID", "ZENITH_CELLS_DIR"],
  ...["ZENITH_CHANNEL_SECRETS_KEY", "ZENITH_DATABASE_URI", "ZENITH_HOSTNAME", "ZENITH_MODE"],
  ...["ZENITH_BOOTSTRAP_KEY"],
]);

const root = new URL("..", import.meta.url).pathname;
const read = (path: string) => Deno.readTextFileSync(join(root, path));
const all = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1]);

/** What a command runs, as tests of a path: `deno test`, `node --test` or an npm script with one of those or vitest. */
function runs(command: string, dir: string): RegExp[] {
  const under = (paths: string[]) =>
    (paths.length ? paths : ["."]).map((p) => {
      const path = normalize(join(dir, p)).replace(/\/$/, "");
      return new RegExp(`^${RegExp.escape(path)}(/.*\\.test\\.\\w+)?$`);
    });
  const files = (args: string) => under(args.split(/\s+/).filter((a) => a && !a.startsWith("-")));
  const native = command.match(/(?:deno test|node --test)\b([^&|\n]*)/);
  if (native) return files(native[1]);
  const vitest = command.match(/vitest run(?: --config (\S+))?/);
  if (vitest) {
    const include = read(join(dir, vitest[1] ?? "vite.config.ts")).match(/include: \[(.*?)\]/s)![1];
    return all(include, /"([^"]+)"/g).map((g) => globToRegExp(normalize(join(dir, g))));
  }
  const script = command.match(/npm (?:run )?(test|e2e\S*)/)?.[1];
  return script ? runs(JSON.parse(read(join(dir, "package.json"))).scripts[script], dir) : [];
}

const steps = read(".github/workflows/ci.yml").split(/^  (?=[\w-]+:$)/m).flatMap((job) => {
  const [head, ...list] = job.split(/^      - /m);
  const dir = /working-directory: (\S+)/;
  // Written by the job, or by a script of tools/ that it runs and whose variables it reads (tools/mail-lab.sh).
  const exported = [
    ...all(job, /echo "([A-Z_0-9]+)=/g),
    ...all(job, /\.\.\/(tools\/[\w-]+\.sh) up /g)
      .flatMap((script) => all(read(script), /^export ([A-Z_0-9]+)=/gm)),
  ];
  return list.map((step) => ({
    vars: new Set([...exported, ...all(step, /^\s+([A-Z_0-9]+): /gm)]),
    tests: step.replaceAll(/\\\n\s*/g, "").split("\n").flatMap((line) =>
      runs(line, step.match(dir)?.[1] ?? head.match(dir)?.[1] ?? ".")
    ),
  }));
});

/** The variables that a test file and its helpers read. */
function asks(path: string, seen = new Set<string>()): string[] {
  if (seen.has(path)) return [];
  seen.add(path);
  const text = read(path);
  return [
    // `get("A") ?? Deno.env.get("B")`: B is enough.
    ...all(text, /\benv(?:\.get)?\("([A-Z_0-9]+)"\)(?!\s*\?\?\s*Deno\.env)/g),
    ...all(text, /from "(\.[^"]*\/_[^"]+\.ts|\.\/_[^"]+\.ts)"/g)
      .flatMap((f) => asks(join(dirname(path), f), seen)),
  ];
}

const listed = new Deno.Command("git", {
  args: ["ls-files", "--cached", "--others", "--exclude-standard"],
  cwd: root,
}).outputSync();
const files = new TextDecoder().decode(listed.stdout).split("\n")
  .filter((f) => /\.(test|e2e)\.(ts|tsx|js|mjs)$/.test(f));
const bad = Object.keys(OUT).filter((k) => !files.includes(k.split(" ")[0]))
  .map((k) => `${k}: is in OUT and does not exist`);
for (const file of files) {
  if (OUT[file]) continue;
  const wanted = [...new Set(asks(file))].filter((v) => !OPTIONAL.has(v) && !OUT[`${file} ${v}`]);
  const missing = steps.filter((s) => s.tests.some((t) => t.test(file)))
    .map((s) => wanted.filter((v) => !s.vars.has(v)))
    .sort((a, b) => a.length - b.length)[0];
  if (!missing) bad.push(`${file}: no job of the CI runs it`);
  else if (missing.length) bad.push(`${file}: ignored in the CI without ${missing.join(", ")}`);
}
for (const b of bad) console.error(`✗ ${b}`);
if (bad.length) {
  console.error(
    "\nAdd it to a job of .github/workflows/ci.yml, or to OUT in tools/ci-tests.ts with the reason.",
  );
  Deno.exit(1);
}
console.log(`ci-tests: ${files.length} test files; ${Object.keys(OUT).length} exceptions`);
