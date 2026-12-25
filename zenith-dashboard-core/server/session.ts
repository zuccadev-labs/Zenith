/**
 * The dashboard's session: an encrypted cookie (AES-256-GCM, key derived from `cookieSessionSecret`), so any replica
 * with the same secret accepts it and a restart does not sign anyone out. Nothing in it is readable by the browser.
 */
import { Buffer } from "node:buffer";
import type { DashboardUser } from "./config.ts";

/** Longest life of a session without `cookieSessionMaxAge`. */
export const DEFAULT_SESSION_SECONDS = 12 * 60 * 60;

export interface Session {
  /** Random id: what logout revokes and what the CSRF token is derived from. */
  sid: string;
  user: string;
  /** Changes when the user's password or second factor does: old sessions stop working. */
  stamp: string;
  exp: number;
}

/** The Zenith user a dashboard session is browsing as. Its token never leaves the server but inside this cookie. */
export interface BrowseAs {
  sid: string;
  app: string;
  token: string;
  username: string;
  objectId: string;
  exp: number;
}

const enc = new TextEncoder();

export class Sealer {
  #aes: Promise<CryptoKey>;
  #mac: Promise<CryptoKey>;
  #settings: Promise<CryptoKey>;

  constructor(secret: string) {
    const root = crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
    const derive = async (info: string, alg: AesKeyGenParams | HmacKeyGenParams, uses: KeyUsage[]) =>
      await crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: enc.encode(info) },
        await root,
        alg,
        false,
        uses,
      );
    this.#aes = derive("zenith-dashboard cookie", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]);
    const hmac = { name: "HMAC", hash: "SHA-256", length: 256 };
    this.#mac = derive("zenith-dashboard csrf", hmac, ["sign"]);
    this.#settings = derive("zenith-dashboard settings", hmac, ["sign"]);
  }

  /** `purpose` is authenticated: a value sealed for one cookie does not open as another. */
  async seal(purpose: string, value: unknown): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const box = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(purpose) },
      await this.#aes,
      enc.encode(JSON.stringify(value)),
    );
    return Buffer.concat([iv, new Uint8Array(box)]).toString("base64url");
  }

  /** The value, or null when it is not ours, was changed or has expired (`exp`, in seconds). */
  async open<T extends { exp: number }>(purpose: string, sealed: string | undefined): Promise<T | null> {
    if (!sealed) return null;
    try {
      const data = new Uint8Array(Buffer.from(sealed, "base64url"));
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: data.subarray(0, 12), additionalData: enc.encode(purpose) },
        await this.#aes,
        data.subarray(12),
      );
      const value = JSON.parse(new TextDecoder().decode(plain)) as T;
      return value.exp > Date.now() / 1000 ? value : null;
    } catch {
      return null;
    }
  }

  /** Signs a setting kept in Zenith ({@link ./settings.ts}), with a key that serves for nothing else. */
  async signSetting(text: string): Promise<string> {
    return Buffer.from(await crypto.subtle.sign("HMAC", await this.#settings, enc.encode(text))).toString("base64url");
  }

  /** A keyed digest: the CSRF token of a session, the stamp of a user's credentials. */
  async digest(purpose: string, value: string): Promise<string> {
    const mac = await crypto.subtle.sign("HMAC", await this.#mac, enc.encode(`${purpose}\0${value}`));
    return Buffer.from(mac).toString("base64url");
  }
}

export const credentialStamp = (sealer: Sealer, user: DashboardUser): Promise<string> =>
  sealer.digest("stamp", `${user.user}\0${user.pass}\0${user.mfa ?? ""}`);

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

export function cookieHeader(
  name: string,
  value: string,
  o: { path: string; secure: boolean; maxAge?: number },
): string {
  return `${name}=${value}; Path=${o.path || "/"}; HttpOnly; SameSite=Strict` +
    (o.secure ? "; Secure" : "") + (o.maxAge === undefined ? "" : `; Max-Age=${o.maxAge}`);
}
