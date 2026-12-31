/**
 * Clients register their own `_Installation` (Parse `/installations`), with or without a session: the CRUD routes
 * through the router (aliases and access included), the field allowlist, and that each installation is only its
 * device's (X-Parse-Installation-Id) or its user's. Listing, counting and deleting stay master.
 */
import { assert, assertEquals } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";
import { ZenithError } from "../../src/core/errors.ts";

type Doc = Record<string, any>;

/** Equality filters and the Parse operations the CRUD stores (AddUnique, Remove, Increment, Delete). */
function memDb() {
  const rows: Record<string, Doc[]> = {};
  let seq = 0;
  const t = (c: string) => (rows[c] ??= []);
  const apply = (r: Doc, data: Doc) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === "object" && typeof v.__op === "string") {
        const cur: unknown[] = Array.isArray(r[k]) ? r[k] : [];
        if (v.__op === "Delete") delete r[k];
        else if (v.__op === "Increment") r[k] = (r[k] ?? 0) + v.amount;
        else if (v.__op === "AddUnique") {
          r[k] = [...cur, ...v.objects.filter((o: unknown) => !cur.includes(o))];
        } else if (v.__op === "Remove") r[k] = cur.filter((o) => !v.objects.includes(o));
      } else r[k] = v;
    }
  };
  return {
    rows,
    find: async (c: string, where: Doc = {}, opts: { limit?: number } = {}) =>
      structuredClone(
        t(c).filter((r) => Object.entries(where).every(([k, v]) => r[k] === v)).slice(
          0,
          opts.limit ?? Infinity,
        ),
      ),
    read: async (c: string, id: string) =>
      structuredClone(t(c).find((r) => r.objectId === id) ?? null),
    create: async (c: string, data: Doc) => {
      const row = { ...structuredClone(data), objectId: `i${++seq}` };
      t(c).push(row);
      return structuredClone(row);
    },
    update: async (c: string, id: string, data: Doc) => {
      const r = t(c).find((x) => x.objectId === id)!;
      apply(r, data);
      return structuredClone(r);
    },
    delete: async (c: string, w: string | Doc) => {
      const hit = (r: Doc) =>
        typeof w === "string"
          ? r.objectId === w
          : Object.entries(w).every(([k, v]) => v?.$ne !== undefined ? r[k] !== v.$ne : r[k] === v);
      rows[c] = t(c).filter((r) => !hit(r));
    },
  };
}

function setup() {
  const db = memDb();
  const noop = async () => {};
  const cloud = {
    runBeforeFind: noop,
    runAfterFind: noop,
    runBeforeSave: noop,
    runAfterSave: noop,
    runBeforeDelete: noop,
    runAfterDelete: noop,
  };
  const schema = { resolve: async () => null, validate: () => ({ valid: true, errors: [] }) };
  const caps = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const router = new ZenithRouter();
  for (const r of caps["crud-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const call = async (ctx: ZenithRequestContext, method: string, path: string, body?: unknown) => {
    // createRequestHandler turns a thrown ZenithError into its response; the router alone does not.
    const res = await dispatch(
      new Request(`http://x${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }),
      ctx,
    ).catch((e) => {
      if (!(e instanceof ZenithError)) throw e;
      return Response.json(e.toJSON(), { status: e.httpStatus });
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { db, call };
}

const device = (id: string): ZenithRequestContext => ({ appId: "a", installationId: id });
const user = (uid: string, installationId?: string): ZenithRequestContext => ({
  appId: "a",
  auth: { userId: uid, roles: [] },
  ...(installationId ? { installationId } : {}),
});
const master: ZenithRequestContext = { appId: "a", masterKey: true };
const reg = (extra: Doc = {}) => ({
  deviceType: "android",
  deviceToken: "tok-1",
  pushType: "fcm",
  channels: ["news"],
  appVersion: "1.0",
  ...extra,
});

Deno.test("installations: an anonymous device registers itself by its header, reads and updates only its own", async () => {
  const { db, call } = setup();
  const created = await call(device("dev-a"), "POST", "/installations", reg());
  assertEquals(created.status, 201);
  const id = created.body.objectId;
  const row = db.rows._Installation[0];
  assertEquals([row.installationId, row.deviceToken, row.channels], ["dev-a", "tok-1", ["news"]]);
  assertEquals(row.ACL, {}, "no user: only its device (and the master) reach it");

  assertEquals((await call(device("dev-a"), "GET", `/installations/${id}`)).status, 200);
  const upd = await call(device("dev-a"), "PUT", `/installations/${id}`, {
    channels: { __op: "AddUnique", objects: ["sports"] },
    badge: 3,
  });
  assertEquals(upd.status, 200);
  assertEquals(db.rows._Installation[0].channels, ["news", "sports"]);

  // Another device, an anonymous caller without the header, a signed-in stranger: it does not exist for them.
  for (const ctx of [device("dev-b"), { appId: "a" }, user("u9")]) {
    assertEquals((await call(ctx, "GET", `/installations/${id}`)).status, 404);
    assertEquals((await call(ctx, "PUT", `/installations/${id}`, { badge: 0 })).status, 404);
  }
});

Deno.test("installations: with a session it belongs to the user too; POST with its id again updates it", async () => {
  const { db, call } = setup();
  const created = await call(
    user("u1", "dev-a"),
    "POST",
    "/classes/_Installation",
    reg({
      user: { __type: "Pointer", className: "_User", objectId: "u1" },
    }),
  );
  assertEquals(created.status, 201);
  const id = created.body.objectId;
  assertEquals(db.rows._Installation[0].ACL, { u1: { r: true, w: true } });
  // The user from another device (another header) still reaches it.
  assertEquals((await call(user("u1", "dev-other"), "GET", `/installations/${id}`)).status, 200);

  // Parse SDKs POST again on each launch: the same installationId updates, 200.
  const again = await call(device("dev-a"), "POST", "/installations", { deviceToken: "tok-2" });
  assertEquals([again.status, again.body.objectId], [200, id]);
  assertEquals(db.rows._Installation.length, 1);
  assertEquals(db.rows._Installation[0].deviceToken, "tok-2");

  // Someone else's installationId (in the body, without that header) is refused, and nothing changes.
  const steal = await call(user("u2"), "POST", "/installations", reg({ installationId: "dev-a" }));
  assertEquals(steal.status, 409);
  assertEquals(db.rows._Installation[0].deviceToken, "tok-2");
});

Deno.test("installations: the names Parse's Dart SDK gives desktops are device types", async () => {
  const { db, call } = setup();
  const r = await call(
    device("d"),
    "POST",
    "/installations",
    reg({ installationId: "d", deviceType: "MacOS" }),
  );
  assertEquals([r.status, db.rows._Installation[0].deviceType], [201, "MacOS"]);
});

Deno.test("installations: only allowlisted fields, no ACL, user only the caller, ids immutable", async () => {
  const { db, call } = setup();
  const bad: Array<[ZenithRequestContext, Doc, number]> = [
    [device("d"), reg({ isAdmin: true }), 400],
    [device("d"), reg({ channels: ["bad channel!"] }), 400],
    [device("d"), reg({ badge: -1 }), 400],
    [device("d"), reg({ deviceType: undefined }), 400],
    [device("d"), reg({ deviceType: "mac os!" }), 400],
    [device("d"), reg({ user: { __type: "Pointer", className: "_User", objectId: "u1" } }), 403],
    [
      user("u1", "d"),
      reg({ user: { __type: "Pointer", className: "_User", objectId: "u2" } }),
      403,
    ],
    [device("d"), reg({ installationId: "other" }), 400],
    [{ appId: "a" }, reg({ installationId: "d" }), 401],
  ];
  for (const [ctx, body, status] of bad) {
    const r = await call(ctx, "POST", "/installations", body);
    assertEquals(r.status, status, JSON.stringify(body));
  }
  // Parse's mobile SDKs register again a deleted installation with the ACL it had: it is not theirs to set.
  const { status, body } = await call(
    device("d"),
    "POST",
    "/installations",
    reg({ ACL: { "*": { read: true, write: true } } }),
  );
  assertEquals([status, db.rows._Installation.at(-1)!.ACL], [201, {}]);
  for (const change of [{ installationId: "x" }, { deviceType: "ios" }, { ACL: {} }]) {
    const r = await call(device("d"), "PUT", `/installations/${body.objectId}`, change);
    assert(r.status >= 400, JSON.stringify(change));
  }
});

Deno.test("installations: listing, counting and deleting stay master; the master sees everything", async () => {
  const { db, call } = setup();
  const { body } = await call(device("d"), "POST", "/installations", reg());
  // Without a session the generic route answers too (anonymous reads): the class is still master-only.
  assertEquals((await call(device("d"), "GET", "/installations")).status, 403);
  assertEquals((await call(user("u1", "d"), "GET", "/installations")).status, 403);
  assertEquals(
    (await call(user("u1", "d"), "DELETE", `/installations/${body.objectId}`)).status,
    403,
  );
  assertEquals((await call(master, "GET", "/installations")).body.results.length, 1);
  assertEquals((await call(master, "DELETE", `/installations/${body.objectId}`)).status, 200);
  assertEquals(db.rows._Installation.length, 0);
});

Deno.test("installations: two first registrations of one device racing end as one row (unique index)", async () => {
  const { db, call } = setup();
  // As MongoDB with the unique index on installationId: both find nothing, the second insert fails with 11000.
  const find = db.find, create = db.create;
  db.find = async (...a: Parameters<typeof find>) => {
    const r = await find(...a);
    await new Promise((res) => setTimeout(res, 5));
    return r;
  };
  db.create = async (c: string, data: Doc) => {
    if (
      c === "_Installation" &&
      db.rows._Installation?.some((r) => r.installationId === data.installationId)
    ) {
      throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    }
    return await create(c, data);
  };
  const [a, b] = await Promise.all([
    call(device("dev-r"), "POST", "/installations", reg()),
    call(device("dev-r"), "POST", "/installations", reg({ badge: 2 })),
  ]);
  assertEquals([a.status, b.status].sort(), [200, 201]);
  assertEquals(db.rows._Installation.length, 1);
});

Deno.test("installations: a phone that changes installation keeps one row per token, as in Parse", async () => {
  const { db, call } = setup();
  const ids = () => db.rows._Installation.map((r) => r.installationId).sort();
  await call(device("old"), "POST", "/installations", reg({ appIdentifier: "com.a" }));
  await call(device("other-app"), "POST", "/installations", reg({ appIdentifier: "com.b" }));
  await call(device("other-phone"), "POST", "/installations", reg({ deviceToken: "tok-2" }));
  const added = await call(
    device("new"),
    "POST",
    "/installations",
    reg({ appIdentifier: "com.a" }),
  );
  assertEquals(added.status, 201);
  assertEquals(ids(), ["new", "other-app", "other-phone"]);

  // The token may also arrive later, in an update.
  const late = await call(device("late"), "POST", "/installations", {
    deviceType: "android",
    appIdentifier: "com.a",
  });
  assertEquals(ids().length, 4, "no token, nothing to compare");
  await call(device("late"), "PUT", `/installations/${late.body.objectId}`, {
    deviceToken: "tok-1",
  });
  assertEquals(ids(), ["late", "other-app", "other-phone"]);
});
