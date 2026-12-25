/**
 * Command line of a dashboard server: configuration from file, `ZENITH_DASHBOARD_*` variables and flags. The variables
 * of Parse Dashboard (`PARSE_DASHBOARD_*`, `PORT`, `MOUNT_PATH`) count too, after these.
 */
import { parseArgs } from "@std/cli/parse-args";
import { resolve, toFileUrl } from "@std/path";
import { ConfigError, type DashboardConfig, type Listener, parseConfig } from "./config.ts";
import { createDashboard, type DashboardHandler } from "./app.ts";
import { hashPassword } from "./passwords.ts";
import { loadKeys } from "./proxy.ts";
import { newTotpSecret, otpauthUrl } from "./totp.ts";

const HELP = `Zenith Dashboard

  --config <file>            JSON configuration, or a module (.ts, .js, .mjs) that exports it by default (or ZENITH_DASHBOARD_CONFIG_FILE; ZENITH_DASHBOARD_CONFIG holds the JSON itself)
  --host, --port             Where it listens: 127.0.0.1 and 4040
  --mountPath <path>         Serve under a path
  --trustProxy               Believe X-Forwarded-* of the proxy in front
  --allowInsecureHTTP        Accept plain HTTP from other machines
  --sslKey, --sslCert        Serve HTTPS
  --cookieSessionSecret      At least 32 characters; the same in every replica
  --cookieSessionMaxAge      Seconds a session lasts

  A single app without a file:
  --appId, --serverURL, --masterKey, --appName, --userId, --userPassword
  --masterKeyTtl             Seconds a masterKey given by a function is kept

  --createUser               Asks for a user and prints its entry for users[]
  --createMFA                Prints a second-factor secret for a user
  --help

Secrets are better in variables than in flags: ZENITH_DASHBOARD_MASTER_KEY, ZENITH_DASHBOARD_USER_PASSWORD…`;

/** Options that go at the top of the configuration, and their environment variable. */
const TOP: Record<string, string> = {
  host: "HOST",
  port: "PORT",
  mountPath: "MOUNT_PATH",
  trustProxy: "TRUST_PROXY",
  allowInsecureHTTP: "ALLOW_INSECURE_HTTP",
  sslKey: "SSL_KEY",
  sslCert: "SSL_CERT",
  cookieSessionSecret: "COOKIE_SESSION_SECRET",
  cookieSessionMaxAge: "COOKIE_SESSION_MAX_AGE",
};
/** The single app and user, for a start without a file. */
const SINGLE: Record<string, string> = {
  appId: "APP_ID",
  serverURL: "SERVER_URL",
  masterKey: "MASTER_KEY",
  appName: "APP_NAME",
  masterKeyTtl: "MASTER_KEY_TTL",
  userId: "USER_ID",
  userPassword: "USER_PASSWORD",
};

type Env = (name: string) => string | undefined;
type Parse<T> = (raw: unknown, env: Env) => T;

/** Parse Dashboard's own `HOST` is left out: some shells set it to the machine's name, and it would open the dashboard. */
const variable = (env: Env, name: string): string | undefined =>
  env(`ZENITH_DASHBOARD_${name}`) || env(`PARSE_DASHBOARD_${name}`) ||
  (name === "PORT" || name === "MOUNT_PATH" ? env(name) : undefined) || undefined;

/** A configuration written as a module: code of the operator's, run with the dashboard's permissions. */
async function loadModule(file: string): Promise<Record<string, unknown>> {
  const path = resolve(file);
  if (!(await Deno.stat(path).catch(() => null))?.isFile) {
    throw new ConfigError(`Cannot read the configuration file ${file}.`);
  }
  let given;
  try {
    given = (await import(toFileUrl(path).href)).default;
    if (typeof given === "function") given = await given();
  } catch {
    // Its own message may quote the line that failed, with a key in it.
    throw new ConfigError(`${file} failed while it was loading. To see why, on your own terminal: deno run ${file}`);
  }
  if (!given || typeof given !== "object" || Array.isArray(given)) {
    throw new ConfigError(`${file} must export the configuration by default: export default { apps: [...] }.`);
  }
  // A copy: variables and flags are merged into it.
  return { ...given };
}

/** Merges the sources, flags over variables over the file, and checks the result with `parse`. */
export async function loadConfig(args: string[], env: Env): Promise<DashboardConfig>;
export async function loadConfig<T extends Listener>(args: string[], env: Env, parse: Parse<T>): Promise<T>;
export async function loadConfig(args: string[], env: Env, parse: Parse<Listener> = parseConfig): Promise<Listener> {
  const flags = parseArgs(args, {
    string: [
      "config",
      ...Object.keys(TOP).filter((k) => k !== "trustProxy" && k !== "allowInsecureHTTP"),
      ...Object.keys(SINGLE),
    ],
    boolean: ["trustProxy", "allowInsecureHTTP"],
    default: { trustProxy: undefined, allowInsecureHTTP: undefined },
    unknown: (name) => {
      throw new ConfigError(`Unknown option ${name}. See --help.`);
    },
  }) as Record<string, unknown>;
  const pick = (key: string, name: string) => flags[key] ?? variable(env, name);

  const file = pick("config", "CONFIG_FILE") as string | undefined;
  const module = file && /\.(ts|js|mjs)$/.test(file);
  const source = module ? undefined : file
    ? await Deno.readTextFile(file).catch(() => {
      throw new ConfigError(`Cannot read the configuration file ${file}.`);
    })
    : variable(env, "CONFIG");
  let raw: Record<string, unknown> = module ? await loadModule(file) : {};
  if (source) {
    try {
      raw = JSON.parse(source);
    } catch {
      throw new ConfigError("The configuration is not valid JSON.");
    }
  }
  const one = Object.fromEntries(Object.entries(SINGLE).map(([k, name]) => [k, pick(k, name)]));
  if (one.appId || one.serverURL || one.masterKey) {
    if (raw.apps) {
      throw new ConfigError("Use either a configuration with apps[] or --appId, --serverURL and --masterKey.");
    }
    raw.apps = [{
      appId: one.appId,
      serverURL: one.serverURL,
      masterKey: one.masterKey,
      appName: one.appName,
      masterKeyTtl: one.masterKeyTtl,
    }];
  }
  if (one.userId || one.userPassword) {
    if (raw.users) throw new ConfigError("Use either users[] or --userId and --userPassword.");
    raw.users = [{ user: one.userId, pass: one.userPassword }];
  }
  for (const [key, name] of Object.entries(TOP)) {
    const value = pick(key, name);
    if (value !== undefined) raw[key] = value;
  }
  const config = parse(raw, env);
  return file ? { ...config, revokedFile: `${file}.signed-out.json` } : config;
}

/** Writes a new secret to the operator's terminal, and only there: `console` may be captured as a log. */
const tell = (text: string): void => {
  Deno.stdout.writeSync(new TextEncoder().encode(`${text}\n`));
};

/** Reads a line without showing it. */
function secretPrompt(label: string): string {
  if (!Deno.stdin.isTerminal()) return prompt(label) ?? "";
  Deno.stdout.writeSync(new TextEncoder().encode(`${label} `));
  Deno.stdin.setRaw(true);
  const bytes: number[] = [];
  const buf = new Uint8Array(1);
  try {
    while (Deno.stdin.readSync(buf)) {
      if (buf[0] === 13 || buf[0] === 10) break;
      if (buf[0] === 3) Deno.exit(130);
      if (buf[0] === 127 || buf[0] === 8) {
        while (bytes.length && (bytes.pop()! & 0xc0) === 0x80);
      } else bytes.push(buf[0]);
    }
  } finally {
    Deno.stdin.setRaw(false);
    console.log();
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

async function createUser(): Promise<void> {
  const user = prompt("User name:")?.trim();
  if (!user) throw new ConfigError("A user name is required.");
  const generate = confirm("Generate a password?");
  const pass = generate
    ? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
    : secretPrompt("Password:");
  if (pass.length < 12) throw new ConfigError("The password needs at least 12 characters.");
  if (generate) tell(`Password (shown only now): ${pass}`);
  const mfa = confirm("Add a one-time code (TOTP)?") ? newTotpSecret() : undefined;
  if (mfa) tell(`Add it to your authenticator:\n${otpauthUrl(user, mfa)}`);
  tell("\nAdd this to users[]:");
  tell(JSON.stringify({ user, pass: await hashPassword(pass), ...(mfa ? { mfa } : {}) }, null, 2));
}

function createMFA(): void {
  const user = prompt("User name:")?.trim();
  if (!user) throw new ConfigError("A user name is required.");
  const mfa = newTotpSecret();
  tell(`Add it to your authenticator:\n${otpauthUrl(user, mfa)}\n\nAdd this to the user's entry in users[]:`);
  tell(JSON.stringify({ mfa }, null, 2));
}

/** Serves a dashboard where its configuration says. */
export async function listen(config: Listener, handler: DashboardHandler): Promise<Deno.HttpServer> {
  const tls = config.sslKey && config.sslCert
    ? { key: await Deno.readTextFile(config.sslKey), cert: await Deno.readTextFile(config.sslCert) }
    : {};
  return Deno.serve({
    hostname: config.host,
    port: config.port,
    ...tls,
    onListen: ({ hostname, port }) =>
      console.log(`[dashboard] http${config.sslKey ? "s" : ""}://${hostname}:${port}${config.mountPath}/`),
  }, (req, info) => handler(req, (info.remoteAddr as Deno.NetAddr).hostname));
}

/** A configuration error ends the program with what to fix; any other goes on. */
export function stopOnConfigError(e: unknown): never {
  if (!(e instanceof ConfigError)) throw e;
  console.error(`[dashboard] ${e.message}`);
  Deno.exit(1);
}

/** Runs the command; the server keeps listening. */
export async function run(args: string[], distDir: string): Promise<Deno.HttpServer | undefined> {
  try {
    if (args.includes("--help")) return void console.log(HELP);
    if (args.includes("--createUser")) return void await createUser();
    if (args.includes("--createMFA")) return void createMFA();
    const config = await loadConfig(args, (name) => Deno.env.get(name));
    await loadKeys(config.apps);
    const handler = createDashboard({ config, distDir });
    return await listen(config, handler);
  } catch (e) {
    stopOnConfigError(e);
  }
}
