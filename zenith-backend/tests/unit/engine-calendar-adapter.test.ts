/** What Zenith gives engine-calendar and what it makes of its answers, with a stand-in for the library. */
// deno-lint-ignore-file no-explicit-any
import { assertEquals, assertRejects } from "@std/assert";
import { engineCalendarAdapter } from "../../src/traits/calendar/engine-calendar.adapter.ts";

const channel = (extra: Record<string, unknown> = {}): any => ({
  email: "ana@example.test",
  provider: "caldav",
  timezone: "Europe/Madrid",
  url: "https://dav.example.test/ana/work",
  credentials: { password: "secret" },
  ...extra,
});

function engine(answer: (op: string, args: any, n: number) => any) {
  const calls: Array<{ op: string; args: any }> = [];
  return {
    calls,
    callAsync: async (op: string, args: any): Promise<any> => {
      calls.push({ op, args });
      return await answer(op, args, calls.length);
    },
  };
}

const event = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: id,
  description: null,
  location: null,
  start: "2027-01-04T10:00:00+01:00",
  end: "2027-01-04T11:00:00+01:00",
  allDay: false,
  timeZone: "Europe/Madrid",
  status: "confirmed",
  recurrence: null,
  exdates: [],
  series: null,
  occurrence: null,
  url: null,
  attendees: [],
  ...extra,
});
const object = (id: string, version = "1") => ({ id, version, events: [event(id)] });
const page = (extra: Record<string, unknown> = {}) => ({
  objects: [],
  removed: [],
  skipped: [],
  cursor: "c",
  more: false,
  full: false,
  ...extra,
});

async function read(e: any, state: unknown, known: string[], versions = new Map<string, string>()) {
  const pages: any[] = [];
  const position = {
    state,
    since: new Date("2027-01-10T00:00:00Z"),
    signal: new AbortController().signal,
    versions: () => Promise.resolve(versions),
    known: () => Promise.resolve([...known]),
  };
  for await (const p of engineCalendarAdapter(e).syncEvents!(channel(), position)) pages.push(p);
  return pages;
}

Deno.test("engine-calendar: from the start, only what was here before and did not come is gone", async () => {
  const known = ["a", "b", "unreadable", "gone"];
  const e = engine((_op, _args, n) => {
    if (n === 1) {
      known.push("made-meanwhile");
      return page({ full: true, more: true, cursor: "1", objects: [object("a"), object("new")] });
    }
    return page({ full: true, cursor: "2", objects: [object("b")], skipped: ["unreadable"] });
  });
  const pages = await read(e, { token: "of our own adapter" }, known, new Map([["a", "1"]]));
  assertEquals(e.calls.map((c) => c.args.cursor), [undefined, "1"]);
  assertEquals(e.calls[0].args.from, "2027-01-08T00:00:00.000Z");
  assertEquals(pages.map((p) => p.objects.map((o: any) => o.id)), [["new"], ["b"], []]);
  assertEquals(pages.map((p) => p.state), [undefined, undefined, { cursor: "2" }]);
  assertEquals(pages.at(-1).removed, ["gone"]);
});

Deno.test("engine-calendar: a position the server forgot starts again before anything is given up", async () => {
  const e = engine((_op, args) =>
    page(
      args.cursor
        ? { full: true, cursor: "x" }
        : { full: true, cursor: "y", objects: [object("a")] },
    )
  );
  const pages = await read(e, { cursor: "old" }, ["a", "gone"]);
  assertEquals(e.calls.map((c) => c.args.cursor), ["old", undefined]);
  assertEquals(pages.at(-1), { objects: [], removed: ["gone"], state: { cursor: "y" } });

  const same = engine(() => page({ removed: ["z"], cursor: "n" }));
  assertEquals((await read(same, { cursor: "old" }, ["a"])).map((p) => p.removed), [["z"], []]);
});

Deno.test("engine-calendar: a changed day is an event of its own and leaves the series", async () => {
  const e = engine(() =>
    page({
      objects: [{
        id: "/s.ics",
        version: "1",
        events: [
          event("/s.ics", { recurrence: "FREQ=WEEKLY", exdates: ["2027-01-11T10:00:00+01:00"] }),
          event("/s.ics#20270118T090000Z", {
            series: "/s.ics",
            occurrence: "2027-01-18T10:00:00+01:00",
            allDay: false,
          }),
        ],
      }],
    })
  );
  const [series, day] = (await read(e, { cursor: "c" }, []))[0].objects[0].events;
  assertEquals(series.exdates, ["2027-01-11T09:00:00.000Z", "2027-01-18T09:00:00.000Z"]);
  assertEquals([series.externalId, series.timezone], ["/s.ics", "Europe/Madrid"]);
  assertEquals([day.externalId, day.exdates, day.timezone], [
    "/s.ics#2027-01-18T09:00:00.000Z",
    null,
    null,
  ]);
});

Deno.test("engine-calendar: writing sends only what changes, and the day it is", async () => {
  const e = engine(() => ({ object: object("/x.ics", '"v"') }));
  const api = engineCalendarAdapter(e);
  const whole = {
    title: "t",
    description: "",
    startAt: "2027-01-04T00:00:00Z",
    endAt: "2027-01-04T00:00:00Z",
    isAllDay: true,
    attendees: [{ email: "marta@example.test" }],
  } as any;
  assertEquals(await api.createEvent(channel(), whole), { externalId: "/x.ics", version: '"v"' });
  assertEquals(e.calls[0].args.event, {
    title: "t",
    start: "2027-01-04",
    end: "2027-01-05",
    attendees: [{ email: "marta@example.test" }],
    organizer: "ana@example.test",
  });
  await api.updateEvent(channel(), "/x.ics#2027-01-04T09:00:00.000Z", whole, { description: "" });
  const { id, occurrence, event: sent } = e.calls[1].args;
  assertEquals([id, occurrence, sent], ["/x.ics", "2027-01-04T09:00:00.000Z", {
    description: null,
  }]);
  await api.updateEvent(channel(), "/x.ics", whole, { targetId: "c1" });
  assertEquals(e.calls.length, 2);
});

Deno.test("engine-calendar: a private server only when the operator wrote it, and a token instead of a password", async () => {
  const e = engine(() => ({ deleted: true }));
  const api = engineCalendarAdapter(e);
  await api.deleteEvent(channel(), "/x.ics");
  await api.deleteEvent(
    channel({ hostsTrusted: true, credentials: { accessToken: "tok" } }),
    "/x.ics",
  );
  const [user, operator] = e.calls.map((c) => c.args.connection);
  assertEquals([user.base, user.allowHosts, user.password], [
    "https://dav.example.test/ana/work/",
    undefined,
    "secret",
  ]);
  assertEquals([operator.allowHosts, operator.token, operator.password], [
    ["https://dav.example.test"],
    "tok",
    undefined,
  ]);
  const cut = engineCalendarAdapter(engine(() => Promise.reject(new Error("unknown_outcome: x"))));
  await assertRejects(() => cut.deleteEvent(channel(), "/x.ics"), Error, "may have been made");
  for (const word of ["upstream_unavailable", "bad_certificate"]) {
    const bad = engine(() => Promise.reject(new Error(`${word}: the certificate is not valid`)));
    await assertRejects(
      () => engineCalendarAdapter(bad).deleteEvent(channel(), "/x.ics"),
      Error,
      "certificate is not valid for this host",
    );
  }
});
