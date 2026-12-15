/**
 * @module @zenith/cli/commands/fields
 *
 * Campos sensibles (pieza fieldEncryption), en el servidor con la master key:
 *
 *   zen fields status [--json]
 *   zen fields encrypt <Clase> <campo> [--searchable] [--batch 200]
 *   zen fields reencrypt <Clase> [--batch 200]
 *   zen fields rotate [--tenant <id>]
 *   zen fields rewrap
 *
 * `encrypt` cifra los valores que ya tiene un campo y lo marca sensible; `rotate` crea una clave de datos nueva y
 * recifra cada clase con campos sensibles; `rewrap` reenvuelve las claves de datos con la clave maestra vigente del
 * keyring. Cada paso es una llamada corta al servidor: si se corta, se vuelve a lanzar y sigue.
 * Servidor y app: ZENITH_SERVER_URL, ZENITH_APP_ID y ZENITH_MASTER_KEY (o el .env del proyecto).
 */
import { parseArgs } from "@std/cli/parse-args";
import { loadZenConfig, zenApiCall, type ZenCLIConfig } from "./_utils.ts";

const HELP = `
zen fields — campos sensibles (pieza fieldEncryption)

  status                              Clases con campos sensibles y claves de datos por tenant
  encrypt <Clase> <campo>             Cifra los valores que ya tiene el campo y lo marca sensible
          [--searchable]              Con índice ciego, para consultas de igualdad
  reencrypt <Clase>                   Recifra la clase con la clave de datos vigente de cada tenant
  rotate [--tenant <id>]              Clave de datos nueva (de la app o de un cliente) y recifrado de todo
  rewrap                              Reenvuelve las claves de datos con la clave maestra vigente

  --batch <n>   Objetos por llamada (1 a 1000, 200 por defecto)
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `step` page by page until the server answers `done`. */
async function pages(
  label: string,
  step: (skip: number) => Promise<Record<string, any>>,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<number> {
  let skip = 0, written = 0, restarts = 0;
  for (;;) {
    const r = await step(skip);
    written += Number(r.written ?? 0);
    if (r.done) return written;
    if (r.waitMs) {
      console.log(
        `  ${label}: esperando ${Math.ceil(r.waitMs / 1000)} s a que todas las instancias lo vean…`,
      );
      await wait(r.waitMs);
    }
    if (r.next === 0 && !r.waitMs && ++restarts > 3) {
      throw new Error(
        `${label}: quedan ${r.left ?? "algunos"} valores sin cifrar tras varias pasadas.`,
      );
    }
    skip = Number(r.next ?? 0);
  }
}

export async function run(
  argv: string[],
  deps: { cfg?: ZenCLIConfig; wait?: (ms: number) => Promise<unknown> } = {},
): Promise<void> {
  const args = parseArgs(argv, {
    string: ["tenant", "batch"],
    boolean: ["help", "json", "searchable"],
    alias: { help: "h" },
  });
  const sub = args._[0] as string | undefined;
  if (!sub || args.help) return void console.log(HELP);
  const cfg = deps.cfg ?? await loadZenConfig();
  const limit = args.batch === undefined ? undefined : Number(args.batch);
  const call = (path: string, body?: unknown) =>
    zenApiCall(cfg, body === undefined ? "GET" : "POST", `/field-encryption${path}`, body);
  const reencrypt = (className: string) =>
    pages(className, (skip) => call("/reencrypt", { className, skip, limit }), deps.wait);

  switch (sub) {
    case "status": {
      const s = await call("/status");
      if (args.json) return void console.log(JSON.stringify(s, null, 2));
      console.log(`Proveedor: ${s.provider ?? "sin cargar"}`);
      if (!s.classes.length) console.log("Ninguna clase tiene campos sensibles.");
      for (const c of s.classes) {
        const fields = c.fields.map((f: Record<string, any>) =>
          `${f.name}${f.searchable ? " (buscable)" : ""}${f.encrypting ? " [migrando]" : ""}`
        );
        console.log(`${c.className}: ${fields.join(", ")}`);
      }
      for (const k of s.keys) {
        console.log(`clave ${k.kid}  ${k.tenant}  gen ${k.generation}  ${k.alg}  ${k.createdAt}`);
      }
      return;
    }
    case "encrypt": {
      const [, className, field] = args._.map(String);
      if (!className || !field) {
        throw new Error("Uso: zen fields encrypt <Clase> <campo> [--searchable]");
      }
      const written = await pages(
        `${className}.${field}`,
        (skip) =>
          call("/encrypt", { className, field, searchable: args.searchable === true, skip, limit }),
        deps.wait,
      );
      return void console.log(`✅ ${className}.${field} cifrado (${written} objetos escritos).`);
    }
    case "reencrypt": {
      const className = args._[1] ? String(args._[1]) : "";
      if (!className) throw new Error("Uso: zen fields reencrypt <Clase>");
      const written = await reencrypt(className);
      return void console.log(`✅ ${className} recifrado (${written} valores).`);
    }
    case "rotate": {
      const { kid, tenant } = await call(
        "/keys/rotate",
        args.tenant ? { tenantId: args.tenant } : {},
      );
      console.log(`🔑 Clave de datos nueva ${kid} para ${tenant}.`);
      const { classes } = await call("/status");
      for (const c of classes) {
        console.log(`✅ ${c.className}: ${await reencrypt(c.className)} valores recifrados.`);
      }
      return;
    }
    case "rewrap": {
      const r = await call("/keys/rewrap", {});
      return void console.log(
        `✅ ${r.total} claves de datos revisadas, ${r.rewrapped} reenvueltas.`,
      );
    }
    default:
      throw new Error(`Subcomando desconocido: ${sub}\n${HELP}`);
  }
}
