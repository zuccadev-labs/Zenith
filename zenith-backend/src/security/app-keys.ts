/**
 * The RSA pair of an app, created once and shared by every replica. Several replicas may start on an empty store at
 * the same time: only one creates the pair, and the others use that one.
 */
import { generateKeyPairSync } from "node:crypto";

/** An app's signing pair, in PEM; `previousPublicKey` still verifies during a rotation. */
export interface AppKeys {
  privateKey: string;
  publicKey: string;
  previousPublicKey?: string;
}

/** Where the pair lives (Vault or MongoDB). */
export interface AppKeyStore {
  read(): Promise<AppKeys | null>;
  /** Stores the pair only if there is none; `false` when another replica was first. */
  create(keys: AppKeys): Promise<boolean>;
}

/** The stored pair, or a new one when there is none. */
export async function loadOrCreateAppKeys(
  store: AppKeyStore,
): Promise<{ keys: AppKeys; created: boolean }> {
  const found = await store.read();
  if (found) return { keys: found, created: false };
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  if (await store.create(keys)) return { keys, created: true };
  const winner = await store.read();
  if (!winner) {
    throw new Error("The app's keys were created by another replica but cannot be read.");
  }
  return { keys: winner, created: false };
}

/** The pair in a stored document, or `null` when it has none. */
// deno-lint-ignore no-explicit-any
export function appKeysOf(doc: any): AppKeys | null {
  if (!doc?.privateKey || !doc?.publicKey) return null;
  return {
    privateKey: doc.privateKey,
    publicKey: doc.publicKey,
    ...(typeof doc.previousPublicKey === "string"
      ? { previousPublicKey: doc.previousPublicKey }
      : {}),
  };
}
