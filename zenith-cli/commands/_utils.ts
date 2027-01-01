/**
 * _utils.ts — Utilidades compartidas para todos los comandos CLI.
 *
 * Responsabilidades:
 *  - loadZenConfig(): lee zen.config.ts + .env del directorio actual
 *  - zenApiCall(): fetch autenticado con master key
 *  - printTable(): tabla formateada en consola
 *  - printJson(): salida JSON indentado
 *  - spinner: indicador de carga simple
 */
import { join } from "@std/path";

export interface ZenCLIConfig {
  serverURL: string;
  appId: string;
  /** La master key; ausente cuando el comando usa una API key. */
  masterKey?: string;
  /** Una API key (p. ej. con keys:manage o jobs:invoke) en lugar de la master key. */
  apiKey?: string;
}

/** Las variables que `loadDotEnv` tomó del `.env` de la carpeta (no estaban en el entorno), con su valor. */
const dotEnvValues = new Map<string, string>();
/** Las que siguen valiendo lo que puso el `.env` (alguien pudo cambiarlas después en el entorno). */
const fromDotEnv: ReadonlySet<string> = {
  has: (k: string) => dotEnvValues.has(k) && Deno.env.get(k) === dotEnvValues.get(k),
} as ReadonlySet<string>;

/** `--allow-insecure-http` en la línea de órdenes (zen.ts lo quita de los argumentos y lo anota aquí). */
let insecureHttpFlag = false;
export function setAllowInsecureHttp(on: boolean): void {
  insecureHttpFlag = on;
}

/** Carga el .env del directorio actual en el entorno, sin pisar lo que ya está definido (.env es opcional). */
export async function loadDotEnv(): Promise<void> {
  const envPath = join(Deno.cwd(), ".env");
  try {
    const raw = await Deno.readTextFile(envPath);
    for (const line of raw.split("\n")) {
      const [k, ...v] = line.split("=");
      // The environment wins over .env: an explicit ZENITH_SERVER_URL=… zen … must not be overridden.
      if (k?.trim() && !k.startsWith("#") && Deno.env.get(k.trim()) === undefined) {
        Deno.env.set(k.trim(), v.join("=").trim());
        dotEnvValues.set(k.trim(), v.join("=").trim());
      }
    }
  } catch { /* .env opcional */ }
}

/** localhost, 127.0.0.0/8 o ::1: lo que no sale de la máquina. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/**
 * Refuses to send a credential where it can leak (both checks are about where the key goes, not about the server):
 *  - over plain http to a host that is not loopback, unless `--allow-insecure-http` or ZENITH_ALLOW_INSECURE_HTTP=1
 *    in the environment (a `.env` cannot turn it on: it is the file the next check distrusts);
 *  - to a non-loopback ZENITH_SERVER_URL that came from the current folder's `.env` while the credential did not:
 *    a cloned repository must not be able to point your exported keys at its own server.
 */
export function checkCredentialTarget(
  serverURL: string,
  credentialVar: string | undefined,
  opts: { dotEnv?: ReadonlySet<string>; allowInsecure?: boolean } = {},
): void {
  const dotEnv = opts.dotEnv ?? fromDotEnv;
  let url: URL;
  try {
    url = new URL(serverURL);
  } catch {
    throw new Error(`ZENITH_SERVER_URL no es una URL válida: "${serverURL}".`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`ZENITH_SERVER_URL debe ser http:// o https:// ("${serverURL}").`);
  }
  if (isLoopbackHost(url.hostname)) return;
  if (dotEnv.has("ZENITH_SERVER_URL") && !(credentialVar && dotEnv.has(credentialVar))) {
    throw new Error(
      `ZENITH_SERVER_URL (${url.origin}) viene del .env de esta carpeta, pero la credencial no: no se manda una ` +
        `clave tuya a un servidor que eligió ese archivo. Exporta ZENITH_SERVER_URL en el entorno (o pon la ` +
        `credencial en ese mismo .env) si confías en él.`,
    );
  }
  const allowInsecure = opts.allowInsecure ??
    (insecureHttpFlag ||
      (Deno.env.get("ZENITH_ALLOW_INSECURE_HTTP") === "1" &&
        !dotEnv.has("ZENITH_ALLOW_INSECURE_HTTP")));
  if (url.protocol === "http:" && !allowInsecure) {
    throw new Error(
      `${url.origin} es http sin cifrar y no es localhost: la master key o la API key viajarían en claro. Usa ` +
        `https://, o pasa --allow-insecure-http (o exporta ZENITH_ALLOW_INSECURE_HTTP=1) si la red es de confianza.`,
    );
  }
}

/**
 * Carga la configuración desde variables de entorno o .env del directorio actual.
 *
 * Credencial: la master key (ZENITH_MASTER_KEY) por defecto. Con `opts.apiKey` (el valor de `--api-key`), una
 * API key: la del argumento, o ZENITH_API_KEY si el argumento viene vacío. Sin master key y con ZENITH_API_KEY
 * en el entorno, también la API key. Nunca se mandan las dos. Antes de devolverla comprueba a dónde iría
 * (checkCredentialTarget).
 */
export async function loadZenConfig(opts: { apiKey?: string } = {}): Promise<ZenCLIConfig> {
  await loadDotEnv();

  const port = Deno.env.get("ZENITH_PORT") ?? "1409"; // zen init's default
  const serverURL = (Deno.env.get("ZENITH_SERVER_URL") ?? `http://localhost:${port}`).replace(
    /\/+$/,
    "",
  );
  const appId = Deno.env.get("ZENITH_APP_ID") ?? "my_app";
  const masterKey = Deno.env.get("ZENITH_MASTER_KEY");
  const envApiKey = Deno.env.get("ZENITH_API_KEY");
  if (opts.apiKey !== undefined) {
    const apiKey = opts.apiKey || envApiKey;
    if (!apiKey) throw new Error("--api-key sin valor y sin ZENITH_API_KEY en el entorno.");
    // A key typed on the command line is the user's own choice, never the folder's.
    checkCredentialTarget(serverURL, opts.apiKey ? undefined : "ZENITH_API_KEY");
    return { serverURL, appId, apiKey };
  }
  if (!masterKey && envApiKey) {
    checkCredentialTarget(serverURL, "ZENITH_API_KEY");
    return { serverURL, appId, apiKey: envApiKey };
  }
  // No default: a guessed key ("secret") must never be sent anywhere.
  if (!masterKey) {
    throw new Error("Falta ZENITH_MASTER_KEY o ZENITH_API_KEY (en .env o en el entorno).");
  }
  checkCredentialTarget(serverURL, "ZENITH_MASTER_KEY");
  return { serverURL, appId, masterKey };
}

/**
 * Un secreto de la línea de órdenes: `-` lo lee de la entrada estándar (sin eco en el historial ni en `ps`); otro
 * valor vale, pero avisa de que queda a la vista. `undefined` y `""` pasan tal cual.
 */
export async function secretArg(
  flag: string,
  value: string | undefined,
  readStdin: () => Promise<string> = readAllStdin,
): Promise<string | undefined> {
  if (value === "-") {
    const v = (await readStdin()).trim();
    if (!v) throw new Error(`--${flag} -: la entrada estándar está vacía.`);
    return v;
  }
  if (value) {
    console.warn(
      `⚠️  --${flag} con el valor en la línea de órdenes: queda en el historial del shell y en la lista de ` +
        `procesos. Mejor --${flag} - (lo lee de la entrada estándar) o la variable de entorno.`,
    );
  }
  return value;
}

async function readAllStdin(): Promise<string> {
  return await new Response(Deno.stdin.readable).text();
}

/** Las cabeceras de una llamada: la app y una sola credencial (la API key si la hay, si no la master key). */
export function zenApiHeaders(cfg: ZenCLIConfig): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-parse-application-id": cfg.appId,
    ...credentialHeader(cfg),
  };
}

/** La cabecera de la credencial: `Zen-Api-Key` con una API key, si no `X-Parse-Master-Key`. */
export function credentialHeader(cfg: ZenCLIConfig): Record<string, string> {
  if (cfg.apiKey) return { "zen-api-key": cfg.apiKey };
  return cfg.masterKey ? { "x-parse-master-key": cfg.masterKey } : {};
}

/** Fetch autenticado con la master key o con una API key (zenApiHeaders) */
export async function zenApiCall(
  cfg: ZenCLIConfig,
  method: string,
  path: string,
  body?: unknown,
  fetchFn: typeof fetch = fetch,
  // deno-lint-ignore no-explicit-any
): Promise<any> {
  const headers = zenApiHeaders(cfg);

  const res = await fetchFn(`${cfg.serverURL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) return {};

  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${data?.error ?? JSON.stringify(data)}`);
  return data;
}

/** Imprime un array de objetos como tabla en consola */
// deno-lint-ignore no-explicit-any
export function printTable(rows: any[], columns?: string[]): void {
  if (!rows?.length) {
    console.log("(sin resultados)");
    return;
  }
  const cols = columns ?? Object.keys(rows[0]);
  // Calcular anchos
  const widths = cols.map((c) =>
    Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").slice(0, 40).length))
  );
  const fmt = (v: unknown, w: number) => String(v ?? "").slice(0, 40).padEnd(w);
  const sep = widths.map((w) => "─".repeat(w + 2)).join("┼");
  console.log("┌" + sep + "┐");
  console.log("│ " + cols.map((c, i) => fmt(c, widths[i])).join(" │ ") + " │");
  console.log("├" + sep + "┤");
  for (const row of rows) {
    console.log("│ " + cols.map((c, i) => fmt(row[c], widths[i])).join(" │ ") + " │");
  }
  console.log("└" + sep + "┘");
  console.log(`${rows.length} resultado(s)`);
}

export function printJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

/** Spinner simple para operaciones asíncronas */
export function spinner(msg: string): { stop: (ok?: boolean) => void } {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  const timer = setInterval(() => {
    Deno.stdout.writeSync(new TextEncoder().encode(`\r${frames[i++ % frames.length]} ${msg}`));
  }, 80);
  return {
    stop(ok = true) {
      clearInterval(timer);
      Deno.stdout.writeSync(new TextEncoder().encode(`\r${ok ? "✅" : "❌"} ${msg}\n`));
    },
  };
}
