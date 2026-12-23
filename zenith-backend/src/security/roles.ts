/**
 * @module @zenith/security/roles
 *
 * Parse `_Role` membership: the role names a user holds, directly (`users` of a role) or by inheritance (a role
 * listed in another role's `roles` passes that role on to its members, as in Parse Server). The HTTP pipeline
 * resolves them once per request (`resolveUserRoles`, core/pipeline.ts), so ACL entries `role:<name>`, CLP rules and
 * the Cloud Code validators (`requireAnyUserRoles`, `requireAllUserRoles`) see them; `Zen.DB` reads the same ones.
 *
 * Storage: both forms count. Parse SDKs write `users` and `roles` as Relations (`AddRelation`), which the CRUD keeps
 * in `_Join:users:_Role` and `_Join:roles:_Role` (`{owningId, relatedId}`, as Parse Server); `PUT /roles/:id` with
 * `{"users": {"__op": "AddUnique", "objects": [pointer]}}` writes arrays of pointers in the role itself.
 *
 * Limits, so a hostile or broken role graph cannot make every request expensive:
 * - inheritance is followed {@link MAX_ROLE_DEPTH} levels up; cycles are cut by remembering the roles seen;
 * - at most {@link MAX_ROLES} roles per user; past that the rest are dropped with a warning (fewer roles only ever
 *   means fewer permissions: ACL and CLP are allow-lists);
 * - results are cached {@link ROLE_CACHE_MS} per user in each process, at most {@link ROLE_CACHE_ENTRIES} users;
 *   a write to `_Role` through Zenith (`/classes/_Role`, `/roles`, or either inside `/batch`) clears every cache of
 *   the process ({@link invalidateRoleCaches}), and other instances see it when their entry expires.
 */

type Doc = Record<string, unknown>;

/** Reads `_Role` documents matching a Mongo-style `where`, at most `limit`. */
export type RoleFinder = (where: Doc, limit: number) => Promise<Doc[]>;

/** Levels of `roles` inheritance followed above the roles a user is directly in. */
export const MAX_ROLE_DEPTH = 8;
/** Roles one user may hold, inherited ones included. */
export const MAX_ROLES = 500;
/** How long a user's roles are reused in one process. Same order as the session cache (5 s). */
export const ROLE_CACHE_MS = 5_000;
/** Users whose roles one process remembers. */
export const ROLE_CACHE_ENTRIES = 10_000;

/** Bumped by every `_Role` write in this process: entries cached under an older generation are stale. */
let generation = 0;

/** Forgets every cached role set of this process. Called after any write to `_Role`. */
export function invalidateRoleCaches(): void {
  generation++;
}

/** Changes on every write to `_Role` (invalidateRoleCaches): caches derived from roles compare it. */
export const roleCacheGeneration = (): number => generation;

/**
 * A role name as Parse accepts it: letters, digits, `_`, `-` and spaces, 1 to 128. The ACL guard checks `role:<name>`
 * entries with the same pattern (traits/rest/crud.guard.ts), so every role a user holds can match its entries. Names
 * only label the roles: the storage queries here look roles up by objectId, never by name.
 */
export const ROLE_NAME_PATTERN: RegExp = /^[A-Za-z0-9_\- ]{1,128}$/;
const ROLE_NAME = ROLE_NAME_PATTERN;
const idOf = (d: Doc) => (typeof d.objectId === "string" ? d.objectId : null);

/** The role names `userId` holds, following `roles` inheritance with the limits above. Uncached. */
export async function resolveRoleNames(
  find: RoleFinder,
  userId: string,
  warn: (msg: string) => void = (m) => console.warn(`[roles] ${m}`),
): Promise<string[]> {
  if (typeof userId !== "string" || !userId) return [];
  const names = new Set<string>();
  const seen = new Set<string>();
  const take = (docs: Doc[]): string[] => {
    const fresh: string[] = [];
    for (const d of docs) {
      const id = idOf(d);
      if (!id || seen.has(id)) continue;
      if (seen.size >= MAX_ROLES) {
        warn(`user ${userId} holds more than ${MAX_ROLES} roles; the rest are ignored`);
        break;
      }
      seen.add(id);
      fresh.push(id);
      if (typeof d.name === "string" && ROLE_NAME.test(d.name)) names.add(d.name);
    }
    return fresh;
  };

  let frontier = take(await find({ "users.objectId": userId }, MAX_ROLES + 1));
  for (let depth = 0; frontier.length > 0 && seen.size < MAX_ROLES; depth++) {
    if (depth >= MAX_ROLE_DEPTH) {
      warn(`role inheritance of user ${userId} is deeper than ${MAX_ROLE_DEPTH} levels; cut there`);
      break;
    }
    // Parents: the roles that list one of the frontier's roles in their `roles`.
    frontier = take(await find({ "roles.objectId": { $in: frontier } }, MAX_ROLES + 1));
  }
  return [...names].sort();
}

/** {@link resolveRoleNames} behind a bounded, short-lived per-user cache. */
export class RoleResolver {
  readonly #find: RoleFinder;
  readonly #ttl: number;
  readonly #max: number;
  readonly #cache = new Map<string, { roles: string[]; until: number; gen: number }>();

  constructor(find: RoleFinder, opts: { ttlMs?: number; maxEntries?: number } = {}) {
    this.#find = find;
    this.#ttl = opts.ttlMs ?? ROLE_CACHE_MS;
    this.#max = opts.maxEntries ?? ROLE_CACHE_ENTRIES;
  }

  /** The role names of `userId`. A database failure is thrown, never answered as "no roles". */
  async rolesOf(userId: string): Promise<string[]> {
    const hit = this.#cache.get(userId);
    if (hit && hit.gen === generation && hit.until > Date.now()) return [...hit.roles];
    this.#cache.delete(userId);
    const gen = generation;
    const roles = await resolveRoleNames(this.#find, userId);
    // A _Role write while this was resolving makes the answer stale: use it for this request, do not keep it.
    if (gen === generation) {
      if (this.#cache.size >= this.#max) {
        const oldest = this.#cache.keys().next().value;
        if (oldest !== undefined) this.#cache.delete(oldest);
      }
      this.#cache.set(userId, { roles, until: Date.now() + this.#ttl, gen });
    }
    return [...roles];
  }

  /** Entries held now (tests). */
  get size(): number {
    return this.#cache.size;
  }
}

/** The shape of `database-crud` the resolver reads through. */
export interface RoleCrud {
  find(collection: string, query: { where?: Doc; limit?: number }): Promise<Doc[]>;
}

const byCrud = new WeakMap<object, RoleResolver>();

/**
 * A {@link RoleFinder} over a database adapter: the roles that list the ids in their pointer arrays, plus the
 * roles that hold them through a Relation (`_Join:<field>:_Role`). A store that cannot read the join collection
 * contributes only the arrays: fewer roles only ever means fewer permissions.
 */
export function roleFinderFor(crud: RoleCrud): RoleFinder {
  const viaJoin = async (
    field: "users" | "roles",
    ids: string[],
    limit: number,
  ): Promise<string[]> => {
    if (ids.length === 0) return [];
    let rows: Doc[];
    try {
      rows = await crud.find(`_Join:${field}:_Role`, {
        where: { relatedId: ids.length === 1 ? ids[0] : { $in: ids } },
        limit,
      });
    } catch (_e) {
      return [];
    }
    return [
      ...new Set(rows.map((r) => r.owningId).filter((id): id is string => typeof id === "string")),
    ];
  };
  return async (where, limit) => {
    const direct = await crud.find("_Role", { where, limit });
    const user = where["users.objectId"];
    const parents = (where["roles.objectId"] as { $in?: unknown } | undefined)?.$in;
    const owners = typeof user === "string"
      ? await viaJoin("users", [user], limit)
      : Array.isArray(parents)
      ? await viaJoin("roles", parents.filter((x): x is string => typeof x === "string"), limit)
      : [];
    const known = new Set(direct.map(idOf));
    const missing = owners.filter((id) => !known.has(id));
    if (missing.length === 0) return direct;
    const extra = await crud.find("_Role", { where: { objectId: { $in: missing } }, limit });
    return [...direct, ...extra];
  };
}

/** One resolver per database adapter, shared by the pipeline and `Zen.DB` so both see the same roles. */
export function roleResolverFor(crud: RoleCrud): RoleResolver {
  let r = byCrud.get(crud);
  if (!r) {
    r = new RoleResolver(roleFinderFor(crud));
    byCrud.set(crud, r);
  }
  return r;
}

// ─── The other way round: who holds a role ──────────────────────────────────

/** Reads documents of `collection` matching a Mongo-style `where`, at most `limit`. */
export type CollectionFinder = (collection: string, where: Doc, limit: number) => Promise<Doc[]>;

/** Users {@link usersWithRoles} returns at most: past this an audience is cut, with a warning. */
export const MAX_AUDIENCE = 50_000;

const pointerIds = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((p) => (p && typeof p === "object" ? (p as Doc).objectId : null))
      .filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];

/**
 * The ids of the users that hold any of `names`, directly or by inheritance (the members of a role listed in its
 * `roles` hold it too, as {@link resolveRoleNames} reads it from the user's side). Both storage forms count: pointer
 * arrays in the role and the `_Join:<field>:_Role` collections. The same limits as the user's side
 * ({@link MAX_ROLE_DEPTH} levels, {@link MAX_ROLES} roles), and at most {@link MAX_AUDIENCE} users.
 */
export async function usersWithRoles(
  find: CollectionFinder,
  names: readonly string[],
  warn: (msg: string) => void = (m) => console.warn(`[roles] ${m}`),
): Promise<string[]> {
  const wanted = [...new Set(names.filter((n) => typeof n === "string" && ROLE_NAME.test(n)))];
  if (wanted.length === 0) return [];
  const roles = new Map<string, Doc>();
  const take = (docs: Doc[]): Doc[] => {
    const fresh: Doc[] = [];
    for (const d of docs) {
      const id = idOf(d);
      if (!id || roles.has(id)) continue;
      if (roles.size >= MAX_ROLES) {
        warn(
          `roles ${
            wanted.join(", ")
          } pass on to more than ${MAX_ROLES} roles; the rest are ignored`,
        );
        break;
      }
      roles.set(id, d);
      fresh.push(d);
    }
    return fresh;
  };
  const joined = async (field: "users" | "roles", owners: string[], limit: number) => {
    try {
      const rows = await find(`_Join:${field}:_Role`, { owningId: { $in: owners } }, limit);
      return rows.map((r) => r.relatedId).filter((id): id is string => typeof id === "string");
    } catch (_e) {
      return []; // A store without the join collection: only the pointer arrays count.
    }
  };

  let frontier = take(
    await find("_Role", { name: wanted.length === 1 ? wanted[0] : { $in: wanted } }, MAX_ROLES),
  );
  for (let depth = 0; frontier.length > 0 && roles.size < MAX_ROLES; depth++) {
    if (depth >= MAX_ROLE_DEPTH) {
      warn(`role inheritance below ${wanted.join(", ")} is deeper than ${MAX_ROLE_DEPTH} levels`);
      break;
    }
    // Children: the roles a frontier role lists in its `roles`; their members hold the frontier role.
    const ids = frontier.map((d) => idOf(d)!);
    const children = [
      ...new Set([
        ...frontier.flatMap((d) => pointerIds(d.roles)),
        ...await joined("roles", ids, MAX_ROLES + 1),
      ]),
    ].filter((id) => !roles.has(id));
    if (children.length === 0) break;
    frontier = take(await find("_Role", { objectId: { $in: children } }, MAX_ROLES));
  }

  const users = new Set<string>();
  for (const d of roles.values()) for (const id of pointerIds(d.users)) users.add(id);
  for (const id of await joined("users", [...roles.keys()], MAX_AUDIENCE + 1)) users.add(id);
  if (users.size > MAX_AUDIENCE) {
    warn(
      `roles ${
        wanted.join(", ")
      } are held by more than ${MAX_AUDIENCE} users; the rest are left out`,
    );
  }
  return [...users].slice(0, MAX_AUDIENCE).sort();
}

/** A {@link CollectionFinder} over the `db` capability (traits/db/db.trait.ts): `find(class, where, {limit})`. */
export function finderOfDb(
  db: { find(cls: string, where: Doc, opts?: { limit?: number }): Promise<Doc[]> },
): CollectionFinder {
  return (collection, where, limit) => db.find(collection, where, { limit });
}
