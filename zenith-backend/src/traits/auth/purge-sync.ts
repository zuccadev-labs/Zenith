/**
 * Purge sync: Zenith's side of the accounts engine-auth deletes on its own.
 *
 * With `emailVerification.mode: grace` (engine-auth 0.1.15+), a new account that does not confirm its e-mail in time
 * is deleted by engine-auth's sweep and listed by `account/purged-since` for 30 days. This job polls that list and,
 * for each account, deletes what Zenith keeps about it:
 *
 * - its `_Session` rows (so its tokens stop at once);
 * - the `_Installation` rows whose `user` points to it;
 * - its memberships in every customer and the invitations it sent that are still pending (tenant piece);
 * - its `_User` row, through the CRUD as the server: `beforeDelete`/`afterDelete` on `_User` run and LiveQuery hears
 *   the delete, which closes the user's sockets on every replica.
 *
 * Every account in the list is cleaned the same way whatever its `reason` (`email_unverified` today; later ones such
 * as anonymous accounts' `anonymous_inactive` too); the audit line records it.
 *
 * Other objects the user owns stay (an app reacts in its `afterDelete` on `_User`). Every step is idempotent, so an
 * account seen twice (a lease that expired mid-page, a restart) is harmless.
 *
 * The cursor (`since`, `after`) lives in the hidden class `_AuthPurgeSync`, so it survives restarts and is shared by
 * every instance. A lease on that row, taken and renewed with conditional updates, lets one instance at a time walk
 * the list; the others skip the round.
 */
import type { PurgedAccount, PurgedApi } from "./account-client.ts";
import type { AuthCrud } from "./engine-auth.ts";

/** The hidden class of the cursor: one row, `name: "engine-auth"`. Master only (leading `_`). */
export const PURGE_SYNC_CLASS = "_AuthPurgeSync";
const NAME = "engine-auth";

/** What one account's cleanup removed; `user: false` when its `_User` was already gone. */
export interface PurgeCleanup {
  /** Whether the `_User` row was deleted. */
  user: boolean;
  /** `_Session` rows deleted. */
  sessions: number;
  /** `_Installation` rows deleted. */
  installations: number;
  /** Customer memberships removed (tenant piece). */
  memberships: number;
  /** Pending invitations the user sent that were removed. */
  invitations: number;
}

/** Options of {@link PurgeSync}. */
export interface PurgeSyncOptions {
  /** engine-auth's `account/purged-since` (an {@link AccountSocketClient}, or a fake in tests). */
  api: PurgedApi;
  /** The cursor's database (database-crud, with `updateIf`). */
  db: AuthCrud & { updateIf: NonNullable<AuthCrud["updateIf"]> };
  /** Deletes Zenith's side of one account ({@link forgetAccount}). Throws only when it should be retried. */
  forget: (userId: string, reason: string) => Promise<PurgeCleanup>;
  /** Between rounds. Default 3 minutes (engine-auth sweeps every 5). */
  intervalMs?: number;
  /** How long a round may hold the cursor before another instance takes it. Default 2 minutes. */
  leaseMs?: number;
  /** Accounts per page. Default 200. */
  pageSize?: number;
  /** Pages per round. Default 10. */
  maxPages?: number;
  /** Clock in milliseconds (default `Date.now`). */
  now?: () => number;
  /** Where problems are logged (default: `console.warn`). */
  log?: (msg: string) => void;
  /** One line per account cleaned: only its id and the reason. Default: a JSON line on stdout. */
  audit?: (entry: { userId: string; reason: string; outcome: "success" | "failure" }) => void;
}

type CursorRow = {
  objectId: string;
  since?: number;
  after?: string;
  lease?: string;
  leaseUntil?: number;
};

const defaultAudit = (e: { userId: string; reason: string; outcome: "success" | "failure" }) =>
  console.log(JSON.stringify({
    "@timestamp": new Date().toISOString(),
    "log.level": e.outcome === "success" ? "info" : "warn",
    "event.kind": "event",
    "event.category": "iam",
    "event.action": "zenith.account.purge",
    "event.dataset": "zenith.auth",
    "event.outcome": e.outcome,
    "user.id": e.userId,
    "zenith.reason": e.reason,
  }));

type Resolved = Required<PurgeSyncOptions>;

/**
 * The job that deletes Zenith's side of the accounts engine-auth purged: it walks
 * `account/purged-since` with a shared cursor and a lease, so one instance at a time does the work.
 *
 * @example
 * ```ts
 * import { AccountSocketClient, forgetAccount, PurgeSync } from "@zuccadev-labs/zenith";
 *
 * const sync = new PurgeSync({
 *   api: new AccountSocketClient("/run/engine-auth/account.sock"),
 *   db,
 *   forget: (userId) => forgetAccount(deps, userId),
 * });
 * sync.start();
 * // on shutdown:
 * sync.stop();
 * ```
 */
export class PurgeSync {
  readonly #o: Resolved;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<number> | null = null;
  #off = false;

  /**
   * Creates the job; it does nothing until {@link PurgeSync.start} or {@link PurgeSync.tick}.
   *
   * @param o The account API, the cursor's database, the cleanup and the timings.
   */
  constructor(o: PurgeSyncOptions) {
    this.#o = {
      intervalMs: 180_000,
      leaseMs: 120_000,
      pageSize: 200,
      maxPages: 10,
      now: Date.now,
      log: (m) => console.warn(`[engine-auth purge] ${m}`),
      audit: defaultAudit,
      ...o,
    } as Resolved;
  }

  /** Polls every `intervalMs` (the first round soon after start). The timer never keeps the process alive. */
  start(): void {
    if (this.#timer !== undefined) return;
    const run = () =>
      void this.tick().catch((e) => this.#o.log(`round failed: ${(e as Error)?.message ?? e}`));
    const timer = setInterval(run, this.#o.intervalMs);
    Deno.unrefTimer(timer as unknown as number);
    this.#timer = timer;
    const first = setTimeout(run, Math.min(10_000, this.#o.intervalMs));
    Deno.unrefTimer(first as unknown as number);
  }

  /** Stops polling; a round in progress finishes. */
  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** One round: how many accounts it cleaned (0 when another instance holds the cursor). */
  tick(): Promise<number> {
    if (this.#off) return Promise.resolve(0);
    // One round at a time in this instance.
    this.#running ??= this.#round().finally(() => (this.#running = null));
    return this.#running;
  }

  async #round(): Promise<number> {
    const o = this.#o;
    const row = await this.#cursorRow();
    const now = o.now();
    if (row.lease && (row.leaseUntil ?? 0) > now) return 0;
    const token = crypto.randomUUID();
    const held = await o.db.updateIf(PURGE_SYNC_CLASS, row.objectId, {
      lease: row.lease ?? "",
      leaseUntil: row.leaseUntil ?? 0,
    }, { lease: token, leaseUntil: now + o.leaseMs });
    if (!held) return 0;
    let since = row.since ?? 0;
    let after = row.after ?? "";
    let done = 0;
    try {
      for (let page = 0; page < o.maxPages; page++) {
        let answer: { accounts: PurgedAccount[]; next: unknown };
        try {
          answer = await o.api.purgedSince({ since, after, limit: o.pageSize });
        } catch (e) {
          if ((e as { code?: string })?.code === "unknown_operation") {
            this.#off = true;
            this.stop();
            o.log("engine-auth has no account/purged-since (needs 0.1.15): purge sync off");
            return done;
          }
          throw e;
        }
        const accounts = Array.isArray(answer?.accounts) ? answer.accounts : [];
        for (const a of accounts) {
          if (typeof a?.id !== "string" || !a.id) continue;
          const reason = typeof a.reason === "string" ? a.reason : "unknown";
          try {
            await o.forget(a.id, reason);
            o.audit({ userId: a.id, reason, outcome: "success" });
          } catch (e) {
            // Not past this one: the next round starts here again.
            o.audit({ userId: a.id, reason, outcome: "failure" });
            o.log(`cleanup of ${a.id} failed, retried next round: ${(e as Error)?.message ?? e}`);
            return done;
          }
          since = a.purgedAt;
          after = a.id;
          done++;
          // The cursor moves after each account, only while this instance still holds the lease.
          const kept = await o.db.updateIf(PURGE_SYNC_CLASS, row.objectId, { lease: token }, {
            since,
            after,
            leaseUntil: o.now() + o.leaseMs,
          });
          if (!kept) return done;
        }
        if (!answer.next || !accounts.length) break;
      }
      return done;
    } finally {
      await o.db.updateIf(PURGE_SYNC_CLASS, row.objectId, { lease: token }, {
        lease: "",
        leaseUntil: 0,
      })
        .catch(() => {});
    }
  }

  /** The cursor row, created on first use. Two instances creating it at once both settle on the oldest row. */
  async #cursorRow(): Promise<CursorRow> {
    const pick = async () => {
      const rows = await this.#o.db.find(PURGE_SYNC_CLASS, {
        where: { name: NAME },
        limit: 10,
      }) as CursorRow[];
      return rows.sort((a, b) => String(a.objectId).localeCompare(String(b.objectId)))[0];
    };
    const found = await pick();
    if (found) return found;
    await this.#o.db.insert(PURGE_SYNC_CLASS, {
      name: NAME,
      since: 0,
      after: "",
      lease: "",
      leaseUntil: 0,
    });
    const made = await pick();
    if (!made) throw new Error(`${PURGE_SYNC_CLASS}: the cursor row could not be created`);
    return made;
  }
}

/** The pieces {@link forgetAccount} goes through; the missing ones are skipped. */
export interface ForgetDeps {
  /** Deletes the user's `_Session` rows (engine-auth.ts `endUserSessions`). */
  endSessions(userId: string): Promise<number>;
  /** The CRUD (`crud` capability): reads and deletes as the server, triggers and LiveQuery included. */
  crud?: {
    listClass(
      className: string,
      query: Record<string, unknown>,
      ctx: unknown,
    ): Promise<{ results: { objectId?: unknown }[] }>;
    cloudDelete(
      className: string,
      objectId: string,
      caller: unknown,
      run?: unknown,
    ): Promise<unknown>;
  };
  /** The tenant piece, when it is on. */
  tenant?: { forgetUser?(userId: string): Promise<{ memberships: number; invitations: number }> };
}

const SERVER = { master: true, user: null };
const notFound = (e: unknown) => (e as { code?: number })?.code === 101;

/**
 * Deletes Zenith's side of an account engine-auth deleted: sessions, linked installations, memberships and pending
 * invitations it sent, then its `_User` through the CRUD (triggers and LiveQuery). Already gone is not an error.
 * `keepProfile`: the caller is already deleting the `_User`.
 */
export async function forgetAccount(
  deps: ForgetDeps,
  userId: string,
  keepProfile = false,
): Promise<PurgeCleanup> {
  const out: PurgeCleanup = {
    user: false,
    sessions: 0,
    installations: 0,
    memberships: 0,
    invitations: 0,
  };
  out.sessions = await deps.endSessions(userId);
  if (deps.crud) {
    let rows: { objectId?: unknown }[] = [];
    try {
      rows = (await deps.crud.listClass("_Installation", {
        where: { user: { __type: "Pointer", className: "_User", objectId: userId } },
        limit: 1000,
      }, { master: true })).results ?? [];
    } catch (e) {
      // No `_Installation` class yet: nothing to delete.
      if (!notFound(e) && !/class|schema/i.test(String((e as Error)?.message))) throw e;
    }
    for (const r of rows) {
      try {
        await deps.crud.cloudDelete("_Installation", String(r.objectId), SERVER, {});
        out.installations++;
      } catch (e) {
        if (!notFound(e)) throw e;
      }
    }
  }
  const t = await deps.tenant?.forgetUser?.(userId);
  if (t) Object.assign(out, t);
  if (deps.crud && !keepProfile) {
    try {
      await deps.crud.cloudDelete("_User", userId, SERVER, {});
      out.user = true;
    } catch (e) {
      if (!notFound(e)) throw e;
    }
  }
  return out;
}
