/**
 * @module @zenith/traits/rest/idempotency
 *
 * Writes that carry a request id (`Zen-Request-Id`, or Parse's `X-Parse-Request-Id`) run once: a client that did not
 * get the answer sends the same request again, and the second one writes nothing.
 *
 * - The repeat answers 159 (`Duplicate request`), as Parse Server does, plus `result`: the `objectId`, `createdAt` and
 *   `updatedAt` of the first write, so the client learns what the lost answer said. Nothing else of the object is kept.
 * - While the first one still runs, the repeat is a 409 with code 159, `pending: true` and `Retry-After`.
 * - A write that failed is forgotten, so the same request may be sent again.
 *
 * One row of `_IdempotencyRequest` per request, shared by the replicas; its key hashes who calls, the method, the path
 * and the id, so nobody learns about a request of someone else by repeating its id. A new object gets the `objectId`
 * its key gives: if the server stopped after writing it and before noting it, the repeat finds it instead of creating a
 * twin. An update cut off at that same point runs again once its lease ends.
 */
import { sha256Hex } from "../../core/crypto.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { dateOf, type DeliveryDb, ensureTtlIndex, live } from "../../security/inbound-replay.ts";
import type { ZenithPrincipal } from "../../core/types.ts";

export const IDEMPOTENCY_CLASS = "_IdempotencyRequest";
/** How long a request id is remembered by default, 30 days: a device may stay that long without a connection. */
export const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 30 * 24 * 60 * 60;
/** How long a request may run before a repeat takes it for lost. */
export const IDEMPOTENCY_LEASE_MS = 120_000;

const REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/;

type Row = Record<string, unknown>;

/** The request id of a write, or undefined. A malformed one is refused: running it as if it had none would lie. */
export function requestIdOf(req: Request): string | undefined {
  const id = req.headers.get("Zen-Request-Id") ?? req.headers.get("X-Parse-Request-Id");
  if (!id) return undefined;
  if (!REQUEST_ID.test(id)) {
    throw ZenithErrors.invalidQuery("Zen-Request-Id: 8 to 128 letters, digits, - or _.");
  }
  return id;
}

/** Who a request id belongs to. */
export function idempotencyCaller(
  ctx: { principal?: ZenithPrincipal; tenantId?: unknown; auth?: { userId?: string } } | undefined,
): string {
  const p = ctx?.principal as Row | undefined;
  const who = p?.userId ?? p?.keyId ?? ctx?.auth?.userId ?? "";
  return JSON.stringify([p?.kind ?? "", who, ctx?.tenantId ?? ""]);
}

export interface OnceOptions {
  /** Who calls, the method and the path. */
  scope: string;
  requestId: string;
  ttlSeconds?: number;
  /** The clock, in milliseconds (tests). */
  now?: () => number;
  /** For a new object: what is stored under the `objectId` the request gives it, or null. */
  stored?: (objectId: string) => Promise<Row | null>;
  /** What a repeat is told of the first answer (by default, its `objectId` and dates). */
  note?: (answer: unknown) => Row;
  /** How long it may run before a repeat takes it for lost. As long as the row: a repeat never runs it again. */
  leaseMs?: number;
}

const resultOf = (o: unknown): Row => {
  const from = (o ?? {}) as Row;
  return Object.fromEntries(
    ["objectId", "createdAt", "updatedAt"].filter((k) => from[k] !== undefined).map((
      k,
    ) => [k, from[k]]),
  );
};

const duplicate = (result: unknown) =>
  new ZenithError(ZenithErrorCode.DUPLICATE_REQUEST, "Duplicate request", 400, {
    result: result ?? {},
  });

const running = () =>
  new ZenithError(ZenithErrorCode.DUPLICATE_REQUEST, "Duplicate request", 409, { pending: true });

/**
 * Runs `write` the first time and answers what it returns; throws 159 for a repeat. `write` gets the `objectId` a new
 * object must take.
 */
export async function onceRequest<T>(
  db: DeliveryDb,
  opts: OnceOptions,
  write: (newObjectId: string) => Promise<T>,
): Promise<T> {
  const now = opts.now ?? Date.now;
  const hash = await sha256Hex(`${opts.scope}\0${opts.requestId}`);
  const key = hash.slice(0, 32);
  const newObjectId = hash.slice(32, 56);
  const claim = crypto.randomUUID();
  const claimed = () => ({
    claim,
    state: "running",
    lease: now() + (opts.leaseMs ?? IDEMPOTENCY_LEASE_MS),
    expiresAt: dateOf(now() + (opts.ttlSeconds ?? DEFAULT_IDEMPOTENCY_TTL_SECONDS) * 1000),
  });
  const finish = (result: Row) =>
    db.updateIf
      ? db.updateIf(IDEMPOTENCY_CLASS, key, { claim }, { state: "done", result })
      : Promise.resolve();
  ensureTtlIndex(db, IDEMPOTENCY_CLASS);

  /** Another request holds the row: refuses this one, or takes over what a stopped server left. */
  const meet = async (row: Row) => {
    if (row.state === "done" && live(row, now())) throw duplicate(row.result);
    if (row.state !== "done" && Number(row.lease) > now()) throw running();
    if (!db.updateIf) throw running();
    if (!await db.updateIf(IDEMPOTENCY_CLASS, key, { claim: row.claim }, claimed())) {
      throw running();
    }
    await alreadyThere();
  };
  /** The new object of this request exists: notes it and answers the repeat. */
  const alreadyThere = async () => {
    const object = await opts.stored?.(newObjectId);
    if (!object) return;
    await finish(resultOf(object));
    throw duplicate(resultOf(object));
  };

  const row = await db.read(IDEMPOTENCY_CLASS, key);
  if (row) await meet(row);
  else {
    try {
      await db.create(IDEMPOTENCY_CLASS, { objectId: key, ...claimed() });
    } catch (e) {
      // The same request got there first, between the read and the insert.
      const first = await db.read(IDEMPOTENCY_CLASS, key);
      if (!first) throw e;
      await meet(first);
    }
  }

  let answer: T;
  try {
    answer = await write(newObjectId);
  } catch (e) {
    // The write may have reached the database before it failed (a relation after a new object).
    const object = await opts.stored?.(newObjectId).catch(() => null);
    await (object ? finish(resultOf(object)) : release(db, key, claim)).catch((r) =>
      console.warn(`[idempotency] a failed request was not released: ${(r as Error).message}`)
    );
    // The object was there before: a repeat that arrives after its row expired.
    if (object && (e as { code?: unknown }).code === ZenithErrorCode.DUPLICATE_VALUE) {
      throw duplicate(resultOf(object));
    }
    throw e;
  }
  // The write is done whatever happens to its note: the caller gets its answer.
  await Promise.resolve(finish((opts.note ?? resultOf)(answer))).catch((e) =>
    console.warn(`[idempotency] a request was not noted as done: ${(e as Error).message}`)
  );
  return answer;
}

async function release(db: DeliveryDb, key: string, claim: string): Promise<void> {
  if (db.deleteIf && (!db.supports || db.supports("deleteIf"))) {
    await db.deleteIf(IDEMPOTENCY_CLASS, key, { claim });
  } else await db.delete(IDEMPOTENCY_CLASS, { objectId: key, claim });
}
