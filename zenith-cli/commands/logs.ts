/**
 * zen logs — Streaming de logs del servidor en tiempo real.
 *
 * Uso:
 *   zen logs                    → últimos 100 logs
 *   zen logs --follow           → stream en tiempo real (SSE)
 *   zen logs --level error      → filtrar por nivel
 *   zen logs --service crm      → filtrar por servicio
 *
 * Lee el búfer en memoria del proceso (las últimas 1000 entradas del logger estructurado del motor):
 * con varias réplicas, cada una tiene el suyo. Para el histórico completo, la plataforma de logs.
 *   zen logs --tail 50          → últimas N líneas
 */
import { parseArgs } from "@std/cli/parse-args";
import { jsonText, loadZenConfig, printable, zenApiCall, zenFetch } from "./_utils.ts";

export const HELP = `
zen logs — las últimas entradas del log del servidor, o en directo

  zen logs [--tail N]        Las últimas N, de 1 a 1000 (100)
           [--follow]        En directo, hasta Ctrl+C
           [--level <nivel>] debug, info, warn o error, y los de encima
           [--service <s>]   Solo las de ese servicio
           [--json]          Una entrada JSON por línea
`;

export const MIGRATE_HELP = `
zen migrate — migraciones de la base de datos

  run                     Aplica las pendientes, por orden de nombre (también sin subcomando)
  status                  Las del proyecto y las del motor, aplicadas o pendientes
  rollback [--steps N]    Revierte las N últimas del proyecto que se aplicaron (1); nunca las del motor
  create <nombre>         Crea migrations/<fecha>_<nombre>.ts
`;

const LEVEL_COLORS: Record<string, string> = {
  debug: "\x1b[37m",
  info: "\x1b[36m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
  fatal: "\x1b[35m",
};
const RESET = "\x1b[0m";

// deno-lint-ignore no-explicit-any
function formatLog(entry: any): string {
  const ts = new Date(entry.timestamp ?? entry.createdAt ?? Date.now()).toISOString();
  const level = (entry.level ?? "info").toLowerCase();
  const color = LEVEL_COLORS[level] ?? "";
  const service = entry.service ? `[${entry.service}] ` : "";
  const msg = entry.message ?? entry.msg ?? JSON.stringify(entry);
  const text = printable(`${ts} ${level.toUpperCase().padEnd(5)} ${service}${msg}`);
  return `${color}${text}${RESET}`;
}

/** The server keeps (and serves) at most this many entries: `LOG_BUFFER_CAPACITY` in log-buffer.ts. */
export const MAX_TAIL = 1000;

/**
 * `--tail N`, checked here because @std/cli has no number options. The bound is the server's: a
 * larger value used to pass here and come back as a 400 from /zen/logs.
 */
export function parseTail(raw: string | undefined): number {
  const tail = raw === undefined ? 100 : Number(raw);
  if (!Number.isInteger(tail) || tail < 1 || tail > MAX_TAIL) {
    throw new Error(`--tail: un entero de 1 a ${MAX_TAIL}.`);
  }
  return tail;
}

export async function run(args: string[]): Promise<void> {
  const parsed = parseArgs(args, {
    string: ["level", "service", "tail"],
    boolean: ["follow", "json"],
  });
  const tail = parseTail(parsed.tail);

  const cfg = await loadZenConfig();
  const q = new URLSearchParams();
  if (parsed.level) q.set("level", parsed.level);
  if (parsed.service) q.set("service", parsed.service);
  q.set("limit", String(tail));

  if (parsed.follow) {
    // ── Modo streaming SSE ─────────────────────────────────────────────────
    console.log("📡 Conectando al stream de logs (Ctrl+C para salir)...\n");
    const ctl = new AbortController();
    Deno.addSignalListener("SIGINT", () => {
      ctl.abort();
      Deno.exit(0);
    });

    const res = await zenFetch(cfg, `/zen/logs/stream?${q}`, {
      headers: { "accept": "text/event-stream" },
      signal: ctl.signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(
        `/zen/logs/stream respondió ${res.status}: ${(await res.text()).slice(0, 200)}`,
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() ?? "";
      for (const part of parts) {
        const line = part.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        try {
          const entry = JSON.parse(line.slice(6));
          console.log(parsed.json ? jsonText(entry) : formatLog(entry));
        } catch {
          console.log(printable(line.slice(6)));
        }
      }
    }
    return;
  }

  // ── Modo histórico (últimas N líneas) ─────────────────────────────────────

  const data = await zenApiCall(cfg, "GET", `/zen/logs?${q}`);
  const logs = data.results ?? data.logs ?? [];

  if (!logs.length) {
    console.log("(sin logs)");
    return;
  }

  for (const entry of logs) {
    console.log(parsed.json ? jsonText(entry) : formatLog(entry));
  }
}

/**
 * zen migrate — Ejecuta migraciones de esquema de base de datos.
 *
 * Uso:
 *   zen migrate run          → ejecuta migraciones pendientes
 *   zen migrate status       → muestra estado de migraciones
 *   zen migrate rollback [--steps N] → revierte las N últimas del proyecto (1 por defecto)
 *   zen migrate create <name> → crea un nuevo archivo de migración
 */
export async function runMigrate(args: string[]): Promise<void> {
  const parsed = parseArgs(args, { string: ["steps"] });
  const sub = String(parsed._[0] ?? "run");
  const migName = String(parsed._[1] ?? "");
  if (sub === "create") return createMigration(migName);
  const cfg = await loadZenConfig();

  switch (sub) {
    case "run": {
      console.log("🔄 Ejecutando migraciones pendientes...");
      const data = await zenApiCall(cfg, "POST", "/zen/migrations/run");
      console.log(`✅ ${data.applied ?? 0} migración(es) aplicada(s).`);
      for (const m of data.migrations ?? []) {
        console.log(
          `   • ${m.name} — ${m.status}${
            m.durationMs !== undefined ? ` (${m.durationMs} ms)` : ""
          }`,
        );
      }
      break;
    }
    case "status": {
      const data = await zenApiCall(cfg, "GET", "/zen/migrations/status");
      console.log(
        `\n📊 Estado de migraciones (${data.total ?? 0} en total, ${
          data.pending ?? 0
        } pendientes):`,
      );
      for (const m of data.migrations ?? []) {
        const icon = m.status === "applied" ? "✅" : "⏳";
        const where = m.registered === false ? " (aplicada, ya no está en migrations/)" : "";
        console.log(
          `  ${icon} ${m.name} — ${m.status}${m.appliedAt ? " @ " + m.appliedAt : ""}${where}`,
        );
      }
      break;
    }
    case "rollback": {
      const steps = parsed.steps === undefined ? 1 : Number(parsed.steps);
      if (!Number.isInteger(steps) || steps < 1 || steps > 100) {
        throw new Error("--steps: un entero de 1 a 100.");
      }
      console.log(
        steps === 1 ? "⚠️  Revirtiendo la última migración..." : "⚠️  Revirtiendo migraciones...",
      );
      const data = await zenApiCall(cfg, "POST", "/zen/migrations/rollback", { steps });
      if (!data.reverted) {
        console.log("ℹ️  No había ninguna migración tuya aplicada que revertir.");
      }
      for (const m of data.migrations ?? []) console.log(`✅ Revertida: ${m.name}`);
      break;
    }
    default:
      throw new Error(`Subcomando desconocido: ${sub}. Usa: zen migrate --help`);
  }
}

/**
 * `zen migrate create <name>`: migrations/<YYYYMMDDhhmmss>_<name>.ts with `up` and `down`. The
 * timestamp prefix orders them: the server applies pending migrations in name order. `zen dev` and
 * `zen compile` register every file in migrations/ with the engine.
 */
async function createMigration(migName: string): Promise<void> {
  const slug = migName.toLowerCase().trim().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
  if (!slug) throw new Error("Proporciona un nombre para la migración (letras, números y _).");
  const ts = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
  const filename = `${ts}_${slug}.ts`;
  const content = `/**
 * Migración: ${slug}
 * Creada: ${new Date().toISOString()}
 *
 * \`zen migrate run\` la aplica (up) y \`zen migrate rollback\` la revierte (down). Reciben la base
 * de datos del motor y el servicio de esquemas.
 */
// deno-lint-ignore no-explicit-any
export async function up(db: any, schema: any): Promise<void> {
  // await schema.addColumn("Producto", "sku", "String");
}

// deno-lint-ignore no-explicit-any
export async function down(db: any, schema: any): Promise<void> {
  // await schema.deleteColumn("Producto", "sku");
}
`;
  await Deno.mkdir("migrations", { recursive: true });
  await Deno.writeTextFile(`migrations/${filename}`, content);
  console.log(`✅ Migración creada: migrations/${filename}`);
}

/**
 * zen test — Ejecuta los tests E2E del proyecto.
 *
 * Uso:
 *   zen test              → todos los tests
 *   zen test phase1       → solo la suite phase1
 *   zen test --watch      → modo watch
 *   zen test --coverage   → con reporte de cobertura
 */
export async function runTest(args: string[]): Promise<void> {
  const parsed = parseArgs(args, {
    boolean: ["watch", "coverage", "json"],
    string: ["filter"],
  });
  const suite = String(parsed._[0] ?? "");
  const pattern = suite ? `tests/e2e/${suite}.test.ts` : "tests/e2e/";

  const denoArgs = [
    "test",
    "-A",
    ...(parsed.watch ? ["--watch"] : []),
    ...(parsed.coverage ? ["--coverage=.zenith_coverage"] : []),
    "--no-check",
    pattern,
  ];

  console.log(`\n🧪 Ejecutando: deno test ${denoArgs.slice(1).join(" ")}\n`);

  const proc = new Deno.Command(Deno.execPath(), {
    args: denoArgs,
    cwd: Deno.cwd(),
    stdout: "inherit",
    stderr: "inherit",
  });

  const result = await proc.output();

  if (parsed.coverage) {
    console.log("\n📊 Generando reporte de cobertura...");
    await new Deno.Command(Deno.execPath(), {
      args: ["coverage", ".zenith_coverage", "--lcov", "--output=.zenith_coverage/lcov.info"],
      stdout: "inherit",
      stderr: "inherit",
    }).output();
    console.log("   Reporte: .zenith_coverage/lcov.info");
  }

  Deno.exit(result.code);
}
