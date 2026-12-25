/**
 * End-to-end encryption key directory: each user publishes the public keys of its devices, and anyone signed in
 * reads them to encrypt to that user.
 *
 * The client generates its key pair and uploads only the public key; the server never sees, generates or
 * stores a private key (before, `POST /e2ee/keys` generated the pair on the server and threw the private half
 * away, so the key was useless and the design invited keeping it). A key is accepted as SPKI (base64) or as a
 * public JWK, for one of the curves in `E2EE_ALGORITHMS`; it is imported with WebCrypto to check it, and stored
 * as SPKI. One active key per user and device: uploading a new one rotates the old (`status: "rotated"`).
 *
 * Routes are open to signed-in users (`access: "user"`): a user writes and revokes only its own keys and reads
 * anyone's active public keys. The master key may publish for a user (`userId` in the body). API keys are not
 * accepted.
 */
import { describeAnswers, describeBodies, listOf, object, ruled } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { errRes, jsonRes, pathParams } from "../../core/trait-utils.ts";

const COLLECTION = "_E2EEKey";

/** Curves a client may publish, and how WebCrypto imports each. */
export const E2EE_ALGORITHMS: Record<
  string,
  { params: AlgorithmIdentifier | EcKeyImportParams; usages: KeyUsage[] }
> = {
  "ECDH-P256": { params: { name: "ECDH", namedCurve: "P-256" }, usages: [] },
  "ECDH-P384": { params: { name: "ECDH", namedCurve: "P-384" }, usages: [] },
  "ECDSA-P256": { params: { name: "ECDSA", namedCurve: "P-256" }, usages: ["verify"] },
  "ECDSA-P384": { params: { name: "ECDSA", namedCurve: "P-384" }, usages: ["verify"] },
  "X25519": { params: { name: "X25519" }, usages: [] },
  "Ed25519": { params: { name: "Ed25519" }, usages: ["verify"] },
};

/**
 * Post-quantum keys a client may publish: no SPKI for them, so the raw key travels as base64url without padding and
 * is checked by its exact size (syncbin's `kem` and `sign` features, same vectors in the SDK).
 * - "X-Wing": X25519 + ML-KEM-768 (draft-connolly-cfrg-xwing-kem), for key agreement; 1216 bytes.
 * - "MLDSA65-Ed25519": the composite signature of RFC 10073 (ML-DSA-65 + Ed25519); 1984 bytes.
 */
export const E2EE_RAW_ALGORITHMS: Record<string, { bytes: number }> = {
  "X-Wing": { bytes: 1216 },
  "MLDSA65-Ed25519": { bytes: 1984 },
};

/** Every algorithm the directory takes. */
export const E2EE_ALGORITHM_NAMES = [
  ...Object.keys(E2EE_ALGORITHMS),
  ...Object.keys(E2EE_RAW_ALGORITHMS),
];

function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  try {
    const std = s.replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.from(
      atob(std + "=".repeat((4 - (std.length % 4)) % 4)),
      (c) => c.charCodeAt(0),
    );
  } catch {
    return null;
  }
}

function toB64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** JWK members that only a private (or symmetric) key has. */
const PRIVATE_JWK_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "k", "oth"];
const DEVICE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Active devices per user. */
export const MAX_DEVICES = 20;

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
function fromB64(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * The public key `input` (SPKI in base64, or a public JWK) for `algorithm`, as SPKI base64. Throws 142 if it is
 * not a valid public key of that algorithm, or if it carries private material.
 */
export async function normalizePublicKey(input: unknown, algorithm: string): Promise<string> {
  const raw = Object.hasOwn(E2EE_RAW_ALGORITHMS, algorithm)
    ? E2EE_RAW_ALGORITHMS[algorithm]
    : undefined;
  if (raw) {
    const bytes = typeof input === "string" && input.length <= 4096
      ? fromB64url(input.trim())
      : null;
    if (!bytes || bytes.length !== raw.bytes) {
      throw ZenithErrors.validationFailed(
        `publicKey must be a ${algorithm} public key: ${raw.bytes} bytes in base64url without padding.`,
      );
    }
    return toB64url(bytes);
  }
  const alg = Object.hasOwn(E2EE_ALGORITHMS, algorithm) ? E2EE_ALGORITHMS[algorithm] : undefined;
  if (!alg) {
    throw ZenithErrors.validationFailed(
      `algorithm must be one of ${E2EE_ALGORITHM_NAMES.join(", ")}.`,
    );
  }
  let key: CryptoKey;
  try {
    if (typeof input === "string") {
      const der = input.length <= 1024 ? fromB64(input.trim()) : null;
      if (!der) throw new Error("not base64");
      key = await crypto.subtle.importKey(
        "spki",
        der as BufferSource,
        alg.params,
        true,
        alg.usages,
      );
    } else if (input && typeof input === "object" && !Array.isArray(input)) {
      const jwk = input as Record<string, unknown>;
      if (PRIVATE_JWK_MEMBERS.some((m) => m in jwk)) {
        throw ZenithErrors.validationFailed(
          "publicKey contains private key material: upload the public key only.",
        );
      }
      const { kty, crv, x, y } = jwk;
      const clean = Object.fromEntries(
        Object.entries({ kty, crv, x, y }).filter(([, v]) => v !== undefined),
      ) as JsonWebKey;
      key = await crypto.subtle.importKey("jwk", clean, alg.params, true, alg.usages);
    } else {
      throw new Error("bad type");
    }
  } catch (e) {
    if (e instanceof ZenithError) throw e;
    throw ZenithErrors.validationFailed(
      `publicKey must be a ${algorithm} public key, as SPKI in base64 or as a JWK.`,
    );
  }
  if (key.type !== "public") {
    throw ZenithErrors.validationFailed("publicKey must be a public key.");
  }
  return b64(await crypto.subtle.exportKey("spki", key));
}

/** What a reader gets of a key: never anything but public data. */
const view = (k: any) => ({
  keyId: k.keyId,
  userId: k.userId,
  deviceId: k.deviceId,
  algorithm: k.algorithm,
  publicKey: k.publicKey,
  createdAt: k.createdAt,
});

/**
 * @barrits-trait ZenithE2EEKeys
 * @barrits-summary ZenithE2EEKeys
 * @barrits-provides e2ee-keys-routes, e2ee-keys, keyServer
 * @barrits-consumes db
 * @barrits-state keyServer
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const E2EEKeysTrait = createTraitDescriptor({
  name: "ZenithE2EEKeys",
  provides: ["e2ee-keys-routes", "e2ee-keys", "keyServer"],
  consumes: ["db"],
  state: ["keyServer"],
  runtimes: ["deno"],
  summary:
    "End-to-end encryption key directory: each user publishes the public keys its devices generate (SPKI or JWK, one active per device, rotation), and signed-in users read them. Private keys never reach the server.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];

    const traitApi: any = {
      keyServer: { type: "public-key-directory", rotationPolicy: "per-device" },

      /**
       * Publishes `publicKey` for `userId`'s device `deviceId` (default `"default"`): the previous active key of
       * that device becomes `rotated`.
       */
      publishKey: async (
        userId: string,
        input: { publicKey: unknown; algorithm: string; deviceId?: string },
      ) => {
        const deviceId = input.deviceId ?? "default";
        if (!DEVICE_ID.test(deviceId)) {
          throw ZenithErrors.validationFailed(
            "deviceId: 1 to 64 letters, digits, '.', '_' or '-'.",
          );
        }
        const publicKey = await normalizePublicKey(input.publicKey, input.algorithm);
        const active = await db.find(COLLECTION, { userId, status: "active" });
        const same = active.filter((k: any) => k.deviceId === deviceId);
        if (!same.length && active.length >= MAX_DEVICES) {
          throw ZenithErrors.validationFailed(
            `At most ${MAX_DEVICES} devices with an active key; revoke one first.`,
          );
        }
        const at = new Date().toISOString();
        for (const k of same) {
          await db.update(COLLECTION, { objectId: k.objectId }, {
            status: "rotated",
            rotatedAt: at,
          });
        }
        const record = await db.create(COLLECTION, {
          userId,
          deviceId,
          keyId: crypto.randomUUID(),
          publicKey,
          algorithm: input.algorithm,
          status: "active",
          createdAt: at,
        });
        return view(record);
      },

      /** The active keys of `userId`, newest first. Keys from before this design (no status) are not served. */
      getPublicKeys: async (userId: string) => {
        const keys = await db.find(COLLECTION, { userId, status: "active" });
        return keys
          // Same millisecond: the later row by objectId (generated in insertion order) wins.
          .sort((a: any, b: any) =>
            String(b.createdAt).localeCompare(String(a.createdAt)) ||
            String(b.objectId).localeCompare(String(a.objectId), undefined, { numeric: true })
          )
          .map(view);
      },

      /** The newest active public key of `userId`, or null. */
      getPublicKey: async (userId: string): Promise<string | null> =>
        (await traitApi.getPublicKeys(userId))[0]?.publicKey ?? null,

      /** Revokes `keyId` if it is `userId`'s active key (any user's with `userId` null: master). */
      revokeKey: async (keyId: string, userId: string | null) => {
        const [k] = await db.find(COLLECTION, { keyId, status: "active" });
        if (!k || (userId !== null && k.userId !== userId)) {
          throw ZenithErrors.notFound("E2EEKey", keyId);
        }
        await db.update(COLLECTION, { objectId: k.objectId }, {
          status: "revoked",
          revokedAt: new Date().toISOString(),
        });
        return { success: true };
      },
    };

    const userIdOf = (ctx: any): string | null =>
      ctx?.user?.objectId ? String(ctx.user.objectId) : null;

    const KEY_RULES: FieldRules = {
      publicKey: { type: "json", maxBytes: 4096 },
      algorithm: { type: "enum", values: E2EE_ALGORITHM_NAMES },
      deviceId: { type: "string", max: 64 },
      userId: { type: "string", max: 64 },
    };
    const e2ee_keys_routes = [
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/e2ee/keys",
        _openapi: {
          summary: "Publica la clave pública de un dispositivo del usuario",
          description:
            "Cuerpo: { publicKey: SPKI base64 | JWK (o, para X-Wing y MLDSA65-Ed25519, la clave cruda en base64url sin relleno), algorithm, deviceId? }. Sustituye la clave anterior de ese dispositivo.",
          tags: ["E2EE"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const body = pickFields(await req.json(), KEY_RULES, ["publicKey", "algorithm"]);
            let userId = userIdOf(ctx);
            if (ctx?.master) userId = body.userId ?? userId;
            else if (body.userId !== undefined && body.userId !== userId) {
              throw ZenithErrors.forbidden("A user publishes keys for itself only.");
            }
            if (!userId || !USER_ID.test(userId)) {
              throw ctx?.master
                ? ZenithErrors.validationFailed("userId is required with the master key.")
                : ZenithErrors.unauthorized();
            }
            return jsonRes(await traitApi.publishKey(userId, body as any), 201);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/e2ee/keys/:userId",
        readOnly: false,
        _openapi: {
          summary: "Lista las claves públicas activas de un usuario",
          description: "Una por dispositivo; publicKey es la más reciente.",
          tags: ["E2EE"],
          parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            if (!ctx?.master && !userIdOf(ctx)) throw ZenithErrors.unauthorized();
            const { userId } = pathParams("/e2ee/keys/:userId", req.url) ?? {};
            if (!userId || !USER_ID.test(userId)) throw ZenithErrors.notFound("E2EEKey", userId);
            const keys = await traitApi.getPublicKeys(userId);
            if (!keys.length) throw ZenithErrors.notFound("E2EEKey", userId);
            return jsonRes({ userId, publicKey: keys[0].publicKey, keys });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "DELETE" as const,
        path: "/e2ee/keys/:keyId",
        _openapi: {
          summary: "Revoca una clave del usuario",
          description: "Para un dispositivo perdido.",
          tags: ["E2EE"],
          parameters: [{ name: "keyId", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const me = userIdOf(ctx);
            if (!ctx?.master && !me) throw ZenithErrors.unauthorized();
            const { keyId } = pathParams("/e2ee/keys/:keyId", req.url) ?? {};
            if (!keyId) throw ZenithErrors.notFound("E2EEKey");
            await traitApi.revokeKey(keyId, ctx?.master ? null : me);
            return new Response(null, { status: 204 });
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeBodies(e2ee_keys_routes, {
      "POST /e2ee/keys": ruled(KEY_RULES, ["publicKey", "algorithm"]),
    });

    const key = object({
      keyId: "string!",
      userId: "string!",
      deviceId: "string!",
      algorithm: "string!",
      publicKey: "string!",
      createdAt: "date",
    });
    describeAnswers(e2ee_keys_routes, {
      "POST /e2ee/keys": { 201: key },
      "GET /e2ee/keys/:userId": object({
        userId: "string!",
        publicKey: "string! La más reciente",
        keys: listOf(key),
      }, { required: ["keys"] }),
      "DELETE /e2ee/keys/:keyId": null,
    });

    return {
      "e2ee-keys-routes": e2ee_keys_routes,
      "e2ee-keys": traitApi,
      "keyServer": traitApi,
    };
  },
});
