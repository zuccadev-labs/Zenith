/**
 * @module @zenith/core/retention
 *
 * How long the finished work of the queues is kept: jobs, webhook messages and their attempts, and pushes. A TTL index
 * deletes what ended more than `ZENITH_FINISHED_RETENTION_DAYS` ago (90 days by default, `0` for never). What waits, is
 * paused or is in progress has no expiry.
 */
export const DEFAULT_FINISHED_RETENTION_DAYS = 90;
const MAX_DAYS = 3650;
const NAME = "zenith_ttl";

/** The days of `ZENITH_FINISHED_RETENTION_DAYS`, null for ever. Anything else warns and leaves the default. */
export function finishedRetentionDays(
  raw: string | undefined = readEnv(),
  warn: (m: string) => void = console.warn,
): number | null {
  if (raw === undefined || raw.trim() === "") return DEFAULT_FINISHED_RETENTION_DAYS;
  const n = Number(raw.trim());
  if (Number.isInteger(n) && n >= 0 && n <= MAX_DAYS) return n || null;
  warn(
    `[retention] ZENITH_FINISHED_RETENTION_DAYS="${raw}" is not a whole number of days from 0 to ${MAX_DAYS}; ` +
      `keeping ${DEFAULT_FINISHED_RETENTION_DAYS} days.`,
  );
  return DEFAULT_FINISHED_RETENTION_DAYS;
}

function readEnv(): string | undefined {
  try {
    return Deno.env.get("ZENITH_FINISHED_RETENTION_DAYS");
  } catch (_e) {
    return undefined; // no env permission: the default
  }
}

/**
 * Makes, changes or removes the TTL indexes of `cls` on the time of the last write. With `finished`, only the rows with
 * one of those `status` expire, each with its index: PostgreSQL (FerretDB) has no `$in` in a partial one. A failure only
 * warns: the rows stay.
 */
export async function ensureRetention(
  // deno-lint-ignore no-explicit-any
  db: any,
  piece: string,
  cls: string,
  finished?: readonly string[],
  days: number | null = finishedRetentionDays(),
): Promise<void> {
  if (typeof db?.createIndex !== "function" || db.supports?.("createIndex") === false) return;
  const expireAfterSeconds = days === null ? undefined : days * 86_400;
  try {
    const existing = await db.listIndexes(cls);
    for (const status of finished ?? [undefined]) {
      const name = status ? `${NAME}_${status}` : NAME;
      // deno-lint-ignore no-explicit-any
      const old = existing.find((i: any) => i.name === name);
      if (old?.expireAfterSeconds === expireAfterSeconds) continue;
      if (old) await db.dropIndex(cls, name);
      if (expireAfterSeconds === undefined) continue;
      await db.createIndex(cls, { updatedAt: 1 }, {
        name,
        expireAfterSeconds,
        ...(status ? { partialFilterExpression: { status } } : {}),
      });
    }
  } catch (e) {
    console.warn(`[${piece}] retention of ${cls} not set: ${(e as Error).message}`);
  }
}
