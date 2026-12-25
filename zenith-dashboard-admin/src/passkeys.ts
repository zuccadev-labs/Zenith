/** The browser's side of passkeys. A browser without the JSON helpers is treated as one without passkeys. */
import type { KeyAnswer, KeyOptions } from "./api";

export const canUsePasskeys = (): boolean =>
  typeof PublicKeyCredential !== "undefined" &&
  typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function" &&
  typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function";

/** The person closed the browser's dialog, or let it expire: nothing went wrong. */
export class CancelledError extends Error {}
/** This device already has a passkey of this account. */
export class RepeatedError extends Error {}

const told = (e: unknown): never => {
  const name = (e as Error)?.name;
  if (name === "NotAllowedError" || name === "AbortError") throw new CancelledError();
  if (name === "InvalidStateError") throw new RepeatedError();
  throw e;
};

export async function askForKey({ ceremony, options }: KeyOptions): Promise<KeyAnswer> {
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options as never);
  const credential = await navigator.credentials.get({ publicKey }).catch(told) as PublicKeyCredential;
  return { ceremony, response: credential.toJSON() };
}

export async function createKey({ ceremony, options }: KeyOptions): Promise<KeyAnswer> {
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options as never);
  const credential = await navigator.credentials.create({ publicKey }).catch(told) as PublicKeyCredential;
  return { ceremony, response: credential.toJSON() };
}

/** Tells the person's password manager that a passkey is not in the account, where the browser knows how to. */
export async function forgetKey(rpId: unknown, response: unknown): Promise<void> {
  if (!("signalUnknownCredential" in PublicKeyCredential) || typeof rpId !== "string") return;
  await PublicKeyCredential.signalUnknownCredential({ rpId, credentialId: (response as { id: string }).id })
    .catch(() => {});
}
