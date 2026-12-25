/** The dashboard server as the browser sees it. No credential of Zenith ever passes through here. */
import type { Filter } from "../parse/filters";

export interface ColumnPreference {
  name: string;
  visible?: boolean;
  preventSort?: boolean;
  filterSortToTop?: boolean;
}

export interface AppInfo {
  slug: string;
  appId: string;
  appName: string;
  serverURL: string;
  production: boolean;
  iconName?: string;
  primaryBackgroundColor?: string;
  secondaryBackgroundColor?: string;
  supportedPushLocales: string[];
  preventSchemaEdits: boolean;
  preventDataExport: boolean;
  columnPreference: Record<string, ColumnPreference[]>;
  classPreference: Record<string, { filters?: { name: string; filter: Filter[] }[] }>;
  cloudConfigHistoryLimit: number;
  scripts: unknown[];
  infoPanel: unknown[];
  agent: boolean;
  /** Hosts whose images, video and audio may be shown. */
  mediaHosts: string[];
  /** Hosts the buttons of an information panel may call. */
  actionHosts: string[];
  /** Set when views, filters and preferences are kept in Zenith, with whether this operator may change the shared ones. */
  settings: { editable: boolean } | null;
  readOnly: boolean;
}

export interface BrowsingAs {
  app: string;
  username: string;
  objectId: string;
}

export interface Session {
  user: string;
  canSignOut: boolean;
  csrf: string;
  apps: AppInfo[];
  browsingAs: BrowsingAs | null;
}

/** An answer that is not a success: from the dashboard server (`reason`) or from Zenith (`code`, Parse's). */
export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
    readonly reason?: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const base = (): string => new URL("api", document.baseURI).pathname;

let csrf = "";
/** The dashboard keeps its CSRF token here, not in storage: it lives as long as the page. */
export const setCsrf = (token: string): void => {
  csrf = token;
};

let onSignedOut = (): void => {};
/** Called when the dashboard's own session is over. */
export const whenSignedOut = (fn: () => void): void => {
  onSignedOut = fn;
};

export interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export async function send(path: string, o: RequestOptions = {}): Promise<Response> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined) query.set(k, String(v));
  const raw = o.body instanceof Blob;
  const headers: Record<string, string> = { "x-dashboard-csrf": csrf, ...o.headers };
  if (o.body !== undefined) headers["content-type"] = raw ? (o.body as Blob).type || "application/octet-stream" : "application/json";
  let res: Response;
  try {
    res = await fetch(`${base()}${path}${query.size ? `?${query}` : ""}`, {
      method: o.method ?? "GET",
      headers,
      body: o.body === undefined ? undefined : raw ? (o.body as Blob) : JSON.stringify(o.body),
      signal: o.signal,
      credentials: "same-origin",
    });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    throw new ApiError("The dashboard server cannot be reached.", 0, undefined, "offline");
  }
  if (res.ok) return res;
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const reason = typeof data?.reason === "string" ? data.reason : undefined;
  if (reason === "signed_out") onSignedOut();
  throw new ApiError(
    typeof data?.error === "string" ? data.error : res.statusText || `HTTP ${res.status}`,
    res.status,
    typeof data?.code === "number" ? data.code : undefined,
    reason,
    data ?? {},
  );
}

export const request = async <T>(path: string, o?: RequestOptions): Promise<T> => {
  // Some routes answer a deletion with no body.
  const text = await (await send(path, o)).text();
  return (text ? JSON.parse(text) : undefined) as T;
};

const keep = (session: Session): Session => {
  setCsrf(session.csrf);
  return session;
};

/** The dashboard's settings kept in Zenith, by key: everyone's, and this operator's own. */
export interface Settings {
  shared: Record<string, unknown>;
  mine: Record<string, unknown>;
  /** For who may change the shared ones: what this server did not write. It is not used until somebody saves it. */
  unsigned?: Record<string, unknown>;
}
const settingsOf = (slug: string) => `/apps/${encodeURIComponent(slug)}/settings`;
export const readSettings = (slug: string, signal?: AbortSignal): Promise<Settings> => request(settingsOf(slug), { signal });
/** Saves a setting; null deletes it. */
export const writeSetting = (slug: string, key: string, value: unknown): Promise<unknown> =>
  request(settingsOf(slug), { method: "PUT", body: { key, value } });

export const readSession = async (): Promise<Session> => keep(await request<Session>("/session"));
export const signIn = async (user: string, pass: string, otp?: string): Promise<Session> =>
  keep(await request<Session>("/login", { method: "POST", body: { user, pass, otp } }));
export const signOut = (): Promise<unknown> => request("/logout", { method: "POST" });
