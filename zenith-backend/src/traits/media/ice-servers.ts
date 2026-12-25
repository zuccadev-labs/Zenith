/**
 * @module @zenith/traits/media/ice-servers
 *
 * The STUN and TURN servers a media room gives to whoever enters it (`media` in the configuration). TURN carries the
 * call when two browsers cannot reach each other, so it costs bandwidth: its credential is made for one user and
 * ends by itself, as coturn's `use-auth-secret` expects (`<expiry>:<user>`, signed with the shared secret). The
 * secret stays here.
 */
import { toBase64 } from "../../core/crypto.ts";

/** One entry of WebRTC's `iceServers`. */
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** `media` in the configuration. */
export interface MediaConfig {
  /** Given as they are to everyone who enters a room: a STUN server, usually. */
  iceServers?: IceServer[];
  /** A TURN server that checks credentials signed with a shared secret (coturn: `use-auth-secret`). */
  turn?: {
    /** `turn:turn.example.com:3478`, `turns:turn.example.com:5349?transport=tcp`… */
    urls: string[];
    /** coturn's `static-auth-secret`. From the environment, never written in the project. */
    secret: string;
    /** How long a credential lasts, in seconds: 12 hours by default, from 5 minutes to 2 days. */
    ttlSeconds?: number;
  };
}

const ICE_URL = /^(stun|stuns|turn|turns):[^\s]+$/;
const TURN_URL = /^turns?:[^\s]+$/;
const DEFAULT_TTL = 12 * 3600;

const urlsOf = (where: string, urls: unknown, shape: RegExp): string[] => {
  const list = typeof urls === "string" ? [urls] : urls;
  if (
    !Array.isArray(list) || !list.length ||
    !list.every((u) => typeof u === "string" && shape.test(u))
  ) throw new Error(`${where}: one or more addresses such as turn:turn.example.com:3478.`);
  return list;
};

/** What each user gets on entering a room; undefined when nothing is configured. A bad configuration throws. */
export function iceServersFrom(
  config: MediaConfig | undefined,
  now: () => number = Date.now,
): ((userId: string) => Promise<IceServer[]>) | undefined {
  const fixed = config?.iceServers ?? [];
  if (!Array.isArray(fixed)) throw new Error("media.iceServers: a list of { urls, … }.");
  for (const s of fixed) urlsOf("media.iceServers", s?.urls, ICE_URL);
  const turn = config?.turn;
  if (!turn) return fixed.length ? () => Promise.resolve(fixed) : undefined;

  const urls = urlsOf("media.turn.urls", turn.urls, TURN_URL);
  if (typeof turn.secret !== "string" || turn.secret.length < 16) {
    throw new Error(
      "media.turn.secret: the shared secret of the TURN server, 16 characters or more.",
    );
  }
  const ttl = turn.ttlSeconds ?? DEFAULT_TTL;
  if (!Number.isInteger(ttl) || ttl < 300 || ttl > 172_800) {
    throw new Error("media.turn.ttlSeconds: from 300 to 172800.");
  }
  const enc = new TextEncoder();
  const key = crypto.subtle.importKey(
    "raw",
    enc.encode(turn.secret),
    { name: "HMAC", hash: "SHA-1" }, // what the TURN REST convention fixes
    false,
    ["sign"],
  );
  return async (userId) => {
    const username = `${Math.floor(now() / 1000) + ttl}:${userId}`;
    const mac = await crypto.subtle.sign("HMAC", await key, enc.encode(username));
    return [...fixed, { urls, username, credential: toBase64(new Uint8Array(mac)) }];
  };
}
