/**
 * @module @zenith/cli/commands/registry
 *
 * Every `zen` command is a barrits trait that provides the capability `command:<name>`, like the
 * backend's traits. Composing them gives the two entry points (`zen.ts`, `mod.ts`) one table:
 * - a command declared twice, or two commands with the same name, fail composition;
 * - help is generated from the traits' summaries, so it cannot drift from what exists;
 * - each module is imported only when its command runs, so no command runs code at import time.
 *
 * A command module exports `run(args: string[])`, with `args` after the command name, and `HELP`, which
 * `zen <command> --help` prints without running it.
 */
import {
  type AnyTraitDescriptor,
  composeTraitDescriptors,
  createTraitDescriptor,
} from "@zuccadev-labs/barrits";

/** One `zen` command as it appears in the composed command table. */
export interface ZenCommand {
  /** Command name typed after the binary, e.g. `dev`. */
  name: string;
  /** Help section the command is listed under. */
  group: string;
  /** One-line description shown in the help. */
  summary: string;
  /** Other names that run the same command (old spellings such as `plugins:lock`). */
  aliases: string[];
  /** Loads the command's module and runs it with the arguments after the command name. */
  run(args: string[]): Promise<void>;
  /** What `zen <command> --help` prints. Nothing of the command runs. */
  help(): Promise<string>;
}

/** A command's module. Without `HELP`, its help is the line of the registry. */
type Module = { run(args: string[]): Promise<void>; HELP?: string };

function command(
  name: string,
  group: string,
  summary: string,
  load: () => Promise<Module>,
  aliases: string[] = [],
): AnyTraitDescriptor {
  const capability = `command:${name}`;
  return createTraitDescriptor({
    name: `ZenCommand_${name.replace(/[^A-Za-z0-9]/g, "_")}`,
    provides: [capability],
    runtimes: ["deno"],
    tags: [`group:${group}`],
    summary,
    create: () => ({
      [capability]: {
        name,
        group,
        summary,
        aliases,
        run: async (args: string[]) => await (await load()).run(args),
        help: async () => (await load()).HELP ?? `zen ${name} — ${summary}`,
      } satisfies ZenCommand,
    }),
  });
}

/** `init`, `dev` and `compile` live in zen.ts itself; `load` breaks the import cycle. */
const dev = (name: "init" | "dev" | "compile") => (): Promise<Module> =>
  Promise.resolve({
    run: async (args: string[]) => await (await import("../zen.ts")).runDevCommand(name, args),
  });

/**
 * Every `zen` command as a barrits trait providing `command:<name>`. Composing them builds the
 * command table; each command's module is imported only when it runs.
 */
export const COMMANDS: readonly AnyTraitDescriptor[] = [
  command(
    "init",
    "Desarrollo",
    "Crea un proyecto Zenith: cloud/, plugins/, zen.config.ts, .env, deno.json  [<nombre>]",
    dev("init"),
  ),
  command(
    "dev",
    "Desarrollo",
    "Levanta el proyecto con recarga en caliente (lee zen.config.ts, cloud/ y plugins/)",
    dev("dev"),
  ),
  command(
    "compile",
    "Desarrollo",
    "Empaqueta el proyecto en un binario único  [--output <archivo>] [--include <ruta>]…",
    dev("compile"),
  ),
  command(
    "test",
    "Desarrollo",
    "Ejecuta suites E2E  [--watch] [--coverage] [<suite>]",
    async () => ({ run: (await import("./logs.ts")).runTest }),
  ),
  command(
    "types",
    "Desarrollo",
    "Tipos TypeScript de las clases de tu app  [--out] [--classes A,B] [--check]",
    () => import("./types.ts"),
  ),
  command(
    "deploy",
    "Operaciones",
    "Despliega el servidor  [--target local|docker|k8s] [--dry-run]",
    () => import("./deploy.ts"),
  ),
  command(
    "logs",
    "Operaciones",
    "Muestra o sigue logs  [--follow] [--level] [--service] [--tail N]",
    () => import("./logs.ts"),
  ),
  command(
    "migrate",
    "Operaciones",
    "Migraciones de BD  run | status | rollback | create <name>",
    async () => {
      const { runMigrate, MIGRATE_HELP } = await import("./logs.ts");
      return { run: runMigrate, HELP: MIGRATE_HELP };
    },
  ),
  command(
    "backup",
    "Operaciones",
    "Copia la app entera en una carpeta  [carpeta] [--resume] [--key -] [--allow-plain]",
    () => import("./backup.ts"),
  ),
  command(
    "restore",
    "Operaciones",
    "Restaura una copia en una app  <carpeta> [--dry-run] [--merge] [--overwrite] [--key -]",
    () => import("./restore.ts"),
  ),
  command(
    "generate",
    "Operaciones",
    "Genera documentación y especificaciones  docs | openapi | schema | sdk",
    () => import("./generate.ts"),
  ),
  command(
    "parse",
    "Operaciones",
    "Datos de Parse Server  import --from <uri> [--to <uri>] [--classes A,B] [--dry-run] [--merge]",
    () => import("./parse.ts"),
  ),
  command(
    "plugin",
    "Plugins",
    "Firma de plugins (Ed25519)  keygen | sign | verify | trust | revoke | list",
    () => import("./plugin.ts"),
  ),
  command(
    "plugins-lock",
    "Plugins",
    "Genera plugins.lock.json (SHA-256 de cada plugin)  [dir]",
    () => import("./plugins-lock.ts"),
    ["plugins:lock"],
  ),
  command(
    "webhook",
    "Integraciones",
    "Webhooks (Standard Webhooks)  list | create | verify | delete | pause | resume | test | rotate-secret | messages | attempts | redeliver | recover",
    () => import("./webhook.ts"),
  ),
  command(
    "email",
    "Integraciones",
    "Correo IMAP/SMTP  channels | threads | send | sync",
    () => import("./email.ts"),
  ),
  command(
    "calendar",
    "Integraciones",
    "Calendarios  channels | events | slots | conflicts | ics | sync",
    () => import("./calendar.ts"),
  ),
  command(
    "automation",
    "Integraciones",
    "Motor IF-THEN  list | create | get | toggle | test | logs | delete | actions",
    () => import("./automation.ts"),
  ),
  command(
    "api-keys",
    "Seguridad",
    "API keys de la app  list | create | revoke | rotate",
    () => import("./api-keys.ts"),
  ),
  command(
    "tenants",
    "Micro-apps",
    "Clientes del servidor  list | create | suspend | activate | oauth | member | delete",
    () => import("./tenants.ts"),
  ),
  command(
    "licenses",
    "Micro-apps",
    "Licencias de micro-apps y consumo  apps | list | grant | set | usage",
    () => import("./licenses.ts"),
  ),
  command(
    "fields",
    "Seguridad",
    "Campos sensibles cifrados  status | encrypt | reencrypt | rotate | rewrap | shred | config",
    () => import("./fields.ts"),
  ),
  command(
    "agent",
    "Seguridad",
    "Agentes del backend  list | get | run | chat",
    () => import("./agent.ts"),
  ),
  command(
    "mtls-gen-dev",
    "Seguridad",
    "Genera CA y certificados mTLS para desarrollo  [--out] [--cn] [--days]",
    () => import("./mtls-gen-dev.ts"),
    ["mtls:gen-dev"],
  ),
];

/** All commands, by name and alias. Throws if two commands collide. */
export function commandTable(): Map<string, ZenCommand> {
  const caps = composeTraitDescriptors(COMMANDS).traits as Record<string, unknown>;
  const table = new Map<string, ZenCommand>();
  for (const [cap, value] of Object.entries(caps)) {
    if (!cap.startsWith("command:")) continue;
    const c = value as ZenCommand;
    for (const key of [c.name, ...c.aliases]) {
      if (table.has(key)) throw new Error(`zen: "${key}" names two commands.`);
      table.set(key, c);
    }
  }
  return table;
}

/**
 * The CLI help: usage line, every command grouped by section with its summary, and the
 * environment variables it reads.
 *
 * @param binary Name shown in the usage line (`zen` or `zenith`).
 * @param version CLI version shown in the header.
 */
export function helpText(binary: string, version: string): string {
  const groups = new Map<string, ZenCommand[]>();
  for (const c of new Set(commandTable().values())) {
    groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  }
  const lines = [
    `Zenith CLI v${version}`,
    "",
    `Uso: ${binary} <comando> [subcomando] [opciones]`,
    "",
  ];
  for (const [group, cmds] of groups) {
    lines.push(`${group}:`);
    for (const c of cmds) lines.push(`  ${c.name.padEnd(14)}${c.summary}`);
    lines.push("");
  }
  lines.push(
    "Variables: ZENITH_SERVER_URL, ZENITH_APP_ID, ZENITH_MASTER_KEY (o .env del directorio actual)",
  );
  lines.push(`Más ayuda: ${binary} <comando> --help`);
  return lines.join("\n");
}
