/**
 * The CRM, ERP, calendar and email routes opened to users, in a real app against MongoDB and the real engine-auth:
 * the server writes the owner and the ACL, the list filters in the database query, another user's record is a 404,
 * a mailbox's credentials never come back, and the ACL migration gives a record written before (no ACL) to its
 * owner.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=…
 */
import { assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PASSWORD = "otra frase larga para zenith";

Deno.test({
  name:
    "business records for users: CRM, ERP, calendar and email with per-object ACL, and the ACL migration",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `own${Date.now()}`;
    try {
      const master = crypto.randomUUID() + crypto.randomUUID();
      const { handler, engine } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        engineAuth: {
          issuer: ea.url,
          clientId: "zenith",
          audience: AUD,
          libDir: LIB_DIR,
          sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
        },
      } as any);
      const call = async (
        method: string,
        path: string,
        o: { body?: unknown; token?: string; master?: boolean } = {},
      ) => {
        const headers: Record<string, string> = {
          "X-Parse-Application-Id": appId,
          "content-type": "application/json",
        };
        if (o.token) headers["X-Parse-Session-Token"] = o.token;
        if (o.master) headers["X-Parse-Master-Key"] = master;
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers,
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
        });
        (req as any).__socketAddr = { hostname: o.master ? "127.0.0.1" : "198.51.100.42" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json().catch(() => null) };
      };
      const signup = async (name: string) => {
        const r = await call("POST", "/users", {
          body: { username: name, email: `${name}@example.test`, password: PASSWORD },
        });
        assertEquals(r.status, 201, JSON.stringify(r.body));
        return { id: r.body.objectId as string, token: r.body.sessionToken as string };
      };
      const ana = await signup("ana"), bob = await signup("bob");
      const db = client.db(appId);

      // ── CRM ──────────────────────────────────────────────────────────────────
      const c = await call("POST", "/zen/crm/contacts", {
        token: ana.token,
        body: { name: "Cliente", email: "cliente@example.test" },
      });
      assertEquals(c.status, 201, JSON.stringify(c.body));
      assertEquals(c.body.ACL, { [ana.id]: { read: true, write: true } });
      assertEquals(
        (await call("POST", "/zen/crm/contacts", {
          token: ana.token,
          body: { name: "x", email: "x@example.test", ownerId: bob.id },
        })).status,
        400,
      );
      assertEquals(
        (await call("GET", `/zen/crm/contacts/${c.body.objectId}`, { token: bob.token })).status,
        404,
      );
      // Written before the routes were open (no ACL): the master key's until the migration runs.
      await db.collection("Contact").insertOne({
        _id: "legacy1" as any,
        name: "Antiguo",
        email: "antiguo@example.test",
        owner: { __type: "Pointer", className: "_User", objectId: ana.id },
      });
      const before = await call("GET", "/zen/crm/contacts?count=1", { token: ana.token });
      assertEquals(before.body.results.map((x: any) => x.name), ["Cliente"]);
      assertEquals(before.body.count, 1);
      assertEquals((await call("GET", "/zen/crm/contacts", { token: bob.token })).body.results, []);
      assertEquals(
        (await call("GET", "/zen/crm/contacts", { master: true })).body.results.length,
        2,
      );

      // An upgrade applies the migration (here: forget it was applied at boot, then run).
      await db.collection("_Migration").deleteMany({ name: "crm_001_owner_acl" });
      const run = await call("POST", "/zen/migrations/run", { master: true });
      assertEquals(run.status, 200, JSON.stringify(run.body));
      const after = await call("GET", "/zen/crm/contacts?order=name", { token: ana.token });
      assertEquals(after.body.results.map((x: any) => x.name), ["Antiguo", "Cliente"]);
      assertEquals(
        (await db.collection("Contact").findOne({ _id: "legacy1" as any }))?._aclMigrated,
        true,
      );

      const lead = await call("POST", "/zen/crm/leads", {
        token: ana.token,
        body: { contactId: c.body.objectId, value: 1000 },
      });
      assertEquals(lead.status, 201, JSON.stringify(lead.body));
      const conv = await call("POST", `/zen/crm/leads/${lead.body.objectId}/convert`, {
        token: ana.token,
        body: {},
      });
      assertEquals(conv.status, 200, JSON.stringify(conv.body));
      assertEquals(
        (await call("GET", "/zen/crm/pipeline/summary", { token: ana.token })).body.totalDeals,
        1,
      );
      assertEquals(
        (await call("GET", "/zen/crm/pipeline/summary", { token: bob.token })).body.totalDeals,
        0,
      );

      // ── ERP: the customer reads its invoice; writes stay master ───────────────
      const inv = await call("POST", "/zen/erp/invoices", {
        master: true,
        body: {
          customer: { __type: "Pointer", className: "_User", objectId: bob.id },
          lines: [{ description: "x", qty: 1, price: 1 }],
        },
      });
      assertEquals(inv.status, 201, JSON.stringify(inv.body));
      assertEquals(
        (await call("GET", `/zen/erp/invoices/${inv.body.objectId}`, { token: bob.token })).status,
        200,
      );
      assertEquals(
        (await call("GET", `/zen/erp/invoices/${inv.body.objectId}`, { token: ana.token })).status,
        404,
      );
      assertEquals(
        (await call("POST", "/zen/erp/invoices", { token: bob.token, body: {} })).status === 200,
        false,
      );

      // ── Calendar and email: own channels, credentials never returned ─────────
      const cal = await call("POST", "/zen/calendar/channels", {
        token: ana.token,
        body: { email: "ana@example.test", provider: "custom", credentials: { token: "t" } },
      });
      assertEquals(cal.status, 201, JSON.stringify(cal.body));
      assertEquals(cal.body.credentials, undefined);
      const ev = await call("POST", "/zen/calendar/events", {
        token: ana.token,
        body: {
          channelId: cal.body.objectId,
          title: "Demo",
          startAt: "2030-01-01T10:00:00.000Z",
          endAt: "2030-01-01T11:00:00.000Z",
        },
      });
      assertEquals(ev.status, 201, JSON.stringify(ev.body));
      assertEquals(
        (await call("GET", `/zen/calendar/events/${ev.body.objectId}`, { token: bob.token }))
          .status,
        404,
      );
      assertEquals((await call("GET", "/zen/calendar/events", { token: bob.token })).body.total, 0);

      (engine as any).emailSync.registerAdapter({
        provider: "custom",
        fetchMessages: () => Promise.resolve([]),
        sendMessage: () => Promise.resolve({ messageId: "m0" }),
      });
      const box = await call("POST", "/zen/email/channels", {
        token: ana.token,
        body: { email: "ana@example.test", provider: "custom", credentials: { password: "p" } },
      });
      assertEquals(box.status, 201, JSON.stringify(box.body));
      const list = await call("GET", "/zen/email/channels", { token: ana.token });
      assertEquals(list.body.results.map((x: any) => x.credentials), [undefined]);
      const sent = await call("POST", "/zen/email/send", {
        token: ana.token,
        body: { channelId: box.body.objectId, to: ["c@example.test"], subject: "Hola", body: "b" },
      });
      assertEquals(sent.status, 201, JSON.stringify(sent.body));
      assertEquals((await call("GET", "/zen/email/threads", { token: ana.token })).body.total, 1);
      assertEquals((await call("GET", "/zen/email/threads", { token: bob.token })).body.total, 0);
      assertEquals(
        (await call("POST", "/zen/email/send", {
          token: bob.token,
          body: { channelId: box.body.objectId, to: ["c@example.test"], subject: "x", body: "b" },
        })).status,
        404,
      );
    } finally {
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
      await ea.stop();
    }
  },
});

Deno.test({
  name: "calendar: of several bookings of one slot at once, one gets it",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `slot${Date.now()}`;
    try {
      const { engine } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
      } as any);
      const calendar = (engine as any).calendarSync;
      const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
      const channel = await calendar.createChannel({ email: "a@example.test", provider: "custom" });
      const slot = await calendar.createSlot(channel.objectId, { startAt: at(1), endAt: at(2) });
      const booked = await Promise.allSettled(
        [1, 2, 3, 4].map((n) => calendar.bookSlot(slot.objectId, `u${n}@example.test`)),
      );
      assertEquals(booked.filter((b) => b.status === "fulfilled").length, 1);
      assertEquals((await calendar.listEvents({})).total, 1);
    } finally {
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
    }
  },
});
