/**
 * Collaboration and timeline open to users: an item attached to a record is as visible as the record (CLP `get`
 * and read ACL, as `/classes` decides), the server sets the author, writes are allowlisted, and only the author
 * changes or deletes an item. A record the caller cannot read is a 404, with or without items.
 */
import { assert, assertEquals } from "@std/assert";
import { CollaborationTrait } from "../../src/traits/collaboration/collaboration.trait.ts";
import { TimelineTrait } from "../../src/traits/timeline/timeline.trait.ts";
import { canReadRecord } from "../../src/traits/rest/record-access.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

/** Project: open CLP; Secret: closed CLP (master only), like a trait's own collection; Ghost: not in the schema. */
const schema = {
  resolve: async (c: string) =>
    c === "Project"
      ? { className: c, clp: {} }
      : c === "Secret"
      ? { className: c, clp: { get: {}, find: {} } }
      : null,
};

async function setup() {
  const db = memDb();
  const stored: Record<string, Uint8Array> = {};
  const storage = {
    upload: async (name: string, data: Uint8Array, opts: any) => {
      stored[name] = data;
      return db.create("_File", {
        name,
        url: `/files/${name}`,
        contentType: opts.contentType,
        ACL: opts.acl,
      });
    },
    presignedUrl: async (name: string) => `/files/signed/${name}?sig=x`,
    delete: async (name: string) => {
      delete stored[name];
      return true;
    },
  };
  const traits = { db, schema, storage };
  const c = (CollaborationTrait as any).create({ traits });
  const t = (TimelineTrait as any).create({ traits });
  const call = routerFor([...c.collaboration_routes, ...t.timeline_routes]);
  // d1: everyone reads it (no ACL); d2: only u1; s1: closed class.
  const d1 = await db.create("Project", { name: "public project" });
  const d2 = await db.create("Project", { name: "u1 project", ACL: { u1: { r: true, w: true } } });
  const s1 = await db.create("Secret", { name: "secret" });
  return { db, call, d1, d2, s1, stored };
}

Deno.test("record access: CLP get, read ACL, server classes and unknown classes", async () => {
  const db = memDb();
  const d = await db.create("Project", { ACL: { u1: { r: true } } });
  const pub = await db.create("Project", {});
  const s = await db.create("Secret", {});
  const u = (id: string) => ({ master: false, user: { objectId: id, roles: [] } });
  assert(await canReadRecord({ db, schema }, "Project", d.objectId, u("u1")));
  assert(!(await canReadRecord({ db, schema }, "Project", d.objectId, u("u2"))));
  assert(await canReadRecord({ db, schema }, "Project", pub.objectId, u("u2")));
  assert(!(await canReadRecord({ db, schema }, "Secret", s.objectId, u("u1"))));
  assert(!(await canReadRecord({ db, schema }, "Ghost", "x", u("u1"))));
  assert(!(await canReadRecord({ db, schema }, "_User", "u1", u("u1"))));
  assert(!(await canReadRecord({ db, schema }, "Project", "missing", u("u1"))));
  assert(!(await canReadRecord({ db, schema: null }, "Project", pub.objectId, u("u1"))));
  assert(await canReadRecord({ db, schema }, "Secret", s.objectId, { master: true, user: null }));
});

Deno.test("collaboration: notes and comments follow the record; the server sets the author", async () => {
  const { db, call, d1, d2, s1 } = await setup();
  const note = await call(user("u1"), "POST", "/zen/notes", {
    title: "n",
    body: { blocks: [] },
    targetClassName: "Project",
    targetId: d2.objectId,
  });
  assertEquals(note.status, 201);
  assertEquals(note.body.author.objectId, "u1");

  // u2 cannot read d2: its notes, comments and attachments are a 404, and so is adding one.
  for (const kind of ["notes", "comments", "attachments"]) {
    assertEquals(
      (await call(user("u2"), "GET", `/zen/${kind}/Project/${d2.objectId}`)).status,
      404,
    );
  }
  assertEquals(
    (await call(user("u2"), "POST", "/zen/notes", {
      title: "x",
      targetClassName: "Project",
      targetId: d2.objectId,
    })).status,
    404,
  );
  assertEquals(
    (await call(user("u2"), "PUT", `/zen/notes/${note.body.objectId}`, { title: "x" })).status,
    404,
  );
  // Closed classes, server classes and records that do not exist look the same.
  for (const [cls, id] of [["Secret", s1.objectId], ["_User", "u1"], ["Project", "nope"]]) {
    assertEquals(
      (await call(user("u1"), "POST", "/zen/comments", {
        body: "hi",
        targetClassName: cls,
        targetId: id,
      })).status,
      404,
    );
  }

  // Forged fields are refused: author, an operator in the body JSON, unknown fields.
  for (
    const extra of [
      { author: { __type: "Pointer", className: "_User", objectId: "u2" } },
      { body: { $where: "1" } },
      { createdAt: "2000-01-01" },
    ]
  ) {
    assertEquals(
      (await call(user("u1"), "POST", "/zen/notes", {
        title: "x",
        targetClassName: "Project",
        targetId: d1.objectId,
        ...extra,
      })).status,
      400,
    );
  }

  // On a record both read, u2 comments; only the author edits or deletes.
  const ana = await db.create("_User", { username: "ana" });
  const comment = await call(user("u2"), "POST", "/zen/comments", {
    body: "hola",
    targetClassName: "Project",
    targetId: d1.objectId,
    mentions: [{ objectId: ana.objectId, username: "ana" }],
  });
  assertEquals(comment.status, 201);
  assertEquals(comment.body.author.objectId, "u2");
  const list = await call(user("u1"), "GET", `/zen/comments/Project/${d1.objectId}`);
  assertEquals(list.body.results.length, 1);
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/comments/${comment.body.objectId}`, { body: "x" })).status,
    403,
  );
  assertEquals(
    (await call(user("u1"), "DELETE", `/zen/comments/${comment.body.objectId}`)).status,
    403,
  );
  assertEquals(
    (await call(user("u2"), "PUT", `/zen/comments/${comment.body.objectId}`, { body: "editado" }))
      .body.body,
    "editado",
  );
  assertEquals(
    (await call(user("u2"), "DELETE", `/zen/comments/${comment.body.objectId}`)).status,
    204,
  );
  assertEquals(
    (await call(master, "DELETE", `/zen/notes/${note.body.objectId}`)).status,
    204,
  );
});

Deno.test("collaboration: tasks — records, own tasks without one, assignees move them", async () => {
  const { call, d1, d2 } = await setup();
  // A user assigns tasks only to itself.
  assertEquals(
    (await call(user("u1"), "POST", "/zen/tasks", { title: "t", assigneeId: "u2" })).status,
    403,
  );
  const own = await call(user("u1"), "POST", "/zen/tasks", { title: "mine" });
  assertEquals(own.body.assignee.objectId, "u1");
  const onD2 = await call(user("u1"), "POST", "/zen/tasks", {
    title: "on d2",
    targetClassName: "Project",
    targetId: d2.objectId,
  });
  const byMaster = await call(master, "POST", "/zen/tasks", {
    title: "for u2",
    targetClassName: "Project",
    targetId: d1.objectId,
    assigneeId: "u2",
  });

  // Without a record: the caller's tasks (author or assignee).
  const u1 = await call(user("u1"), "GET", "/zen/tasks");
  assertEquals(u1.body.results.map((x: any) => x.title).sort(), ["mine", "on d2"]);
  const u2 = await call(user("u2"), "GET", "/zen/tasks");
  assertEquals(u2.body.results.map((x: any) => x.title), ["for u2"]);
  // A record u2 cannot read.
  assertEquals(
    (await call(user("u2"), "GET", `/zen/tasks?targetClassName=Project&targetId=${d2.objectId}`))
      .status,
    404,
  );
  assertEquals((await call(user("u2"), "PUT", `/zen/tasks/${own.body.objectId}`, {})).status, 404);
  assertEquals(
    (await call(user("u2"), "DELETE", `/zen/tasks/${onD2.body.objectId}`)).status,
    404,
  );

  // The assignee moves its task, nothing else.
  const id = byMaster.body.objectId;
  const done = await call(user("u2"), "PUT", `/zen/tasks/${id}`, { status: "done" });
  assertEquals(done.status, 200);
  assert(done.body.completedAt);
  assertEquals((await call(user("u2"), "PUT", `/zen/tasks/${id}`, { title: "x" })).status, 403);
  assertEquals((await call(user("u2"), "DELETE", `/zen/tasks/${id}`)).status, 403);
  // Another reader of d1 sees it but cannot touch it.
  assertEquals((await call(user("u3"), "PUT", `/zen/tasks/${id}`, { status: "todo" })).status, 403);
});

Deno.test("collaboration: attachments pass the upload limits, are stored for the uploader and signed for readers", async () => {
  const { call, d1, d2, db, stored } = await setup();
  const form = (name: string, type: string, bytes: Uint8Array) => {
    const f = new FormData();
    f.append("file", new File([bytes as BlobPart], name, { type }));
    return f;
  };
  // The router harness sends JSON; multipart goes straight to the handler with the router's context shape.
  const traits = {
    db,
    schema,
    storage: {
      upload: async (name: string, data: Uint8Array, opts: any) => {
        stored[name] = data;
        return db.create("_File", { name, url: `/files/${name}`, ACL: opts.acl });
      },
      presignedUrl: async (name: string) => `/files/signed/${name}?sig=x`,
      delete: async () => true,
    },
  };
  const c = (CollaborationTrait as any).create({ traits });
  const upload = c.collaboration_routes.find((r: any) =>
    r.method === "POST" && r.path === "/zen/attachments"
  );
  const send = (uid: string, targetId: string, f: FormData) =>
    upload.handler(
      new Request(`http://x/zen/attachments?targetClassName=Project&targetId=${targetId}`, {
        method: "POST",
        body: f,
      }),
      { master: false, user: { objectId: uid, roles: [] }, appId: "a" },
    );

  const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3]);
  assertEquals((await send("u2", d2.objectId, form("a.png", "image/png", png))).status, 404);
  // HTML declared as an image is refused, like POST /files.
  const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
  assertEquals((await send("u1", d1.objectId, form("a.png", "image/png", html))).status, 415);
  const ok = await send("u1", d1.objectId, form("a.png", "image/png", png));
  assertEquals(ok.status, 201);
  const att = await ok.json();
  assertEquals(att.author.objectId, "u1");
  const file = db.rows._File.find((x: any) => x.name === att.fileName);
  assertEquals(file?.ACL, { u1: { r: true, w: true } });

  const list = await call(user("u2"), "GET", `/zen/attachments/Project/${d1.objectId}`);
  assertEquals(list.body.results.length, 1);
  assert(list.body.results[0].downloadUrl.startsWith("/files/signed/"));
  assertEquals(
    (await call(user("u2"), "DELETE", `/zen/attachments/${att.objectId}`)).status,
    403,
  );
});

Deno.test("timeline: 404 unless the record is readable; activities need an ACL that lets the user read", async () => {
  const { call, db, d1, d2 } = await setup();
  await call(user("u1"), "POST", "/zen/notes", {
    title: "n",
    targetClassName: "Project",
    targetId: d2.objectId,
  });
  await db.create("Activity", {
    recordClassName: "Project",
    recordId: d1.objectId,
    subject: "all",
  });
  await db.create("Activity", {
    recordClassName: "Project",
    recordId: d1.objectId,
    subject: "u2 only",
    ACL: { u2: { r: true } },
  });
  await call(user("u1"), "POST", "/zen/comments", {
    body: "c",
    targetClassName: "Project",
    targetId: d1.objectId,
  });

  assertEquals((await call(user("u2"), "GET", `/zen/timeline/Project/${d2.objectId}`)).status, 404);
  assertEquals(
    (await call(user("u1"), "GET", `/zen/timeline/Project/${d2.objectId}`)).body.results.length,
    1,
  );
  const u2 = await call(user("u2"), "GET", `/zen/timeline/Project/${d1.objectId}`);
  assertEquals(u2.body.results.map((x: any) => x._timelineType).sort(), ["Activity", "Comment"]);
  assertEquals(
    u2.body.results.find((x: any) => x._timelineType === "Activity").subject,
    "u2 only",
  );
  const u1 = await call(user("u1"), "GET", `/zen/timeline/Project/${d1.objectId}`);
  assertEquals(u1.body.results.map((x: any) => x._timelineType), ["Comment"]);
  assertEquals(
    (await call(master, "GET", `/zen/timeline/Project/${d1.objectId}`)).body.results.length,
    3,
  );
});

Deno.test("collaboration and timeline: anonymous callers and API keys without a session are refused", async () => {
  const { call, d1 } = await setup();
  assertEquals((await call(anon, "GET", `/zen/notes/Project/${d1.objectId}`)).status, 401);
  assertEquals((await call(keyOnly, "GET", `/zen/timeline/Project/${d1.objectId}`)).status, 403);
  assertEquals(
    (await call(keyOnly, "POST", "/zen/comments", {
      body: "x",
      targetClassName: "Project",
      targetId: d1.objectId,
    })).status,
    403,
  );
});

Deno.test("record access: CRM records (closed to /classes) follow their own ACL and workspace", async () => {
  const db = memDb();
  const u = (id: string) => ({ master: false, user: { objectId: id, roles: [] } });
  const mine = await db.create("Contact", { name: "c", ACL: { u1: { r: true, w: true } } });
  const shared = await db.create("Contact", {
    name: "s",
    ACL: { u1: { r: true, w: true } },
    workspaceId: "ws1",
  });
  const legacy = await db.create("Contact", { name: "no ACL" });
  await db.create("WorkspaceMember", {
    workspaceId: "ws1",
    user: { __type: "Pointer", className: "_User", objectId: "u2" },
    role: "guest",
    status: "active",
  });
  // The schema would refuse a closed class; the CRM's rule decides instead.
  const closed = { resolve: async () => ({ clp: { get: {}, find: {} } }) };
  const can = (id: string, user: string) =>
    canReadRecord({ db, schema: closed }, "Contact", id, u(user));
  assertEquals(await can(mine.objectId, "u1"), true);
  assertEquals(await can(mine.objectId, "u2"), false);
  assertEquals(
    await can(shared.objectId, "u2"),
    true,
    "a workspace member reads what is shared to it",
  );
  assertEquals(await can(shared.objectId, "u3"), false);
  assertEquals(await can(legacy.objectId, "u1"), false, "no ACL: master only, as in the CRM");
  assertEquals(
    await canReadRecord({ db, schema: closed }, "Contact", legacy.objectId, {
      master: true,
      user: null,
    }),
    true,
  );
});

Deno.test("record access: a tenant-scoped record is readable only from a request of its customer (timeline route)", async () => {
  const { defineSchema } = await import("../../src/core/cloud-schema.ts");
  defineSchema("Project", {}, { tenantScoped: true });
  try {
    const { db, call } = await setup();
    const acme = await db.create("Project", { name: "acme project", tenantId: "acme" });
    const u = (tenantId?: string) => ({
      master: false,
      user: { objectId: "u1", roles: [] },
      ...(tenantId ? { requestTenant: tenantId } : {}),
    });
    assert(await canReadRecord({ db, schema }, "Project", acme.objectId, u("acme")));
    assert(!(await canReadRecord({ db, schema }, "Project", acme.objectId, u("globex"))));
    assert(!(await canReadRecord({ db, schema }, "Project", acme.objectId, u())));
    // Through a route: the public ACL does not open another customer's record.
    const inTenant = (tenantId: string) => ({ ...user("u1"), tenantId });
    const path = `/zen/timeline/Project/${acme.objectId}`;
    assertEquals((await call(inTenant("acme"), "GET", path)).status, 200);
    assertEquals((await call(inTenant("globex"), "GET", path)).status, 404);
    assertEquals((await call(user("u1"), "GET", path)).status, 404, "no customer, no record");
  } finally {
    defineSchema("Project", {}, {});
  }
});

Deno.test("timeline: a page reads no more than it needs of each kind, and counts them all", async () => {
  const { call, db, d1 } = await setup();
  const on = { targetClassName: "Project", targetId: d1.objectId };
  const at = (i: number) => new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString();
  for (let i = 0; i < 10; i++) {
    await db.create("Note", { ...on, n: i * 2, createdAt: at(i * 2) });
    await db.create("Task", { ...on, n: i * 2 + 1, createdAt: at(i * 2 + 1) });
  }
  let most = 0;
  const find = db.find;
  db.find = async (c, where, opts) => {
    const rows = await find(c, where, opts);
    most = Math.max(most, rows.length);
    return rows;
  };
  const path = `/zen/timeline/Project/${d1.objectId}?limit=3&skip=2`;
  const { body } = await call(user("u1"), "GET", path);
  assertEquals(body.results.map((x: any) => x.n), [17, 16, 15]);
  assertEquals([body.total, body.hasMore, most], [20, true, 5]);
});

Deno.test("collaboration: a comment mentions only people who exist", async () => {
  const { db, call, d1 } = await setup();
  const ana = await db.create("_User", { username: "ana" });
  const on = { body: "look", targetClassName: "Project", targetId: d1.objectId };
  const made = await call(user("u1"), "POST", "/zen/comments", {
    ...on,
    mentions: [{ objectId: ana.objectId, username: "ana" }],
  });
  assertEquals([made.status, made.body.mentions.length], [201, 1]);
  const nobody = { mentions: [{ objectId: ana.objectId }, { objectId: "ghost" }] };
  assertEquals((await call(user("u1"), "POST", "/zen/comments", { ...on, ...nobody })).status, 400);
  const path = `/zen/comments/${made.body.objectId}`;
  assertEquals((await call(user("u1"), "PUT", path, { body: "x", ...nobody })).status, 400);
});
