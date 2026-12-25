import { isMissing } from "@core/api/zenith";
import { ApiError } from "@core/api/client";
import { resourceAtom } from "@core/state/resource";
import type { When } from "../../format";
import { ownerOf, zenithAtom } from "../../state";

/** Something of the account; null when this Zenith does not offer it. */
const part = <T>(route: string) =>
  resourceAtom<T | null>((get, signal) =>
    get(zenithAtom)?.call<T>(route, { signal }).catch((e) => {
      if (isMissing(e) || (e instanceof ApiError && e.status === 501)) return null;
      throw e;
    }), ownerOf);

export const profileAtom = part<{ username: string; email?: string }>("/users/me");

export interface Codes {
  available: boolean;
  totp: boolean;
  recoveryLeft: number;
  required: boolean;
}
export const codesAtom = part<Codes>("/account/mfa");

export interface Passkey {
  id: string;
  name?: string;
  createdAt: When;
  lastUsedAt?: When;
}
export const passkeysAtom = part<{ results: Passkey[] }>("/account/passkeys");

export interface OpenSession {
  sid: string;
  current: boolean;
  amr?: string[];
  createdAt: When;
  lastSeenAt: When;
}
export const openSessionsAtom = part<{ results: OpenSession[] }>("/account/sessions");
