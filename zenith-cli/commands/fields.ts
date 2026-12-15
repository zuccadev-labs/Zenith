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
 *   zen fields shred --tenant <id> [--yes]
 *   zen fields config [live-query <equality|any>]
 *
 * `encrypt` cifra los valores que ya tiene un campo y lo marca sensible; `rotate` crea una clave de datos nueva y
 * recifra cada clase con campos sensibles; `rewrap` reenvuelve las claves de datos con la clave maestra vigente del
 * keyring. Cada paso es una llamada corta al servidor: si se corta, se vuelve a lanzar y sigue. `shred` destruye para
 * siempre las claves de datos de un cliente (RGPD art. 17): sin `--yes` solo dice qué destruiría y sale con error.
 * `config live-query` fija qué puede pedir un `where` de LiveQuery a un campo sensible.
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
  shred --tenant <id> --yes           Destruye las claves de datos de un cliente (irreversible, RGPD art. 17).
                                      Sin --yes muestra qué destruiría y no hace nada
  config                              Muestra los ajustes guardados
  config live-query <equality|any>    Qué admite un where de LiveQuery en un campo sensible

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
    boolean: ["help", "json", "searchable", "yes"],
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
    case "shred": {
      const tenant = args.tenant ? String(args.tenant) : "";
      if (!tenant) throw new Error("Uso: zen fields shred --tenant <id> --yes");
      if (!args.yes) {
        const s = await call("/status");
        const keys = (s.keys as Array<Record<string, any>>).filter((k) =>
          String(k.tenant).endsWith(`/${tenant}`)
        );
        console.log(`Se destruirían para siempre las claves de datos del cliente ${tenant}:`);
        for (const k of keys) console.log(`  clave ${k.kid}  gen ${k.generation}  ${k.createdAt}`);
        if (!keys.length) console.log("  (no tiene claves guardadas; quedaría marcado igualmente)");
        console.log(
          s.keyringDestroys
            ? "El keyring destruiría también sus claves propias (dek.destroy)."
            : "El keyring no ofrece dek.destroy: una copia de _TenantKey y la clave maestra aún las abrirían.",
        );
        console.log(
          "Sus campos sensibles se leerán como null y el cliente no podrá tener claves nunca más.",
        );
        throw new Error("Es irreversible: repite el comando con --yes para hacerlo.");
      }
      const r = await call("/keys/shred", { tenantId: tenant });
      console.log(
        `🗑️  Claves de datos de ${tenant} destruidas (${r.deleted} filas${
          r.already ? "; ya estaba destruido" : ""
        }).`,
      );
      if (r.keyring === "failed") {
        throw new Error(
          "El keyring no destruyó sus claves (dek.destroy falló): repite el comando para reintentarlo.",
        );
      }
      if (r.keyring === "destroyed" && r.pendingUntil) {
        return void console.log(
          `El keyring solo ha programado el borrado de sus claves: existen hasta ${r.pendingUntil}.`,
        );
      }
      return void console.log(
        r.keyring === "destroyed"
          ? "El keyring destruyó también sus claves propias."
          : "El keyring no ofrece dek.destroy: las copias de seguridad de _TenantKey siguen abriéndose con la clave maestra.",
      );
    }
    case "config": {
      const [, what, value] = args._.map(String);
      if (!what) {
        const s = await call("/settings");
        if (args.json) return void console.log(JSON.stringify(s, null, 2));
        return void console.log(`live-query: ${s.liveQueryOnSensitive}  (${s.source})`);
      }
      if (what !== "live-query" || (value !== "equality" && value !== "any")) {
        throw new Error("Uso: zen fields config live-query <equality|any>");
      }
      const s = await zenApiCall(cfg, "PUT", "/field-encryption/settings", {
        liveQueryOnSensitive: value,
      });
      return void console.log(`✅ live-query: ${s.liveQueryOnSensitive} (guardado).`);
    }
    default:
      throw new Error(`Subcomando desconocido: ${sub}\n${HELP}`);
  }
}
