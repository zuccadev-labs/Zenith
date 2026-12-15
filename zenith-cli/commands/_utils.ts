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
      }
    }
  } catch { /* .env opcional */ }
}

/**
 * Carga la configuración desde variables de entorno o .env del directorio actual.
 *
 * Credencial: la master key (ZENITH_MASTER_KEY) por defecto. Con `opts.apiKey` (el valor de `--api-key`), una
 * API key: la del argumento, o ZENITH_API_KEY si el argumento viene vacío. Sin master key y con ZENITH_API_KEY
 * en el entorno, también la API key. Nunca se mandan las dos.
 */
export async function loadZenConfig(opts: { apiKey?: string } = {}): Promise<ZenCLIConfig> {
  await loadDotEnv();

  const port = Deno.env.get("ZENITH_PORT") ?? "1337"; // zen init's default
  const serverURL = Deno.env.get("ZENITH_SERVER_URL") ?? `http://localhost:${port}`;
  const appId = Deno.env.get("ZENITH_APP_ID") ?? "my_app";
  const masterKey = Deno.env.get("ZENITH_MASTER_KEY");
  const envApiKey = Deno.env.get("ZENITH_API_KEY");
  if (opts.apiKey !== undefined) {
    const apiKey = opts.apiKey || envApiKey;
    if (!apiKey) throw new Error("--api-key sin valor y sin ZENITH_API_KEY en el entorno.");
    return { serverURL, appId, apiKey };
  }
  if (!masterKey && envApiKey) return { serverURL, appId, apiKey: envApiKey };
  // No default: a guessed key ("secret") must never be sent anywhere.
  if (!masterKey) {
    throw new Error("Falta ZENITH_MASTER_KEY o ZENITH_API_KEY (en .env o en el entorno).");
  }

  return { serverURL, appId, masterKey };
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
