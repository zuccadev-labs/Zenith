/** Time-based one-time passwords (RFC 6238) for the dashboard's users. */
import { randomBytes } from "node:crypto";
import { safeEqual } from "./passwords.ts";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const HASHES: Record<string, string> = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" };

export interface TotpOptions {
  algorithm?: string;
  digits?: number;
  period?: number;
}

export function base32Encode(data: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const byte of data) {
    value = ((value << 8) | byte) & 0xffff;
    for (bits += 8; bits >= 5; bits -= 5) out += ALPHABET[(value >>> (bits - 5)) & 31];
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

export function base32Decode(text: string): Uint8Array<ArrayBuffer> {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const c of clean) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error("not a base32 secret");
    value = ((value << 5) | i) & 0xffff;
    if ((bits += 5) >= 8) out.push((value >>> (bits -= 8)) & 255);
  }
  return new Uint8Array(out);
}

export const newTotpSecret = (): string => base32Encode(randomBytes(20));

export async function totpAt(secret: string, step: number, o: TotpOptions = {}): Promise<string> {
  const hash = HASHES[(o.algorithm ?? "SHA1").toUpperCase().replace("-", "")];
  if (!hash) throw new Error(`unknown TOTP algorithm ${o.algorithm}`);
  const digits = o.digits ?? 6;
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash }, false, ["sign"]);
  const message = new DataView(new ArrayBuffer(8));
  message.setBigUint64(0, BigInt(step));
  const mac = new DataView(await crypto.subtle.sign("HMAC", key, message.buffer));
  const offset = mac.getUint8(mac.byteLength - 1) & 15;
  return String((mac.getUint32(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, "0");
}

/** The time step a code belongs to (this one or a neighbour), or null. A caller refuses a step already used. */
export async function matchTotp(
  secret: string,
  code: string,
  o: TotpOptions = {},
  now = Date.now(),
): Promise<number | null> {
  const step = Math.floor(now / 1000 / (o.period ?? 30));
  let found: number | null = null;
  for (const s of [step - 1, step, step + 1]) {
    if (await safeEqual(await totpAt(secret, s, o), code.replace(/\s/g, ""))) found = s;
  }
  return found;
}

export function otpauthUrl(user: string, secret: string, o: TotpOptions = {}): string {
  const q = new URLSearchParams({
    secret,
    issuer: "Zenith Dashboard",
    algorithm: (o.algorithm ?? "SHA1").toUpperCase(),
    digits: String(o.digits ?? 6),
    period: String(o.period ?? 30),
  });
  return `otpauth://totp/${encodeURIComponent(`Zenith Dashboard:${user}`)}?${q.toString().replace(/\+/g, "%20")}`;
}
