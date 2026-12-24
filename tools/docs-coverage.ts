/**
 * Compares what Zenith has with what its documentation says.
 *
 * Fails (exit code 1) when:
 *   - the API reference (docs/referencia/, site/static/reference/openapi.json and zenith.postman.json) is
 *     not byte for byte the one `zen generate docs` would write today, or OPTIONAL_FEATURES of the CLI is
 *     not the list of pieces that are off by default;
 *   - an engine error code is not in docs/users/18-errores.md, or the access breakdown of
 *     docs/users/17-referencia-rapida.md (or the `master` count of README.md and README.es.md) is not the real one;
 *   - the stats of the site's home page (site/zudocs.config.json) give a route or feature count that is not the
 *     real one;
 *   - a current document gives a route count ("241 rutas") that is not the real one;
 *   - a `zen` command is not in the CLI reference (docs/users/19-cli-zen.md), or the reference lists one that
 *     does not exist;
 *   - a feature of the catalog (`src/traits/catalog.ts`) is not in docs/users/10-piezas.md, or that
 *     document gives a feature id that does not exist;
 *   - an export of a published package is not named in its README or in the user docs;
 *   - the version of a published package is not the one docs/package/README.md gives;
 *   - a relative link of a README, AGENTS.md, SECURITY.md or CHANGELOG.md points to a file that does not exist
 *     (the links inside docs/ are checked by `zudocs verify`; those to docs/referencia/ also here);
 *   - a versioned document or the site config carries an absolute local path.
 *
 * Usage: deno run -A --unstable-kv --config zenith-backend/deno.json tools/docs-coverage.ts [--write]
 *
 * `--write` first rewrites the API reference with the local engine and CLI (the same bytes `zen generate docs`
 * would write with the options below), removes generated pages that no longer exist, and then runs every check.
 */
import { generateProjectOpenApi } from "../zenith-backend/src/openapi.ts";
import { FEATURE_CATALOG } from "../zenith-backend/src/traits/catalog.ts";
import { commandTable } from "../zenith-cli/commands/registry.ts";
import {
  buildApiReference,
  OPTIONAL_FEATURES,
  type SpecGenerator,
} from "../zenith-cli/commands/_api-reference.ts";

const root = new URL("..", import.meta.url);
const path = (p: string) => new URL(p, root);
const read = (p: string) => Deno.readTextFileSync(path(p));
const exists = (p: string | URL) => {
  try {
    Deno.statSync(p);
    return true;
  } catch {
    return false;
  }
};
const walk = (dir: string, out: string[] = []): string[] => {
  for (const e of Deno.readDirSync(path(dir))) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory) walk(p, out);
    else if (e.name.endsWith(".md")) out.push(p);
  }
  return out;
};
const escapeRe = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
const word = (name: string) => new RegExp(`(^|[^\\w-])${escapeRe(name)}(?![\\w-])`);

const errors: string[] = [];
const fail = (msg: string) => errors.push(msg);

/** Documents presented as current. Archives, investigations, ADRs and changelogs tell the past. */
const allDocs = walk("docs");
const current = [
  "README.md",
  "README.es.md",
  "AGENTS.md",
  "zenith-backend/README.md",
  "zenith-cli/README.md",
  "sdk/Typescript/README.md",
  "create-zenith/README.md",
  ...allDocs.filter((f) => !f.includes("/archivo/") && !f.startsWith("docs/investigations/")),
].filter((f) => exists(path(f)));
const text: Record<string, string> = Object.fromEntries(
  current.map((f) => [f, read(f)]),
);

// 1. The API reference is the one `zen generate docs` writes, with the same code and options.
const routesOf = (spec: Record<string, unknown>) =>
  new Set(
    Object.entries(spec.paths as Record<string, Record<string, unknown>>)
      .flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`)),
  );
const live = routesOf(generateProjectOpenApi({ appId: "miapp" }));
const regenerate =
  "zen generate docs --out site/static/reference --md-out docs/referencia --app-id miapp --all-features " +
  "--assets-url pathname:///reference --errors-url ../users/18-errores.md, desde una carpeta sin zen.config.ts";
{
  const optionalInCatalog = [
    ...new Set(
      FEATURE_CATALOG.filter((e) => !e.required && e.default === false).map((
        e,
      ) => e.feature ?? e.id),
    ),
  ];
  const missing = optionalInCatalog.filter((k) => !OPTIONAL_FEATURES.includes(k));
  const extra = OPTIONAL_FEATURES.filter((k) => !optionalInCatalog.includes(k));
  if (missing.length || extra.length) {
    fail(
      `zenith-cli/commands/_api-reference.ts: OPTIONAL_FEATURES no es la lista de piezas apagadas por defecto ` +
        `(faltan: ${missing.join(", ") || "—"}; sobran: ${extra.join(", ") || "—"})`,
    );
  }
  const ref = buildApiReference(
    generateProjectOpenApi as unknown as SpecGenerator,
    {
      appId: "miapp",
      serverURL: "http://localhost:1409",
      title: "Zenith API",
      version: "1.0.0",
      allFeatures: true,
      assetsUrl: "pathname:///reference",
      errorsUrl: "../users/18-errores.md",
    },
  );
  const expected = new Map<string, string>([
    [
      "site/static/reference/openapi.json",
      JSON.stringify(ref.spec, null, 2) + "\n",
    ],
    [
      "site/static/reference/zenith.postman.json",
      JSON.stringify(ref.postman, null, 2) + "\n",
    ],
    ...[...ref.pages].map(([name, content]) =>
      [`docs/referencia/${name}`, content] as [string, string]
    ),
  ]);
  if (Deno.args.includes("--write")) {
    Deno.mkdirSync(path("docs/referencia"), { recursive: true });
    for (const [f, content] of expected) {
      if (!exists(path(f)) || read(f) !== content) {
        Deno.writeTextFileSync(path(f), content);
      }
    }
    for (const e of [...Deno.readDirSync(path("docs/referencia"))]) {
      const f = `docs/referencia/${e.name}`;
      // Only pages the generator wrote: a hand-written file is reported below, never deleted.
      if (
        !expected.has(f) && e.isFile &&
        read(f).includes("generado: zen generate docs")
      ) Deno.removeSync(path(f));
    }
  }
  const stale = [...expected].filter(([f, content]) => !exists(path(f)) || read(f) !== content)
    .map(([f]) => f);
  const leftover = exists(path("docs/referencia"))
    ? [...Deno.readDirSync(path("docs/referencia"))].map((e) => `docs/referencia/${e.name}`)
      .filter((f) => !expected.has(f))
    : [];
  if (stale.length || leftover.length) {
    fail(
      `la referencia de la API está desfasada (${[...stale, ...leftover].slice(0, 6).join(", ")}` +
        `${stale.length + leftover.length > 6 ? "…" : ""}). Regenérala: ${regenerate}`,
    );
  }
}

// 2. Route counts in current documents: "N rutas" is the default features; "N rutas con todas las piezas", every
// optional feature on (OPTIONAL_FEATURES, the same list `zen generate docs --all-features` uses). A count inside a
// dated note ("el 2026-11-10…") tells the past and is written as "N rutas de entonces", which is not checked.
const allFeatures = Object.fromEntries(OPTIONAL_FEATURES.map((k) => [k, true]));
const liveAll = routesOf(
  generateProjectOpenApi({ appId: "miapp", features: allFeatures }),
);
for (const [f, t] of Object.entries(text)) {
  for (
    const m of t.matchAll(/(\d{3}) rutas( con todas las piezas| de entonces)?/g)
  ) {
    if (m[2] === " de entonces") continue;
    const expected = m[2] ? liveAll.size : live.size;
    if (Number(m[1]) !== expected) {
      fail(
        `${f}: dice "${m[0]}"; son ${expected}${
          m[2] ? " con todas las piezas" : " con las piezas por defecto"
        }`,
      );
    }
  }
}

// 2b. The access breakdown in the API reference document.
{
  const spec = generateProjectOpenApi({ appId: "miapp" }) as {
    paths: Record<
      string,
      Record<string, { security?: Record<string, unknown>[] }>
    >;
  };
  const count = { master: 0, user: 0, public: 0 };
  for (const ops of Object.values(spec.paths)) {
    for (const op of Object.values(ops)) {
      const names = (op.security ?? []).flatMap((s) => Object.keys(s));
      if (names.includes("masterKey")) count.master++;
      else if (names.length) count.user++;
      else count.public++;
    }
  }
  const doc = "docs/users/17-referencia-rapida.md";
  const m = text[doc]?.match(
    /(\d+) son `master`, (\d+) son `user` y (\d+) son públicas/,
  );
  if (!m) {
    fail(
      `${doc}: falta la frase "N son \`master\`, N son \`user\` y N son públicas"`,
    );
  } else if (
    +m[1] !== count.master || +m[2] !== count.user || +m[3] !== count.public
  ) {
    fail(
      `${doc}: dice ${m[1]}/${m[2]}/${
        m[3]
      } (master/user/public); son ${count.master}/${count.user}/${count.public}`,
    );
  }
}

// 2c. The `master` count the root READMEs give ("115 of the 304 routes are `master`").
{
  const master = Object.values(
    (generateProjectOpenApi({ appId: "miapp" }) as {
      paths: Record<string, Record<string, { security?: Record<string, unknown>[] }>>;
    }).paths,
  ).flatMap((ops) => Object.values(ops))
    .filter((op) => (op.security ?? []).some((s) => "masterKey" in s)).length;
  for (const doc of ["README.md", "README.es.md"]) {
    const m = text[doc]?.match(/(\d+) (?:of the|de las) (\d+) (?:routes are|rutas son) `master`/);
    if (!m) {
      fail(`${doc}: falta la frase "N of the N routes are \`master\`" (o "N de las N rutas son")`);
    } else if (+m[1] !== master || +m[2] !== live.size) {
      fail(`${doc}: dice ${m[1]} de ${m[2]} rutas \`master\`; son ${master} de ${live.size}`);
    }
  }
}

// 2d. The stats of the site's home page: documented routes (every piece on) and features of the catalog.
{
  const site = JSON.parse(read("site/zudocs.config.json")) as {
    home?: { sections?: { type: string; items: { value?: string; label?: string }[] }[] };
  };
  const stats = (site.home?.sections ?? []).filter((s) => s.type === "stats").flatMap((s) =>
    s.items
  );
  const expected: [RegExp, number][] = [[/^rutas documentadas$/, liveAll.size], [
    /^piezas\b/,
    FEATURE_CATALOG.length,
  ]];
  for (const [label, n] of expected) {
    const item = stats.find((i) => label.test(i.label ?? ""));
    if (!item) fail(`site/zudocs.config.json: la portada no tiene la cifra ${label}`);
    else if (Number(item.value) !== n) {
      fail(`site/zudocs.config.json: la portada dice ${item.value} ${item.label}; son ${n}`);
    }
  }
}

// 3. zen commands in the CLI reference.
const cliDoc = "docs/users/19-cli-zen.md";
const commands = [...new Set([...commandTable().values()].map((c) => c.name))];
if (!text[cliDoc]) fail(`${cliDoc} no existe`);
else {
  const missing = commands.filter((c) =>
    !word(`zen ${c}`).test(text[cliDoc]) && !word(`\`${c}`).test(text[cliDoc])
  );
  if (missing.length) {
    fail(
      `${cliDoc}: no nombra ${missing.length} comando(s): ${missing.join(", ")}`,
    );
  }
  const listed = [...text[cliDoc].matchAll(/^\| `([a-z][a-z0-9-]*)/gm)].map((
    m,
  ) => m[1]);
  const unknown = listed.filter((c) => !commandTable().has(c));
  if (unknown.length) {
    fail(`${cliDoc}: lista comandos que no existen: ${unknown.join(", ")}`);
  }
}

// 4. Catalog features in the features guide.
const featuresDoc = "docs/users/10-piezas.md";
const ids = FEATURE_CATALOG.map((e) => e.id);
const keys = new Set([
  ...ids,
  ...FEATURE_CATALOG.map((e) => e.feature).filter(Boolean) as string[],
]);
if (!text[featuresDoc]) fail(`${featuresDoc} no existe`);
else {
  const missing = ids.filter((id) => !word(`\`${id}\``).test(text[featuresDoc]));
  if (missing.length) {
    fail(
      `${featuresDoc}: no nombra ${missing.length} pieza(s) del catálogo: ${missing.join(", ")}`,
    );
  }
  // The catalog table is the one whose header starts with "| Pieza |"; deno fmt pads its cells.
  const table = text[featuresDoc].split(/^\|\s*Pieza\s*\|.*$/m)[1]?.split(/\n(?!\|)/)[0] ??
    "";
  const catalogRows = [...table.matchAll(/^\|\s*`([A-Za-z0-9_.]+)`\s*\|/gm)]
    .map((m) => m[1]);
  if (!catalogRows.length) {
    fail(
      `${featuresDoc}: no tiene la tabla del catálogo (cabecera "| Pieza |")`,
    );
  }
  const unknown = catalogRows.filter((id) => !keys.has(id));
  if (unknown.length) {
    fail(
      `${featuresDoc}: lista piezas que no están en el catálogo: ${unknown.join(", ")}`,
    );
  }
}

// 4b. Error codes in the error reference.
{
  const errorsDoc = "docs/users/18-errores.md";
  const enumSrc = read("zenith-backend/src/core/errors.ts");
  const body = enumSrc.slice(enumSrc.indexOf("export enum ZenithErrorCode"));
  const codes = [
    ...body.slice(0, body.indexOf("}")).matchAll(/^\s+([A-Z_]+)\s*=\s*(\d+)/gm),
  ];
  for (const [, name, code] of codes) {
    if (
      !new RegExp(`\\|\\s*\`${name}\`\\s*\\|\\s*${code}\\s*\\|`).test(
        text[errorsDoc] ?? "",
      )
    ) {
      fail(`${errorsDoc}: falta ${name} (${code})`);
    }
  }
}

// 5. Exports and versions of the published packages.
const pkgDoc = "docs/package/README.md";
const userText = Object.entries(text).filter(([f]) => f.startsWith("docs/users/")).map(([, t]) => t)
  .join("\n");
const packages = [
  { dir: "zenith-backend", manifest: "deno.json" },
  { dir: "zenith-cli", manifest: "deno.json" },
  { dir: "sdk/Typescript", manifest: "package.json" },
  { dir: "create-zenith", manifest: "package.json" },
];
for (const { dir, manifest } of packages) {
  const m = JSON.parse(read(`${dir}/${manifest}`));
  const readme = text[`${dir}/README.md`] ?? "";
  for (const sub of Object.keys(m.exports ?? {})) {
    const spec = sub === "." ? m.name : `${m.name}${sub.slice(1)}`;
    if (!readme.includes(spec) && !userText.includes(spec)) {
      fail(
        `${spec} (export de ${dir}) no aparece en ${dir}/README.md ni en docs/users`,
      );
    }
  }
  if (!text[pkgDoc]) continue;
  if (
    !new RegExp(`${escapeRe(m.name)}\`?\\s*\\|\\s*\`?${escapeRe(m.version)}`)
      .test(text[pkgDoc])
  ) {
    fail(`${pkgDoc}: la fila de ${m.name} no da la versión ${m.version}`);
  }
}
if (!text[pkgDoc]) fail(`${pkgDoc} no existe`);

// 6. Relative links outside docs/.
const linked = [
  ...current.filter((f) => !f.startsWith("docs/")),
  "SECURITY.md",
  "CHANGELOG.md",
  "lab-infra/README.md",
  "k8s/helm/zenith/README.md",
  "infra/terraform/README.md",
].filter((f) => exists(path(f)));
for (const f of linked) {
  const t = read(f).replace(/```[\s\S]*?```/g, "");
  for (const m of t.matchAll(/\]\(([^)\s]+)\)/g)) {
    const href = m[1];
    if (/^(https?:|mailto:|#)/.test(href)) continue;
    const target = new URL(href.split("#")[0], path(f));
    if (!exists(target)) fail(`${f}: enlace roto "${href}"`);
  }
}

// 7. No absolute local paths in what is versioned.
const privatePath =
  /(file:\/\/\/|\/home\/[a-z]|\/media\/[a-z]|\/Users\/[A-Za-z]|\b[A-Z]:[\\/](?!Windows|Program Files)[A-Za-z])/;
// `--write` may have removed generated pages listed at the start.
for (const f of [...allDocs, ...linked, "site/zudocs.config.json"].filter((p) => exists(path(p)))) {
  const lines = read(f).split("\n");
  lines.forEach((l, i) => {
    if (privatePath.test(l)) fail(`${f}:${i + 1}: ruta absoluta local`);
  });
}

// The generated pages are numbered: one that goes away renames the rest, and the links to them.
for (const f of allDocs.filter((p) => !p.startsWith("docs/referencia/") && exists(path(p)))) {
  for (const m of read(f).matchAll(/referencia\/(\d+-[a-z0-9-]+\.md)/g)) {
    if (!exists(path(`docs/referencia/${m[1]}`))) {
      fail(`${f}: enlaza a docs/referencia/${m[1]}, que no existe`);
    }
  }
}

if (errors.length) {
  console.error(errors.map((e) => `✗ ${e}`).join("\n"));
  console.error(`\ndocs-coverage: ${errors.length} problema(s)`);
  Deno.exit(1);
}
console.log(
  `docs-coverage: ${live.size} rutas, ${commands.length} comandos de zen, ${ids.length} piezas y ${packages.length} paquetes documentados`,
);
