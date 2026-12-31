/** The people of the project, what each role lets them do, and what the team has done. */
import { atom, type Getter } from "jotai";
import { ApiError } from "@core/api/client";
import { isMissing, type Zenith } from "@core/api/zenith";
import { resourceAtom } from "@core/state/resource";
import type { When } from "../format";
import { can } from "../permissions";
import { idAtom, meAtom, ownerOf, permissionsAtom, zenithAtom } from "../state";
import { type Page, pageQuery, viewAtom } from "../ui/list";
import type { OpenSession } from "../ui/sessions";

export interface Account {
  objectId: string;
  username: string | null;
  email: string | null;
  emailVerified?: boolean;
  createdAt?: When;
}
/** What engine-auth knows of an account and its profile does not. */
export interface AccountState {
  emailVerified: boolean;
  disabled: boolean;
  /** `local`, or where they come from: a company directory, Google… */
  provider: string | null;
  /** Until when they have to confirm the address, before the account goes. */
  verifyBy: When | null;
}
export interface Role {
  name: string;
  description: string;
  /** What is written in it: permissions, and patterns such as `crm:*`. */
  permissions: string[];
  /** All it gives, with what it takes from other roles. */
  effective: string[];
  base: boolean;
  /** Zenith lets this person change it and give it. */
  manageable: boolean;
  people?: number;
}
export interface Permission {
  name: string;
  description: string;
}
export interface Entry {
  objectId: string;
  actor: string;
  action: string;
  resource: string;
  resourceId: string;
  timestamp: string;
  ipAddress?: string;
  metadata?: { outcome?: string; status?: number; params?: Record<string, string> };
  check: "valid" | "altered" | "unknown";
}

export const USERS = "/admin/users";
export const ROLES = "/admin/roles";
export const userPath = (id: string, step = ""): string => `${USERS}/${encodeURIComponent(id)}${step}`;
export const rolePath = (name: string, step = ""): string => `${ROLES}/${encodeURIComponent(name)}${step}`;
/** What Zenith takes as the name of a role. */
export const goodRoleName = (name: string): boolean => /^[a-z][a-z0-9_-]{1,63}$/.test(name);
/** Only what is plainly not an address: Zenith has the last word. */
export const goodEmail = (text: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.trim());
export const nameOf = (p: { username: string | null; email: string | null }): string => p.username || p.email || "";

export const mayAtom = atom((get) => {
  const has = get(permissionsAtom);
  const pieces = get(meAtom)?.pieces;
  return {
    users: can(has, "users:read"),
    sessions: can(has, "users:manage"),
    accounts: can(has, "accounts:manage"),
    roles: can(has, "roles:read"),
    giveRoles: can(has, "roles:manage"),
    audit: can(has, "audit:read") && (!pieces || pieces.includes("compliance")),
  };
});

export const peopleViewAtom = viewAtom({ q: "" });
export const peopleAtom = resourceAtom<Page<Account>>((get, signal) => {
  const { q, page } = get(peopleViewAtom);
  return get(zenithAtom)?.call(USERS, { query: { q: q.trim() || undefined, order: "username", ...pageQuery(page) }, signal });
}, ownerOf);

export const personIdAtom = idAtom("people");
export const roleNameAtom = idAtom("roles");

/** Something of the person on screen; null when it is not for whoever looks, or this Zenith does not offer it. */
const part = <T>(
  load: (zenith: Zenith, id: string, signal: AbortSignal) => Promise<T>,
  allowed: (get: Getter) => boolean = () => true,
) =>
  resourceAtom<T | null>((get, signal) => {
    const zenith = get(zenithAtom), id = get(personIdAtom);
    if (!zenith || !id) return undefined;
    if (!allowed(get)) return Promise.resolve(null);
    return load(zenith, id, signal).catch((e) => {
      if (e instanceof ApiError && e.status === 501) return null;
      throw e;
    });
  }, (get) => `${ownerOf(get)}\0${get(personIdAtom)}`);

export const personAtom = part<Account>((zenith, id, signal) => zenith.call(userPath(id), { signal }));
export const personGoneAtom = atom((get) => {
  const { error } = get(personAtom);
  return !!error && isMissing(error);
});
export const personRolesAtom = part<{ results: Role[]; permissions: string[] }>(
  (zenith, id, signal) => zenith.call(userPath(id, "/roles"), { signal }),
  (get) => get(mayAtom).roles,
);
/** Null as well when this Zenith is older than the route. */
export const personAccountAtom = part<AccountState | null>((zenith, id, signal) =>
  zenith.call<AccountState>(userPath(id, "/account"), { signal }).catch((e) => {
    if (isMissing(e)) return null;
    throw e;
  }));
export const personSessionsAtom = part<{ results: OpenSession[] }>((zenith, id, signal) =>
  zenith.call(userPath(id, "/sessions"), { signal }));

export const rolesAtom = resourceAtom<{ roles: Role[]; permissions: Permission[] } | null>((get, signal) =>
  get(mayAtom).roles ? get(zenithAtom)?.call(ROLES, { query: { users: 0 }, signal }) : Promise.resolve(null), ownerOf);
export const roleAtom = atom((get) => get(rolesAtom).data?.roles.find((r) => r.name === get(roleNameAtom)) ?? null);

/** The page of who has the role, which starts again with each one. */
const holdersPage = atom({ name: "", page: 1 });
export const holdersPageAtom = atom(
  (get) => {
    const now = get(holdersPage);
    return now.name === get(roleNameAtom) ? now.page : 1;
  },
  (get, set, page: number) => set(holdersPage, { name: get(roleNameAtom) ?? "", page }),
);
export const holdersAtom = resourceAtom<Page<Account>>((get, signal) => {
  const name = get(roleNameAtom);
  return name ? get(zenithAtom)?.call(rolePath(name, "/users"), { query: pageQuery(get(holdersPageAtom)), signal }) : undefined;
}, (get) => `${ownerOf(get)}\0${get(roleNameAtom)}`);

/** What a trail is asked for. `actorName` is only to say it on the screen. */
export const NO_FILTERS = { actor: "", actorName: "", resource: "", outcome: "", from: "", to: "" };
export const trailViewAtom = viewAtom(NO_FILTERS);
export type Trail = Page<Entry> & { names: Record<string, string | null>; missing?: number };
/** A day chosen here goes from its midnight to its last instant, in the person's own time. */
export const dayStart = (day: string): string => new Date(`${day}T00:00:00`).toISOString();
export const dayEnd = (day: string): string => new Date(`${day}T23:59:59.999`).toISOString();
export const trailAtom = resourceAtom<Trail>((get, signal) => {
  const { actor, resource, outcome, from, to, page } = get(trailViewAtom);
  return get(zenithAtom)?.call("/admin/audit", {
    query: {
      actor: actor || undefined,
      resource: resource || undefined,
      outcome: outcome || undefined,
      from: from ? dayStart(from) : undefined,
      to: to ? dayEnd(to) : undefined,
      ...pageQuery(page),
    },
    signal,
  });
}, ownerOf);
