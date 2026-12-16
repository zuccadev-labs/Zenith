/**
 * The purge sync (traits/auth/purge-sync.ts): the cursor of `account/purged-since` survives a restart (a new instance
 * resumes after the last account cleaned), two instances racing clean each account once, a failed cleanup is retried
 * from that account, an engine-auth without the operation turns the job off, and forgetAccount deletes Zenith's side
 * of an account (sessions, linked installations, memberships and pending invitations it sent, `_User` through the
 * CRUD with its triggers and LiveQuery) and nothing else, idempotently. The real engine-auth runs in
 * tests/integration/engine-auth.test.ts.
 */
import { assert, assertEquals } from "@std/assert";
import { forgetAccount, PURGE_SYNC_CLASS, PurgeSync } from "../../src/traits/auth/purge-sync.ts";
import {
  AccountApiError,
  type PurgedAccount,
  type PurgedApi,
} from "../../src/traits/auth/account-client.ts";
import type { AuthCrud } from "../../src/traits/auth/engine-auth.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { cloudStub, queryDb } from "./_query_db.ts";
import { fakeDb } from "./_fake_db.ts";

type Row = Record<string, any>;

/** The cursor's database: equality filters, a conditional update and a slow path to let rounds interleave. */
function memCrud() {
  const t: Record<string, Row[]> = {};
  const tab = (c: string) => (t[c] ??= []);
  let seq = 0;
  const match = (r: Row, w: Row = {}) => Object.entries(w).every(([k, v]) => r[k] === v);
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const crud: AuthCrud & { updateIf: NonNullable<AuthCrud["updateIf"]> } = {
    find: async (
      c,
      q,
    ) => (await tick(), tab(c).filter((r) => match(r, q.where)).map((r) => ({ ...r }))),
    findOne: async (c, q) => tab(c).find((x) => match(x, q.where)) ?? null,
    insert: async (c, d) => {
      await tick();
      const row = { objectId: `o${String(++seq).padStart(3, "0")}`, ...d };
      tab(c).push(row);
      return { ...row };
    },
    update: async (c, id, d) => Object.assign(tab(c).find((x) => x.objectId === id) ?? {}, d),
    updateIf: async (c, id, cond, d) => {
      await tick();
      const r = tab(c).find((x) => x.objectId === id && match(x, cond));
      if (!r) return null;
      Object.assign(r, d);
      return { ...r };
    },
    delete: async (c, id) => void (t[c] = tab(c).filter((x) => x.objectId !== id)),
  };
  return { crud, t };
}

/** engine-auth's list, with its order and paging: `purgedAt > since`, or `= since` and `id > after`. */
class FakePurged implements PurgedApi {
  calls = 0;
  constructor(public list: PurgedAccount[]) {}
  async purgedSince(p: { since: number; after?: string; limit?: number }) {
    this.calls++;
    const after = p.after ?? "";
    const rows = this.list
      .filter((a) => a.purgedAt > p.since || (a.purgedAt === p.since && a.id > after))
      .sort((a, b) => a.purgedAt - b.purgedAt || a.id.localeCompare(b.id));
    const page = rows.slice(0, p.limit ?? 500);
    const last = page.at(-1);
    return {
      accounts: page,
      next: rows.length > page.length && last ? { since: last.purgedAt, after: last.id } : null,
    };
  }
}

const purged = (n: number, at = 1000): PurgedAccount[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `u${String(i + 1).padStart(2, "0")}`,
    purgedAt: at + Math.floor(i / 2), // two per second: the tie-break on id matters
    reason: "email_unverified",
  }));

const quiet = { log: () => {}, audit: () => {} };

Deno.test("purge sync: the cursor survives a restart; the new instance resumes after the last account cleaned", async () => {
  const { crud, t } = memCrud();
  const api = new FakePurged(purged(7));
  const seen: string[] = [];
  const forget = async (id: string) => {
    seen.push(id);
    return { user: true, sessions: 0, installations: 0, memberships: 0, invitations: 0 };
  };
  const first = new PurgeSync({ api, db: crud, forget, pageSize: 2, maxPages: 2, ...quiet });
  assertEquals(await first.tick(), 4);
  assertEquals(seen, ["u01", "u02", "u03", "u04"]);
  const row = t[PURGE_SYNC_CLASS][0];
  assertEquals([row.since, row.after, row.lease], [1001, "u04", ""]);
  // A restart: a new instance with the same database.
  const second = new PurgeSync({ api, db: crud, forget, pageSize: 2, maxPages: 5, ...quiet });
  assertEquals(await second.tick(), 3);
  assertEquals(seen, ["u01", "u02", "u03", "u04", "u05", "u06", "u07"]);
  assertEquals(await second.tick(), 0);
  // Later purges are picked up.
  api.list.push({ id: "u08", purgedAt: 2000, reason: "email_unverified" });
  assertEquals(await second.tick(), 1);
  assertEquals(seen.at(-1), "u08");
  assertEquals(t[PURGE_SYNC_CLASS].length, 1);
});

Deno.test("purge sync: two instances racing clean each account once; the lease lets one walk the list", async () => {
  const { crud, t } = memCrud();
  const api = new FakePurged(purged(9));
  const seen: string[] = [];
  const forget = async (id: string) => {
    seen.push(id);
    await new Promise((r) => setTimeout(r, 2));
    return { user: true, sessions: 0, installations: 0, memberships: 0, invitations: 0 };
  };
  const a = new PurgeSync({ api, db: crud, forget, pageSize: 3, ...quiet });
  const b = new PurgeSync({ api, db: crud, forget, pageSize: 3, ...quiet });
  const [na, nb] = await Promise.all([a.tick(), b.tick()]);
  assertEquals(na + nb, 9);
  assert(na === 0 || nb === 0, `one instance holds the cursor (${na}, ${nb})`);
  assertEquals(seen.sort(), purged(9).map((p) => p.id));
  // Both instances created the cursor row at once at most; they agree on one and the lease is free again.
  assert(t[PURGE_SYNC_CLASS].every((r) => r.lease === ""));
  assertEquals(await Promise.all([a.tick(), b.tick()]), [0, 0]);
});

Deno.test("purge sync: a lease held by another instance is respected until it expires", async () => {
  const { crud, t } = memCrud();
  let now = 1_000_000;
  const api = new FakePurged(purged(2));
  const seen: string[] = [];
  const forget = async (id: string) => (seen.push(id), {
    user: true,
    sessions: 0,
    installations: 0,
    memberships: 0,
    invitations: 0,
  });
  const s = new PurgeSync({ api, db: crud, forget, leaseMs: 60_000, now: () => now, ...quiet });
  await crud.insert(PURGE_SYNC_CLASS, {
    name: "engine-auth",
    since: 0,
    after: "",
    lease: "someone-else",
    leaseUntil: now + 30_000,
  });
  assertEquals(await s.tick(), 0);
  assertEquals(seen, []);
  now += 31_000; // the other instance died without releasing it
  assertEquals(await s.tick(), 2);
  assertEquals(t[PURGE_SYNC_CLASS][0].lease, "");
});

Deno.test("purge sync: a failed cleanup stops the round at that account and the next round retries it", async () => {
  const { crud, t } = memCrud();
  const api = new FakePurged(purged(3));
  const audit: Row[] = [];
  let fail = true;
  const seen: string[] = [];
  const forget = async (id: string) => {
    if (id === "u02" && fail) throw new Error("database down");
    seen.push(id);
    return { user: true, sessions: 0, installations: 0, memberships: 0, invitations: 0 };
  };
  const s = new PurgeSync({ api, db: crud, forget, log: () => {}, audit: (e) => audit.push(e) });
  assertEquals(await s.tick(), 1);
  assertEquals(t[PURGE_SYNC_CLASS][0].after, "u01");
  fail = false;
  assertEquals(await s.tick(), 2);
  assertEquals(seen, ["u01", "u02", "u03"]);
  // The audit carries the id and the reason only.
  assertEquals(audit[1], { userId: "u02", reason: "email_unverified", outcome: "failure" });
  assert(audit.every((e) => Object.keys(e).sort().join() === "outcome,reason,userId"));
});

Deno.test("purge sync: an engine-auth without account/purged-since turns the job off", async () => {
  const { crud } = memCrud();
  const logs: string[] = [];
  let calls = 0;
  const api: PurgedApi = {
    purgedSince: () => {
      calls++;
      return Promise.reject(new AccountApiError("unknown_operation", "unknown method"));
    },
  };
  const s = new PurgeSync({
    api,
    db: crud,
    forget: () => Promise.reject(new Error("never")),
    log: (m) => logs.push(m),
    audit: () => {},
  });
  assertEquals(await s.tick(), 0);
  assertEquals(await s.tick(), 0);
  assertEquals(calls, 1);
  assert(logs.some((l) => l.includes("0.1.15")));
});

Deno.test("forgetAccount: sessions, linked installations, memberships and the _User through the CRUD; nothing else; twice is harmless", async () => {
  const ptr = (id: string) => ({ __type: "Pointer", className: "_User", objectId: id });
  const db = queryDb({
    _User: [{ objectId: "u1", username: "ana" }, { objectId: "u2", username: "bea" }],
    _Installation: [
      { objectId: "i1", installationId: "d1", user: ptr("u1") },
      { objectId: "i2", installationId: "d2", user: ptr("u2") },
      { objectId: "i3", installationId: "d3" },
    ],
    Note: [{ objectId: "n1", owner: ptr("u1"), ACL: { u1: { read: true, write: true } } }],
  });
  const cloud = cloudStub();
  const published: string[] = [];
  const schema = { resolve: async () => null, validate: () => ({ valid: true, errors: [] }) };
  const crud = (RestCrudTrait as any).create({
    traits: {
      db,
      schema,
      cloud,
      liveQuery: {
        publish: async (op: string, c: string, o: Row) =>
          void published.push(`${op}:${c}:${o.objectId}`),
      },
    },
  }).crud;
  const ended: string[] = [];
  const forgot: string[] = [];
  const deps = {
    endSessions: async (id: string) => (ended.push(id), 2),
    crud,
    tenant: {
      forgetUser: async (id: string) => (forgot.push(id), { memberships: 1, invitations: 0 }),
    },
  };
  const out = await forgetAccount(deps, "u1");
  assertEquals(out, { user: true, sessions: 2, installations: 1, memberships: 1, invitations: 0 });
  assertEquals(db.rows._User.map((r: Row) => r.objectId), ["u2"]);
  assertEquals(db.rows._Installation.map((r: Row) => r.objectId), ["i2", "i3"]);
  assertEquals(db.rows.Note.length, 1); // the user's other objects stay
  assert(cloud.log.includes("beforeDelete:_User") && cloud.log.includes("afterDelete:_User"));
  await new Promise((r) => setTimeout(r, 0));
  assert(published.includes("delete:_User:u1"), published.join());
  // Again (a lease that expired mid-page, a restart): nothing left, no error.
  const again = await forgetAccount(deps, "u1");
  assertEquals(again, {
    user: false,
    sessions: 2,
    installations: 0,
    memberships: 1,
    invitations: 0,
  });
  assertEquals([ended, forgot], [["u1", "u1"], ["u1", "u1"]]);
});

Deno.test("tenant forgetUser: every membership ends (a last owner's too), invitations it sent are revoked, those to it stay", async () => {
  const db = fakeDb();
  const published: Row[] = [];
  const traits: Record<string, any> = {
    db,
    liveQuery: {
      publish: async (op: string, className: string, object: Row) =>
        void published.push({ op, className, object }),
    },
  };
  const tenant = (TenantTrait as any).create({ traits }).tenant;
  await db.create("_TenantMember", { tenantId: "t1", userId: "u1", role: "owner" });
  await db.create("_TenantMember", { tenantId: "t2", userId: "u1", role: "member" });
  await db.create("_TenantMember", { tenantId: "t1", userId: "u2", role: "member" });
  await db.create("_TenantInvitation", {
    tenantId: "t1",
    email: "x@example.test",
    status: "pending",
    invitedBy: "user:u1",
  });
  await db.create("_TenantInvitation", {
    tenantId: "t1",
    email: "y@example.test",
    status: "accepted",
    invitedBy: "user:u1",
  });
  await db.create("_TenantInvitation", {
    tenantId: "t2",
    email: "u1@example.test",
    status: "pending",
    invitedBy: "key:k1",
  });
  assertEquals(await tenant.forgetUser("u1"), { memberships: 2, invitations: 1 });
  assertEquals((await db.find("_TenantMember", {})).map((r: Row) => r.userId), ["u2"]);
  assertEquals(
    (await db.find("_TenantInvitation", {})).map((r: Row) => r.status),
    ["revoked", "accepted", "pending"],
  );
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(published.map((p) => `${p.op}:${p.className}:${p.object.tenantId}`), [
    "delete:_TenantMember:t1",
    "delete:_TenantMember:t2",
  ]);
  assertEquals(await tenant.forgetUser("u1"), { memberships: 0, invitations: 0 });
});

Deno.test("purge sync: any reason engine-auth gives is cleaned the same way and recorded in the audit line", async () => {
  const { crud } = memCrud();
  const api = new FakePurged([
    { id: "u1", purgedAt: 10, reason: "email_unverified" },
    { id: "u2", purgedAt: 11, reason: "anonymous_inactive" },
    { id: "u3", purgedAt: 12, reason: "some_future_reason" },
  ]);
  const seen: string[] = [];
  const audit: Row[] = [];
  const forget = async (id: string, reason: string) => {
    seen.push(`${id}:${reason}`);
    return { user: true, sessions: 0, installations: 0, memberships: 0, invitations: 0 };
  };
  const s = new PurgeSync({ api, db: crud, forget, log: () => {}, audit: (e) => audit.push(e) });
  assertEquals(await s.tick(), 3);
  assertEquals(seen, ["u1:email_unverified", "u2:anonymous_inactive", "u3:some_future_reason"]);
  assertEquals(audit.map((e) => [e.userId, e.reason, e.outcome]), [
    ["u1", "email_unverified", "success"],
    ["u2", "anonymous_inactive", "success"],
    ["u3", "some_future_reason", "success"],
  ]);
});
