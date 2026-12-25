/**
 * Every object of a class in the order of their ids, page by page: for an export or a backup, which must cost the
 * memory of one page whatever the size of the class.
 */
// deno-lint-ignore no-explicit-any
type Doc = Record<string, any>;

const HEX_ID = /^[0-9a-f]{24}$/i;

/** What {@link idPages} reads through: `db`, or a database adapter with the same `find`. */
export interface PageSource {
  find(
    className: string,
    where: Doc,
    opts: { limit?: number; order?: string },
  ): Promise<Doc[]>;
}

/**
 * The pages of `className` that match `where`, from the first object after the id `after` (all of them without it).
 * Pages follow the last id instead of skipping, so an object written meanwhile moves none of the others.
 */
export async function* idPages(
  db: PageSource,
  className: string,
  where: Doc,
  pageSize: number,
  after = "",
): AsyncGenerator<Doc[]> {
  // MongoDB compares ids of one kind only: first the strings, then the hexadecimal ones (ObjectIds). A database
  // whose ids are all strings answers both in the first round, and the second finds nothing new.
  let sawHex = HEX_ID.test(after);
  for (const start of [after, "0".repeat(24)]) {
    if (start !== after && sawHex) return;
    for (let last = start;;) {
      const rows = await db.find(
        className,
        { $and: [where, { objectId: { $gt: last } }] },
        { limit: pageSize, order: "objectId" },
      );
      if (start !== after && rows.some((r) => !HEX_ID.test(String(r.objectId)))) return;
      sawHex ||= rows.some((r) => HEX_ID.test(String(r.objectId)));
      if (rows.length) yield rows;
      if (rows.length < pageSize) break;
      last = String(rows[rows.length - 1].objectId);
    }
  }
}
