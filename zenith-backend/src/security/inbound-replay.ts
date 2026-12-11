/**
 * @module @zenith/security/inbound-replay
 *
 * Replay protection for inbound requests (webhooks). A valid signature proves who sent a body, not that it is the
 * first time it arrives: whoever captured one delivery can send it again. Two checks close that:
 *
 * - **A delivery is accepted once.** {@link claimDelivery} records the sender's delivery id (GitHub's
 *   `X-GitHub-Delivery`, Gitea's `X-Gitea-Delivery`, a `webhook-id`) and answers `false` when it was already
 *   claimed within its time to live. The record lives in the app's database (`_InboundDelivery`, one row per
 *   delivery with a fixed `objectId`), so replicas share it and two that claim at once cannot both win: the second
 *   insert of the same id fails.
 * - **A timestamp is recent.** {@link withinTolerance}, for senders that sign a timestamp (Stripe, Slack, Standard
 *   Webhooks): older or newer than the tolerance is refused, so a delivery cannot be replayed after its record
 *   expired.
 */
import { sha256Hex } from "../core/crypto.ts";

export const INBOUND_DELIVERY_CLASS = "_InboundDelivery";
/** How long a claimed delivery is remembered by default: one day. */
export const DEFAULT_DELIVERY_TTL_SECONDS = 24 * 60 * 60;
/** The longest a delivery is remembered: 30 days. */
export const MAX_DELIVERY_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Where claims are kept. The engine's `db` layer (create/read/delete/find) is one. */
export interface DeliveryDb {
  read(cls: string, objectId: string): Promise<Record<string, unknown> | null>;
  create(cls: string, data: Record<string, unknown>): Promise<unknown>;
  delete(cls: string, filter: string | Record<string, unknown>): Promise<unknown>;
  find?(
    cls: string,
    where: Record<string, unknown>,
    opts?: { limit?: number },
  ): Promise<Array<Record<string, unknown>>>;
}

export interface ClaimOptions {
  /** Seconds the claim is remembered. Default one day, at most 30 days. */
  ttlSeconds?: number;
  /** The clock, in milliseconds (tests). */
  now?: number;
}

const SCOPE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/**
 * `true` the first time `deliveryId` arrives for `scope` (a micro-app and its integration: `support:github`),
 * `false` when it was already claimed and has not expired. Fails closed: a database error throws.
 */
export async function claimDelivery(
  db: DeliveryDb,
  scope: string,
  deliveryId: string,
  opts: ClaimOptions = {},
): Promise<boolean> {
  if (typeof scope !== "string" || !SCOPE.test(scope)) {
    throw new TypeError("claimDelivery: scope: letters, digits, _, ., : and - (up to 128).");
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
  const now = opts.now ?? Date.now();
  // A fixed id per scope and delivery: the database refuses a second insert of it.
  const id = (await sha256Hex(`${scope}\0${deliveryId}`)).slice(0, 32);
  const existing = await db.read(INBOUND_DELIVERY_CLASS, id);
  if (existing) {
    if (Date.parse(String(existing.expiresAt)) > now) return false;
    await db.delete(INBOUND_DELIVERY_CLASS, id);
  }
  try {
    await db.create(INBOUND_DELIVERY_CLASS, {
      objectId: id,
      scope,
      expiresAt: new Date(now + ttl * 1000).toISOString(),
    });
  } catch {
    // Another replica claimed it between the read and the insert (duplicate key).
    if (await db.read(INBOUND_DELIVERY_CLASS, id)) return false;
    throw new Error("claimDelivery: the delivery could not be recorded.");
  }
  // Now and then, drop expired claims so the class does not grow without end.
  if (db.find && Math.random() < 0.01) void purgeExpired(db, now).catch(() => {});
  return true;
}

async function purgeExpired(db: DeliveryDb, now: number): Promise<void> {
  const old = await db.find!(
    INBOUND_DELIVERY_CLASS,
    { expiresAt: { $lt: new Date(now).toISOString() } },
    { limit: 500 },
  );
  for (const row of old) {
    if (typeof row.objectId === "string") await db.delete(INBOUND_DELIVERY_CLASS, row.objectId);
  }
}

/**
 * Whether a signed timestamp is within `toleranceSeconds` (default 300) of now, either way. Takes Unix seconds,
 * Unix milliseconds or an ISO date; anything else is `false`.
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
