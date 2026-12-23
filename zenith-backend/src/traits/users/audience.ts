/**
 * @module @zenith/traits/users/audience
 *
 * An audience by role or segment, for the pieces that send to many users at once (update orders of `devices`,
 * `/push`): the ids of the users holding any of the `_Role` names (inherited roles included, security/roles.ts) or
 * in any of the segments (the segmentation piece). The names are checked; a segment needs the piece.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { finderOfDb, usersWithRoles } from "../../security/roles.ts";

type Doc = Record<string, unknown>;

/** Names one `roles` or `segments` list may carry. */
export const MAX_AUDIENCE_NAMES = 50;
const ROLE_NAME = /^[A-Za-z0-9_-]{1,128}$/;
const SEGMENT_NAME = /^[A-Za-z0-9_.:-]{1,128}$/;

const bad = (msg: string) => new ZenithError(ZenithErrorCode.VALIDATION_ERROR, msg, 400);

/** A list of names, or `undefined` when absent; anything else is a 142. */
function names(value: unknown, what: string, pattern: RegExp): string[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) || value.length === 0 || value.length > MAX_AUDIENCE_NAMES ||
    value.some((v) => typeof v !== "string" || !pattern.test(v))
  ) {
    throw bad(`${what}: a list of 1 to ${MAX_AUDIENCE_NAMES} names.`);
  }
  return [...new Set(value as string[])];
}

/**
 * The ids of the users holding any of `roles` or in any of `segments` (a union), sorted. `segmentation` is the
 * segmentation piece's API, when composed; asking for segments without it is a 400.
 */
export async function resolveAudience(
  db: { find(cls: string, where: Doc, opts?: { limit?: number }): Promise<Doc[]> },
  segmentation: { usersInSegments?: (names: string[]) => Promise<string[]> } | undefined,
  roles: unknown,
  segments: unknown,
): Promise<string[]> {
  const roleNames = names(roles, "roles", ROLE_NAME);
  const segmentNames = names(segments, "segments", SEGMENT_NAME);
  const out = new Set<string>();
  if (roleNames) { for (const id of await usersWithRoles(finderOfDb(db), roleNames)) out.add(id); }
  if (segmentNames) {
    if (typeof segmentation?.usersInSegments !== "function") {
      throw bad("segments: the segmentation piece is not composed on this server.");
    }
    for (const id of await segmentation.usersInSegments(segmentNames)) out.add(id);
  }
  return [...out].sort();
}
