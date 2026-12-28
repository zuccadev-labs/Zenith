/**
 * @module @zenith/core/session-token
 *
 * The session token a request's identity came from, for what stays open after the request and has to look at that
 * session again (the WebSockets with a cell, traits/cells/renewal.ts). It is kept beside the identity and not in it, so
 * it is not in what Cloud Code or a cell reads, nor in anything that is written or sent.
 */
import type { ZenithAuthContext } from "./types.ts";

const tokens = new WeakMap<ZenithAuthContext, string>();

/** Remembers that `auth` came from `token`. */
export const keepSessionToken = (auth: ZenithAuthContext, token: string): void =>
  void tokens.set(auth, token);

/** The token `auth` came from; undefined when the request did not bring one (a grant, a test, a job). */
export const sessionTokenOf = (auth: ZenithAuthContext | undefined): string | undefined =>
  auth && tokens.get(auth);
