/**
 * A minimal software WebAuthn authenticator for the integration tests: what a browser's
 * `navigator.credentials.create()` and `.get()` hand back (their `toJSON()`), built by hand. It makes ES256 (P-256)
 * credentials with `fmt: "none"` attestation, so a real relying party (engine-auth's `auth_webauthn`) can verify them
 * without any hardware. Test-only: no resident-key storage beyond this object, no extensions, no CTAP.
 */

const enc = new TextEncoder();

function b64u(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64u(s: string): Uint8Array {
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "===".slice((t.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function sha256(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ─── CBOR (the subset WebAuthn needs: unsigned/negative ints, byte and text strings, maps) ──

type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

function head(major: number, n: number): Uint8Array {
  if (n < 24) return Uint8Array.of((major << 5) | n);
  if (n < 0x100) return Uint8Array.of((major << 5) | 24, n);
  if (n < 0x10000) return Uint8Array.of((major << 5) | 25, n >> 8, n & 0xff);
  return Uint8Array.of((major << 5) | 26, n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
}

function cbor(v: Cbor): Uint8Array {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") {
    const b = enc.encode(v);
    return concat(head(3, b.length), b);
  }
  if (v instanceof Uint8Array) return concat(head(2, v.length), v);
  const parts: Uint8Array[] = [head(5, v.size)];
  for (const [k, x] of v) parts.push(cbor(k), cbor(x));
  return concat(...parts);
}

/** An ECDSA signature as WebAuthn wants it: DER `SEQUENCE {r INTEGER, s INTEGER}` from WebCrypto's raw r||s. */
function der(raw: Uint8Array): Uint8Array {
  const int = (x: Uint8Array) => {
    let i = 0;
    while (i < x.length - 1 && x[i] === 0) i++;
    let v = x.subarray(i);
    if (v[0] & 0x80) v = concat(Uint8Array.of(0), v);
    return concat(Uint8Array.of(0x02, v.length), v);
  };
  const body = concat(int(raw.subarray(0, 32)), int(raw.subarray(32)));
  return concat(Uint8Array.of(0x30, body.length), body);
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

interface Credential {
  id: Uint8Array;
  key: CryptoKeyPair;
  userHandle: string;
  signCount: number;
}

/** One authenticator for one origin; it remembers the credentials it made (discoverable, like a platform one). */
export class VirtualAuthenticator {
  readonly credentials: Credential[] = [];
  constructor(readonly origin: string) {}

  /** `navigator.credentials.create({publicKey: options})` → the `RegistrationResponseJSON`. */
  async create(options: Record<string, any>): Promise<Record<string, unknown>> {
    const rpId: string = options.rp?.id ?? new URL(this.origin).hostname;
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    const jwk = await crypto.subtle.exportKey("jwk", key.publicKey);
    const id = crypto.getRandomValues(new Uint8Array(32));
    const cose = cbor(
      new Map<number, Cbor>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, unb64u(jwk.x!)],
        [-3, unb64u(jwk.y!)],
      ]),
    );
    const authData = concat(
      await sha256(enc.encode(rpId)),
      Uint8Array.of(FLAG_UP | FLAG_UV | FLAG_AT),
      Uint8Array.of(0, 0, 0, 0),
      new Uint8Array(16), // AAGUID: none
      Uint8Array.of(id.length >> 8, id.length & 0xff),
      id,
      cose,
    );
    const clientData = enc.encode(JSON.stringify({
      type: "webauthn.create",
      challenge: options.challenge,
      origin: this.origin,
      crossOrigin: false,
    }));
    const attestationObject = cbor(
      new Map<string, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]),
    );
    this.credentials.push({ id, key, userHandle: String(options.user?.id ?? ""), signCount: 0 });
    return {
      id: b64u(id),
      rawId: b64u(id),
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(clientData),
        attestationObject: b64u(attestationObject),
        transports: ["internal"],
      },
    };
  }

  /**
   * `navigator.credentials.get({publicKey: options})` → the `AuthenticationResponseJSON`. Uses the first credential
   * the options allow, or (discoverable) the first one it has; `opts.credential` picks another.
   */
  async get(
    options: Record<string, any>,
    opts: { credential?: number; origin?: string; tamper?: boolean; uv?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const rpId: string = options.rpId ?? new URL(this.origin).hostname;
    const allow = Array.isArray(options.allowCredentials)
      ? options.allowCredentials.map((c: { id: string }) => c.id)
      : [];
    const cred = opts.credential !== undefined
      ? this.credentials[opts.credential]
      : this.credentials.find((c) => !allow.length || allow.includes(b64u(c.id)));
    if (!cred) throw new Error("no credential for these options");
    cred.signCount++;
    const n = cred.signCount;
    const authData = concat(
      await sha256(enc.encode(rpId)),
      // `uv: false`: the key was touched but not unlocked (no PIN or biometric).
      Uint8Array.of(opts.uv === false ? FLAG_UP : FLAG_UP | FLAG_UV),
      Uint8Array.of(n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff),
    );
    const clientData = enc.encode(JSON.stringify({
      type: "webauthn.get",
      challenge: options.challenge,
      origin: opts.origin ?? this.origin,
      crossOrigin: false,
    }));
    const signed = concat(authData, await sha256(clientData));
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        cred.key.privateKey,
        signed as Uint8Array<ArrayBuffer>,
      ),
    );
    if (opts.tamper) raw[10] ^= 0xff;
    return {
      id: b64u(cred.id),
      rawId: b64u(cred.id),
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(clientData),
        authenticatorData: b64u(authData),
        signature: b64u(der(raw)),
        ...(cred.userHandle ? { userHandle: cred.userHandle } : {}),
      },
    };
  }
}
