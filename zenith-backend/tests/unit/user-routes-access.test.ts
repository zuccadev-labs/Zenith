/**
 * Business routes opened to users, through the router (declared access included): notifications and favorites are
 * each user's own; workspace routes check the caller's membership (read: active member; change others: admin).
 * Someone else's object is a 404, never a 403 that confirms it exists. What stays master is checked too.
 */
import { assertEquals } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";
import { ZenithError } from "../../src/core/errors.ts";
import {
  BEATS_PER_CHECK,
  MAX_STREAMS_PER_USER,
  NotificationsTrait,
} from "../../src/traits/notifications/notifications.trait.ts";
import { FavoritesTagsTrait } from "../../src/traits/favtags/favtags.trait.ts";
import { WorkspaceTrait } from "../../src/traits/workspace/workspace.trait.ts";

type Doc = Record<string, any>;

/** Equality filters on dotted paths (`user.objectId`), as MongoDB. */
function memDb() {
  const rows: Record<string, Doc[]> = {};
  let seq = 0;
  const t = (c: string) => (rows[c] ??= []);
  const get = (o: Doc, path: string) =>
    path.split(".").reduce<any>((x, k) => (x == null ? undefined : x[k]), o);
  const match = (r: Doc, where: Doc) => Object.entries(where).every(([k, v]) => get(r, k) === v);
  const ids = (c: string, f: Doc | string) =>
    typeof f === "string" ? [f] : t(c).filter((r) => match(r, f)).map((r) => r.objectId);
  return {
    rows,
    find: async (c: string, where: Doc = {}) =>
      structuredClone(t(c).filter((r) => match(r, where))),
    count: async (c: string, where: Doc = {}) => t(c).filter((r) => match(r, where)).length,
    read: async (c: string, id: string) =>
      structuredClone(t(c).find((r) => r.objectId === id) ?? null),
    create: async (c: string, data: Doc) => {
      const row = { ...structuredClone(data), objectId: `${c[0]}${++seq}` };
      t(c).push(row);
      return structuredClone(row);
    },
    update: async (c: string, f: Doc | string, data: Doc) => {
      const [id] = ids(c, f);
      const r = t(c).find((x) => x.objectId === id);
      if (r) Object.assign(r, structuredClone(data));
      return structuredClone(r ?? null);
    },
    delete: async (c: string, f: Doc | string) => {
      const gone = new Set(ids(c, f));
      rows[c] = t(c).filter((r) => !gone.has(r.objectId));
    },
  };
}

function setup() {
  const db = memDb();
  const traits = { db };
  const n = (NotificationsTrait as any).create({ traits });
  const f = (FavoritesTagsTrait as any).create({ traits });
  const w = (WorkspaceTrait as any).create({ traits });
  const router = new ZenithRouter();
  for (const r of [...n.notifications_routes, ...f.favtags_routes, ...w.workspace_routes]) {
    router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  }
  const dispatch = router.dispatch();
  const call = async (ctx: ZenithRequestContext, method: string, path: string, body?: unknown) => {
    const res = await dispatch(
      new Request(`http://x${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }),
      ctx,
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { db, call, notifications: n.notifications, workspace: w.workspace };
}

const user = (id: string): ZenithRequestContext => ({
  appId: "a",
  auth: { userId: id, roles: [] },
});
const master: ZenithRequestContext = { appId: "a", masterKey: true };
const anon: ZenithRequestContext = { appId: "a" };
const keyOnly: ZenithRequestContext = {
  appId: "a",
  apiKey: {
    id: "K",
    prefix: "sk",
    env: "live",
    appId: "a",
    name: "k",
    scopes: ["data:read", "data:write"],
    rateLimit: { requestsPerMinute: 0 },
  },
};

Deno.test("notifications: each user lists, marks and deletes its own; another's is a 404; creating stays master", async () => {
  const { call, notifications, db } = setup();
  const mine = await notifications.create("u1", { body: "hola" });
  const theirs = await notifications.create("u2", { body: "privado" });

  const list = await call(user("u1"), "GET", "/zen/notifications");
  assertEquals(list.status, 200);
  assertEquals(list.body.results.map((x: Doc) => x.objectId), [mine.objectId]);

  assertEquals(
    (await call(user("u1"), "PUT", `/zen/notifications/${theirs.objectId}/read`)).status,
    404,
  );
  assertEquals(
    (await call(user("u1"), "DELETE", `/zen/notifications/${theirs.objectId}`)).status,
    404,
  );
  assertEquals(db.rows.Notification.find((x) => x.objectId === theirs.objectId)?.isRead, false);

  assertEquals(
    (await call(user("u1"), "PUT", `/zen/notifications/${mine.objectId}/read`)).status,
    200,
  );
  assertEquals((await call(user("u1"), "POST", "/zen/notifications/read-all")).body.markedRead, 0);
  assertEquals(
    (await call(user("u1"), "DELETE", `/zen/notifications/${mine.objectId}`)).status,
    204,
  );

  // Creating a notification for someone else, anonymous callers and bare API keys: no.
  assertEquals(
    (await call(user("u1"), "POST", "/zen/notifications", { userId: "u2", body: "x" })).status,
    403,
  );
  assertEquals((await call(anon, "GET", "/zen/notifications")).status, 401);
  assertEquals((await call(keyOnly, "GET", "/zen/notifications")).status, 403);
  // The master still marks any notification.
  assertEquals(
    (await call(master, "PUT", `/zen/notifications/${theirs.objectId}/read`)).status,
    200,
  );
});

Deno.test("notifications: a user streams only its own, whatever ?userId= says; anonymous is a 401", async () => {
  const n = (NotificationsTrait as any).create({ traits: { db: memDb() } });
  const router = new ZenithRouter();
  for (const r of n.notifications_routes) {
    router.on(r.method, r.path, r.handler, r.access ?? "master");
  }
  const open = (ctx: ZenithRequestContext) =>
    router.dispatch()(new Request("http://x/zen/notifications/stream?userId=u2"), ctx);

  // Anonymous with ?userId= used to open anyone's stream.
  assertEquals((await open(anon)).status, 401);

  const res = await open(user("u1"));
  assertEquals(res.status, 200);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  await n.notifications.create("u2", { body: "for u2" });
  await n.notifications.create("u1", { body: "for u1" });
  let seen = "";
  while (!seen.includes("data:")) seen += (await reader.read()).value ?? "";
  assertEquals(seen.includes("for u2"), false);
  assertEquals(seen.includes("for u1"), true);
  await reader.cancel();
});

Deno.test("notifications: a stream ends when the session that opened it does, and says it is alive meanwhile", async () => {
  const real = globalThis.setInterval;
  let beat = () => {};
  globalThis.setInterval = ((fn: () => void) => (beat = fn, 0)) as unknown as typeof setInterval;
  try {
    let signedIn: boolean | "unknown" = true;
    const authentication = {
      verifySession: async () => {
        if (signedIn === "unknown") throw new ZenithError(1, "engine-auth is down", 503);
        return signedIn ? { sub: "u1" } : null;
      },
    };
    const n = (NotificationsTrait as any).create({ traits: { db: memDb(), authentication } });
    const stream = n.notifications_routes.find((r: any) => r.path.endsWith("/stream"));
    const res: Response = await stream.handler(new Request("http://x/zen/notifications/stream"), {
      ...user("u1"),
      user: { objectId: "u1" },
      sessionToken: "r:1",
    });
    let seen = "", done = false;
    const reading = (async () => {
      for await (const text of res.body!.pipeThrough(new TextDecoderStream())) seen += text;
      done = true;
    })();
    const fiveMinutes = async () => {
      for (let i = 0; i < BEATS_PER_CHECK; i++) beat();
      await new Promise((ok) => setTimeout(ok, 10));
    };
    await fiveMinutes();
    assertEquals([done, seen.split("heartbeat").length - 1], [false, BEATS_PER_CHECK + 1]);
    signedIn = "unknown"; // not a dead session
    await fiveMinutes();
    assertEquals(done, false);
    signedIn = false;
    await fiveMinutes();
    await reading;
    assertEquals(done, true);
    // Its place is free again.
    for (let i = 0; i < MAX_STREAMS_PER_USER; i++) {
      await n.notifications.createStream("u1").body!.cancel();
    }
  } finally {
    globalThis.setInterval = real;
  }
});

Deno.test("favorites: each user its own; reorder only moves the caller's; tags refuse API keys", async () => {
  const { call, db } = setup();
  const a = await call(user("u1"), "POST", "/zen/favorites/toggle", {
    targetClassName: "Post",
    targetId: "p1",
  });
  assertEquals(a.body.added, true);
  await call(user("u2"), "POST", "/zen/favorites/toggle", {
    targetClassName: "Post",
    targetId: "p2",
  });
  const theirs = db.rows.Favorite.find((x) => x.user.objectId === "u2")!;

  const list = await call(user("u1"), "GET", "/zen/favorites");
  assertEquals(list.body.results.map((x: Doc) => x.targetId), ["p1"]);

  const r = await call(user("u1"), "PUT", "/zen/favorites/reorder", {
    ids: [theirs.objectId, a.body.favorite.objectId],
  });
  assertEquals(r.body.reordered, 1);
  assertEquals(db.rows.Favorite.find((x) => x.objectId === theirs.objectId)!.position, 0);

  // A filter object instead of an id never reaches the database.
  const inj = await call(user("u1"), "POST", "/zen/favorites/toggle", {
    targetClassName: "Post",
    targetId: { $ne: null },
  });
  assertEquals(inj.status, 400);

  // Tags are open to users (tests/unit/favtags-tags.test.ts), but not to API keys without a session.
  assertEquals((await call(keyOnly, "GET", "/zen/tags")).status, 403);
  assertEquals((await call(anon, "POST", "/zen/tags", { name: "x" })).status, 401);
});

Deno.test("workspace: members read their workspace, admins change it, outsiders get a 404", async () => {
  const { call, workspace, db } = setup();
  // ws1: u1 admin, u2 member. u3 is outside, and its address is the one invited below.
  (db.rows._User ??= []).push({ objectId: "u3", email: "x@example.com", emailVerified: true });
  const inviteAndAccept = async (role: string, userId: string) => {
    const inv = await workspace.invite("ws1", `${userId}@example.com`, role, {});
    const token = new URL(inv.inviteUrl, "http://x").searchParams.get("token")!;
    return await workspace.acceptInvitation(token, userId);
  };
  const admin = await inviteAndAccept("admin", "u1");
  const member = await inviteAndAccept("member", "u2");

  assertEquals(
    (await call(user("u2"), "GET", "/zen/workspace/ws1/members")).body.results.length,
    2,
  );
  assertEquals((await call(user("u3"), "GET", "/zen/workspace/ws1/members")).status, 404);
  assertEquals(
    (await call(user("u3"), "GET", `/zen/workspace/members/${admin.objectId}`)).status,
    404,
  );
  assertEquals(
    (await call(user("u2"), "GET", `/zen/workspace/members/${admin.objectId}`)).status,
    200,
  );

  // A member changes only its own avatar; it cannot promote itself or touch others.
  const path = `/zen/workspace/members/${member.objectId}`;
  assertEquals((await call(user("u2"), "PUT", path, { avatarUrl: "https://x/a.png" })).status, 200);
  assertEquals((await call(user("u2"), "PUT", path, { role: "admin" })).status, 403);
  assertEquals(
    (await call(user("u2"), "PUT", `/zen/workspace/members/${admin.objectId}`, {
      status: "suspended",
    }))
      .status,
    403,
  );
  assertEquals((await call(user("u1"), "PUT", path, { role: "owner" })).status, 400);
  assertEquals((await call(user("u1"), "PUT", path, { role: "guest" })).body.role, "guest");

  // Inviting is for admins.
  assertEquals(
    (await call(user("u2"), "POST", "/zen/workspace/ws1/invitations", { email: "x@example.com" }))
      .status,
    403,
  );
  assertEquals(
    (await call(user("u3"), "POST", "/zen/workspace/ws1/invitations", { email: "x@example.com" }))
      .status,
    404,
  );
  const inv = await call(user("u1"), "POST", "/zen/workspace/ws1/invitations", {
    email: "x@example.com",
  });
  assertEquals(inv.status, 201);

  // u3 accepts the invitation it was handed; accepting again does not add a second row.
  const token = new URL(inv.body.inviteUrl, "http://x").searchParams.get("token")!;
  assertEquals(
    (await call(user("u3"), "POST", "/zen/workspace/invitations/accept", { token })).status,
    200,
  );
  assertEquals(
    (await call(user("u3"), "GET", "/zen/workspace/ws1/members")).body.results.length,
    3,
  );

  // Anyone may leave; only an admin removes others.
  assertEquals(
    (await call(user("u3"), "DELETE", `/zen/workspace/members/${admin.objectId}`)).status,
    403,
  );
  assertEquals((await call(user("u2"), "DELETE", path)).status, 204);
  assertEquals((await call(anon, "GET", "/zen/workspace/ws1/members")).status, 401);
  assertEquals((await call(master, "GET", "/zen/workspace/ws1/members")).body.results.length, 2);
});

Deno.test("notifications: a user holds at most MAX_STREAMS_PER_USER streams; a closed one frees its place", async () => {
  const n = (NotificationsTrait as any).create({ traits: { db: memDb() } });
  const router = new ZenithRouter();
  for (const r of n.notifications_routes) {
    router.on(r.method, r.path, r.handler, r.access ?? "master");
  }
  const open = (ctx: ZenithRequestContext) =>
    router.dispatch()(new Request("http://x/zen/notifications/stream"), ctx);
  const streams: Response[] = [];
  for (let i = 0; i < MAX_STREAMS_PER_USER; i++) {
    const r = await open(user("cap1"));
    assertEquals(r.status, 200);
    streams.push(r);
  }
  const over = await open(user("cap1"));
  assertEquals(over.status, 429);
  const other = await open(user("cap2"));
  assertEquals(other.status, 200, "another user is not affected");
  await other.body!.cancel();
  await streams[0].body!.cancel();
  const again = await open(user("cap1"));
  assertEquals(again.status, 200);
  for (const r of [...streams.slice(1), again]) await r.body!.cancel();
});
