/**
 * The CalDAV adapter against what the real server of calendar-real.test.ts does not do: no `sync-token`, addresses of
 * somewhere else, redirects, an event changed by somebody at the same time. And that a cut loses nothing. The certificate
 * comes from the `openssl` CLI; without it these tests are skipped.
 */
// deno-lint-ignore-file no-explicit-any
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { CALDAV_LIMITS, caldavAdapter } from "../../src/traits/calendar/caldav.adapter.ts";
import { CalendarSyncTrait } from "../../src/traits/calendar/calendar.sync.trait.ts";
import { testCertificate } from "./_tls.ts";
import { memDb } from "./_route_harness.ts";

const tls = await testCertificate();
const MASTER = { master: true };
const START = Date.now() + 86_400_000;
const stamp = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, "");
const ics = (title: string, ...more: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    `DTSTART:${stamp(START)}`,
    `DTEND:${stamp(START + 3_600_000)}`,
    `SUMMARY:${title}`,
    "END:VEVENT",
    ...more,
    "END:VCALENDAR",
  ].join("\r\n");

/** A calendar in memory at `/cal/`, with `ctag` and `etag` and no `sync-token`. */
function server(objects: Record<string, string>) {
  const seen: string[] = [];
  let version = 1;
  const etags = new Map(Object.keys(objects).map((k) => [k, `"${version}"`]));
  const xml = (body: string) =>
    new Response(
      `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:s="http://calendarserver.org/ns/">${body}</d:multistatus>`,
      { status: 207 },
    );
  const response = (href: string, prop: string) =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${prop}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const self = {
    objects,
    seen,
    hook: undefined as undefined | ((req: Request) => Response | undefined),
    put(name: string, text: string) {
      objects[name] = text;
      etags.set(name, `"${++version}"`);
    },
    remove(name: string) {
      delete objects[name];
      version++;
    },
  };
  const http = Deno.serve({ hostname: "127.0.0.1", port: 0, ...tls!, onListen() {} }, async (r) => {
    const { pathname } = new URL(r.url);
    const name = pathname.replace("/cal/", "");
    const body = await r.text();
    const report = /<C:(calendar-\w+)/.exec(body)?.[1] ?? "";
    seen.push([r.method, report || name, r.headers.get("host")!.split(":")[0]].join(" "));
    const answer = self.hook?.(r);
    if (answer) return answer;
    if (r.method === "PROPFIND") {
      return xml(response(
        "/cal/",
        `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><s:getctag>${version}</s:getctag>`,
      ));
    }
    if (report === "calendar-query") {
      // With addresses that are not of this calendar: nobody asks for them.
      return xml(
        Object.keys(objects).map((k) =>
          response(`/cal/${k}`, `<d:getetag>${etags.get(k)}</d:getetag>`)
        ).join("") + response("https://elsewhere.test/x.ics", "<d:getetag>1</d:getetag>") +
          response("/other/y.ics", "<d:getetag>1</d:getetag>") +
          response("/cal/../../etc/z.ics", "<d:getetag>1</d:getetag>"),
      );
    }
    if (report === "calendar-multiget") {
      return xml(
        [...body.matchAll(/<href>\/cal\/([^<]+)<\/href>/g)].map(([, k]) =>
          objects[k]
            ? response(
              `/cal/${k}`,
              `<d:getetag>${etags.get(k)}</d:getetag><c:calendar-data>${
                objects[k]
              }</c:calendar-data>`,
            )
            : `<d:response><d:href>/cal/${k}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`
        ).join(""),
      );
    }
    if (r.method === "GET") {
      return objects[name]
        ? new Response(objects[name], { headers: { etag: etags.get(name)! } })
        : new Response(null, { status: 404 });
    }
    if (r.method === "PUT") {
      const match = r.headers.get("if-match");
      if (match && match !== etags.get(name)) return new Response(null, { status: 412 });
      self.put(name, body);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  });
  return { ...self, self, port: http.addr.port, close: () => http.shutdown() };
}

const LIMITS = { ...CALDAV_LIMITS, pageSize: 2, idleMs: 3000, ca: tls?.cert };

/** A calendar connected by the trait to `srv`, whose name only the checked address can reach. */
async function connect(srv: ReturnType<typeof server>, limits = LIMITS) {
  const db = memDb();
  const api = (CalendarSyncTrait as any).create({
    traits: { db },
    resolveHost: () => Promise.resolve(["93.184.216.34"]),
  }).calendarSync;
  const real = caldavAdapter(limits);
  const near = (c: any) => ({ ...c, resolvedAddresses: ["127.0.0.1"] });
  api.registerAdapter({
    ...real,
    syncEvents: (c: any, p: any) => real.syncEvents!(near(c), p),
    createEvent: (c: any, e: any) => real.createEvent(near(c), e),
    updateEvent: (c: any, id: string, e: any, x: any) => real.updateEvent(near(c), id, e, x),
  });
  const { objectId } = await api.createChannel({
    email: "ana@example.test",
    provider: "caldav",
    url: `https://mail.example.test:${srv.port}/cal`,
    credentials: { password: "s3cret-word" },
  }, MASTER);
  return { db, api, id: objectId, sync: () => api.syncChannel(objectId) };
}
const net = { ignore: !tls, sanitizeOps: false, sanitizeResources: false };
const none = { synced: 0, created: 0, updated: 0 };

Deno.test({
  name:
    "caldav: without sync-token, by ctag and etag; only objects of this calendar; the checked address",
  ...net,
  fn: async () => {
    const srv = server({ "a.ics": ics("A"), "b.ics": ics("B"), "c.ics": ics("C") });
    try {
      const { db, sync } = await connect(srv);
      assertEquals(await sync(), { synced: 3, created: 3, updated: 0 });
      assertEquals(
        new Set(srv.seen.map((s) => s.split(" ").at(-1))),
        new Set(["mail.example.test"]),
      );
      assertEquals(srv.seen.length, 4, srv.seen.join("\n")); // describe, query and two pages
      srv.seen.length = 0;
      assertEquals(await sync(), none);
      assertEquals(srv.seen, ["PROPFIND  mail.example.test"]);

      srv.self.put("b.ics", ics("B2"));
      srv.self.remove("c.ics");
      assertEquals(await sync(), { synced: 1, created: 0, updated: 1, removed: 1 });
      assertEquals(db.rows.CalendarEvent.map((e: any) => [e.title, e.status]), [
        ["A", "confirmed"],
        ["B2", "confirmed"],
        ["C", "cancelled"],
      ]);
      // One that is not iCalendar does not stop the others.
      srv.self.put("d.ics", "garbage");
      srv.self.put("e.ics", ics("E"));
      assertEquals(await sync(), { synced: 1, created: 1, updated: 0, skipped: 1 });
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  name: "caldav: a cut in the middle of the objects loses nothing and repeats nothing",
  ...net,
  fn: async () => {
    const day = new Date(START + 7 * 86_400_000);
    const series = ics(
      "Serie",
      "BEGIN:VEVENT",
      `RECURRENCE-ID:${stamp(+day)}`,
      `DTSTART:${stamp(+day + 1000)}`,
      "SUMMARY:Otro día",
      "END:VEVENT",
    ).replace("END:VEVENT", "RRULE:FREQ=WEEKLY\r\nEND:VEVENT");
    const srv = server({ "a.ics": ics("A"), "b.ics": series, "c.ics": ics("C") });
    try {
      const { db, sync } = await connect(srv);
      const create = db.create;
      (db as any).create = (c: string, d: any) => {
        if (d.title === "Otro día") throw new Error("the database is gone");
        return create(c, d);
      };
      await assertRejects(sync, Error, "the database is gone");
      assertEquals(db.rows.CalendarEvent.map((e: any) => e.title), ["A", "Serie"]);
      assertEquals(db.rows.CalendarChannel[0].syncState, undefined);
      (db as any).create = create;
      // The object that was left half way is read again, and the one that was whole is not.
      assertEquals(await sync(), { synced: 3, created: 2, updated: 1 });
      assertEquals(db.rows.CalendarEvent.map((e: any) => e.title).sort(), [
        "A",
        "C",
        "Otro día",
        "Serie",
      ]);
      assertEquals(db.rows.CalendarEvent[1].exdates, [day.toISOString().replace(/\d{3}Z/, "000Z")]);
      assertEquals(await sync(), none);
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  name: "caldav: a change over one made at the same time is tried again, once",
  ...net,
  fn: async () => {
    const srv = server({ "a.ics": ics("A") });
    try {
      const { db, api, sync } = await connect(srv);
      await sync();
      const { objectId } = db.rows.CalendarEvent[0];
      let times = 0;
      srv.self.hook = (r) => {
        if (r.method !== "PUT" || times++) return;
        srv.self.put("a.ics", ics("A").replace("END:VEVENT", "LOCATION:Sala\r\nEND:VEVENT"));
      };
      await api.updateEvent(objectId, { title: "Nuevo" }, MASTER);
      assertEquals(times, 2);
      assertStringIncludes(srv.objects["a.ics"], "SUMMARY:Nuevo");
      assertStringIncludes(srv.objects["a.ics"], "LOCATION:Sala");

      srv.self.hook = (r) => r.method === "PUT" ? new Response(null, { status: 412 }) : undefined;
      await assertRejects(
        () => api.updateEvent(objectId, { title: "No" }, MASTER),
        Error,
        "at the same time",
      );
      assertEquals(db.rows.CalendarEvent[0].title, "Nuevo");
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  name:
    "caldav: a redirect is not followed, and an answer over the limit or that is not CalDAV is an error",
  ...net,
  fn: async () => {
    const srv = server({});
    try {
      const { db, sync } = await connect(srv, { ...LIMITS, answerBytes: 100_000 });
      const answers: Array<[() => Response, string]> = [
        [() => Response.redirect("https://elsewhere.test/", 302), "sends to another address"],
        [() => new Response("x".repeat(200_000), { status: 207 }), "passed the limit"],
        [() => new Response("<html></html>", { status: 207 }), "is not CalDAV"],
        [() => new Response("s3cret-word", { status: 500 }), "answered 500"],
      ];
      for (const [answer, message] of answers) {
        srv.seen.length = 0;
        srv.self.hook = answer;
        await assertRejects(sync, Error, message);
        assertEquals(srv.seen.length, 1);
        assertEquals(db.rows.CalendarChannel[0].errorMsg.includes("s3cret-word"), false);
      }
      srv.self.hook = undefined;
      assertEquals(await sync(), none);
      assertEquals(db.rows.CalendarChannel[0].status, "active");
    } finally {
      await srv.close();
    }
  },
});

Deno.test("caldav: a user's url is https and public, also later; without one, the calendar is only here", async () => {
  const db = memDb();
  let address = "93.184.216.34";
  const api = (CalendarSyncTrait as any).create({
    traits: { db },
    resolveHost: () => Promise.resolve([address]),
  }).calendarSync;
  const seen: any[] = [];
  api.registerAdapter({
    provider: "caldav",
    syncEvents: async function* (c: any) {
      seen.push(c.resolvedAddresses);
      yield { objects: [], removed: [], state: {} };
    },
  });
  const user = { user: { objectId: "u1" } };
  const make = (url?: string) =>
    api.createChannel({ email: "a@example.test", provider: "caldav", url }, user);
  await assertRejects(() => make("http://dav.example.test/c/"), Error, "Only https");
  await assertRejects(() => make("https://a:b@dav.example.test/c/"), Error, "credentials");
  await assertRejects(() => make("https://dav.example.test/c/?x=1"), Error, "without ?");
  const { objectId } = await make("https://dav.example.test/c/");
  await api.syncChannel(objectId);
  assertEquals(seen, [["93.184.216.34"]]);
  address = "10.0.0.5";
  await assertRejects(() => api.syncChannel(objectId), Error, "non-public");
  assertEquals(seen.length, 1);
  await assertRejects(
    () => api.updateChannel(objectId, { url: "https://dav.example.test/d/" }, user),
    Error,
    "non-public",
  );
  await assertRejects(
    () => api.updateChannel(objectId, { name: "x" }, { user: { objectId: "u2" } }),
    Error,
  );
});
