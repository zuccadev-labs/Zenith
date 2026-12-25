/** This dashboard's server as the browser sees it: apps, the sign-in and Zenith as the person who signed in. */
import { ApiError, base, request, setCsrf } from "@core/api/client";

export interface AppInfo {
  slug: string;
  appName: string;
  production: boolean;
  iconName?: string;
}

export interface Session {
  userId: string;
  username: string;
  csrf: string;
}

/** What Zenith says of the person: their roles and what those let them do. */
export interface Me {
  userId: string;
  username: string;
  email?: string;
  roles: string[];
  permissions: string[];
  /** The pieces of Zenith that are on. One from before does not say. */
  pieces?: string[];
}

/** A second factor to pass. `ticket` is sealed by the server: it only opens there. */
export interface SecondFactor {
  ticket: string;
  methods: string[];
}

/** A key's answer, ready to send, and the ceremony it belongs to. */
export interface KeyAnswer {
  ceremony: string;
  response: unknown;
}
export interface KeyOptions {
  ceremony: string;
  options: Record<string, unknown>;
}

const at = (slug: string): string => `/apps/${encodeURIComponent(slug)}`;

const keep = (session: Session): Session => {
  setCsrf(session.csrf);
  return session;
};

export const readApps = async (signal?: AbortSignal): Promise<AppInfo[]> =>
  (await request<{ apps: AppInfo[] }>("/apps", { signal })).apps;
export const readSession = async (slug: string): Promise<Session> => keep(await request<Session>(`${at(slug)}/session`));
export const signOut = (slug: string): Promise<{ closedInZenith: boolean }> =>
  request(`${at(slug)}/logout`, { method: "POST" });

const post = <T>(slug: string, step: string, body: unknown): Promise<T> =>
  request<T>(`${at(slug)}/login${step}`, { method: "POST", body });

/** The frame of the CAPTCHA that the sign-in may ask for. */
export const captchaPage = (slug: string): string => `${base()}${at(slug)}/captcha`;

/** Opens the session, or says which second factor is needed. */
export async function signIn(
  slug: string,
  username: string,
  password: string,
  captcha?: string,
): Promise<Session | SecondFactor> {
  try {
    return keep(await post<Session>(slug, "", { username, password, captcha }));
  } catch (e) {
    if (!(e instanceof ApiError) || e.reason !== "mfa_required") throw e;
    return { ticket: String(e.detail.ticket), methods: (e.detail.methods as string[] | undefined) ?? [] };
  }
}

export type Proof = { code: string } | { recoveryCode: string } | { webauthn: KeyAnswer };
export const passSecondFactor = async (slug: string, ticket: string, proof: Proof): Promise<Session> =>
  keep(await post<Session>(slug, "/mfa", { ticket, ...proof }));
export const secondFactorKey = (slug: string, ticket: string): Promise<KeyOptions> =>
  post(slug, "/mfa/options", { ticket });

export const takesPasskeys = async (slug: string, signal?: AbortSignal): Promise<boolean> =>
  (await request<{ passkeys: boolean }>(`${at(slug)}/login`, { signal })).passkeys;
export const passkeyOptions = (slug: string): Promise<KeyOptions> => post(slug, "/passkey/options", {});
export const signInWithPasskey = async (slug: string, answer: KeyAnswer): Promise<Session> =>
  keep(await post<Session>(slug, "/passkey", answer));
