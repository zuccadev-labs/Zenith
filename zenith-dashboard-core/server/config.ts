/**
 * The dashboard's configuration: the option names of parse-dashboard, read from a JSON file, environment variables
 * and flags, checked once at start. Anything wrong stops the start with a message that says what to fix.
 */
import { isReserved } from "./access.ts";
import { type Captcha, captchaOf } from "./captcha.ts";
import { isPasswordHash } from "./passwords.ts";

/** A column of `columnPreference`, as in parse-dashboard. */
export interface ColumnPreference {
  name: string;
  visible?: boolean;
  preventSort?: boolean;
  filterSortToTop?: boolean;
}

/** A key, or the function of a configuration module that gives it; `masterKeyTtl` says how often it is asked. */
export type Key = string | (() => string | Promise<string>);

/** One connected app. Everything but the credentials may reach the browser ({@link publicApp}). */
export interface DashboardApp {
  appId: string;
  serverURL: string;
  /** Used only while Zenith is on loopback: the engine refuses it from anywhere else. */
  masterKey?: Key;
  readOnlyMasterKey?: Key;
  /** Seconds a key given by a function is kept. Without it, until the dashboard restarts. */
  masterKeyTtl?: number;
  /** PEM of the app's RSA private key (or `internalTokenKeyFile`): mints a `Zen-Internal-Token` per request. */
  internalTokenKey?: string;
  internalTokenKeyFile?: string;
  appName: string;
  appNameForURL?: string;
  production?: boolean;
  iconName?: string;
  /** Colours that tell this app from the others: any CSS colour. */
  primaryBackgroundColor?: string;
  secondaryBackgroundColor?: string;
  supportedPushLocales?: string[];
  preventSchemaEdits?: boolean;
  preventDataExport?: boolean;
  columnPreference?: Record<string, ColumnPreference[]>;
  classPreference?: Record<string, unknown>;
  cloudConfigHistoryLimit?: number;
  scripts?: unknown[];
  infoPanel?: unknown[];
  /** Lets the assistant read this app's rows and propose changes. The rows go to the model provider set in Zenith. */
  agent?: boolean;
  /** Hosts whose images, video and audio the panel may show in views and information panels. None by default. */
  mediaHosts?: string[];
  /** Hosts the buttons of an information panel may call, from the browser. None by default. */
  actionHosts?: string[];
  /** The widget to show when this Zenith asks for a CAPTCHA to sign in. */
  captcha?: Captcha;
  /** Keeps views, filters, charts and each operator's preferences in a class of Zenith instead of in the browser. */
  config?: {
    className: string;
    /** Dashboard users who may change what everyone shares; without it, all but the read-only ones. */
    editors?: string[];
  };
}

/** One dashboard user. `apps` limits which apps it sees; without it, all of them. */
export interface DashboardUser {
  user: string;
  pass: string;
  mfa?: string;
  mfaAlgorithm?: string;
  mfaDigits?: number;
  mfaPeriod?: number;
  readOnly?: boolean;
  apps?: { appId: string; readOnly?: boolean }[];
}

export interface DashboardConfig extends Listener {
  apps: DashboardApp[];
  users: DashboardUser[];
  useEncryptedPasswords: boolean;
}

/** Where a dashboard listens and how it keeps its sessions. */
export interface Listener {
  trustProxy: boolean;
  iconsFolder?: string;
  host: string;
  port: number;
  /** "" or "/something", never with a trailing slash. */
  mountPath: string;
  allowInsecureHTTP: boolean;
  sslKey?: string;
  sslCert?: string;
  cookieSessionSecret?: string;
  /** Seconds. Without it the cookie ends with the browser and the session after 12 hours. */
  cookieSessionMaxAge?: number;
  /** Where signed-out sessions and used one-time codes are remembered: next to the configuration file, when there is one. */
  revokedFile?: string;
}

/** A configuration error: its message is for the operator and never carries a secret. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Whether a host name is this machine. */
export const isLoopbackHost = (host: string): boolean => LOOPBACK.has(host.toLowerCase());

/** The app's address segment: `appNameForURL`, or its name. */
export const appSlug = (app: DashboardApp): string => app.appNameForURL || app.appName;

export type Raw = Record<string, unknown>;

/** Replaces every `"env:NAME"` string by that variable, so a versioned file holds no secret. */
export function resolveEnv(value: unknown, env: (name: string) => string | undefined): unknown {
  if (typeof value === "string" && value.startsWith("env:")) {
    const name = value.slice(4);
    const found = env(name);
    if (!found) throw new ConfigError(`The configuration refers to env:${name}, which is not set.`);
    return found;
  }
  if (Array.isArray(value)) return value.map((v) => resolveEnv(v, env));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveEnv(v, env)]));
  }
  return value;
}

export const text = (raw: Raw, key: string, where: string): string | undefined => {
  const v = raw[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new ConfigError(`${where}.${key} must be a string.`);
  return v;
};

export const flag = (raw: Raw, key: string, where: string): boolean => {
  const v = raw[key];
  if (v === undefined || v === null) return false;
  if (typeof v === "boolean") return v;
  // Environment variables and flags are text.
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false" || v === "") return false;
  throw new ConfigError(`${where}.${key} must be true or false.`);
};

/** What a key may be: it travels in a header, and one that does not fit there would end up in an error's text. */
export const isKey = (v: string): boolean => /^[\x20-\x7e]+$/.test(v);
const key = (raw: Raw, name: string, where: string): Key | undefined => {
  if (typeof raw[name] === "function") return raw[name] as Key;
  const v = text(raw, name, where)?.trim();
  if (v && !isKey(v)) throw new ConfigError(`${where}.${name} has characters that no key may have.`);
  return v || undefined;
};

/** A colour of CSS, and nothing that could load an address or close the value it goes in. */
const colour = (raw: Raw, name: string, where: string): string | undefined => {
  const v = text(raw, name, where);
  if (v && (v.length > 80 || !/^#?[\w(),.%/ -]+$/.test(v) || /url|image|var|attr/i.test(v))) {
    throw new ConfigError(`${where}.${name} must be a CSS colour, such as #ffa500 or rgb(255 165 0).`);
  }
  return v;
};

/** Functions of a configuration module, such as a script's `validator`, as the text the browser gets. */
const written = (v: unknown[] | undefined): unknown[] | undefined =>
  v && JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "function" ? String(x) : x)));

function storageOf(raw: Raw, where: string): DashboardApp["config"] {
  const given = record(raw, "config", where);
  const className = given && text(given, "className", `${where}.config`);
  if (!given || !className) return undefined;
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(className) || isReserved(className)) {
    throw new ConfigError(`${where}.config.className must be the name of a class of its own, such as DashboardConfig.`);
  }
  const editors = list(given, "editors", `${where}.config`);
  if (editors?.some((u) => typeof u !== "string")) {
    throw new ConfigError(`${where}.config.editors must be a list of dashboard users.`);
  }
  return { className, editors: editors as string[] | undefined };
}

const between = (raw: Raw, key: string, where: string, min: number, max: number): number | undefined => {
  const n = count(raw, key, where);
  if (n !== undefined && (n < min || n > max)) throw new ConfigError(`${where}.${key} must be from ${min} to ${max}.`);
  return n;
};

export const count = (raw: Raw, key: string, where: string): number | undefined => {
  const v = raw[key];
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new ConfigError(`${where}.${key} must be a positive integer.`);
  return n;
};

export const list = (raw: Raw, key: string, where: string): unknown[] | undefined => {
  const v = raw[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new ConfigError(`${where}.${key} must be a list.`);
  return v;
};

const HOST_NAME =
  /^(?:\*\.(?=[^:]*\.))?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(?::(\d{1,5}))?$/;
/** Hosts as they go into the page's policy: `cdn.example.com`, `*.example.com`, with a port if it has one. */
const hosts = (raw: Raw, key: string, where: string): string[] =>
  (list(raw, key, where) ?? []).map((v) => {
    const host = typeof v === "string" ? v.toLowerCase().replace(/^https:\/\//, "").replace(/\/$/, "") : "";
    const port = HOST_NAME.exec(host)?.at(-1);
    if (!HOST_NAME.test(host) || (port !== undefined && (+port < 1 || +port > 65535))) {
      throw new ConfigError(
        `${where}.${key} takes host names, such as cdn.example.com or *.example.com, with a port up to 65535.`,
      );
    }
    return host;
  });

export const record = (raw: Raw, key: string, where: string): Raw | undefined => {
  const v = raw[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new ConfigError(`${where}.${key} must be an object.`);
  return v as Raw;
};

/** An address of Zenith from the configuration: http or https, with nothing hidden in it. */
export function plainUrl(value: string, where: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${where} is not a valid URL.`);
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ConfigError(`${where} must be a plain http(s) URL, without credentials or query.`);
  }
  return url;
}

function appOf(value: unknown, i: number): DashboardApp {
  const where = `apps[${i}]`;
  if (!value || typeof value !== "object") throw new ConfigError(`${where} must be an object.`);
  const raw = value as Raw;
  const appId = text(raw, "appId", where);
  const serverURL = text(raw, "serverURL", where);
  if (!appId) throw new ConfigError(`${where}.appId is required.`);
  if (!serverURL) throw new ConfigError(`${where}.serverURL is required.`);
  const url = plainUrl(serverURL, `${where}.serverURL`);
  const app: DashboardApp = {
    appId,
    serverURL: url.href.replace(/\/+$/, ""),
    masterKey: key(raw, "masterKey", where),
    readOnlyMasterKey: key(raw, "readOnlyMasterKey", where),
    masterKeyTtl: count(raw, "masterKeyTtl", where),
    internalTokenKey: text(raw, "internalTokenKey", where),
    internalTokenKeyFile: text(raw, "internalTokenKeyFile", where),
    appName: text(raw, "appName", where) ?? appId,
    appNameForURL: text(raw, "appNameForURL", where),
    production: flag(raw, "production", where),
    iconName: text(raw, "iconName", where),
    primaryBackgroundColor: colour(raw, "primaryBackgroundColor", where),
    secondaryBackgroundColor: colour(raw, "secondaryBackgroundColor", where),
    supportedPushLocales: list(raw, "supportedPushLocales", where) as string[] | undefined,
    preventSchemaEdits: flag(raw, "preventSchemaEdits", where),
    preventDataExport: flag(raw, "preventDataExport", where),
    columnPreference: record(raw, "columnPreference", where) as DashboardApp["columnPreference"],
    classPreference: record(raw, "classPreference", where),
    cloudConfigHistoryLimit: count(raw, "cloudConfigHistoryLimit", where),
    scripts: written(list(raw, "scripts", where)),
    infoPanel: written(list(raw, "infoPanel", where)),
    agent: flag(raw, "agent", where),
    mediaHosts: hosts(raw, "mediaHosts", where),
    actionHosts: hosts(raw, "actionHosts", where),
    captcha: captchaOf(record(raw, "captcha", where), where),
    config: storageOf(raw, where),
  };
  if (app.readOnlyMasterKey && app.readOnlyMasterKey === app.masterKey) {
    throw new ConfigError(`${where}.readOnlyMasterKey must not be the master key.`);
  }
  const minted = app.internalTokenKey || app.internalTokenKeyFile;
  if (!minted && !app.masterKey) {
    throw new ConfigError(`${where} needs masterKey (Zenith on this machine) or internalTokenKey.`);
  }
  if (!minted && !isLoopbackHost(url.hostname)) {
    throw new ConfigError(
      `${where}.serverURL is on another machine, where Zenith never accepts the master key: set internalTokenKey ` +
        "or internalTokenKeyFile (the app's RSA private key).",
    );
  }
  if (minted && url.protocol === "http:" && app.production && !isLoopbackHost(url.hostname)) {
    console.warn(`[dashboard] ${where}: a production app is reached over plain HTTP.`);
  }
  return app;
}

function userOf(value: unknown, i: number): DashboardUser {
  const where = `users[${i}]`;
  if (!value || typeof value !== "object") throw new ConfigError(`${where} must be an object.`);
  const raw = value as Raw;
  const user = text(raw, "user", where);
  const pass = text(raw, "pass", where);
  if (!user || !pass) throw new ConfigError(`${where} needs user and pass.`);
  return {
    user,
    pass,
    mfa: text(raw, "mfa", where),
    mfaAlgorithm: text(raw, "mfaAlgorithm", where),
    mfaDigits: between(raw, "mfaDigits", where, 6, 8),
    mfaPeriod: between(raw, "mfaPeriod", where, 15, 120),
    readOnly: flag(raw, "readOnly", where),
    apps: list(raw, "apps", where)?.map((a, j) => {
      const r = (a ?? {}) as Raw;
      const appId = text(r, "appId", `${where}.apps[${j}]`);
      if (!appId) throw new ConfigError(`${where}.apps[${j}].appId is required.`);
      return { appId, readOnly: flag(r, "readOnly", `${where}.apps[${j}]`) };
    }),
  };
}

/** Two apps cannot have the same address. */
export function distinctSlugs(apps: DashboardApp[]): void {
  const slugs = new Set<string>();
  for (const app of apps) {
    const slug = appSlug(app);
    if (slugs.has(slug)) {
      throw new ConfigError(`Two apps share the name ${slug}: give one an appNameForURL of its own.`);
    }
    slugs.add(slug);
  }
}

/** The part of the configuration that is the same in every dashboard: where it listens and its sessions. */
export function listenerOf(raw: Raw, defaultPort: number): Listener {
  const trustProxy = flag(raw, "trustProxy", "config");
  const allowInsecureHTTP = flag(raw, "allowInsecureHTTP", "config");
  const sslKey = text(raw, "sslKey", "config");
  const sslCert = text(raw, "sslCert", "config");
  if (!sslKey !== !sslCert) throw new ConfigError("config.sslKey and config.sslCert go together.");
  const mount = (text(raw, "mountPath", "config") ?? "").replace(/\/+$/, "");
  if (mount && !/^(\/[A-Za-z0-9._~-]+)+$/.test(mount)) {
    throw new ConfigError("config.mountPath must look like /dashboard.");
  }
  const secret = text(raw, "cookieSessionSecret", "config");
  if (secret && secret.length < 32) {
    throw new ConfigError("config.cookieSessionSecret needs at least 32 characters.");
  }
  const port = count(raw, "port", "config") ?? defaultPort;
  if (port > 65535) throw new ConfigError("config.port must be at most 65535.");
  return {
    trustProxy,
    iconsFolder: text(raw, "iconsFolder", "config"),
    host: text(raw, "host", "config") ?? "127.0.0.1",
    port,
    mountPath: mount,
    allowInsecureHTTP,
    sslKey,
    sslCert,
    cookieSessionSecret: secret,
    cookieSessionMaxAge: count(raw, "cookieSessionMaxAge", "config"),
  };
}

/** Checks a raw configuration (a parsed file merged with variables and flags) and fills the defaults. */
export function parseConfig(
  input: unknown,
  env: (name: string) => string | undefined = () => undefined,
): DashboardConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ConfigError("The configuration must be a JSON object.");
  }
  const raw = resolveEnv(input, env) as Raw;
  const apps = (list(raw, "apps", "config") ?? []).map(appOf);
  if (!apps.length) throw new ConfigError("The configuration needs at least one app in apps[].");
  distinctSlugs(apps);
  const users = (list(raw, "users", "config") ?? []).map(userOf);
  for (const app of apps) {
    const stranger = app.config?.editors?.find((name) => !users.some((u) => u.user === name));
    if (stranger) throw new ConfigError(`${app.appName}: config.editors names ${stranger}, who is not in users[].`);
  }
  for (const [i, app] of apps.entries()) {
    const twin = app.config && apps.slice(0, i).find((a) => a.appId === app.appId && a.config);
    if (twin && JSON.stringify(twin.config) !== JSON.stringify(app.config)) {
      throw new ConfigError(`${twin.appName} and ${app.appName} are the same app: their config must be the same too.`);
    }
  }
  if (new Set(users.map((u) => u.user)).size !== users.length) {
    throw new ConfigError("Two entries of users[] have the same user name.");
  }
  if (raw.agent !== undefined) {
    console.warn(
      "[dashboard] agent at the top of the configuration is not read: the models and their keys go in Zenith's " +
        "aiConfig.providers, and each app turns the agent on with apps[].agent: true.",
    );
  }
  const host = text(raw, "host", "config") ?? "127.0.0.1";
  const useEncryptedPasswords = flag(raw, "useEncryptedPasswords", "config");
  for (const user of users) {
    for (const { app, readOnly } of appsFor({ apps }, user)) {
      const minted = app.internalTokenKey || app.internalTokenKeyFile;
      if (!readOnly || minted || app.readOnlyMasterKey) continue;
      throw new ConfigError(
        `${user.user} is read-only and ${app.appName} has only masterKey, which can write: set readOnlyMasterKey ` +
          "(also in Zenith) or internalTokenKey.",
      );
    }
  }
  const listener = listenerOf(raw, 4040);
  // Any of these means that other machines get in, whatever `host` says.
  const exposed = !isLoopbackHost(host) || listener.trustProxy || listener.allowInsecureHTTP || !!listener.sslKey;
  const plain = users.filter((u) => !isPasswordHash(u.pass)).map((u) => u.user);
  if (plain.length && (useEncryptedPasswords || exposed)) {
    throw new ConfigError(
      `The password of ${plain.join(", ")} is not a hash (argon2, scrypt or bcrypt). Create one with --createUser; ` +
        "plain passwords only work on this machine: host 127.0.0.1, without trustProxy, allowInsecureHTTP or sslKey.",
    );
  }
  if (plain.length) {
    console.warn(`[dashboard] Plain-text password for ${plain.join(", ")}: use --createUser to get a hash.`);
  }
  if (!users.length && !isLoopbackHost(host)) {
    throw new ConfigError("Without users[] the dashboard only listens on this machine (host 127.0.0.1).");
  }
  if (!listener.cookieSessionSecret && apps.some((a) => a.config)) {
    throw new ConfigError(
      "apps[].config needs config.cookieSessionSecret: the settings kept in Zenith are signed with a key made from it.",
    );
  }
  return { ...listener, apps, users, useEncryptedPasswords };
}

/** Whether a user may change the settings everyone shares ({@link DashboardApp.config}). */
export const maySetForAll = (app: DashboardApp, readOnly: boolean, user: string): boolean =>
  !readOnly && (!app.config?.editors || app.config.editors.includes(user));

/** What the browser may know of an app: never `masterKey`, `readOnlyMasterKey` nor `internalTokenKey*`. */
export function publicApp(app: DashboardApp, readOnly: boolean, user = "") {
  return {
    slug: appSlug(app),
    appId: app.appId,
    appName: app.appName,
    serverURL: app.serverURL,
    production: !!app.production,
    iconName: app.iconName,
    primaryBackgroundColor: app.primaryBackgroundColor,
    secondaryBackgroundColor: app.secondaryBackgroundColor,
    supportedPushLocales: app.supportedPushLocales ?? [],
    preventSchemaEdits: !!app.preventSchemaEdits,
    preventDataExport: !!app.preventDataExport,
    columnPreference: app.columnPreference ?? {},
    classPreference: app.classPreference ?? {},
    cloudConfigHistoryLimit: app.cloudConfigHistoryLimit ?? 100,
    scripts: app.scripts ?? [],
    infoPanel: app.infoPanel ?? [],
    agent: !!app.agent && !readOnly,
    mediaHosts: app.mediaHosts ?? [],
    actionHosts: readOnly ? [] : app.actionHosts ?? [],
    settings: app.config ? { editable: maySetForAll(app, readOnly, user) } : null,
    readOnly,
  };
}

/** The apps a user sees, with `readOnly` resolved: the user's own flag, or the one of that app. */
export function appsFor(
  config: Pick<DashboardConfig, "apps">,
  user: DashboardUser | null,
): { app: DashboardApp; readOnly: boolean }[] {
  if (!user) return config.apps.map((app) => ({ app, readOnly: false }));
  return config.apps.flatMap((app) => {
    if (!user.apps) return [{ app, readOnly: !!user.readOnly }];
    const grant = user.apps.find((a) => a.appId === app.appId);
    return grant ? [{ app, readOnly: !!user.readOnly || !!grant.readOnly }] : [];
  });
}
