/**
 * Working without a connection, as Parse's local datastore: pin objects and query them on the device, write with
 * `saveEventually`, and read a query from what is stored while the network answers.
 *
 * - **Writes** wait in a queue on the device, survive a reload and go out in order, one tab at a time. Each carries a
 *   request id (`Zen-Request-Id`): repeating one whose answer was lost writes nothing.
 * - **New objects** have a local id until the server gives theirs; pointers to them are resolved when they are sent.
 * - **Every user has a store of their own** on the device, erased when they sign out.
 */
import { Zenith } from "../core/Zenith.js";
import { ZenithError, ZenithErrorCode } from "../core/ZenithError.js";
import { uuid } from "../core/uuid.js";
import { LiveQueryClient, type ZenithLiveQuerySubscription } from "../livequery/livequery.js";
import { ZenithObject } from "../objects/ZenithObject.js";
import type { ZenithQuery } from "../objects/ZenithQuery.js";
import { ZenithUser } from "../objects/ZenithUser.js";
import { RESTController } from "../rest/RESTController.js";
import { applyFields, matches, sortBy } from "./match.js";
import { defaultOfflineStore, type OfflineChanges, type OfflineEntries, type OfflineStore } from "./stores.js";

type Doc = Record<string, any>;

/** A write that waits, or that the server refused (`error`). */
export interface ZenithPendingWrite {
  /** Also the request id the server gets. Pass it to `retry()` or `discard()`. */
  id: string;
  kind: "create" | "update" | "delete";
  className: string;
  /** The object's id; for one the server has not created yet, its local id. */
  target: string;
  /** What it saves: values, and Parse operations such as `Increment`. */
  fields?: Doc;
  /** The `updatedAt` of the version it was made over. */
  base?: string;
  /** The customer it was made for (`Zenith.setTenant`). */
  tenantId?: string;
  /** When it was asked for, in milliseconds. */
  at: number;
  /** Answers with an unexpected server error so far. */
  attempts?: number;
  /** Why the server refused it for good. It stays until `retry()` or `discard()`. */
  error?: { code: number; message: string };
}

/** A write that met a newer version on the server. */
export interface ZenithConflict {
  write: ZenithPendingWrite;
  /** The object as it is on the server now. */
  server: ZenithObject;
}

/**
 * What to do when the object changed on the server since the version the write was made over:
 *
 * - `"client"` (default): apply the write anyway. Only its fields change, so the last one to write a field wins.
 * - `"server"`: leave the server's version and forget the write.
 * - a function that looks at both and answers either, or the fields to save instead.
 */
export type ZenithConflictPolicy =
  | "client"
  | "server"
  | ((conflict: ZenithConflict) => "client" | "server" | Doc | Promise<"client" | "server" | Doc>);

export interface ZenithOfflineOptions {
  /** IndexedDB in a browser and memory elsewhere, unless you say so. In React Native: `AsyncStorageOfflineStore`. */
  store?: OfflineStore;
  /** What to do with a newer version on the server. Default `"client"`. */
  conflict?: ZenithConflictPolicy;
  /** How many queries `find()` keeps, the most recent ones. Default 100. */
  maxQueries?: number;
}

export interface ZenithOfflineEvents {
  /** Something stored changed, here or in another tab: read again. */
  change: void;
  /** The server applied a write. `objectId` is the object's, also for a new one. */
  sent: { write: ZenithPendingWrite; objectId: string };
  /** The server refused a write for good. */
  failed: ZenithPendingWrite;
  /** A write met a newer version and was dropped for it (`"server"`). */
  overruled: ZenithConflict;
}

interface Who {
  /** The prefix of everything this user has stored. */
  scope: string;
  user: ZenithUser | null;
  epoch: number;
}
/** A write on its way to the queue, with the object it comes from and the fields that changed (their operations). */
interface Queued {
  write: ZenithPendingWrite;
  object: ZenithObject;
  changes: Doc;
}
interface Row {
  data: Doc;
  pins: string[];
}

const DEFAULT_PIN = "_default";
/** Without Web Locks, how long a tab may send without saying it still does. */
const LEASE_MS = 15_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_WAIT_MS = 60_000;
/** Times an unexpected error of the server (500) is tried again before the write counts as refused. */
const MAX_SERVER_ERRORS = 8;
/** Answers that say nothing about the write itself: no connection, a limit, a gateway without its server. */
const PASSING = new Set<number>([ZenithErrorCode.CONNECTION_FAILED, ZenithErrorCode.REQUEST_LIMIT_EXCEEDED, 408, 429, 502, 503, 504]);
const SERVER_ERRORS = new Set<number>([ZenithErrorCode.INTERNAL_SERVER_ERROR, ZenithErrorCode.TIMEOUT, 500]);

/** The error of a request that got no answer, or none about the request. */
const isPassing = (e: unknown) => !(e instanceof ZenithError) || PASSING.has(e.code);

/** There is no user to act as, or not the same one any more. It says nothing about the write, which keeps waiting. */
class NoUserError extends ZenithError {
  constructor(message = "The session changed meanwhile.") {
    super(ZenithErrorCode.SESSION_MISSING, message);
    Object.setPrototypeOf(this, NoUserError.prototype);
  }
}

const iso = (v: any): string | undefined => {
  const d = v instanceof Date ? v : v ? new Date(v.iso ?? v) : undefined;
  return d && !isNaN(d.getTime()) ? d.toISOString() : undefined;
};
const later = (a?: string, b?: string) => !b || (!!a && Date.parse(a) >= Date.parse(b));

/** The local id of each new object this page holds. */
const localIds = new WeakMap<ZenithObject, string>();

const usable = (error: string) => new ZenithError(ZenithErrorCode.VALIDATION_ERROR, error);

export class ZenithOffline {
  private readonly store: OfflineStore;
  private readonly conflict: ZenithConflictPolicy;
  private readonly maxQueries: number;
  private readonly listeners = new Map<string, Set<(value: any) => void>>();
  /** The objects whose write waits, to tell them their id and dates. */
  private readonly waiting = new Map<string, ZenithObject>();
  private readonly cleanup: (() => void)[] = [];
  private readonly channel: BroadcastChannel | null = null;
  /** Goes up when the session ends: whatever was begun before writes nothing. */
  private epoch = 0;
  private current: Promise<Who | null>;
  private sending: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private closed = false;

  /** Call it once, after `Zenith.initialize()`. It starts sending what was waiting. */
  constructor(options: ZenithOfflineOptions = {}) {
    this.store = options.store ?? defaultOfflineStore();
    this.conflict = options.conflict ?? "client";
    this.maxQueries = options.maxQueries ?? 100;
    this.current = this.who().catch(() => null);
    this.cleanup.push(Zenith.onSessionChange((reason) => this.sessionChanged(reason)));
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(`Zenith/${Zenith.getConfig().appId}/offline`);
      (channel as unknown as { unref?: () => void }).unref?.();
      channel.onmessage = () => {
        this.emit("change", undefined);
        // The tab that queued it may be gone already.
        void this.flush();
      };
      this.channel = channel;
      this.cleanup.push(() => channel.close());
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      const online = () => void this.flush();
      window.addEventListener("online", online);
      this.cleanup.push(() => window.removeEventListener("online", online));
    }
    void this.flush();
  }

  // ─── The local store ──────────────────────────────────────────────────────

  /** Keeps objects on the device under `name`, to query them with `query()`. An object can have several names. */
  async pin(objects: ZenithObject | ZenithObject[], name = DEFAULT_PIN): Promise<void> {
    const who = await this.who();
    const rows = [objects].flat().map((o) => ({ ...this.place(o), data: snapshot(o) }));
    await this.transact(who, rows.map((r) => this.rowKey(who, r.className, r.id)), (entries) => ({
      result: undefined,
      changes: rows.map((r) => {
        const key = this.rowKey(who, r.className, r.id);
        const old: Row | undefined = entries.get(key);
        return [key, { data: newest(old?.data, r.data), pins: [...new Set([...(old?.pins ?? []), name])] }] as const;
      }),
    }));
    this.changed();
  }

  /** Takes the name off these objects. An object without names leaves the device; its waiting writes do not. */
  async unpin(objects: ZenithObject | ZenithObject[], name = DEFAULT_PIN): Promise<void> {
    const who = await this.who();
    const keys = new Set([objects].flat().map((o) => {
      const { className, id } = this.place(o);
      return this.rowKey(who, className, id);
    }));
    await this.dropPin(who, name, [...keys], (key) => keys.has(key));
  }

  /** Takes the name off every object that has it. */
  async unpinAll(name = DEFAULT_PIN): Promise<void> {
    const who = await this.who();
    await this.dropPin(who, name, [this.rowKey(who)], () => true);
  }

  private async dropPin(who: Who, name: string, prefixes: string[], which: (key: string) => boolean): Promise<void> {
    await this.transact(who, prefixes, (entries) => ({
      result: undefined,
      changes: [...entries].filter(([key, row]) => which(key) && (row as Row).pins.includes(name)).map(([key, row]) => {
        const pins = (row as Row).pins.filter((p) => p !== name);
        return [key, pins.length ? { ...row, pins } : undefined] as const;
      }),
    }));
    this.changed();
  }

  /**
   * Runs a query on the device, without the network: over the pinned objects (those of `name`, or all) and the new
   * ones still waiting, with the waiting writes applied. `include` follows pointers to pinned objects. What only the
   * server can evaluate (geography, full text, relations) throws 102.
   */
  async query<T extends ZenithObject = ZenithObject>(query: ZenithQuery<T>, name?: string): Promise<T[]> {
    const who = await this.who();
    const entries = await this.store.read([this.rowKey(who), `${who.scope}q/`, `${who.scope}a/`]);
    const view = this.view(who, entries);
    const params = query["_buildParams"]();
    const found = view.rows(query.className, name).filter((r) => matches(r, params.where, (c) => view.rows(c)));
    const skip = params.skip ?? 0;
    const page = sortBy(found, params.order).slice(skip, params.limit === undefined ? undefined : skip + params.limit);
    return page.map((r) => toObject<T>(query.className, expand(r, params.include, (c) => view.rows(c))));
  }

  // ─── Writes that wait ─────────────────────────────────────────────────────

  /**
   * Saves the object as soon as there is a connection. Resolves when the write is safe on the device, not when the
   * server has it: listen to `sent` and `failed` for that. New objects its fields point to are saved first. The object
   * has no `objectId` until it is sent.
   */
  async saveEventually(object: ZenithObject): Promise<void> {
    const who = await this.who();
    const writes: Queued[] = [];
    const add = (o: ZenithObject, above: ZenithObject[]) => {
      if (writes.some((w) => w.object === o)) return;
      if (above.includes(o)) throw usable("New objects that point to each other cannot be saved: save one of them first.");
      const fields = changesOf(o, (child) => add(child, [...above, o]));
      if (o.className === "_User" && (!o.objectId || "password" in fields || "authData" in fields)) {
        throw usable("Sign-up, passwords and providers need a connection: they are never stored on the device.");
      }
      const { className, id, isNew } = this.place(o);
      const base = iso(o.updatedAt ?? o.createdAt);
      writes.push({
        object: o,
        changes: Object.fromEntries([...o["_dirty"]].map((k) => [k, o["_pendingOps"][k]])),
        write: {
          id: uuid(),
          kind: isNew ? "create" : "update",
          className,
          target: id,
          fields,
          ...(base ? { base } : {}),
          ...(Zenith.tenantId ? { tenantId: Zenith.tenantId } : {}),
          at: Date.now(),
        },
      });
    };
    add(object, []);
    await this.enqueue(who, writes);
  }

  /** Deletes the object as soon as there is a connection. It leaves the local queries at once. */
  async destroyEventually(object: ZenithObject): Promise<void> {
    const who = await this.who();
    const { className, id } = this.place(object);
    const base = iso(object.updatedAt ?? object.createdAt);
    const write: ZenithPendingWrite = {
      id: uuid(),
      kind: "delete",
      className,
      target: id,
      ...(base ? { base } : {}),
      ...(Zenith.tenantId ? { tenantId: Zenith.tenantId } : {}),
      at: Date.now(),
    };
    await this.enqueue(who, [{ write, object, changes: {} }]);
  }

  private async enqueue(who: Who, writes: Queued[]): Promise<void> {
    // Their fields as they are now: what changes while the store writes belongs to the next save.
    for (const { object, write } of writes) {
      if (write.kind === "delete") continue;
      object["_dirty"].clear();
      object["_pendingOps"] = {};
    }
    try {
      await this.transact(who, [`${who.scope}q/`, `${who.scope}a/`, `${who.scope}v/`], (entries) => {
        const queue = queueOf(entries, who);
        // The order of the queue is the order of its keys, whatever the clock does.
        let seq = Math.max(Date.now(), Number(queue.at(-1)?.[0].slice(who.scope.length + 2) ?? 0) + 1);
        const changes = writes.flatMap(({ write, changes: own }) => {
          const known: string | undefined = entries.get(`${who.scope}a/${write.target}`);
          const started = queue.some(([, w]) => w.kind === "create" && w.target === write.target);
          // Another write of this new object goes ahead of this one, or the server has it already.
          const local = write.kind === "create";
          if (local && (known || started)) {
            write.kind = "update";
            write.fields = Object.fromEntries(Object.entries(write.fields!).filter(([k]) => k in own));
            if (Object.keys(write.fields).length === 0) return [];
          }
          if (known) write.target = known;
          // Made over a version that this device itself has replaced since: over its own last one, then.
          const last = entries.get(`${who.scope}v/${write.className}/${write.target}`);
          if (last && (write.base ? last.from.includes(write.base) : local)) write.base = last.to;
          return [[`${who.scope}q/${String(seq++).padStart(16, "0")}`, write] as const];
        });
        return { changes, result: undefined };
      });
    } catch (e) {
      // Nothing was stored: the next save takes these changes again.
      for (const { object, changes } of writes) {
        for (const [k, op] of Object.entries(changes)) {
          object["_dirty"].add(k);
          if (op) object["_pendingOps"][k] ??= op;
        }
      }
      throw e;
    }
    for (const { object, write } of writes) this.waiting.set(write.id, object);
    this.changed();
    void this.flush();
  }

  /** The writes that wait, in order, and the ones the server refused (with `error`). */
  async pending(): Promise<ZenithPendingWrite[]> {
    const who = await this.who();
    return queueOf(await this.store.read([`${who.scope}q/`]), who).map(([, write]) => write);
  }

  /** Sends a refused write again, with other fields if you pass them. */
  async retry(id: string, fields?: Doc): Promise<void> {
    await this.editWrite(id, ({ error: _e, attempts: _a, ...write }) => ({ ...write, ...(fields ? { fields } : {}) }));
    void this.flush();
  }

  /** Forgets a write. What was made over a new object that will not exist fails then. */
  async discard(id: string): Promise<void> {
    await this.editWrite(id, () => undefined);
    void this.flush();
  }

  private async editWrite(id: string, edit: (w: ZenithPendingWrite) => ZenithPendingWrite | undefined, who?: Who) {
    who ??= await this.who();
    const edited = await this.transact(who, [`${who.scope}q/`], (entries) => {
      const found = queueOf(entries, who).find(([, w]) => w.id === id);
      return { changes: found ? [[found[0], edit(found[1])]] : [], result: !!found };
    });
    if (edited) this.changed();
    return edited;
  }

  // ─── Queries kept ─────────────────────────────────────────────────────────

  /**
   * Runs a query on the server and keeps the answer. `onStored` gets the answer kept from the last time, at once.
   * Without a connection it resolves with that one, and throws when there is none. The writes that wait are applied to
   * both. When the device refuses to store (no room, a private window), the server's answer comes all the same.
   */
  async find<T extends ZenithObject = ZenithObject>(
    query: ZenithQuery<T>,
    options: { onStored?: (objects: T[]) => void } = {},
  ): Promise<T[]> {
    const who = await this.who();
    const params = query["_buildParams"]();
    const name = JSON.stringify([Zenith.tenantId ?? "", query.className, params]);
    const key = `${who.scope}c/${name}`;
    const none = (): OfflineEntries => new Map();
    const kept: { results: Doc[] } | undefined = (await this.store.read([key]).catch(none)).get(key);
    const show = async (results: Doc[]) => {
      const entries = await this.store.read([`${who.scope}q/`, `${who.scope}a/`]).catch(none);
      if (who.epoch !== this.epoch) throw new NoUserError();
      return this.view(who, entries).over(query.className, results, params).map((r) => toObject<T>(query.className, r));
    };
    if (kept && options.onStored) options.onStored(await show(kept.results));

    let results: Doc[];
    try {
      results = await this.ask(who, query.className, params);
    } catch (e) {
      if (kept && isPassing(e)) return await show(kept.results);
      throw e;
    }
    const index = `${who.scope}i`;
    await this.transact(who, [index, this.rowKey(who, query.className)], (entries) => {
      const times: Record<string, number> = { ...entries.get(index) };
      // Always the last one, also within one millisecond or after the clock went back.
      times[name] = Math.max(Date.now(), ...Object.values(times).map((at) => at + 1));
      const old = Object.keys(times).sort((a, b) => times[b] - times[a]).slice(this.maxQueries);
      for (const n of old) delete times[n];
      const changes: [string, unknown][] = [...old.map((n) => [`${who.scope}c/${n}`, undefined] as [string, unknown])];
      if (name in times) changes.push([key, { results }]);
      changes.push([index, times]);
      // With `select` the answer has only some fields: it is no new version of a pinned object.
      if (!params.keys) changes.push(...this.refreshed(who, entries, query.className, results));
      return { changes, result: undefined };
    }).catch((e) => {
      if (e instanceof NoUserError) throw e;
      console.warn("[ZenithOffline] the answer could not be stored:", e);
    });
    return await show(results);
  }

  /** The pinned objects these rows are a newer version of. */
  private refreshed(who: Who, entries: OfflineEntries, className: string, rows: Doc[]): [string, unknown][] {
    return rows.flatMap((data): [string, unknown][] => {
      const key = this.rowKey(who, className, data.objectId);
      const row: Row | undefined = entries.get(key);
      return row ? [[key, { ...row, data: newest(row.data, data) }]] : [];
    });
  }

  // ─── Live queries ─────────────────────────────────────────────────────────

  /**
   * Keeps the answer of a query pinned under `name` and up to date with a live query. After a cut it asks for the
   * whole answer again. `stop()` ends it; what is pinned stays.
   */
  follow<T extends ZenithObject>(
    query: ZenithQuery<T>,
    name: string,
  ): { subscription: ZenithLiveQuerySubscription<T>; stop: () => void } {
    const subscription = LiveQueryClient.subscribe(query);
    const start = this.current;
    let work: Promise<unknown> = Promise.resolve();
    // One after another: an event that arrives while the answer is on its way applies on top of it.
    const next = (step: (who: Who) => Promise<void>) => {
      work = work.then(async () => {
        const who = await start;
        if (who && who.epoch === this.epoch) await step(who);
      }).catch((e) => {
        if (!isPassing(e) || (e as Error)?.name === "QuotaExceededError") console.error("[ZenithOffline] a live query could not be stored:", e);
      });
    };
    const listen: [Parameters<typeof subscription.on>[0], (o: ZenithObject) => void][] = [
      ["open", () => next((who) => this.replacePins(who, query, name))],
      ...(["create", "enter", "update"] as const).map((event) =>
        [event, (o: ZenithObject) => next((who) => this.storeEvent(who, o, name))] as [typeof event, (o: ZenithObject) => void]
      ),
      ["leave", (o) => next((who) => this.storeEvent(who, o, name, true))],
      ["delete", (o) => next(async (who) => {
        await this.transact(who, [], () => ({
          changes: [[this.rowKey(who, o.className, o.objectId), undefined]],
          result: undefined,
        }));
        this.changed();
      })],
    ];
    for (const [event, listener] of listen) subscription.on(event, listener);
    const stop = () => {
      for (const [event, listener] of listen) subscription.off(event, listener);
      LiveQueryClient.unsubscribe(subscription as ZenithLiveQuerySubscription);
    };
    return { subscription, stop };
  }

  private async replacePins(who: Who, query: ZenithQuery, name: string): Promise<void> {
    const results = await this.ask(who, query.className, query["_buildParams"]());
    const prefix = this.rowKey(who, query.className);
    await this.transact(who, [prefix], (entries) => {
      const changes = new Map<string, unknown>();
      for (const [key, row] of entries as Map<string, Row>) {
        // A new object that waits is not in the server's answer yet.
        if (!row.pins.includes(name) || !row.data.objectId) continue;
        const pins = row.pins.filter((p) => p !== name);
        changes.set(key, pins.length ? { ...row, pins } : undefined);
      }
      for (const data of results) {
        const key = this.rowKey(who, query.className, data.objectId);
        const old: Row | undefined = entries.get(key);
        const pins = [...new Set([...(old?.pins ?? []), name])];
        changes.set(key, { data: newest(old?.data, data), pins });
      }
      return { changes, result: undefined };
    });
    this.changed();
  }

  /** One object of a live query: stored under `name`, or without it when it left the query. */
  private async storeEvent(who: Who, object: ZenithObject, name: string, left = false): Promise<void> {
    const key = this.rowKey(who, object.className, object.objectId);
    await this.transact(who, [key], (entries) => {
      const old: Row | undefined = entries.get(key);
      const pins = (old?.pins ?? []).filter((p) => p !== name);
      if (!left) pins.push(name);
      const row = pins.length ? { data: newest(old?.data, snapshot(object)), pins } : undefined;
      return { changes: [[key, row]], result: undefined };
    });
    this.changed();
  }

  // ─── Events, and the end ──────────────────────────────────────────────────

  /** Calls `listener` on each event; returns the function that stops it. */
  on<E extends keyof ZenithOfflineEvents>(event: E, listener: (value: ZenithOfflineEvents[E]) => void): () => void {
    const all = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, all.add(listener));
    return () => void all.delete(listener);
  }

  private emit<E extends keyof ZenithOfflineEvents>(event: E, value: ZenithOfflineEvents[E]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      try {
        listener(value);
      } catch (e) {
        console.error(`[ZenithOffline] a "${event}" listener failed:`, e);
      }
    }
  }

  private changed(): void {
    this.emit("change", undefined);
    try {
      this.channel?.postMessage("change");
    } catch {
      // A closed channel: the other tabs read again when they need to.
    }
  }

  /** Erases what this user has on the device, the writes that wait too. `ZenithUser.logOut()` does it by itself. */
  async clear(): Promise<void> {
    await this.erase(await this.who(), false);
  }

  /** Stops listening and sending. What is stored stays. */
  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    for (const end of this.cleanup.splice(0)) end();
  }

  // ─── Whose data it is ─────────────────────────────────────────────────────

  private async who(): Promise<Who> {
    const epoch = this.epoch;
    const user = await ZenithUser.currentAsync();
    const token = Zenith.sessionToken;
    if (token && (!user || user.sessionToken !== token)) {
      throw new NoUserError(
        "Offline data belongs to a user: sign in with ZenithUser (logIn, signUp or become), not with a bare token.",
      );
    }
    const signedIn = user?.objectId && (token || Zenith.usesCookieSession);
    const app = encodeURIComponent(Zenith.getConfig().appId);
    if (epoch !== this.epoch) throw new NoUserError();
    return { scope: `${app}/${signedIn ? `u:${encodeURIComponent(user.objectId!)}` : "-"}/`, user: signedIn ? user : null, epoch };
  }

  private async sessionChanged(reason: string): Promise<void> {
    if (reason === "refresh") return void this.flush();
    const before = this.current;
    this.epoch++;
    this.waiting.clear();
    this.current = before.then(() => this.who()).catch(() => null);
    const last = await before;
    const now = await this.current;
    // Signed out: nothing stays. A session that the server ended, or another tab's sign-out (that tab erases): the
    // writes that wait are kept for the same user, who may sign in again.
    if (last?.user && last.scope !== now?.scope && reason !== "signin") {
      await this.erase({ ...last, epoch: this.epoch }, reason !== "signout");
    }
    this.emit("change", undefined);
    void this.flush();
  }

  private async erase(who: Who, keepWrites: boolean): Promise<void> {
    await this.store.transact([who.scope], (entries) => ({
      changes: [...entries.keys()].filter((k) => !keepWrites || !/^[qav]\//.test(k.slice(who.scope.length)))
        .map((k) => [k, undefined] as const),
      result: undefined,
    }));
    this.changed();
  }

  /** A transaction that writes only while the session it was asked in lasts. */
  private transact<T>(who: Who, prefixes: string[], fn: (entries: OfflineEntries) => OfflineChanges<T>): Promise<T> {
    return this.store.transact(prefixes, (entries) => {
      if (who.epoch !== this.epoch) throw new NoUserError();
      return fn(entries);
    });
  }

  private rowKey(who: Who, className?: string, id?: string): string {
    const parts = [`${who.scope}o`, encodeURIComponent(Zenith.tenantId ?? ""), className, id];
    const at = parts.indexOf(undefined);
    return at < 0 ? parts.join("/") : `${parts.slice(0, at).join("/")}/`;
  }

  /** Where the object is stored: under its `objectId`, or a local id while it has none. */
  private place(o: ZenithObject): { className: string; id: string; isNew: boolean } {
    if (o.objectId) return { className: o.className, id: o.objectId, isNew: false };
    const id = localIds.get(o) ?? `local-${uuid()}`;
    localIds.set(o, id);
    return { className: o.className, id, isNew: true };
  }

  /** What is stored, with the writes that wait on top. */
  private view(who: Who, entries: OfflineEntries) {
    const real = (id: string): string => entries.get(`${who.scope}a/${id}`) ?? id;
    const settle = (v: any): any => resolvePointers(v, real).value;
    const tenant = Zenith.tenantId;
    const writes = queueOf(entries, who).map(([, w]) => w).filter((w) => !w.error && w.tenantId === tenant);
    const apply = (rows: Map<string, Doc>, className: string, creates: boolean) => {
      for (const w of writes) {
        if (w.className !== className) continue;
        const id = real(w.target);
        const row = rows.get(id);
        if (w.kind === "delete") rows.delete(id);
        else if (row) rows.set(id, applyFields(row, settle(w.fields)));
        else if (w.kind === "create" && creates) rows.set(id, applyFields({ _localId: w.target }, settle(w.fields)));
      }
      return [...rows.values()];
    };
    return {
      /** The pinned rows of a class; without a name, also the new ones that nobody pinned. */
      rows: (className: string, name?: string): Doc[] => {
        const prefix = this.rowKey(who, className);
        const rows = new Map<string, Doc>();
        for (const [key, row] of entries as Map<string, Row>) {
          if (!key.startsWith(prefix) || (name !== undefined && !row.pins.includes(name))) continue;
          const id = key.slice(prefix.length);
          rows.set(real(id), { ...settle(row.data), ...(row.data.objectId ? {} : { _localId: id }) });
        }
        return apply(rows, className, name === undefined);
      },
      /** The server's answer to a query. */
      over: (className: string, results: Doc[], params: Doc): Doc[] => {
        if (!writes.some((w) => w.className === className)) return results;
        const rows = new Map(results.map((r) => [String(r.objectId), r]));
        try {
          // Only the first page can place a new object; any other shows what the server put in it.
          const all = apply(new Map(rows), className, !params.skip)
            .filter((r) => matches(r, params.where, () => { throw usable("another class"); }));
          return sortBy(all, params.order).slice(0, params.limit);
        } catch {
          // A condition that only the server evaluates: its choice of objects, with the waiting changes.
          return apply(rows, className, false);
        }
      },
    };
  }

  // ─── Sending ──────────────────────────────────────────────────────────────

  /**
   * Sends what waits, now. It also happens by itself: after a write, when the browser says it is online, and again
   * and again after a failure, a minute apart at most. In React Native call it when the network comes back.
   */
  flush(): Promise<void> {
    this.again = true;
    this.sending ??= (async () => {
      while (this.again && !this.closed) {
        this.again = false;
        if (this.timer) clearTimeout(this.timer);
        try {
          await this.drain();
          this.failures = 0;
        } catch (e) {
          this.wait(e);
          return;
        }
      }
    })().finally(() => (this.sending = null));
    return this.sending;
  }

  private wait(cause: unknown): void {
    // Nobody to send as until the session changes, and that sends again.
    if (this.closed || cause instanceof NoUserError) return;
    if (!isPassing(cause)) console.error("[ZenithOffline] sending stopped:", cause);
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.min(MAX_WAIT_MS, 1000 * 2 ** this.failures++);
    // Not all the devices at once when a server comes back.
    this.timer = setTimeout(() => void this.flush(), wait * (0.5 + Math.random() / 2));
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  private async drain(): Promise<void> {
    const who = await this.who();
    if (!queueOf(await this.store.read([`${who.scope}q/`]), who).some(([, w]) => !w.error)) return;
    await this.alone(`${who.scope}sending`, async (stillMine) => {
      while (!this.closed && who.epoch === this.epoch) {
        // It may close before it is done: this one tries again later.
        if (!await stillMine()) throw new TypeError("Another tab took over.");
        const entries = await this.store.read([`${who.scope}q/`, `${who.scope}a/`]);
        const next = this.next(who, entries);
        if (!next) return;
        await this.send(who, next.write, next.fields);
      }
    });
  }

  /** One tab at a time: a Web Lock, or a note in the store where there are none (a page without HTTPS). */
  private async alone(name: string, work: (stillMine: () => Promise<boolean>) => Promise<void>): Promise<void> {
    const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
    if (locks?.request) return void await locks.request(`Zenith/offline/${name}`, () => work(async () => true));
    const owner = uuid();
    const take = () =>
      this.store.transact([name], (entries) => {
        const held = entries.get(name);
        if (held && held.owner !== owner && held.until > Date.now()) return { result: false };
        return { changes: [[name, { owner, until: Date.now() + LEASE_MS }]], result: true };
      });
    if (!await take()) throw new TypeError("Another tab is sending.");
    try {
      await work(take);
    } finally {
      await this.store.transact([name], (entries) => ({
        changes: entries.get(name)?.owner === owner ? [[name, undefined]] : [],
        result: undefined,
      }));
    }
  }

  /** The first write that can go, its pointers resolved. One that hangs from a refused new object waits for it. */
  private next(who: Who, entries: OfflineEntries): { write: ZenithPendingWrite; fields?: Doc } | null {
    const queue = queueOf(entries, who).map(([, w]) => w);
    const coming = new Set(queue.filter((w) => w.kind === "create").map((w) => w.target));
    for (const write of queue) {
      if (write.error) continue;
      const target = write.kind === "create" ? write.target : entries.get(`${who.scope}a/${write.target}`) ?? write.target;
      const { value, missing } = resolvePointers(write.fields, (id) => entries.get(`${who.scope}a/${id}`) ?? id);
      if (target.startsWith("local-") && write.kind !== "create") missing.push(target);
      if (missing.some((id) => coming.has(id))) continue;
      // What it needs was discarded: say so instead of waiting for ever.
      return missing.length ? { write: { ...write, target: "" } } : { write: { ...write, target }, fields: value };
    }
    return null;
  }

  private async send(who: Who, write: ZenithPendingWrite, fields?: Doc): Promise<void> {
    const { className, target } = write;
    if (!target) {
      return await this.refuse(who, write, new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "It depends on a new object that was discarded."));
    }
    const checks = this.conflict !== "client" && write.kind !== "create" && !!write.base;
    try {
      const answer = await this.request(who, write.kind === "create" ? "POST" : write.kind === "update" ? "PUT" : "DELETE",
        write.kind === "create" ? `/classes/${className}` : `/classes/${className}/${target}`, {
          ...(fields ? { body: fields } : {}),
          tenantId: write.tenantId ?? "",
          headers: { "Zen-Request-Id": write.id, ...(checks ? { "Zen-If-Updated-At": write.base! } : {}) },
        });
      await this.applied(who, write, fields, answer);
    } catch (e) {
      if (isPassing(e) || !(e instanceof ZenithError) || e instanceof NoUserError) throw e;
      switch (e.code) {
        case ZenithErrorCode.DUPLICATE_REQUEST:
          // Sent before, and the answer was lost.
          if (e.data?.pending) throw new TypeError("The server is still applying this write.");
          return await this.applied(who, write, fields, e.data?.result ?? {});
        case ZenithErrorCode.OBJECT_CHANGED:
          return await this.settleConflict(who, write);
        case ZenithErrorCode.OBJECT_NOT_FOUND:
          if (write.kind === "delete") return await this.applied(who, write, fields, {});
      }
      if (SERVER_ERRORS.has(e.code) && (write.attempts ?? 0) + 1 < MAX_SERVER_ERRORS) {
        await this.editWrite(write.id, (w) => ({ ...w, attempts: (w.attempts ?? 0) + 1 }), who);
        throw new TypeError("The server failed.");
      }
      await this.refuse(who, write, e);
    }
  }

  /** A request as `who`, and only as `who`: with the token it has now. */
  private async request(who: Who, method: string, path: string, options: Doc): Promise<any> {
    await Zenith.ensureSession();
    const now = await this.who();
    if (now.scope !== who.scope || who.epoch !== this.epoch) throw new NoUserError();
    const token = Zenith.sessionToken;
    // A cookie session that could not renew: there is no connection.
    if (who.user && !token) throw new TypeError("No session token yet.");
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    let answer: any;
    try {
      answer = await RESTController.send(method, path, { ...options, sessionToken: token, signal: abort.signal });
    } catch (e) {
      if (e instanceof ZenithError && e.code === ZenithErrorCode.INVALID_SESSION_TOKEN && token && token === Zenith.sessionToken) {
        if (!Zenith.usesCookieSession || !await Zenith.refreshSession().catch(() => false)) await Zenith.endSession("invalid");
        throw new TypeError("The session ended.");
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
    // A 200 that is not the server's: the sign-in page of a hotel's network.
    if (!answer || typeof answer !== "object") throw new TypeError("The answer is not Zenith's.");
    return answer;
  }

  private async ask(who: Who, className: string, params: Doc): Promise<Doc[]> {
    const { results } = await this.request(who, "GET", `/classes/${className}`, { query: params });
    if (!Array.isArray(results)) throw new TypeError("The answer is not Zenith's.");
    return results;
  }

  /** The server has it: out of the queue, and what the server said into the store, in one step. */
  private async applied(who: Who, write: ZenithPendingWrite, fields: Doc | undefined, answer: Doc): Promise<void> {
    const created = write.kind === "create";
    const objectId: string = created ? answer.objectId : write.target;
    if (!objectId) throw new TypeError("The answer is not Zenith's.");
    const updatedAt = iso(answer.updatedAt ?? answer.createdAt);
    const row = this.rowKeyOf(who, write, write.target);
    const version = `${who.scope}v/${write.className}/${objectId}`;
    const gone = await this.transact(who, [`${who.scope}q/`, version, row], (entries) => {
      const queue = queueOf(entries, who);
      const mine = queue.find(([, w]) => w.id === write.id);
      if (!mine) return { result: true };
      const changes = new Map<string, unknown>([[mine[0], undefined]]);
      const stored: Row | undefined = entries.get(row);
      if (created) changes.set(`${who.scope}a/${write.target}`, objectId);
      if (stored) {
        changes.set(row, undefined);
        if (write.kind !== "delete") {
          const data = { ...applyFields(stored.data, fields ?? {}), ...stripped(answer), objectId, ...(updatedAt ? { updatedAt } : {}) };
          changes.set(this.rowKeyOf(who, write, objectId), { ...stored, data });
        }
      }
      if (updatedAt && write.kind !== "delete") {
        const from: string[] = [...(entries.get(version)?.from ?? []), entries.get(version)?.to, write.base].filter(Boolean);
        changes.set(version, { from: [...new Set(from)].slice(-20), to: updatedAt });
        // The writes behind it were made over this one.
        for (const [key, w] of queue) {
          if (w.id !== write.id && w.className === write.className && [write.target, objectId].includes(w.target)) {
            changes.set(key, { ...w, base: updatedAt });
          }
        }
      }
      return { changes, result: false };
    });
    if (gone) return;
    const object = this.waiting.get(write.id);
    this.waiting.delete(write.id);
    if (object) {
      object.objectId = write.kind === "delete" ? undefined : objectId;
      if (answer.createdAt) object.createdAt = new Date(iso(answer.createdAt)!);
      if (updatedAt) object.updatedAt = new Date(updatedAt);
    }
    this.failures = 0;
    this.changed();
    this.emit("sent", { write, objectId });
  }

  private rowKeyOf(who: Who, write: ZenithPendingWrite, id: string): string {
    return `${who.scope}o/${encodeURIComponent(write.tenantId ?? "")}/${write.className}/${id}`;
  }

  private async refuse(who: Who, write: ZenithPendingWrite, e: ZenithError): Promise<void> {
    const error = { code: e.code, message: e.message };
    if (await this.editWrite(write.id, (w) => ({ ...w, error }), who)) this.emit("failed", { ...write, error });
  }

  private async settleConflict(who: Who, write: ZenithPendingWrite): Promise<void> {
    let data: Doc;
    try {
      data = await this.request(who, "GET", `/classes/${write.className}/${write.target}`, { tenantId: write.tenantId ?? "" });
    } catch (e) {
      if (isPassing(e) || e instanceof NoUserError) throw e;
      return await this.refuse(who, write, e as ZenithError);
    }
    const conflict = { write, server: toObject(write.className, data) };
    let answer: "client" | "server" | Doc;
    try {
      answer = typeof this.conflict === "function" ? await this.conflict(conflict) : this.conflict;
    } catch (e) {
      return await this.refuse(who, write, new ZenithError(ZenithErrorCode.OBJECT_CHANGED, `The conflict was not settled: ${(e as Error)?.message ?? e}`));
    }
    if (answer !== "server") {
      // Over the version just seen: if it changes again meanwhile, it is a new conflict.
      const fields = typeof answer === "object" ? encode(answer) : undefined;
      await this.editWrite(write.id, (w) => ({ ...w, base: iso(data.updatedAt), ...(fields ? { fields } : {}) }), who);
      return;
    }
    const row = this.rowKeyOf(who, write, write.target);
    await this.transact(who, [`${who.scope}q/`, row], (entries) => {
      const mine = queueOf(entries, who).find(([, w]) => w.id === write.id);
      const stored: Row | undefined = entries.get(row);
      return {
        changes: [...(mine ? [[mine[0], undefined] as const] : []), ...(stored ? [[row, { ...stored, data }] as const] : [])],
        result: undefined,
      };
    });
    this.waiting.delete(write.id);
    this.changed();
    this.emit("overruled", conflict);
  }
}

/** The writes in order, with their keys. */
function queueOf(entries: OfflineEntries, who: Who): [string, ZenithPendingWrite][] {
  return [...entries].filter(([k]) => k.startsWith(`${who.scope}q/`));
}

/** The later of two versions of an object. */
const newest = (old: Doc | undefined, data: Doc): Doc => old && !later(data.updatedAt, old.updatedAt) ? old : data;

/** Without what an event or an answer adds that is no field. */
function stripped({ className: _c, __type: _t, _localId: _l, ...data }: Doc): Doc {
  return data;
}

/** A value as JSON: objects as pointers (with a local id while they have no other), dates as `save()` sends them. */
function encode(v: any, onNew?: (o: ZenithObject) => void): any {
  if (v instanceof ZenithObject) {
    if (v.objectId) return v.toPointer();
    onNew?.(v);
    const _localId = localIds.get(v);
    if (!_localId) throw usable(`A new ${v.className} has to be saved or pinned before something points to it.`);
    return { __type: "Pointer", className: v.className, _localId };
  }
  if (typeof v?.toJSON === "function") return encode(v.toJSON(), onNew);
  if (Array.isArray(v)) return v.map((x) => encode(x, onNew) ?? null);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, encode(x, onNew)]));
}

/** What `save()` would send, without the session token that the SDK keeps in a user. */
function changesOf(o: ZenithObject, onNew: (o: ZenithObject) => void): Doc {
  const fields: Doc = o.objectId ? {} : { ...o.attributes };
  for (const k of o["_dirty"]) fields[k] = o["_pendingOps"][k] ?? o.get(k);
  if (o.className === "_User") delete fields.sessionToken;
  return encode(fields, onNew);
}

/** What is stored of an object: of a user, neither the session token nor a password just set. */
function snapshot(o: ZenithObject): Doc {
  const data = stripped(o.attributes);
  if (o.className === "_User") {
    delete data.sessionToken;
    delete data.password;
  }
  return encode({ ...data, objectId: o.objectId, createdAt: iso(o.createdAt), updatedAt: iso(o.updatedAt) });
}

/** Local pointers as real ones where `real` knows them; `missing` has the local ids it does not. */
function resolvePointers(v: any, real: (id: string) => string): { value: any; missing: string[] } {
  const missing: string[] = [];
  const walk = (x: any): any => {
    if (Array.isArray(x)) return x.map(walk);
    if (!x || typeof x !== "object") return x;
    if (x.__type === "Pointer" && x._localId) {
      const id = real(x._localId);
      if (id === x._localId) missing.push(id);
      else return { __type: "Pointer", className: x.className, objectId: id };
    }
    return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]));
  };
  return { value: walk(v), missing };
}

function expand(row: Doc, include: string | undefined, rowsOf: (className: string) => Doc[]): Doc {
  const out = { ...row };
  const follow = (p: any) => {
    if (p?.__type !== "Pointer") return p;
    const found = rowsOf(p.className).find((r) => p.objectId ? r.objectId === p.objectId : r._localId === p._localId);
    return found ? { ...found, __type: "Object", className: p.className } : p;
  };
  const pointers = Object.keys(row).filter((k) => [row[k]].flat().some((v) => v?.__type === "Pointer"));
  for (const path of include?.split(",").flatMap((p) => p === "*" ? pointers : p) ?? []) {
    const [field, ...rest] = path.split(".");
    const value = Array.isArray(out[field]) ? out[field].map(follow) : follow(out[field]);
    out[field] = rest.length && value?.__type === "Object" ? expand(value, rest.join("."), rowsOf) : value;
  }
  return out;
}

function toObject<T extends ZenithObject>(className: string, row: Doc): T {
  const { _localId, ...data } = row;
  const object = new ZenithObject(className, data) as T;
  if (_localId && !data.objectId) localIds.set(object, _localId);
  return object;
}
