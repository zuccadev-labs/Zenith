/** Dashboard passwords: argon2, scrypt and bcrypt hashes are accepted; new ones are scrypt (node:crypto). */
import { Buffer } from "node:buffer";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { argon2Verify, bcryptVerify } from "hash-wasm";

const SCRYPT = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;
const ARGON2 = /^\$argon2(id|i|d)\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;
const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/** Whether a stored password is one of the accepted hashes. */
export const isPasswordHash = (v: string): boolean => SCRYPT.test(v) || ARGON2.test(v) || BCRYPT.test(v);

const derive = (password: string, salt: Uint8Array, len: number, ln: number, r: number, p: number) =>
  new Promise<Uint8Array>((resolve, reject) =>
    scrypt(
      password.normalize("NFKC"),
      salt,
      len,
      { N: 2 ** ln, r, p, maxmem: 256 * 2 ** ln * r },
      (e: Error | null, key: Uint8Array) => (e ? reject(e) : resolve(key)),
    )
  );

const b64 = (v: Uint8Array) => Buffer.from(v).toString("base64").replace(/=+$/, "");

/** `$scrypt$ln=17,r=8,p=1$salt$hash` (OWASP's parameters). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `$scrypt$ln=17,r=8,p=1$${b64(salt)}$${b64(await derive(password, salt, 32, 17, 8, 1))}`;
}

/** Compares without leaking through time, whatever the lengths. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return timingSafeEqual(await digest(a), await digest(b));
}

/** Checks a password against a stored hash, or a plain value (config.ts only lets one through on loopback). */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const s = stored.match(SCRYPT);
  if (s) {
    const want = Buffer.from(s[5], "base64");
    const got = await derive(password, Buffer.from(s[4], "base64"), want.length, +s[1], +s[2], +s[3]);
    return timingSafeEqual(got, want);
  }
  if (ARGON2.test(stored)) return await argon2Verify({ password, hash: stored });
  // $2y$ is PHP's name for $2b$: the same algorithm.
  if (BCRYPT.test(stored)) return await bcryptVerify({ password, hash: stored.replace(/^\$2y/, "$2b") });
  return await safeEqual(password, stored);
}
