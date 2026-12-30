/** What the server under test is: MongoDB, or one that speaks its protocol (FerretDB on PostgreSQL). */
import type { Db } from "mongodb";
import { makesCollections } from "../../src/adapters/database/mongo-support.ts";

/** Only MongoDB has capped collections; the plans of `explain` and the scores of `$text` are its own too. */
export const isMongo = (db: Db): Promise<boolean> =>
  makesCollections(db, { capped: true, size: 4096 }, (c) => !!c.options?.capped);
