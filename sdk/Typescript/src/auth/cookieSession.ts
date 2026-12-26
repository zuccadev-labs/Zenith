/**
 * Cookie sessions (`persist: "cookie"`), the client side of the server's `engineAuth.cookieSessions`.
 *
 * - Sign-in asks for one with `Zen-Session-Mode: cookie` and the browser key's public half (`sessionKey`). The answer's
 *   `sessionToken` is a short access token (5 minutes by default), kept in memory only; the long-lived secret goes to
 *   an HttpOnly cookie (`__Host-zen-rt`) that no script reads.
 * - Before the access token expires, `POST /session/refresh` trades the cookie and a proof signed by the browser key
 *   (`Zen-Session-Proof`) for a new token and a new cookie. Tabs take turns with a Web Lock and share the new token on
 *   a BroadcastChannel (same origin only), so one renewal serves them all.
 * - Loaded on demand (dynamic import) only when `persist` is "cookie".
 */
import { Zenith } from "../core/Zenith.js";
import { ZenithStorage } from "../core/StorageController.js";
import { errorFromAnswer, ZenithError, ZenithErrorCode } from "../core/ZenithError.js";
import { RESTController } from "../rest/RESTController.js";
import {
  SESSION_KEY_ALG,
  SESSION_PROOF_CTX,
  toBase64Url,
  type ZenithSessionSigner,
} from "./sessionSigner.js";

/** The sign-in routes that answer with a cookie session when asked. */
export const COOKIE_SIGN_IN = new Set(["POST /users", "POST /login", "POST /login/mfa", "POST /login/passkey"]);
export const MODE_HEADER = "Zen-Session-Mode";
export const PROOF_HEADER = "Zen-Session-Proof";
export const REFRESH_PATH = "/session/refresh";

type Grant = { token: string; accessUntil: number; sessionUntil: number };
type Message = ({ kind: "grant" } & Grant) | { kind: "end" };

const isoMs = (v: unknown): number => {
  const iso = typeof v === "string" ? v : (v as { iso?: unknown } | null)?.iso;
  const t = typeof iso === "string" ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** How long before the access token expires a renewal starts. */
function lead(ms: number): number {
  return Math.min(60_000, Math.max(5_000, ms * 0.2));
}

export class CookieSession {
  private signerP: Promise<ZenithSessionSigner> | null = null;
  private accessUntil = 0;
  private sessionUntil = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<boolean> | null = null;
  private channel: BroadcastChannel | null = null;
  private readonly now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? (() => Date.now());
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(`Zenith/${Zenith.getConfig().appId}/cookie-session`);
      (channel as unknown as { unref?: () => void }).unref?.();
      channel.onmessage = (e: MessageEvent<Message>) => this.hear(e.data);
      this.channel = channel;
    }
  }

  private markerKey(): string {
    return `Zenith/${Zenith.getConfig().appId}/cookieSession`;
  }

  /** The browser key, loaded once from `config.sessionSigner`. */
  signer(): Promise<ZenithSessionSigner> {
    if (!this.signerP) {
      const source = Zenith.getConfig().sessionSigner;
      if (!source) {
        return Promise.reject(new ZenithError(
          ZenithErrorCode.COMMAND_UNAVAILABLE,
          'persist: "cookie" needs a sessionSigner (the browser key that signs each renewal).',
        ));
      }
      this.signerP = Promise.resolve(typeof source === "function" ? source() : source).then((s) => {
        if (!s || s.alg !== SESSION_KEY_ALG || typeof s.sign !== "function" || typeof s.publicKey !== "function") {
          throw new ZenithError(ZenithErrorCode.VALIDATION_ERROR, `sessionSigner must be an ${SESSION_KEY_ALG} signer.`);
        }
        return s;
      });
      this.signerP.catch(() => (this.signerP = null));
    }
    return this.signerP;
  }

  /** What a cookie sign-in adds: the header, and `sessionKey` in the body. */
  async signInParts(): Promise<{ header: Record<string, string>; sessionKey: { alg: string; pub: string }; kid: string }> {
    const s = await this.signer();
    const { pub, kid } = await s.rotate?.() ?? await s.publicKey();
    return { header: { [MODE_HEADER]: "cookie" }, sessionKey: { alg: SESSION_KEY_ALG, pub }, kid };
  }

  /**
   * A sign-in or renewal answer: keeps its token in memory, marks the session and plans the next renewal. `kid` is the
   * key a sign-in was made with.
   */
  async granted(answer: Record<string, unknown>, reason: "signin" | "refresh", kid?: string): Promise<void> {
    const token = typeof answer.sessionToken === "string" ? answer.sessionToken : "";
    const accessUntil = isoMs(answer.accessExpiresAt);
    if (!token || !accessUntil) return;
    if (kid) await (await this.signer()).commit?.(kid);
    const grant = { token, accessUntil, sessionUntil: isoMs(answer.sessionExpiresAt) };
    this.adopt(grant);
    // Not a secret: tells a reloaded page that a cookie may be there to renew from.
    await ZenithStorage.setItem(this.markerKey(), JSON.stringify({ sessionUntil: grant.sessionUntil })).catch(() => {});
    if (reason === "refresh") Zenith.adoptAccessToken(token, "refresh");
    this.post({ kind: "grant", ...grant });
  }

  private adopt(g: Grant): void {
    this.accessUntil = g.accessUntil;
    this.sessionUntil = g.sessionUntil;
    this.schedule();
  }

  private hear(m: Message): void {
    if (m?.kind === "grant" && typeof m.token === "string" && m.accessUntil > this.accessUntil) {
      this.adopt(m);
      Zenith.adoptAccessToken(m.token, "remote");
    } else if (m?.kind === "end") {
      this.forget();
    }
  }

  private post(m: Message): void {
    try {
      this.channel?.postMessage(m);
    } catch {
      // A closed channel: the other tabs renew on their own.
    }
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const left = this.accessUntil - this.now();
    if (left <= 0) return;
    this.timer = setTimeout(() => void this.refresh(true).catch(() => {}), Math.max(0, left - lead(left)));
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  /** Whether the access token in memory is good for a while longer. */
  fresh(): boolean {
    return !!Zenith.sessionToken && this.accessUntil - this.now() > 5_000;
  }

  /** Whether a cookie session may exist: this tab has one, or a reloaded page left the marker. */
  async maybeActive(): Promise<boolean> {
    if (this.accessUntil) return true;
    const raw = await ZenithStorage.getItem(this.markerKey()).catch(() => null);
    if (!raw) return false;
    try {
      const until = Number(JSON.parse(raw)?.sessionUntil);
      return !until || until > this.now();
    } catch {
      return false;
    }
  }

  /** A good access token, renewing first if needed. Undefined when there is no cookie session. */
  async ensure(): Promise<string | undefined> {
    if (this.fresh()) return Zenith.sessionToken;
    if (!(await this.maybeActive())) return Zenith.sessionToken;
    await this.refresh(false).catch(() => false);
    return Zenith.sessionToken;
  }

  /**
   * Renews the access token (`POST /session/refresh`), one tab at a time. True when this tab has a fresh token after
   * it. Without `force`, a token still fresh is kept; with it, a renewal happens unless another tab renewed while this
   * one waited for the lock. A refused cookie (209) ends the session everywhere; a race with another tab (409) is
   * retried once.
   */
  refresh(force = false): Promise<boolean> {
    if (!this.inflight) {
      const seen = this.accessUntil;
      this.inflight = this.locked(() =>
        this.fresh() && (!force || this.accessUntil !== seen) ? Promise.resolve(true) : this.renew(true)
      ).finally(() => (this.inflight = null));
    }
    return this.inflight;
  }

  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
    if (!locks?.request) return await fn();
    return await locks.request(`Zenith/${Zenith.getConfig().appId}/session-refresh`, fn) as T;
  }

  private async renew(retry: boolean): Promise<boolean> {
    const before = this.accessUntil;
    const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
    if (!origin || origin === "null") {
      throw new ZenithError(ZenithErrorCode.COMMAND_UNAVAILABLE, "Cookie sessions only work in a browser page.");
    }
    const signer = await this.signer();
    const { kid } = await signer.publicKey();
    const jti = toBase64Url(crypto.getRandomValues(new Uint8Array(18)));
    const payload = toBase64Url(new TextEncoder().encode(JSON.stringify({
      htm: "POST",
      htu: REFRESH_PATH,
      origin,
      iat: Math.floor(this.now() / 1000),
      jti,
      kid,
    })));
    const sig = await signer.sign(new TextEncoder().encode(payload), SESSION_PROOF_CTX);
    const proof = `${payload}.${typeof sig === "string" ? sig : toBase64Url(sig)}`;
    const res = await fetch(`${Zenith.getConfig().serverURL}${REFRESH_PATH}`, {
      method: "POST",
      headers: { ...RESTController.headers({ anonymous: true }), [PROOF_HEADER]: proof },
      body: "{}",
      credentials: "include",
    });
    const body = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (res.ok && body) {
      await this.granted(body, "refresh");
      return true;
    }
    if (res.status === 409 && retry) {
      await new Promise((r) => setTimeout(r, 250));
      // Another tab renewed first: its token may have reached this one already.
      return this.accessUntil !== before && this.fresh() ? true : await this.renew(false);
    }
    const code = typeof body?.code === "number" ? body.code : res.status;
    if (code === ZenithErrorCode.INVALID_SESSION_TOKEN) {
      await Zenith.endSession("invalid");
      return false;
    }
    const { code: _c, error, ...rest } = body ?? {};
    throw errorFromAnswer(code, typeof error === "string" ? error : res.statusText, rest);
  }

  /** `POST /session/logout`: ends the session on the server and removes the cookie. */
  async logOut(): Promise<void> {
    try {
      await fetch(`${Zenith.getConfig().serverURL}/session/logout`, {
        method: "POST",
        headers: RESTController.headers({ anonymous: true }),
        body: "{}",
        credentials: "include",
      });
    } finally {
      this.forget();
      this.post({ kind: "end" });
    }
  }

  /** Forgets the session in this tab (timer, expiry, marker); the token itself is dropped by `Zenith.endSession`. */
  forget(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.accessUntil = 0;
    this.sessionUntil = 0;
    void ZenithStorage.removeItem(this.markerKey()).catch(() => {});
  }

  /** Until when the cookie session lasts (ms since the epoch), when known. */
  get sessionExpiresAt(): number {
    return this.sessionUntil;
  }
}
