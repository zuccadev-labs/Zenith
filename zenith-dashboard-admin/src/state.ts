import { atom } from "jotai";
import { ApiError } from "@core/api/client";
import { isMissing, Zenith } from "@core/api/zenith";
import { resourceAtom } from "@core/state/resource";
import { type Me, readApps, readSession, type Session, signOut } from "./api";
import { MODULES } from "./modules";
import { can } from "./permissions";

export const appsAtom = resourceAtom((_get, signal) => readApps(signal));

export const pathAtom = atom<string | null>(null);
export const slugOf = (path: string | null): string | null => {
  const found = path?.match(/^\/apps\/([^/]+)/)?.[1];
  try {
    return found ? decodeURIComponent(found) : null;
  } catch {
    return null;
  }
};
export const slugAtom = atom((get) => slugOf(get(pathAtom)));
/** Which one of an area is on screen, by the address. */
export const idAtom = (area: string) =>
  atom((get) => {
    const [, , , here, id] = get(pathAtom)?.split("/") ?? [];
    return here === area && id ? decodeURIComponent(id) : null;
  });
export const appAtom = atom((get) => get(appsAtom).data?.find((a) => a.slug === get(slugAtom)) ?? null);

type SessionState =
  | { status: "loading" }
  | { status: "signedOut"; ended?: boolean }
  | { status: "error"; error: Error }
  | { status: "signedIn"; session: Session };

const sessions = atom<{ slug: string | null; state: SessionState }>({ slug: null, state: { status: "loading" } });

/** The session in the app on screen. What was loaded for another app does not count. */
export const sessionStateAtom = atom(
  (get): SessionState => {
    const { slug, state } = get(sessions);
    return slug === get(slugAtom) ? state : { status: "loading" };
  },
  (get, set, state: SessionState) => set(sessions, { slug: get(slugAtom), state }),
);
export const sessionAtom = atom((get) => {
  const state = get(sessionStateAtom);
  return state.status === "signedIn" ? state.session : null;
});

export const loadSessionAtom = atom(null, async (get, set) => {
  const slug = get(slugAtom);
  if (!slug) return;
  set(sessions, { slug, state: { status: "loading" } });
  const state: SessionState = await readSession(slug).then(
    (session) => ({ status: "signedIn", session }),
    (error) =>
      error instanceof ApiError && error.status === 401 ? { status: "signedOut" } : { status: "error", error },
  );
  // Another app was opened meanwhile: its own answer is on the way.
  if (get(slugAtom) === slug) set(sessions, { slug, state });
});

/** The session ended on its own: it expired, or it was closed from another place. */
export const sessionEndedAtom = atom(null, (get, set) => {
  if (get(sessionAtom)) set(sessionStateAtom, { status: "signedOut", ended: true });
});

export const signOutAtom = atom(null, async (get, set) => {
  const answer = await signOut(get(slugAtom)!);
  set(sessionStateAtom, { status: "signedOut" });
  return answer;
});

/**
 * Zenith as the person signed in to the app on screen. One for each screen opened: what is read through it is asked
 * for again on the way in, and the last answer stays in view meanwhile.
 */
export const zenithAtom = atom((get) => {
  get(pathAtom);
  const slug = get(slugAtom);
  return get(sessionAtom) && slug ? new Zenith(slug) : null;
});
/** Data belongs to a person in an app: none of it shows for the next one. */
export const ownerOf = (get: Parameters<typeof slugAtom.read>[0]): string =>
  `${get(slugAtom)}\0${get(sessionAtom)?.userId}`;

export type Access =
  | { kind: "me"; me: Me }
  /** Their role asks for a second factor and the account has none yet: Zenith lets them do nothing else. */
  | { kind: "secondFactor" }
  /** The `admin` piece is off: Zenith has no way to say what anyone may do. */
  | { kind: "off" };

export const accessAtom = resourceAtom<Access>((get, signal) => {
  const zenith = get(zenithAtom);
  return zenith?.call<Me>("/admin/me", { signal }).then(
    (me): Access => ({ kind: "me", me }),
    (e): Access => {
      if (e instanceof ApiError && e.detail.mfaSetupRequired) return { kind: "secondFactor" };
      if (isMissing(e)) return { kind: "off" };
      throw e;
    },
  );
}, ownerOf);

export const meAtom = atom((get) => {
  const access = get(accessAtom).data;
  return access?.kind === "me" ? access.me : null;
});
const NONE: string[] = [];
export const permissionsAtom = atom((get) => get(meAtom)?.permissions ?? NONE);

/** How many notifications are unread; null while this Zenith has not said, or has none. */
export const unreadAtom = resourceAtom<number | null>((get, signal) =>
  get(zenithAtom)?.call<{ unreadCount: number }>("/zen/notifications", { query: { limit: 0 }, signal }).then(
    (r) => r.unreadCount,
    (e) => {
      if (isMissing(e)) return null;
      throw e;
    },
  ), ownerOf);

/** The areas on the menu: what the person's roles reach, of what this Zenith has turned on. */
export const modulesAtom = atom((get) =>
  MODULES.filter((m) => {
    if (m.id === "notifications") return typeof get(unreadAtom).data === "number";
    const pieces = get(meAtom)?.pieces;
    if (m.piece && pieces && !pieces.includes(m.piece)) return false;
    return !m.needs || can(get(permissionsAtom), m.needs);
  })
);
export const moduleAtom = atom((get) => {
  const rest = get(pathAtom)?.split("/")[3] ?? "";
  return MODULES.find((m) => m.path === rest)?.id ?? null;
});
