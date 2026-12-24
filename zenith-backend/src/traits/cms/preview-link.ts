/**
 * @module @zenith/traits/cms/preview-link
 *
 * Tokens that open one entry's draft without an account: `<entry>.<expiry>.<signature>`. They are signed with a key of
 * the entry itself, so changing that key cancels every link of the entry and of no other.
 */
import {
  fromBase64Url,
  hmacSha256,
  randomBytes,
  timingSafeEqual,
  toBase64Url,
} from "../../core/crypto.ts";

const TOKEN = /^([A-Za-z0-9_-]{1,64})\.(\d{10})\.([A-Za-z0-9_-]{43})$/;

export const newPreviewKey = (): string => toBase64Url(randomBytes(32));

const sign = (key: string, id: string, expires: number) =>
  hmacSha256(key, `cms-preview\0${id}\0${expires}`);

/** `expires` in seconds since 1970. */
export const previewToken = async (key: string, id: string, expires: number): Promise<string> =>
  `${id}.${expires}.${toBase64Url(await sign(key, id, expires))}`;

/** The entry a token names and whether that entry's key signed it; null if it has expired or is not a token. */
export function readPreviewToken(token: unknown): {
  id: string;
  signedWith: (key: unknown) => Promise<boolean>;
} | null {
  const m = typeof token === "string" ? TOKEN.exec(token) : null;
  if (!m || Number(m[2]) * 1000 <= Date.now()) return null;
  return {
    id: m[1],
    signedWith: async (key) => {
      if (typeof key !== "string" || !key) return false;
      try {
        return timingSafeEqual(fromBase64Url(m[3]), await sign(key, m[1], Number(m[2])));
      } catch (_e) {
        return false;
      }
    },
  };
}
