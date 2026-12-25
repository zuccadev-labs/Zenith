import { atom } from "jotai";
import { ApiError, readSession, type Session, signOut } from "../api/client";

export type SessionState =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "error"; error: Error }
  | { status: "signedIn"; session: Session };

export const sessionStateAtom = atom<SessionState>({ status: "loading" });

/** The session, for screens that only exist behind the sign-in. */
export const sessionAtom = atom((get) => {
  const state = get(sessionStateAtom);
  return state.status === "signedIn" ? state.session : null;
});

export const loadSessionAtom = atom(null, async (_get, set) => {
  set(sessionStateAtom, { status: "loading" });
  try {
    set(sessionStateAtom, { status: "signedIn", session: await readSession() });
  } catch (error) {
    set(
      sessionStateAtom,
      error instanceof ApiError && error.status === 401
        ? { status: "signedOut" }
        : { status: "error", error: error as Error },
    );
  }
});

export const signOutAtom = atom(null, async (_get, set) => {
  await signOut();
  set(sessionStateAtom, { status: "signedOut" });
});
