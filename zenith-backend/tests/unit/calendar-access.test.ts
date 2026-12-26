/**
 * Calendar routes open to users: a user connects its own channel (the credentials are never returned), its events
 * and slots carry the channel's ACL (also when a sync writes them), a sync links events only to CRM records the
 * owner may read, another user's channel or event is a 404, and booking stays with the master key.
 */
import { assertEquals } from "@std/assert";
import { CalendarSyncTrait } from "../../src/traits/calendar/calendar.sync.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

const future = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

function setup() {
  const db = memDb();
  const t = (CalendarSyncTrait as any).create({ traits: { db } });
  return { db, call: routerFor(t.calendar_routes), api: t.calendarSync };
}

async function channelOf(call: any, id: string, extra: Record<string, unknown> = {}) {
  const r = await call(user(id), "POST", "/zen/calendar/channels", {
    name: `${id} cal`,
    email: `${id}@example.test`,
    provider: "custom",
    credentials: { refreshToken: "secret-token" },
    ...extra,
  });
  assertEquals(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

Deno.test("calendar: a user's channel is its own and its credentials never come back", async () => {
  const { call, db } = setup();
  const ch = await channelOf(call, "u1");
  assertEquals(ch.credentials, undefined);
  assertEquals(ch.createdBy.objectId, "u1");
  assertEquals(ch.ACL, { u1: { read: true, write: true } });
  assertEquals(db.rows.CalendarChannel[0].credentials, { refreshToken: "secret-token" });
  assertEquals(
    (await call(user("u1"), "POST", "/zen/calendar/channels", {
      email: "a@example.test",
      provider: "custom",
      status: "paused",
    })).status,
    400,
  );

  const list = await call(user("u1"), "GET", "/zen/calendar/channels");
  assertEquals(list.body.results.map((c: any) => [c.objectId, c.credentials]), [[
    ch.objectId,
    undefined,
  ]]);
  assertEquals((await call(user("u2"), "GET", "/zen/calendar/channels")).body.results, []);
  assertEquals(
    (await call(master, "GET", "/zen/calendar/channels")).body.results[0].credentials,
    undefined,
  );

  assertEquals(
    (await call(user("u2"), "POST", `/zen/calendar/channels/${ch.objectId}/sync`)).status,
    404,
  );
  assertEquals(
    (await call(user("u1"), "POST", `/zen/calendar/channels/${ch.objectId}/sync`)).status,
    501,
    "no adapter for its provider: nothing was synced",
  );
  assertEquals(
    (await call(user("u2"), "DELETE", `/zen/calendar/channels/${ch.objectId}`)).status,
    404,
  );
  assertEquals(
    (await call(user("u1"), "DELETE", `/zen/calendar/channels/${ch.objectId}`)).status,
    204,
  );
});

Deno.test("calendar: events and slots carry the channel's ACL; another user's are a 404", async () => {
  const { call } = setup();
  const ch = await channelOf(call, "u1");
  const theirs = await channelOf(call, "u2");
  const ev = await call(user("u1"), "POST", "/zen/calendar/events", {
    channelId: ch.objectId,
    title: "Demo",
    startAt: future(1),
    endAt: future(2),
  });
  assertEquals(ev.status, 201);
  assertEquals(ev.body.ACL, { u1: { read: true, write: true } });
  const id = ev.body.objectId;

  // Not in someone else's channel, and not with server fields.
  assertEquals(
    (await call(user("u1"), "POST", "/zen/calendar/events", {
      channelId: theirs.objectId,
      title: "x",
      startAt: future(1),
      endAt: future(2),
    })).status,
    404,
  );
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/calendar/events/${id}`, { externalId: "x" })).status,
    400,
  );
  for (const [method, body] of [["GET"], ["PUT", { title: "x" }], ["DELETE"]] as const) {
    assertEquals((await call(user("u2"), method, `/zen/calendar/events/${id}`, body)).status, 404);
  }
  assertEquals((await call(user("u1"), "GET", "/zen/calendar/events")).body.total, 1);
  assertEquals((await call(user("u2"), "GET", "/zen/calendar/events")).body.total, 0);
  assertEquals(
    (await call(user("u2"), "POST", "/zen/calendar/conflicts", {
      channelId: ch.objectId,
      startAt: future(1),
      endAt: future(2),
    })).status,
    404,
  );
  const conflicts = await call(user("u1"), "POST", "/zen/calendar/conflicts", {
    channelId: ch.objectId,
    startAt: future(1),
    endAt: future(3),
  });
  assertEquals(conflicts.body.hasConflicts, true);

  // Linking to a CRM record the user cannot read is a 404.
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/calendar/events/${id}`, {
      targetClassName: "Contact",
      targetId: "C404",
    })).status,
    404,
  );

  const slot = await call(user("u1"), "POST", `/zen/calendar/channels/${ch.objectId}/slots`, {
    startAt: future(5),
    endAt: future(6),
  });
  assertEquals(slot.body.ACL, { u1: { read: true, write: true } });
  assertEquals(
    (await call(user("u2"), "GET", `/zen/calendar/channels/${ch.objectId}/slots`)).status,
    404,
  );
  assertEquals(
    (await call(user("u1"), "GET", `/zen/calendar/channels/${ch.objectId}/slots`)).body.results
      .length,
    1,
  );
  // Booking for someone else stays with the master key.
  assertEquals(
    (await call(user("u2"), "POST", `/zen/calendar/slots/${slot.body.objectId}/book`, {
      email: "x@example.test",
    })).status,
    403,
  );
  const booked = await call(master, "POST", `/zen/calendar/slots/${slot.body.objectId}/book`, {
    email: "x@example.test",
  });
  assertEquals(booked.body.event.ACL, { u1: { read: true, write: true } });

  // iCal feeds: the channel's owner only (the feed itself is checked below, through the API).
  assertEquals(
    (await call(user("u2"), "GET", `/zen/calendar/ics/channel/${ch.objectId}`)).status,
    404,
  );
});

Deno.test("calendar: a sync writes events with the channel's ACL and links only CRM records the owner reads", async () => {
  const { call, db, api } = setup();
  const ch = await channelOf(call, "u1");
  const mine = await db.create("Contact", {
    email: "mine@example.test",
    ACL: { u1: { r: true, w: true } },
  });
  await db.create("Contact", { email: "hidden@example.test", ACL: { u2: { r: true, w: true } } });
  api.registerAdapter({
    provider: "custom",
    fetchEvents: async () => [
      {
        externalId: "e1",
        title: "With mine",
        startAt: future(1),
        endAt: future(2),
        attendees: [{ email: "mine@example.test" }],
      },
      {
        externalId: "e2",
        title: "With hidden",
        startAt: future(3),
        endAt: future(4),
        attendees: [{ email: "hidden@example.test" }],
      },
    ],
    createEvent: async () => ({ externalId: "x" }),
    updateEvent: async () => {},
    deleteEvent: async () => {},
  });
  const res = await call(user("u1"), "POST", `/zen/calendar/channels/${ch.objectId}/sync`);
  assertEquals(res.body.created, 2);
  const byId = Object.fromEntries(db.rows.CalendarEvent.map((e: any) => [e.externalId, e]));
  assertEquals(byId.e1.targetId, mine.objectId);
  assertEquals(byId.e2.targetId, null);
  assertEquals(byId.e1.ACL, { u1: { r: true, w: true } });
  assertEquals((await call(user("u2"), "GET", "/zen/calendar/events")).body.total, 0);

  const ics = await api.icsForRecord("Contact", mine.objectId, { user: { objectId: "u2" } });
  assertEquals((await ics.text()).includes("BEGIN:VEVENT"), false);
  const own = await api.icsForRecord("Contact", mine.objectId, { user: { objectId: "u1" } });
  assertEquals((await own.text()).includes("SUMMARY:With mine"), true);
});

Deno.test("calendar: anonymous callers and API keys without a session are refused", async () => {
  const { call } = setup();
  assertEquals((await call(anon, "GET", "/zen/calendar/events")).status, 401);
  assertEquals((await call(keyOnly, "GET", "/zen/calendar/channels")).status, 403);
});

Deno.test("calendar: a field with CR/LF cannot inject iCalendar lines; RRULE, URL and emails are checked", async () => {
  const { call, api } = setup();
  const ch = await channelOf(call, "u1");
  const base = { channelId: ch.objectId, title: "t", startAt: future(1), endAt: future(2) };
  for (
    const bad of [
      { recurrence: "FREQ=DAILY\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:evil\r\nSUMMARY:INJECTED" },
      { title: "x\r\nATTENDEE:mailto:evil@example.test" },
      { location: "a\nb" },
      { recurrence: "EVERY DAY" },
      { meetingUrl: "javascript:alert(1)" },
      { meetingUrl: "https://x.test/\r\nX:1" },
      { attendees: [{ email: "a@b.test\r\nX:1" }] },
      { attendees: [{ email: "a@b.test", name: "n\r\nX:1" }] },
    ]
  ) {
    const r = await call(user("u1"), "POST", "/zen/calendar/events", { ...base, ...bad });
    assertEquals(r.status, 400, JSON.stringify(bad));
  }
  const ok = await call(user("u1"), "POST", "/zen/calendar/events", {
    ...base,
    title: "Plan; review, \\ done",
    description: "line 1\nline 2",
    recurrence: "FREQ=WEEKLY;BYDAY=MO,WE",
    meetingUrl: "https://meet.example.test/abc",
    attendees: [{ email: "ana@example.test", name: 'Ana "A" López' }],
  });
  assertEquals(ok.status, 201, JSON.stringify(ok.body));
  const ics = await (await api.icsForChannel(ch.objectId, { user: { objectId: "u1", roles: [] } }))
    .text();
  assertEquals(ics.includes("SUMMARY:Plan\\; review\\, \\\\ done"), true, ics);
  assertEquals(ics.includes("DESCRIPTION:line 1\\nline 2"), true, ics);
  assertEquals(ics.includes("RRULE:FREQ=WEEKLY;BYDAY=MO,WE"), true, ics);
  assertEquals(ics.includes('ATTENDEE;CN="Ana A López":mailto:ana@example.test'), true, ics);
  // Every line ends in CRLF and none is longer than 75 octets.
  for (const line of ics.split("\r\n")) {
    assertEquals(new TextEncoder().encode(line).length <= 75, true, line);
    assertEquals(/[\r\n]/.test(line), false);
  }
  assertEquals(ics.split("\r\n").filter((l) => l === "BEGIN:VEVENT").length, 1);
});

Deno.test("calendar: events a sync wrote with line breaks are escaped on output", async () => {
  const { call, db, api } = setup();
  const ch = await channelOf(call, "u1");
  await db.create("CalendarEvent", {
    channelId: ch.objectId,
    title: "x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:INJECTED",
    startAt: future(1),
    endAt: future(2),
    status: "confirmed",
    recurrence: "FREQ=DAILY\r\nX-EVIL:1",
    meetingUrl: "https://x.test/\r\nX-EVIL:2",
    attendees: [{ email: "e@x.test\r\nX-EVIL:3", name: "n" }],
    ACL: ch.ACL,
  });
  const ics = await (await api.icsForChannel(ch.objectId, { user: { objectId: "u1", roles: [] } }))
    .text();
  assertEquals(ics.split("\r\n").filter((l) => l === "BEGIN:VEVENT").length, 1, ics);
  assertEquals(/\r\n(SUMMARY:INJECTED|X-EVIL)/.test(ics), false, ics);
});

Deno.test("calendar: ranges and conflicts compare instants, however the date was written", async () => {
  const { call, api, db } = setup();
  const ch = await channelOf(call, "u1");
  const add = (title: string, startAt: unknown, endAt: unknown, status = "confirmed") =>
    db.create("CalendarEvent", {
      channelId: ch.objectId,
      title,
      startAt,
      endAt,
      status,
      ACL: db.rows.CalendarChannel[0].ACL,
    });
  // The same hour three ways: UTC, fourteen hours ahead (already the next day there) and a Date.
  await add("utc", "2026-12-24T10:00:00.000Z", "2026-12-24T11:00:00.000Z");
  await add("ahead", "2026-12-25T00:00:00+14:00", "2026-12-25T01:00:00+14:00");
  await add("date", new Date("2026-12-24T10:00:00Z"), new Date("2026-12-24T11:00:00Z"));
  await add("long", "2026-12-01T00:00:00.000Z", "2026-12-31T00:00:00.000Z");
  await add("after", "2026-12-24T11:00:00.000Z", "2026-12-24T12:00:00.000Z");
  await add("old", "2020-01-01T10:00:00.000Z", "2020-01-01T11:00:00.000Z");
  await add("off", "2026-12-24T10:00:00.000Z", "2026-12-24T11:00:00.000Z", "cancelled");
  const titles = (rows: any[]) => rows.map((e) => e.title).sort();
  const clash = await api.checkConflicts(
    ch.objectId,
    "2026-12-24T10:30:00Z",
    "2026-12-24T11:00:00Z",
  );
  assertEquals(titles(clash.conflicts), ["ahead", "date", "long", "utc"]);
  const range = "from=2026-12-24T10:15:00Z&to=2026-12-24T10:45:00Z&status=confirmed";
  const list = await call(user("u1"), "GET", `/zen/calendar/events?${range}`);
  assertEquals([titles(list.body.results), list.body.total], [["ahead", "date", "long", "utc"], 4]);
  const page = await call(user("u1"), "GET", "/zen/calendar/events?limit=2&skip=1");
  assertEquals([page.body.results.length, page.body.total], [2, 7]);
  assertEquals((await call(user("u1"), "GET", "/zen/calendar/events?from=never")).status, 400);
});

Deno.test("calendar: a change the provider refuses is a 502 and is not made here either", async () => {
  const { call, db, api } = setup();
  const ch = await channelOf(call, "u1", { provider: "caldav" });
  let up = true;
  const answer = <T>(v: T) => up ? Promise.resolve(v) : Promise.reject(new Error("401 expired"));
  api.registerAdapter({
    provider: "caldav",
    fetchEvents: () => answer([]),
    createEvent: () => answer({ externalId: "x1" }),
    updateEvent: () => answer(undefined),
    deleteEvent: () => answer(undefined),
  });
  const event = {
    channelId: ch.objectId,
    title: "Call",
    startAt: future(1),
    endAt: future(2),
  };
  const made = await call(user("u1"), "POST", "/zen/calendar/events", event);
  assertEquals([made.status, made.body.externalId], [201, "x1"]);
  up = false;
  const path = `/zen/calendar/events/${made.body.objectId}`;
  for (
    const res of [
      await call(user("u1"), "POST", "/zen/calendar/events", event),
      await call(user("u1"), "PUT", path, { title: "Moved" }),
      await call(user("u1"), "DELETE", path),
      await call(user("u1"), "POST", `/zen/calendar/channels/${ch.objectId}/sync`),
    ]
  ) assertEquals([res.status, res.body.code], [502, 100], JSON.stringify(res.body));
  assertEquals(db.rows.CalendarEvent.map((e: any) => [e.title, e.status]), [["Call", "confirmed"]]);
  assertEquals(db.rows.CalendarChannel[0].errorMsg, "401 expired");
});

Deno.test("calendar: with too many repetitions to look at, nobody is told that the time is free", async () => {
  const db = memDb();
  const api = (CalendarSyncTrait as any).create({ traits: { db } }).calendarSync;
  const master = { master: true };
  const { objectId: channelId } = await api.createChannel(
    { email: "ana@example.test", provider: "custom" },
    master,
  );
  const series = (i: number, recurrence: string, startAt: string) => ({
    objectId: `s${i}`,
    channelId,
    title: `s${i}`,
    status: "confirmed",
    startAt,
    endAt: startAt.replace("09:00", "10:00"),
    recurrence,
  });
  const at = ["2027-03-01T12:00:00Z", "2027-03-01T13:00:00Z"] as const;
  const range = { channelId, from: at[0], to: at[1] };
  const event = { channelId, title: "x", startAt: at[0], endAt: at[1] };

  db.rows.CalendarEvent = [];
  // Ordinary ones, at another hour: free, and nothing else is said.
  for (let i = 0; i < 2000; i++) {
    db.rows.CalendarEvent.push(series(i, "FREQ=WEEKLY;COUNT=500", "2026-01-05T09:00:00.000Z"));
  }
  assertEquals(await api.checkConflicts(channelId, ...at, master), {
    hasConflicts: false,
    conflicts: [],
  });
  assertEquals(await api.listEvents(range, master), { results: [], total: 0 });

  // One more than the limit: it was not looked at.
  db.rows.CalendarEvent.push(series(2000, "FREQ=YEARLY", "2020-06-01T09:00:00.000Z"));
  const over = { hasConflicts: true, conflicts: [], incomplete: true };
  assertEquals(await api.checkConflicts(channelId, ...at, master), over);

  // One that takes too long is told by its name.
  const slow = "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;COUNT=999999";
  db.rows.CalendarEvent.splice(0, 2001, series(0, slow, "1000-01-01T09:00:00.000Z"));
  assertEquals(await api.checkConflicts(channelId, ...at, master), over);
  const list = await api.listEvents(range, master);
  assertEquals([list.incomplete, list.results[0].title, list.results[0].occurrencesIncomplete], [
    true,
    "s0",
    true,
  ]);
  const made = await api.createEvent(event, master);
  assertEquals([made.conflictsDetected, made.conflictsIncomplete, made.conflicts], [true, true, 0]);

  // 2,000 of them, for one check.
  db.rows.CalendarEvent = Array.from(
    { length: 2000 },
    (_, i) => series(i, slow, "1000-01-01T09:00:00.000Z"),
  );
  assertEquals(await api.checkConflicts(channelId, ...at, master), over);
});
