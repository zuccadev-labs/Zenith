/**
 * The business dashboard's configuration: `apps[]` with the names parse-dashboard uses, and where it listens. It holds
 * no credential of Zenith and no users of its own: each person signs in with their account of the app.
 */
import { captchaOf } from "../../zenith-dashboard-core/server/captcha.ts";
import {
  ConfigError,
  type DashboardApp,
  distinctSlugs,
  flag,
  isLoopbackHost,
  list,
  type Listener,
  listenerOf,
  plainUrl,
  type Raw,
  record,
  resolveEnv,
  text,
} from "../../zenith-dashboard-core/server/config.ts";

export interface AdminConfig extends Listener {
  apps: DashboardApp[];
}

/** Credentials that open everything: this dashboard acts as the person who signed in, never above them. */
const MASTER = ["masterKey", "readOnlyMasterKey", "internalTokenKey", "internalTokenKeyFile"];

function appOf(value: unknown, i: number): DashboardApp {
  const where = `apps[${i}]`;
  if (!value || typeof value !== "object") throw new ConfigError(`${where} must be an object.`);
  const raw = value as Raw;
  for (const key of MASTER) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === "") continue;
    throw new ConfigError(
      `${where}.${key} does not belong here: people sign in with their own account and Zenith decides what each may do. Remove it.`,
    );
  }
  const appId = text(raw, "appId", where);
  const serverURL = text(raw, "serverURL", where);
  if (!appId) throw new ConfigError(`${where}.appId is required.`);
  if (!serverURL) throw new ConfigError(`${where}.serverURL is required.`);
  const url = plainUrl(serverURL, `${where}.serverURL`);
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    console.warn(`[dashboard] ${where}: people's passwords and sessions go to Zenith over plain HTTP.`);
  }
  return {
    appId,
    serverURL: url.href.replace(/\/+$/, ""),
    appName: text(raw, "appName", where) ?? appId,
    appNameForURL: text(raw, "appNameForURL", where),
    production: flag(raw, "production", where),
    iconName: text(raw, "iconName", where),
    captcha: captchaOf(record(raw, "captcha", where), where),
  };
}

/** Checks a raw configuration (a parsed file merged with variables and flags) and fills the defaults. */
export function parseAdminConfig(
  input: unknown,
  env: (name: string) => string | undefined = () => undefined,
): AdminConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ConfigError("The configuration must be a JSON object.");
  }
  const raw = resolveEnv(input, env) as Raw;
  if (list(raw, "users", "config")?.length) {
    throw new ConfigError(
      "This dashboard has no users[]: people sign in with their Zenith account, and their roles say what they may do.",
    );
  }
  const apps = (list(raw, "apps", "config") ?? []).map(appOf);
  if (!apps.length) throw new ConfigError("The configuration needs at least one app in apps[].");
  distinctSlugs(apps);
  return { ...listenerOf(raw, 4041), apps };
}
