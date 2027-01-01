/**
 * zen generate — Generador de artefactos del proyecto Zenith.
 *
 * Subcomandos:
 *   zen generate docs       → OpenAPI 3.1 + Postman + la referencia de la API en Markdown (zudocs)
 *   zen generate openapi    → Solo el JSON OpenAPI 3.1
 *   zen generate sdk        → Re-genera los tipos TypeScript del SDK desde la spec
 *   zen generate schema     → Imprime el schema compuesto de todos los traits
 *
 * La spec sale del motor (`@zuccadev-labs/zenith/openapi`): compone los traits que selecciona la
 * configuración del proyecto (zen.config.ts: features, topology), sin puerto ni base de datos, y
 * documenta las mismas rutas que montaría el router. No requiere que el servidor esté corriendo.
 * Las cloud functions del proyecto aparecen en el /openapi.json del servidor en marcha.
 *
 * Artefactos generados por `zen generate docs` (./_api-reference.ts):
 *   <--out>/openapi.json          — OpenAPI 3.1
 *   <--out>/zenith.postman.json   — Colección Postman lista para importar
 *   <--md-out>/README.md          — Portada de la referencia (un área de zudocs)
 *   <--md-out>/NN-<sección>.md    — Una página por etiqueta
 */
import { ensureDir } from "@std/fs/ensure-dir";
import { join, relative, toFileUrl } from "@std/path";
import type { ProjectRoutesConfig } from "@zuccadev-labs/zenith/openapi";
import { parseArgs } from "@std/cli/parse-args";
import { loadDotEnv, spinner } from "./_utils.ts";
import {
  buildApiReference,
  GENERATED_MARK,
  type OpenApiDoc,
  type SpecGenerator,
  specOptions,
} from "./_api-reference.ts";

// ── Spec ──────────────────────────────────────────────────────────────────────

/**
 * Genera la spec OpenAPI 3.1 iniciando el motor Zenith en modo "spec-only"
 * (sin servidor HTTP, sin DB — solo compone los traits y extrae las rutas).
 */
async function generateOpenApiSpec(cfg: {
  serverURL: string;
  appId: string;
  title: string;
  version: string;
}): Promise<OpenApiDoc> {
  const { generateProjectOpenApi } = await import("@zuccadev-labs/zenith/openapi");
  return generateProjectOpenApi(await projectRoutesConfig(cfg.appId), specOptions(cfg));
}

/**
 * features y topology de zen.config.ts, que deciden qué rutas existen. zen.config.ts lee .env;
 * sin él (o fuera de un proyecto) se usan las features por defecto, y se avisa.
 */
async function projectRoutesConfig(appId: string): Promise<ProjectRoutesConfig> {
  const path = join(Deno.cwd(), "zen.config.ts");
  try {
    await Deno.stat(path);
  } catch {
    console.warn("  ⚠️  Sin zen.config.ts en este directorio: spec con las features por defecto.");
    return { appId };
  }
  try {
    const main = (await import(toFileUrl(path).href)).default ?? {};
    // A list of apps: the one of --app-id, or the first.
    const cfg = Array.isArray(main)
      ? (main.find((a) => a?.config?.appId === appId) ?? main[0])?.config ?? {}
      : main;
    return { appId: cfg.appId ?? appId, features: cfg.features, topology: cfg.topology };
  } catch (e) {
    throw new Error(
      `No se pudo cargar zen.config.ts (¿falta algo en .env o en el entorno?): ${
        (e as Error).message
      }`,
    );
  }
}

// ── Entry point ───────────────────────────────────────────────────────────────

export const HELP = `
zen generate — Generador de artefactos del proyecto

Uso:
  zen generate docs      → OpenAPI, Postman y la referencia de la API en Markdown
  zen generate openapi   → Solo la spec OpenAPI 3.1 JSON
  zen generate schema    → Lista de schemas registrados
  zen generate sdk       → Re-genera tipos TypeScript desde la spec

Flags:
  --out <dir>          Directorio de openapi.json y zenith.postman.json (default: ./docs)
  --md-out <dir>       Directorio de la referencia en Markdown (default: ./docs/referencia)
  --assets-url <url>   Desde dónde enlaza la referencia openapi.json y Postman
                       (default: la ruta relativa de --md-out a --out)
  --errors-url <url>   Página de códigos de error que enlaza la referencia (default: ninguna)
  --all-features       Todas las piezas opcionales encendidas; cada ruta opcional, marcada
  --url <url>          URL del servidor (default: http://localhost:1409)
  --app-id <id>        App ID (default: my_app)
  --title <text>       Título del API (default: Zenith API)
  --version <v>        Versión del API (default: 1.0.0)
  --json               Salida JSON cruda (para schema)

'zen generate docs' escribe:
  <--out>/openapi.json          → OpenAPI 3.1
  <--out>/zenith.postman.json   → Colección Postman
  <--md-out>/README.md          → Portada de la referencia (un área de zudocs)
  <--md-out>/NN-<sección>.md    → Una página por etiqueta
`;

export async function run(args: string[]): Promise<void> {
  // zen.config.ts reads .env, and so do the defaults below.
  await loadDotEnv();
  const parsed = parseArgs(args, {
    string: ["out", "md-out", "assets-url", "errors-url", "url", "app-id", "title", "version"],
    boolean: ["json", "all-features"],
    default: {
      out: "./docs",
      "md-out": "./docs/referencia",
      url: Deno.env.get("ZENITH_SERVER_URL") ?? "http://localhost:1409",
      "app-id": Deno.env.get("ZENITH_APP_ID") ?? "my_app",
      title: "Zenith API",
      version: "1.0.0",
    },
  });

  const subCmd = String(parsed._[0] ?? "docs");
  const outDir = String(parsed.out);
  const serverURL = String(parsed.url);
  const appId = String(parsed["app-id"]);
  const title = String(parsed.title);
  const version = String(parsed.version);

  const cfg = { serverURL, appId, title, version };

  switch (subCmd) {
    // ── zen generate docs (pipeline completo) ──────────────────────────────

    case "docs": {
      console.log(`\n📚 Zenith — Referencia de la API\n`);
      const mdOut = String(parsed["md-out"]);
      const spin = spinner("Generando spec OpenAPI 3.1 y referencia...");
      let ref;
      try {
        const { generateProjectOpenApi } = await import("@zuccadev-labs/zenith/openapi");
        ref = buildApiReference(generateProjectOpenApi as SpecGenerator, {
          ...cfg,
          routes: await projectRoutesConfig(appId),
          allFeatures: Boolean(parsed["all-features"]),
          assetsUrl: parsed["assets-url"]
            ? String(parsed["assets-url"]).replace(/\/$/, "")
            : relative(mdOut, outDir).replaceAll("\\", "/") || ".",
          ...(parsed["errors-url"] ? { errorsUrl: String(parsed["errors-url"]) } : {}),
        });
        spin.stop(true);
      } catch (e) {
        spin.stop(false);
        throw e;
      }

      await ensureDir(outDir);
      const specPath = join(outDir, "openapi.json");
      await Deno.writeTextFile(specPath, JSON.stringify(ref.spec, null, 2) + "\n");
      const postmanPath = join(outDir, "zenith.postman.json");
      await Deno.writeTextFile(postmanPath, JSON.stringify(ref.postman, null, 2) + "\n");

      // Pages of a previous run that no longer exist (a tag removed) go; files without the mark stay.
      await ensureDir(mdOut);
      for await (const e of Deno.readDir(mdOut)) {
        if (!e.isFile || !e.name.endsWith(".md") || ref.pages.has(e.name)) continue;
        const file = join(mdOut, e.name);
        if ((await Deno.readTextFile(file)).includes(`\n${GENERATED_MARK}\n`)) {
          await Deno.remove(file);
        }
      }
      for (const [name, content] of ref.pages) await Deno.writeTextFile(join(mdOut, name), content);

      const ops = Object.values(ref.spec.paths ?? {}).reduce(
        (n: number, p) => n + Object.keys(p as object).length,
        0,
      );
      console.log(`  ✅ OpenAPI 3.1:   ${specPath} (${ops} rutas)`);
      console.log(`  ✅ Postman:       ${postmanPath}`);
      console.log(`  ✅ Referencia:    ${mdOut}/ (${ref.pages.size - 1} secciones y README.md)`);
      break;
    }

    // ── zen generate openapi (solo JSON) ───────────────────────────────────

    case "openapi": {
      const spin = spinner("Generando spec OpenAPI 3.1...");
      let spec: OpenApiDoc;
      try {
        spec = await generateOpenApiSpec(cfg);
        spin.stop(true);
      } catch (e) {
        spin.stop(false);
        throw e;
      }
      const out = outDir.endsWith(".json") ? outDir : join(outDir, "openapi.json");
      await ensureDir(out.split(/[\\/]/).slice(0, -1).join("/") || ".");
      await Deno.writeTextFile(out, JSON.stringify(spec, null, 2));
      console.log(`✅ OpenAPI spec: ${out}`);
      break;
    }

    // ── zen generate schema ────────────────────────────────────────────────

    case "schema": {
      const spec = await generateOpenApiSpec(cfg);
      if (parsed.json) {
        console.log(JSON.stringify(spec.components?.schemas ?? {}, null, 2));
      } else {
        console.log("\nSchemas registrados:");
        for (const name of Object.keys(spec.components?.schemas ?? {})) {
          console.log(`  • ${name}`);
        }
      }
      break;
    }

    // ── zen generate sdk (re-genera tipos desde la spec) ──────────────────

    case "sdk": {
      console.log(`\n🔧 Re-generando tipos SDK TypeScript desde OpenAPI spec...`);
      const spin = spinner("Procesando spec...");
      const spec = await generateOpenApiSpec(cfg);
      spin.stop(true);

      // Generar tipos básicos desde schemas de la spec
      const schemas = spec.components?.schemas ?? {};
      const lines: string[] = [
        `// AUTOGENERADO por zen generate sdk`,
        `// Zenith API Types — v${version}`,
        `// NO editar manualmente — ejecutar 'zen generate sdk' para regenerar`,
        ``,
      ];

      for (const [name, schema] of Object.entries(schemas as Record<string, OpenApiDoc>)) {
        if (!schema.properties) continue;
        lines.push(`export interface ${name} {`);
        for (const [prop, def] of Object.entries(schema.properties as Record<string, OpenApiDoc>)) {
          const required = (schema.required ?? []).includes(prop);
          const tsType = def.type === "integer"
            ? "number"
            : def.type === "array"
            ? `${def.items?.type ?? "unknown"}[]`
            : def.type ?? "unknown";
          lines.push(`  ${prop}${required ? "" : "?"}: ${tsType};`);
        }
        lines.push(`}`, ``);
      }

      const typesPath = join("sdk", "Typescript", "src", "types", "zenith.generated.ts");
      await ensureDir(join("sdk", "Typescript", "src", "types"));
      await Deno.writeTextFile(typesPath, lines.join("\n"));
      console.log(`✅ Tipos generados: ${typesPath} (${Object.keys(schemas).length} interfaces)`);
      break;
    }

    // ── Ayuda ─────────────────────────────────────────────────────────────

    default:
      throw new Error(`Subcomando desconocido: ${subCmd}. Usa: zen generate --help`);
  }
}
