/**
 * @module @zenith/security/inbound-replay
 *
 * Delivery records for inbound requests (webhooks). A valid signature proves who sent a body, not that it is the
 * first time it arrives. What these helpers stop depends on what the sender signs:
 *
 * - **A signed delivery id and timestamp** (Standard Webhooks: `webhook-id` and `webhook-timestamp` are part of the
 *   signed content; Stripe and Slack sign a timestamp, and Stripe's event id is in the signed body): check the
 *   timestamp with {@link withinTolerance} and claim the id with {@link claimDelivery}. A replay is refused: within
 *   the tolerance by the claim, after it by the timestamp.
 * - **An unsigned delivery id** (GitHub's `X-GitHub-Delivery`, Gitea's `X-Gitea-Delivery`, Shopify's
 *   `X-Shopify-Webhook-Id`): whoever captured a delivery can resend it with a fresh id. Claiming the id only stops
 *   the sender's own retries from doing the work twice; it is not replay protection.
 *
 * A claim is one row of `_InboundDelivery` with a fixed `objectId` (a hash of scope and id), so replicas share it and
 * a second insert of the same id fails. Each claim carries a random token: an expired claim is taken over with a
 * conditional update on that token, so two replicas reclaiming it cannot both win, and only the claim's owner can
 * release it. `expiresAt` is a date with a TTL index where the database has one (MongoDB); elsewhere expired rows are
 * purged now and then.
 */
import { sha256Hex } from "../core/crypto.ts";
import { ZenithError, ZenithErrorCode } from "../core/errors.ts";

export const INBOUND_DELIVERY_CLASS = "_InboundDelivery";
/** How long a claimed delivery is remembered by default: one day. */
export const DEFAULT_DELIVERY_TTL_SECONDS = 24 * 60 * 60;
/** The longest a delivery is remembered: 30 days. */
export const MAX_DELIVERY_TTL_SECONDS = 30 * 24 * 60 * 60;

type Row = Record<string, unknown>;

/** Where claims are kept. The engine's `db` layer is one. */
export interface DeliveryDb {
  read(cls: string, objectId: string): Promise<Row | null>;
  create(cls: string, data: Row): Promise<unknown>;
  delete(cls: string, filter: string | Row): Promise<unknown>;
  /** Atomic update when `conditions` hold; null when they did not. Without it, an expired claim is not reused. */
  updateIf?(cls: string, objectId: string, conditions: Row, data: Row): Promise<unknown>;
  /** Atomic delete when `conditions` hold. Without it, release reads then deletes. */
  deleteIf?(cls: string, objectId: string, conditions: Row): Promise<boolean>;
  supports?(name: string): boolean;
  find?(cls: string, where: Row, opts?: { limit?: number }): Promise<Row[]>;
  createIndex?(
    cls: string,
    spec: Record<string, 1 | -1>,
    opts?: { name?: string; expireAfterSeconds?: number },
  ): Promise<unknown>;
}

export interface ClaimOptions {
  /** Seconds the claim is remembered. Default one day, at most 30 days. */
  ttlSeconds?: number;
  /** The clock, in milliseconds (tests). */
  now?: number;
}

/** A won claim. `release()` gives the delivery back, so the sender's retry can do the work after a failure. */
export interface DeliveryClaim {
  release(): Promise<void>;
  /** Keeps it `ttlSeconds` more from now. False when it is no longer ours. */
  renew(ttlSeconds: number): Promise<boolean>;
}

const canIndex = (db: DeliveryDb) =>
  typeof db.createIndex === "function" &&
  (typeof db.supports !== "function" || db.supports("createIndex"));

/** The index that drops the rows of `cls` once their `expiresAt` passes, created once per database. */
const indexed = new WeakMap<DeliveryDb, Set<string>>();
export function ensureTtlIndex(db: DeliveryDb, cls: string = INBOUND_DELIVERY_CLASS): void {
  const done = indexed.get(db) ?? new Set();
  if (done.has(cls) || !canIndex(db)) return;
  indexed.set(db, done.add(cls));
  void Promise.resolve(
    db.createIndex!(cls, { expiresAt: 1 }, {
      name: "expiresAt_ttl",
      expireAfterSeconds: 0,
    }).catch((e) => {
      console.warn(
        `[inbound] TTL index on ${cls} not created: ${(e as Error).message}`,
      );
    }),
  );
}

export const dateOf = (ms: number) => ({ __type: "Date", iso: new Date(ms).toISOString() });

function msOf(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  if (v && typeof v === "object" && typeof (v as { iso?: unknown }).iso === "string") {
    return Date.parse((v as { iso: string }).iso);
  }
  return typeof v === "string" ? Date.parse(v) : NaN;
}

/** Unexpired: a row whose date cannot be read counts as unexpired (fail closed). */
export const live = (row: Row, now: number) => {
  const t = msOf(row.expiresAt);
  return Number.isNaN(t) || t > now;
};

/**
 * Claims `deliveryId` within `scope`: a claim the first time, null when it was already claimed and has not expired.
 * Fails closed: a database error throws. `scope` should name the app, the customer and the integration, so one
 * customer cannot claim another's ids first (`Zen.Crypto.claimDelivery` builds it from the request).
 */
export async function claimDelivery(
  db: DeliveryDb,
  scope: string,
  deliveryId: string,
  opts: ClaimOptions = {},
): Promise<DeliveryClaim | null> {
  if (typeof scope !== "string" || !scope || scope.length > 1024) {
    throw new TypeError(
      "claimDelivery: scope must be a non-empty string of up to 1024 characters.",
    );
  }
  if (typeof deliveryId !== "string" || !deliveryId || deliveryId.length > 256) {
    throw new TypeError(
      "claimDelivery: deliveryId must be a non-empty string of up to 256 characters.",
    );
  }
  const ttl = opts.ttlSeconds ?? DEFAULT_DELIVERY_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > MAX_DELIVERY_TTL_SECONDS) {
    throw new TypeError(`claimDelivery: ttlSeconds must be 1 to ${MAX_DELIVERY_TTL_SECONDS}.`);
  }
  ensureTtlIndex(db);
  const now = opts.now ?? Date.now();
  const id = (await sha256Hex(`${scope}\0${deliveryId}`)).slice(0, 32);
  const claim = crypto.randomUUID();
  const record = { claim, expiresAt: dateOf(now + ttl * 1000) };
  const won: DeliveryClaim = {
    release: async () => {
      // Only this claim: a later owner of the same id keeps theirs. Atomic where the database can.
      if (
        typeof db.deleteIf === "function" &&
        (typeof db.supports !== "function" || db.supports("deleteIf"))
      ) {
        await db.deleteIf(INBOUND_DELIVERY_CLASS, id, { claim });
      } else await db.delete(INBOUND_DELIVERY_CLASS, { objectId: id, claim });
    },
    renew: async (seconds) =>
      !!await db.updateIf?.(INBOUND_DELIVERY_CLASS, id, { claim }, {
        expiresAt: dateOf(Date.now() + seconds * 1000),
      }),
  };
  /** Takes over an expired claim, atomically: only the replica whose condition still holds wins. */
  const takeOver = async (row: Row): Promise<DeliveryClaim | null> => {
    if (live(row, now)) return null;
    if (typeof db.updateIf !== "function") {
      throw new Error("claimDelivery: this database cannot take over an expired claim atomically.");
    }
    const updated = await db.updateIf(
      INBOUND_DELIVERY_CLASS,
      id,
      { claim: row.claim ?? null },
      record,
    );
    return updated ? won : null;
  };

  for (let attempt = 0;; attempt++) {
    const existing = await db.read(INBOUND_DELIVERY_CLASS, id);
    if (existing) return await takeOver(existing);
    try {
      await db.create(INBOUND_DELIVERY_CLASS, { objectId: id, scope, ...record });
      break;
    } catch (e) {
      // Another replica inserted it between the read and the insert (duplicate key): the next turn sees its claim, or
      // that it has already released it, and then it is free again.
      if (attempt === 4) {
        throw new Error("claimDelivery: the delivery could not be recorded.", { cause: e });
      }
    }
  }
  // Without a TTL index, drop expired claims now and then so the class does not grow without end.
  if (!canIndex(db) && db.find && Math.random() < 0.01) {
    void purgeExpired(db, now).catch(() => {});
  }
  return won;
}

/**
 * Runs `fn` once per delivery: `{ first: false }` when the delivery was already claimed, otherwise its result. If
 * `fn` throws, the claim is released before the error goes on, so the sender's retry is not lost.
 */
export async function onceDelivery<T>(
  db: DeliveryDb,
  scope: string,
  deliveryId: string,
  fn: () => T | Promise<T>,
  opts: ClaimOptions = {},
): Promise<{ first: true; result: T } | { first: false }> {
  const claim = await claimDelivery(db, scope, deliveryId, opts);
  if (!claim) return { first: false };
  try {
    return { first: true, result: await fn() };
  } catch (e) {
    await claim.release().catch((r) => {
      console.warn(`[inbound] a failed delivery's claim was not released: ${(r as Error).message}`);
    });
    throw e;
  }
}

/**
 * Runs `fn` while no other replica runs one with the same `scope` and `id`: `{ ran: false }` when one does. The claim is
 * renewed as long as `fn` runs and released when it ends, so the turn of a process that died is free after
 * `ttlSeconds`. `lost()` says whether the claim is no longer ours (the database did not answer in all that time).
 */
export async function whileClaimed<T>(
  db: DeliveryDb,
  scope: string,
  id: string,
  ttlSeconds: number,
  fn: (lost: () => boolean) => T | Promise<T>,
): Promise<{ ran: true; result: T } | { ran: false }> {
  const claim = await claimDelivery(db, scope, id, { ttlSeconds });
  if (!claim) return { ran: false };
  let until = Date.now() + ttlSeconds * 1000;
  let taken = false;
  const timer = setInterval(() => {
    const at = Date.now();
    claim.renew(ttlSeconds).then((ours) => {
      if (ours) until = at + ttlSeconds * 1000;
      else taken = true;
    }).catch((e) => console.warn(`[claim] ${scope}: not renewed: ${(e as Error).message}`));
  }, ttlSeconds * 1000 / 3);
  try {
    return { ran: true, result: await fn(() => taken || Date.now() > until) };
  } finally {
    clearInterval(timer);
    // Not released, it lapses by itself: how `fn` ended matters more.
    await claim.release().catch((e) =>
      console.warn(`[claim] ${scope}: not released: ${(e as Error).message}`)
    );
  }
}

/** Runs `fn` alone for its `scope`, on any replica, after waiting up to two seconds for its turn; 409 `busy` past that. */
export async function inTurn<T>(
  db: DeliveryDb,
  scope: string,
  busy: string,
  fn: () => Promise<T>,
): Promise<T> {
  for (let i = 0; i < 20; i++) {
    const turn = await whileClaimed(db, scope, "write", 30, fn);
    if (turn.ran) return turn.result;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new ZenithError(ZenithErrorCode.DUPLICATE_VALUE, busy, 409);
}

async function purgeExpired(db: DeliveryDb, now: number): Promise<void> {
  const old = await db.find!(
    INBOUND_DELIVERY_CLASS,
    { expiresAt: { $lt: dateOf(now) } },
    { limit: 500 },
  );
  for (const row of old) {
    if (typeof row.objectId === "string") await db.delete(INBOUND_DELIVERY_CLASS, row.objectId);
  }
}

/**
 * Whether a signed timestamp is within `toleranceSeconds` (default 300) of now, either way. Takes Unix seconds,
 * Unix milliseconds or an ISO date; anything else is `false`. Only worth it when the sender signs the timestamp.
 */
export function withinTolerance(
  timestamp: number | string | null | undefined,
  toleranceSeconds = 300,
  now: number = Date.now(),
): boolean {
  let ms: number;
  if (typeof timestamp === "number") ms = timestamp;
  else if (typeof timestamp === "string" && /^\d+$/.test(timestamp.trim())) {
    ms = Number(timestamp.trim());
  } else if (typeof timestamp === "string" && timestamp.trim()) ms = Date.parse(timestamp);
  else return false;
  if (!Number.isFinite(ms)) return false;
  // Seconds until the year 5138; milliseconds after.
  if (Math.abs(ms) < 1e11) ms *= 1000;
  return Math.abs(now - ms) <= toleranceSeconds * 1000;
}
