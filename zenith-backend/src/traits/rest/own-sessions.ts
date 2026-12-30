/**
 * @module @zenith/traits/rest/own-sessions
 *
 * Parse's `GET /sessions` and `Parse.Query(Parse.Session)`: a signed-in user reads their own sessions of this Zenith,
 * and nobody else's. `where` and `order` work over what the answer shows, so they tell nothing of what is kept back
 * (the hash of the token, the sealed refresh token). There is no `sessionToken` to give: only its hash is stored.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { liveQueryWhere, matchesWhere } from "../realtime/match.ts";
import { clientOrder, clientPaging, clientWhere, type Doc } from "./crud.guard.ts";

/** The most sessions of one user that are looked at. */
const MAX_SESSIONS = 1000;
const ORDER = new Set(["createdAt", "updatedAt", "expiresAt"]);

const iso = (v: unknown): string => {
  const at = new Date(typeof v === "number" || v instanceof Date ? v : String(v));
  return isNaN(at.getTime()) ? "" : at.toISOString();
};

const shown = (s: Doc): Doc => ({
  objectId: s.objectId,
  user: s.user,
  createdWith: s.createdWith,
  restricted: !!s.app,
  expiresAt: { __type: "Date", iso: iso(s.expiresAt) },
  ...(s.installationId ? { installationId: s.installationId } : {}),
  createdAt: iso(s.createdAt),
  updatedAt: iso(s.updatedAt ?? s.createdAt),
});

/** The answer of `query` over the live sessions of `userId`, newest first unless it asks for another order. */
export async function ownSessions(
  db: { find: (cls: string, where: Doc, opts: { limit: number }) => Promise<Doc[]> },
  userId: string,
  query: Record<string, unknown>,
): Promise<{ results: Doc[]; count?: number }> {
  const where = liveQueryWhere(clientWhere(query.where));
  const { limit, skip } = clientPaging(query.limit, query.skip);
  const order = (clientOrder(query.order) || "-createdAt").split(",").map((f) => {
    const field = f.replace(/^-/, "");
    if (!ORDER.has(field)) {
      throw new ZenithError(
        ZenithErrorCode.INVALID_QUERY,
        `Sessions are ordered by ${[...ORDER].join(", ")}.`,
        400,
      );
    }
    return { field, sign: f.startsWith("-") ? -1 : 1 };
  });
  const at = (s: Doc, field: string) =>
    field === "expiresAt" ? (s.expiresAt as { iso: string }).iso : String(s[field]);
  const rows = (await db.find("_Session", { sub: userId }, { limit: MAX_SESSIONS }))
    .filter((s) => Number(s.expiresAt) > Date.now())
    .map(shown)
    .filter((s) => matchesWhere(s, where))
    .sort((a, b) => {
      for (const { field, sign } of order) {
        const [x, y] = [at(a, field), at(b, field)];
        if (x !== y) return x < y ? -sign : sign;
      }
      return 0;
    });
  const counted = query.count === "1" || query.count === 1 || query.count === true;
  return { results: rows.slice(skip, skip + limit), ...(counted ? { count: rows.length } : {}) };
}
