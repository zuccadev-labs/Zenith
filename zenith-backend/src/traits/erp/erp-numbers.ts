/**
 * @module @zenith/traits/erp/erp-numbers
 *
 * The numbers of orders and invoices: consecutive in their series, without gaps or repeats, with any number of
 * replicas. There is no counter to fall out of step. The number is written with the document itself (the order when it
 * is created, the invoice when it is sent), it is always the highest of its series plus one, and a unique index on
 * `series, seq` lets only one writer have it: the others read again and take the next. A process that dies half way
 * has either written the document with its number or neither, so no number is lost.
 *
 * It needs unique indexes (MongoDB). On another database the numbers are what they were: a prefix and the time.
 */
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { ERP_ORDER_CLASS } from "./erp-migrations.ts";
import { conflict } from "./erp-stock.ts";

type Doc = Record<string, any>;

export const SERIES_CLASS = "ErpSeries";
/** What a series numbers, the class it is written in and the series a project starts with. */
export const SERIES_KINDS = {
  invoice: { className: "Invoice", name: "General", prefix: "INV-" },
  sale: { className: ERP_ORDER_CLASS, name: "General", prefix: "ORD-" },
  purchase: { className: ERP_ORDER_CLASS, name: "General", prefix: "PUR-" },
} as const;
export type SeriesKind = keyof typeof SERIES_KINDS;

export const SERIES_RULES: FieldRules = {
  name: { type: "string", max: 100 },
  prefix: { type: "string", max: 20 },
  start: { type: "number", integer: true, min: 1, max: 1e9 },
  digits: { type: "number", integer: true, min: 1, max: 10 },
  isDefault: { type: "boolean" },
};
/** What a series keeps for good once it has given a number. */
const FIXED = ["prefix", "start", "digits"];
/** How long a document waits for its turn when many are numbered at once. */
const PATIENCE_MS = 15_000;

const isDuplicate = (e: unknown) =>
  (e as { code?: unknown })?.code === 11000 ||
  /\bE11000\b/.test(String((e as Error)?.message ?? ""));

/** What a document is numbered with. Without a series, its number is only a text. */
export interface Numbered {
  number: string;
  series?: string;
  seq?: number;
}

export const numberOf = (s: Doc, seq: number): string =>
  `${s.prefix}${String(seq).padStart(s.digits, "0")}`;

export function erpNumbers(db: any, create: (cls: string, doc: Doc) => Promise<Doc>) {
  const consecutive = (): boolean => db.supports?.("createIndex") === true;

  /** The unique indexes come before the first number: without them two replicas could give the same one. */
  let indexed: Promise<void> | undefined;
  const ready = () =>
    indexed ??= (async () => {
      const own = { unique: true, partialFilterExpression: { seq: { $exists: true } } };
      await db.createIndex("Invoice", { series: 1, seq: 1 }, own);
      await db.createIndex(ERP_ORDER_CLASS, { series: 1, seq: 1 }, own);
      await db.createIndex(SERIES_CLASS, { kind: 1, prefix: 1 }, { unique: true });
      await db.createIndex("Invoice", { number: 1 }, {});
      await db.createIndex(ERP_ORDER_CLASS, { number: 1 }, {});
    })().catch((e) => {
      indexed = undefined;
      throw e;
    });

  const lastOf = async (s: Doc): Promise<number | undefined> => {
    const { className } = SERIES_KINDS[s.kind as SeriesKind];
    const [last] = await db.find(className, { series: s.objectId, seq: { $exists: true } }, {
      order: "-seq",
      limit: 1,
    });
    return last?.seq;
  };

  /** The series new documents of a kind take: the one marked last, or the first a project has. */
  const current = async (kind: SeriesKind): Promise<Doc> => {
    const chosen = async () =>
      (await db.find(SERIES_CLASS, { kind, isDefault: true }, { order: "-updatedAt", limit: 1 }))[
        0
      ];
    const found = await chosen();
    if (found) return found;
    const { name, prefix } = SERIES_KINDS[kind];
    try {
      return await create(SERIES_CLASS, {
        kind,
        name,
        prefix,
        start: 1,
        digits: 5,
        isDefault: true,
      });
    } catch (e) {
      const other = isDuplicate(e) ? await chosen() : undefined; // another replica made it
      if (!other) throw e;
      return other;
    }
  };

  /** One at a time in this process, by series: only the replicas compete for a number, not every request. */
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <T>(series: string, fn: () => Promise<T>): Promise<T> => {
    const mine = (turns.get(series) ?? Promise.resolve()).then(fn, fn);
    turns.set(series, mine);
    const done = () => void (turns.get(series) === mine && turns.delete(series));
    mine.then(done, done);
    return mine;
  };

  /**
   * Runs `write` with the next number of the series. `write` stores the document with it, in one step, and answers
   * nothing when the document was no longer as expected (then no number is used).
   */
  const take = async <T>(
    kind: SeriesKind,
    write: (n: Numbered) => Promise<T>,
    seriesId?: string,
  ): Promise<T> => {
    if (!consecutive()) {
      return await write({ number: `${SERIES_KINDS[kind].prefix}${Date.now()}` });
    }
    await ready();
    let series = seriesId ? await db.read(SERIES_CLASS, seriesId) : await current(kind);
    if (!series || series.kind !== kind) throw ZenithErrors.notFound(SERIES_CLASS, seriesId ?? "");
    if (!series.used) {
      // From here its prefix and its start cannot change: `update` asks for a series not used yet.
      await db.updateIf(SERIES_CLASS, series.objectId, {}, { used: true });
      series = await db.read(SERIES_CLASS, series.objectId);
    }
    return await inTurn(series.objectId, () => next(series, write));
  };
  const next = async <T>(series: Doc, write: (n: Numbered) => Promise<T>): Promise<T> => {
    const { className } = SERIES_KINDS[series.kind as SeriesKind];
    for (const until = Date.now() + PATIENCE_MS; Date.now() < until;) {
      const last = await lastOf(series);
      const seq = last === undefined ? series.start : last + 1;
      const number = numberOf(series, seq);
      const twin = await db.findOne(className, { number });
      if (twin && !(twin.series === series.objectId && twin.seq === seq)) {
        throw conflict(
          `Another document already has the number ${number}: use another series.`,
          "number_taken",
          { number },
        );
      }
      if (!twin) {
        try {
          return await write({ number, series: series.objectId, seq });
        } catch (e) {
          if (!isDuplicate(e)) throw e;
        }
      }
      // Somebody took it: the next one, after a moment so that not all of them ask at once.
      await new Promise((r) => setTimeout(r, Math.random() * 20));
    }
    throw conflict(
      "Too many documents are being numbered at once: try again.",
      "changed_meanwhile",
    );
  };

  const shown = async (s: Doc): Promise<Doc> => {
    const last = await lastOf(s);
    return {
      ...s,
      used: s.used === true,
      ...(last === undefined ? {} : { last: numberOf(s, last) }),
      next: numberOf(s, last === undefined ? s.start : last + 1),
    };
  };

  const checked = (body: Doc, needed: string[]): Doc => {
    const data = pickFields(body, SERIES_RULES, needed);
    if (data.name !== undefined && !data.name.trim()) {
      throw ZenithErrors.validationFailed("name is required.");
    }
    // Ending in a letter or a sign, two series never write the same number: 2027 + 1 is also 202 + 71.
    if (data.prefix !== undefined && !/^(?:[\p{L}\p{N}/_. -]*[\p{L}/_.-])?$/u.test(data.prefix)) {
      throw ZenithErrors.validationFailed(
        "prefix takes letters, numbers and / _ . - and does not end in a number or a space.",
      );
    }
    if (data.isDefault === false) {
      throw ZenithErrors.validationFailed("isDefault: mark the other series instead.");
    }
    return data;
  };

  /** The last one marked is the one in use; the others lose the mark after. */
  const only = async (s: Doc) => {
    for (const other of await db.find(SERIES_CLASS, { kind: s.kind, isDefault: true })) {
      if (other.objectId !== s.objectId) {
        await db.updateIf(SERIES_CLASS, other.objectId, {}, { isDefault: false });
      }
    }
  };
  const taken = (e: unknown): never => {
    throw isDuplicate(e)
      ? new ZenithError(
        ZenithErrorCode.DUPLICATE_VALUE,
        "Another series of the same kind has this prefix.",
        400,
        { reason: "prefix_taken" },
      )
      : e;
  };
  const needsIndexes = () => {
    if (!consecutive()) throw ZenithErrors.invalidRequest("Series need MongoDB.");
  };

  return {
    take,
    series: {
      list: async (): Promise<Doc> => {
        if (!consecutive()) return { results: [], consecutive: false };
        await ready();
        for (const kind of Object.keys(SERIES_KINDS)) await current(kind as SeriesKind);
        const all = await db.find(SERIES_CLASS, {}, { order: "kind,createdAt", limit: 200 });
        return { results: await Promise.all(all.map(shown)), consecutive: true };
      },
      create: async (body: Doc): Promise<Doc> => {
        needsIndexes();
        await ready();
        const { kind, ...rest } = body ?? {};
        if (!Object.hasOwn(SERIES_KINDS, String(kind))) {
          throw ZenithErrors.validationFailed(
            `kind must be one of ${Object.keys(SERIES_KINDS).join(", ")}.`,
          );
        }
        const data = checked(rest, ["name", "prefix"]);
        await current(kind);
        const made = await create(SERIES_CLASS, {
          start: 1,
          digits: 5,
          isDefault: false,
          ...data,
          kind,
          ACL: {},
        }).catch(taken) as Doc;
        if (made.isDefault) await only(made);
        return await shown(made);
      },
      update: async (id: string, body: Doc): Promise<{ before: Doc; after: Doc }> => {
        needsIndexes();
        await ready();
        const before = await db.read(SERIES_CLASS, id);
        if (!before) throw ZenithErrors.notFound(SERIES_CLASS, id);
        const data = checked(body, []);
        const fixed = FIXED.some((k) => data[k] !== undefined && data[k] !== before[k]);
        const done = await db.updateIf(SERIES_CLASS, id, fixed ? { used: null } : {}, data)
          .catch(taken);
        if (!done) {
          throw conflict(
            "This series has already given a number: its prefix, start and digits stay. Make another one.",
            "series_used",
          );
        }
        const after = await db.read(SERIES_CLASS, id);
        if (data.isDefault) await only(after);
        return { before, after: await shown(after) };
      },
    },
  };
}
