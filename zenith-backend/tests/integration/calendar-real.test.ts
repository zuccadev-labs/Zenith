/**
 * The CalDAV adapter the engine brings, against a real server (Radicale, with TLS from a test CA) and MongoDB. Each test
 * runs with Zenith's own adapter and, with ENGINE_CALENDAR_LIB_DIR, with engine-calendar. Needs
 * ZENITH_TEST_MONGO and what `tools/mail-lab.sh up <folder>` prints, with its CA in DENO_CERT.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const MONGO = env("ZENITH_TEST_MONGO");
const PASSWORD = env("ZENITH_TEST_MAIL_PASSWORD");
const SERVER = env("ZENITH_TEST_CALDAV");
const ENGINE = env("ENGINE_CALENDAR_LIB_DIR");
const USER = "ana@example.test";
const MASTER = { master: true };
const DAY = 86_400_000;

const authorization = `Basic ${btoa(`${USER}:${PASSWORD}`)}`;
const dav = async (method: string, url: string, body?: string, headers = {}) => {
  const res = await fetch(url, { method, body, headers: { authorization, ...headers } });
  const text = await res.text();
  assert(res.ok, `${method} ${res.status} ${text}`);
  return text;
};
const basic = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, "");
const object = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", ...lines, "END:VCALENDAR", ""]
    .join("\r\n");
const single = (uid: string, at: number, ...extra: string[]) =>
  object(
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20260101T000000Z",
    `DTSTART:${basic(at)}`,
    `DTEND:${basic(at + 3_600_000)}`,
    `SUMMARY:${uid}`,
    ...extra,
    "END:VEVENT",
  );
const MADRID = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Madrid",
  "BEGIN:STANDARD",
  "DTSTART:19961027T030000",
  "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:19810329T020000",
  "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
];

interface Lab {
  calendars: any[];
  db: ReturnType<MongoClient["db"]>;
  /** The address of a new calendar on the server. */
  url: string;
  channel(extra?: Record<string, unknown>): Promise<string>;
  put(name: string, body: string): Promise<string>;
}

function test(name: string, replicas: number, fn: (lab: Lab) => Promise<void>) {
  for (const engine of [false, true]) testWith(engine, name, replicas, fn, () => engine);
}

function testWith(
  viaEngine: boolean,
  name: string,
  replicas: number,
  fn: (lab: Lab) => Promise<void>,
  /** Which replicas use engine-calendar. */
  onEngine: (replica: number) => boolean,
) {
  Deno.test({
    name: `calendar, real server${viaEngine ? ", engine-calendar" : ""}: ${name}`,
    ignore: !MONGO || !PASSWORD || !SERVER || (viaEngine && !ENGINE),
    sanitizeResources: false,
    sanitizeOps: false,
    fn: async () => {
      const appId = `cal${crypto.randomUUID().slice(0, 8)}`;
      const before = Deno.env.get("ZENITH_CHANNEL_SECRETS_KEY");
      Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", "k".repeat(40));
      const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
      const url = `${SERVER}/${encodeURIComponent(USER)}/${appId}/`;
      await dav("MKCALENDAR", url);
      const engines: any[] = [];
      try {
        for (let i = 0; i < replicas; i++) {
          const { engine } = await createZenithApp({
            appId,
            masterKey: "m".repeat(64),
            serverURL: "http://localhost:1/parse",
            port: 1,
            databaseURI: `${MONGO}/?directConnection=true`,
            ...(onEngine(i)
              ? {
                channelEngines: {
                  calendar: { libDir: ENGINE, ca: Deno.readTextFileSync(env("DENO_CERT")) },
                },
              }
              : {}),
          } as any);
          engines.push(engine);
        }
        const calendars = engines.map((e) => e.calendarSync);
        await fn({
          calendars,
          url,
          db: client.db(appId),
          put: (n, body) => dav("PUT", `${url}${n}.ics`, body, { "content-type": "text/calendar" }),
          channel: async (extra = {}) =>
            (await calendars[0].createChannel({
              name: "Visitas",
              email: USER,
              provider: "caldav",
              timezone: "Europe/Madrid",
              url,
              credentials: { password: PASSWORD },
              ...extra,
            }, MASTER)).objectId,
        });
      } finally {
        for (const e of engines) await e.dispose?.();
        await dav("DELETE", url).catch(() => {});
        await client.db(appId).dropDatabase();
        await client.close();
        if (before === undefined) Deno.env.delete("ZENITH_CHANNEL_SECRETS_KEY");
        else Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", before);
      }
    },
  });
}

const rows = (db: Lab["db"]) =>
  db.collection("CalendarEvent").find({}).sort({ title: 1, startAt: 1 }).toArray() as Promise<
    any[]
  >;
const iso = (d: unknown) => new Date(d as string).toISOString();
/** Tomorrow at ten (UTC). */
const TEN = Math.floor(Date.now() / DAY) * DAY + DAY + 10 * 3_600_000;

test(
  "reads what there is, then only what changes, and cancels what is gone",
  1,
  async ({ calendars: [api], db, channel, put, url }) => {
    await db.collection<any>("Contact").insertOne({ _id: "c1", email: "marta@example.test" });
    await put(
      "a",
      single(
        "a",
        TEN,
        "DESCRIPTION:uno\\, dos\\nmás",
        'ATTENDEE;CN="Ruiz, Marta";PARTSTAT=ACCEPTED:mailto:marta@example.test',
      ),
    );
    await put("b", single("b", TEN + DAY));
    await put("old", single("old", TEN - 60 * DAY));
    const id = await channel();
    assertEquals(await api.syncChannel(id), { synced: 2, created: 2, updated: 0 });
    const [a, b] = await rows(db);
    assertEquals([a.title, a.description, iso(a.startAt)], ["a", "uno, dos\nmás", iso(TEN)]);
    assertEquals(a.attendees, [
      { email: "marta@example.test", name: "Ruiz, Marta", status: "accepted" },
    ]);
    assertEquals([a.targetClassName, a.targetId], ["Contact", "c1"]);
    assertEquals(await api.syncChannel(id), { synced: 0, created: 0, updated: 0 });

    // Linked by hand: a change from the server does not undo it.
    await api.updateEvent(String(b._id), { targetClassName: "Contact", targetId: "c1" }, MASTER);
    await api.syncChannel(id);
    await put("b", single("b", TEN + 2 * DAY));
    await put("c", single("c", TEN + 3 * DAY));
    await dav("DELETE", `${url}a.ics`);
    assertEquals(await api.syncChannel(id), { synced: 2, created: 1, updated: 1, removed: 1 });
    const after = await rows(db);
    assertEquals(after.map((r) => [r.title, r.status]), [
      ["a", "cancelled"],
      ["b", "confirmed"],
      ["c", "confirmed"],
    ]);
    assertEquals([iso(after[1].startAt), after[1].targetId], [iso(TEN + 2 * DAY), "c1"]);

    // A position the server does not know any more: compared again, without repeating anything.
    await db.collection("CalendarChannel").updateMany({}, {
      $set: { syncState: { token: "http://radicale.org/ns/sync/gone" } },
    });
    await dav("DELETE", `${url}c.ics`);
    assertEquals(await api.syncChannel(id), { synced: 0, created: 0, updated: 0, removed: 1 });
    assertEquals((await rows(db)).length, 3);
  },
);

test(
  "a series keeps its hour when the clocks change, with its exceptions, and counts in the conflicts",
  1,
  async ({ calendars: [api], db, channel, put }) => {
    const event = (...lines: string[]) => [
      "BEGIN:VEVENT",
      "UID:weekly",
      "DTSTAMP:20260101T000000Z",
      ...lines,
      "END:VEVENT",
    ];
    await put(
      "weekly",
      object(
        ...MADRID,
        ...event(
          "DTSTART;TZID=Europe/Madrid:20270104T100000",
          "DTEND;TZID=Europe/Madrid:20270104T110000",
          "RRULE:FREQ=WEEKLY",
          "EXDATE;TZID=Europe/Madrid:20270111T100000",
          "SUMMARY:Equipo",
        ),
        ...event(
          "RECURRENCE-ID;TZID=Europe/Madrid:20270118T100000",
          "DTSTART;TZID=Europe/Madrid:20270118T160000",
          "DTEND;TZID=Europe/Madrid:20270118T170000",
          "SUMMARY:Equipo por la tarde",
        ),
      ),
    );
    const id = await channel();
    assertEquals(await api.syncChannel(id), { synced: 2, created: 2, updated: 0 });
    const list = async (from: string, to: string) =>
      (await api.listEvents({ channelId: id, from, to, status: "confirmed" }, MASTER)).results
        .flatMap((e: any) => (e.occurrences ?? [e]).map((o: any) => iso(o.startAt))).sort();
    assertEquals(await list("2027-01-01", "2027-01-26"), [
      "2027-01-04T09:00:00.000Z",
      "2027-01-18T15:00:00.000Z",
      "2027-01-25T09:00:00.000Z",
    ]);
    assertEquals(await list("2027-07-01", "2027-07-08"), ["2027-07-05T08:00:00.000Z"]);
    const busy = async (startAt: string, endAt: string) =>
      (await api.checkConflicts(id, startAt, endAt, MASTER)).hasConflicts;
    assertEquals(await busy("2027-07-05T08:30:00Z", "2027-07-05T09:30:00Z"), true);
    assertEquals(await busy("2027-07-05T09:00:00Z", "2027-07-05T10:00:00Z"), false);
    assertEquals(await busy("2027-01-11T09:00:00Z", "2027-01-11T10:00:00Z"), false);

    const feed = await (await api.icsForChannel(id, MASTER)).text();
    assertStringIncludes(feed, "DTSTART;TZID=Europe/Madrid:20270104T100000");
    assertStringIncludes(feed, "EXDATE;TZID=Europe/Madrid:20270111T100000");
    assertStringIncludes(feed, "EXDATE;TZID=Europe/Madrid:20270118T100000");
    assertStringIncludes(feed, "BEGIN:VTIMEZONE");

    // The change of one day is taken back on the server: that day is again the one of the series.
    await put(
      "weekly",
      object(
        ...MADRID,
        ...event(
          "DTSTART;TZID=Europe/Madrid:20270104T100000",
          "DTEND;TZID=Europe/Madrid:20270104T110000",
          "RRULE:FREQ=WEEKLY",
          "SUMMARY:Equipo",
        ),
      ),
    );
    assertEquals(await api.syncChannel(id), { synced: 1, created: 0, updated: 1, removed: 1 });
    assertEquals((await list("2027-01-01", "2027-01-26")).length, 4);
    assertEquals((await rows(db)).length, 2);
  },
);

test(
  "writes on the server, over what it has, without losing what Zenith does not know",
  1,
  async ({ calendars: [api], db, channel, put, url }) => {
    const id = await channel();
    await api.syncChannel(id);
    const made = await api.createEvent({
      channelId: id,
      title: "Visita; con, todo",
      startAt: iso(TEN),
      endAt: iso(TEN + 3_600_000),
      attendees: [{ email: "marta@example.test" }],
    }, MASTER);
    const at = new URL(made.externalId, url).href;
    const there = await dav("GET", at);
    assertStringIncludes(there, "SUMMARY:Visita\\; con\\, todo");
    assertStringIncludes(there, `ORGANIZER:mailto:${USER}`);
    // It is not read as new.
    assertEquals(await api.syncChannel(id), { synced: 0, created: 0, updated: 0 });

    const series = await api.createEvent({
      channelId: id,
      title: "Serie",
      startAt: "2027-01-04T09:00:00Z",
      endAt: "2027-01-04T10:00:00Z",
      recurrence: "FREQ=WEEKLY",
    }, MASTER);
    const text = await dav("GET", new URL(series.externalId, url).href);
    assertStringIncludes(text, "DTSTART;TZID=Europe/Madrid:20270104T100000");
    assertStringIncludes(text, "BEGIN:VTIMEZONE");

    // Changed on the server and not read yet: a change here goes over that one.
    await put(
      "alarm",
      single(
        "alarm",
        TEN,
        "X-OTHER:kept",
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "DESCRIPTION:alarm",
        "TRIGGER:-PT10M",
        "END:VALARM",
      ),
    );
    await api.syncChannel(id);
    const row = (await rows(db)).find((r) => r.title === "alarm");
    await put(
      "alarm",
      single(
        "alarm",
        TEN + DAY,
        "X-OTHER:kept",
        "LOCATION:Sala 2",
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "DESCRIPTION:alarm",
        "TRIGGER:-PT10M",
        "END:VALARM",
      ),
    );
    await api.updateEvent(String(row._id), { title: "Con alarma" }, MASTER);
    const changed = await dav("GET", `${url}alarm.ics`);
    for (const l of ["SUMMARY:Con alarma", "X-OTHER:kept", "LOCATION:Sala 2", "BEGIN:VALARM"]) {
      assertStringIncludes(changed, l);
    }
    assertStringIncludes(changed, `DTSTART:${basic(TEN + DAY)}`);
    await api.syncChannel(id);
    const read = (await rows(db)).find((r) => r.title === "Con alarma");
    assertEquals([read.location, iso(read.startAt)], ["Sala 2", iso(TEN + DAY)]);

    await api.deleteEvent(made.objectId, MASTER);
    assertEquals((await fetch(at, { headers: { authorization } })).status, 404);
    // Gone already on the server: cancelled here all the same.
    await dav("DELETE", `${url}alarm.ics`);
    await api.deleteEvent(String(read._id), MASTER);
    const cancelled = (await rows(db)).filter((r) => r.status === "cancelled").map((r) => r.title);
    assertEquals(cancelled, ["Con alarma", "Visita; con, todo"]);
  },
);

test(
  "refusals: password, certificate, private address, not a calendar, too large",
  1,
  async ({ calendars: [api], db, channel, put, url }) => {
    const errorOf = async (id: string) =>
      (await db.collection("CalendarChannel").find({}).toArray()).find((c) => String(c._id) === id)!
        .errorMsg as string;
    const wrong = await channel({ credentials: { password: "not-the-password" } });
    await assertRejects(() => api.syncChannel(wrong), Error, "did not accept");
    assertStringIncludes(
      await errorOf(wrong),
      "did not accept the user, or its password or permission",
    );
    assert(!(await errorOf(wrong)).includes("not-the-password"));
    const event = { channelId: wrong, title: "x", startAt: iso(TEN), endAt: iso(TEN + 1000) };
    await assertRejects(() => api.createEvent(event, MASTER), Error, "did not accept");
    assertEquals((await rows(db)).length, 0);
    await api.updateChannel(wrong, { credentials: { password: PASSWORD } }, MASTER);
    assertEquals(await api.syncChannel(wrong), { synced: 0, created: 0, updated: 0 });

    // The certificate is for localhost.
    const name = await channel({ url: url.replace("localhost", "127.0.0.1") });
    await assertRejects(() => api.syncChannel(name), Error, "certificate is not valid");
    const root = await channel({ url: `${SERVER}/${encodeURIComponent(USER)}/` });
    await assertRejects(() => api.syncChannel(root), Error, "not the one of a calendar");
    await assertRejects(
      () => channel({ url: url.replace("https:", "http:") }),
      Error,
      "Only https",
    );

    const own = { email: USER, provider: "caldav", url, credentials: { password: PASSWORD } };
    await assertRejects(
      () => api.createChannel(own, { user: { objectId: "u1" } }),
      Error,
      "non-public",
    );
    const later = await channel();
    await db.collection("CalendarChannel").updateMany({}, { $set: { hostsTrusted: false } });
    await assertRejects(() => api.syncChannel(later), Error, "non-public");
    await assertRejects(
      () => api.createEvent({ ...event, channelId: later }, MASTER),
      Error,
      "non-public",
    );
    await db.collection("CalendarChannel").updateMany({}, { $set: { hostsTrusted: true } });

    await put("big", single("big", TEN, `DESCRIPTION:${"x".repeat(1_100_000)}`));
    await put("small", single("small", TEN));
    assertEquals(await api.syncChannel(later), { synced: 1, created: 1, updated: 0, skipped: 1 });
  },
);

test(
  "two replicas at once write each event once",
  2,
  async ({ calendars, db, channel, put }) => {
    for (let i = 0; i < 40; i++) await put(`e${i}`, single(`e${i}`, TEN + i * 60_000));
    const id = await channel();
    const free = setInterval(
      () => void db.collection("CalendarChannel").updateMany({}, { $set: { syncLease: null } }),
      5,
    );
    try {
      // Without the lease, as if it had ended in the middle.
      await Promise.all(calendars.map((c) => c.syncChannel(id)));
    } finally {
      clearInterval(free);
    }
    await new Promise((r) => setTimeout(r, 50));
    await db.collection("CalendarChannel").updateMany({}, { $set: { syncLease: null } });
    const runs = await Promise.all([...calendars, ...calendars].map((c) => c.syncChannel(id)));
    assertEquals(runs.filter((r) => !r.busy).length, 1);
    const all = await rows(db);
    assertEquals([all.length, new Set(all.map((e) => e.externalId)).size], [40, 40]);
  },
);

test(
  "a series that ended is not cancelled when the calendar is read again from the start",
  1,
  async ({ calendars: [api], db, channel, put }) => {
    await put("ended", single("ended", TEN - 4 * DAY, "RRULE:FREQ=DAILY;COUNT=2"));
    const id = await channel();
    assertEquals((await api.syncChannel(id)).created, 1);
    // A month later, for Zenith and for the server.
    await db.collection("CalendarEvent").updateMany({}, {
      $set: { startAt: new Date(TEN - 40 * DAY), endAt: new Date(TEN - 40 * DAY + 3_600_000) },
    });
    await put("ended", single("ended", TEN - 40 * DAY, "RRULE:FREQ=DAILY;COUNT=2"));
    await db.collection("CalendarChannel").updateMany({}, { $set: { syncState: null } });
    assertEquals(await api.syncChannel(id), { synced: 0, created: 0, updated: 0 });
    assertEquals((await rows(db)).map((r) => r.status), ["confirmed"]);
  },
);

test(
  "one day of a series: changed, and then taken out",
  1,
  async ({ calendars: [api], db, channel, put, url }) => {
    const id = await channel();
    await put(
      "s",
      object(
        ...["RRULE:FREQ=DAILY", `RECURRENCE-ID:${basic(TEN + DAY)}`].flatMap((l, i) => [
          "BEGIN:VEVENT",
          "UID:s",
          "DTSTAMP:20260101T000000Z",
          `DTSTART:${basic(TEN + i * DAY)}`,
          `DTEND:${basic(TEN + i * DAY + 3_600_000)}`,
          `SUMMARY:${i ? "that day" : "every day"}`,
          l,
          "END:VEVENT",
        ]),
      ),
    );
    await api.syncChannel(id);
    const day = (await rows(db)).find((r) => r.title === "that day");
    await api.updateEvent(String(day._id), { title: "moved", location: "Sala 3" }, MASTER);
    const text = await dav("GET", `${url}s.ics`);
    for (const l of ["SUMMARY:every day", "SUMMARY:moved", "LOCATION:Sala 3"]) {
      assertStringIncludes(text, l);
    }
    await api.deleteEvent(String(day._id), MASTER);
    await api.syncChannel(id);
    const busy = async (n: number) =>
      (await api.checkConflicts(id, iso(TEN + n * DAY), iso(TEN + n * DAY + 60_000), MASTER))
        .hasConflicts;
    assertEquals([await busy(0), await busy(1), await busy(2)], [true, false, true]);
  },
);

testWith(
  true,
  "a calendar that changes adapter repeats nothing, in either direction",
  2,
  async ({ calendars: [own, viaEngine], db, channel, put, url }) => {
    await put("a", single("a", TEN));
    await put("b", single("b", TEN + DAY));
    const id = await channel();
    assertEquals((await own.syncChannel(id)).created, 2);
    await dav("DELETE", `${url}a.ics`);
    await put("c", single("c", TEN + 2 * DAY));
    assertEquals(await viaEngine.syncChannel(id), {
      synced: 1,
      created: 1,
      updated: 0,
      removed: 1,
    });
    await put("d", single("d", TEN + 3 * DAY));
    assertEquals(await own.syncChannel(id), { synced: 1, created: 1, updated: 0 });
    assertEquals((await rows(db)).map((r) => `${r.title} ${r.status}`), [
      "a cancelled",
      "b confirmed",
      "c confirmed",
      "d confirmed",
    ]);
  },
  (replica) => replica === 1,
);
