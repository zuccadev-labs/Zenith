/**
 * iCalendar objects of anybody: what is read of them, what is refused, and that a rule without end, or one that never
 * happens, costs little. And the XML of a CalDAV server.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { changeObject, newObject, readEvents } from "../../src/traits/calendar/ics-read.ts";
import { occurrences } from "../../src/traits/calendar/recurrence.ts";
import { multistatus, parseXml } from "../../src/traits/calendar/webdav.ts";

const object = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n");
const event = (...lines: string[]) => object("BEGIN:VEVENT", "UID:u", ...lines, "END:VEVENT");
const starts = (e: any, from: string, to: string, max?: number) =>
  occurrences(e, new Date(from), new Date(to), max).map((o) => o.startAt.slice(0, 16));
const at = (startAt: string, recurrence: string, extra = {}) => ({
  startAt,
  endAt: new Date(Date.parse(startAt) + 3_600_000).toISOString(),
  recurrence,
  ...extra,
});

Deno.test("recurrence: the rules of a calendar, in its time zone", () => {
  const madrid = { timezone: "Europe/Madrid" };
  // 10:00 in Madrid, before and after the change of 28 March 2027.
  assertEquals(
    starts(at("2027-03-22T09:00:00Z", "FREQ=WEEKLY", madrid), "2027-03-20", "2027-04-06"),
    ["2027-03-22T09:00", "2027-03-29T08:00", "2027-04-05T08:00"],
  );
  // The last working day of each month.
  assertEquals(
    starts(
      at("2027-01-29T09:00:00Z", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"),
      "2027-01-01",
      "2027-05-01",
    ),
    ["2027-01-29T09:00", "2027-02-26T09:00", "2027-03-31T09:00", "2027-04-30T09:00"],
  );
  // The 31st, only where there is one.
  assertEquals(
    starts(at("2027-01-31T09:00:00Z", "FREQ=MONTHLY"), "2027-01-01", "2027-06-01"),
    ["2027-01-31T09:00", "2027-03-31T09:00", "2027-05-31T09:00"],
  );
  assertEquals(
    starts(at("2027-01-04T09:00:00Z", "FREQ=DAILY;COUNT=3"), "2027-01-05", "2028-01-01"),
    ["2027-01-05T09:00", "2027-01-06T09:00"],
  );
  // UNTIL is the moment in UTC, and the exceptions do not happen.
  assertEquals(
    starts(
      at("2027-01-04T09:00:00Z", "FREQ=DAILY;UNTIL=20270107T090000Z", {
        ...madrid,
        exdates: ["2027-01-05T09:00:00.000Z"],
      }),
      "2027-01-01",
      "2028-01-01",
    ),
    ["2027-01-04T09:00", "2027-01-06T09:00", "2027-01-07T09:00"],
  );
  // A rule that is not read counts as its first date.
  for (const rule of ["FREQ=SECONDLY", "FREQ=YEARLY;BYWEEKNO=20", "FREQ=DAILY;BYMONTHDAY=99"]) {
    assertEquals(starts(at("2027-01-04T09:00:00Z", rule), "2027-01-01", "2028-01-01").length, 1);
  }
});

Deno.test("recurrence: a rule without end, or that never happens, has a limit", () => {
  const started = performance.now();
  assertEquals(
    starts(at("2027-01-01T09:00:00Z", "FREQ=DAILY"), "2027-01-01", "9999-01-01").length,
    366,
  );
  for (
    const rule of [
      "FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=31",
      "FREQ=DAILY;COUNT=999999999",
      "FREQ=YEARLY;BYDAY=53MO;COUNT=999999",
      "FREQ=YEARLY;INTERVAL=1000000",
    ]
  ) starts(at("1000-01-01T09:00:00Z", rule), "2027-01-01", "9999-01-01", 5);
  assert(performance.now() - started < 5000, `${performance.now() - started} ms`);
});

Deno.test("ics: zones the platform does not know, and values that are not what they say", () => {
  const [outlook] = readEvents(
    "/c/1.ics",
    object(
      "BEGIN:VTIMEZONE",
      "TZID:Romance Standard Time",
      "BEGIN:STANDARD",
      "DTSTART:16010101T030000",
      "TZOFFSETFROM:+0200",
      "TZOFFSETTO:+0100",
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10",
      "END:STANDARD",
      "BEGIN:DAYLIGHT",
      "DTSTART:16010101T020000",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0200",
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3",
      "END:DAYLIGHT",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "DTSTART;TZID=Romance Standard Time:20270705T100000",
      "DURATION:PT90M",
      "SUMMARY:Verano",
      "END:VEVENT",
    ),
    "UTC",
  );
  assertEquals([outlook.startAt, outlook.endAt], [
    "2027-07-05T08:00:00.000Z",
    "2027-07-05T09:30:00.000Z",
  ]);
  const [floating] = readEvents("x", event("DTSTART:20270105T100000"), "America/Bogota");
  assertEquals(floating.startAt, "2027-01-05T15:00:00.000Z");
  const [day] = readEvents("x", event("DTSTART;VALUE=DATE:20270105"), "Europe/Madrid");
  assertEquals([day.isAllDay, day.startAt, day.endAt], [
    true,
    "2027-01-05T00:00:00.000Z",
    "2027-01-06T00:00:00.000Z",
  ]);

  const [bad] = readEvents(
    "x",
    event(
      "DTSTART:20270105T100000Z",
      "DTEND:20260105T100000Z",
      "SUMMARY:a\u0000b\\nc",
      "URL:javascript:alert(1)",
      'ATTENDEE;CN="x":mailto:a@b.test>,<c@d.test',
      "ATTENDEE:mailto:ok@example.test",
      "RRULE:FREQ=DAILY;X=\u0007",
      "STATUS:WHATEVER",
      "this is not a line",
    ),
    "UTC",
  );
  assertEquals(
    [bad.title, bad.meetingUrl, bad.recurrence, bad.status, bad.attendees.length, bad.endAt],
    ["ab c", null, null, "confirmed", 1, bad.startAt],
  );
  assertEquals(readEvents("x", event("DTSTART:20270230T100000Z"), "UTC"), []);
  assertEquals(readEvents("x", object("BEGIN:VTODO", "UID:t", "END:VTODO"), "UTC"), []);
});

Deno.test("ics: an object that is not one, too deep or too large is refused", () => {
  for (
    const text of [
      "",
      "<html>",
      "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR",
      "BEGIN:X\r\n".repeat(100_000),
      object(...Array(1001).fill("BEGIN:VEVENT\r\nDTSTART:20270101T000000Z\r\nEND:VEVENT")),
      object("X:1\r\n".repeat(60_000)),
    ]
  ) assertThrows(() => readEvents("x", text, "UTC"));
});

Deno.test("ics: a change keeps the rest of the object, and cannot add lines", () => {
  const text = event(
    "DTSTART;TZID=Europe/Madrid:20270705T100000",
    "DURATION:PT1H",
    "SUMMARY:Antes",
    "SEQUENCE:3",
    'X-KEEP;P="a;b":uno',
    "BEGIN:VALARM",
    "TRIGGER:-PT5M",
    "END:VALARM",
  );
  const changes = {
    title: "Después\r\nEND:VEVENT",
    startAt: "2027-07-05T09:00:00Z",
    endAt: "2027-07-05T10:00:00Z",
  };
  const out = changeObject("o", text, "o", changes, changes, "UTC")!;
  for (
    const l of [
      "SUMMARY:Después\\nEND:VEVENT\r\n",
      "DTSTART;TZID=Europe/Madrid:20270705T110000\r\n",
      "DTEND;TZID=Europe/Madrid:20270705T120000\r\n",
      "SEQUENCE:4\r\n",
      'X-KEEP;P="a;b":uno\r\n',
      "TRIGGER:-PT5M\r\n",
    ]
  ) assertStringIncludes(out, l);
  assert(!out.includes("DURATION"));
  assertEquals(changeObject("o", text, "o#2027-01-01T00:00:00.000Z", {}, {}, "UTC"), null);

  const made = newObject("u1", { ...changes, attendees: [] }, "a@b.test", "Europe/Madrid");
  assertEquals(made.match(/\r\nEND:VEVENT\r\n/g)!.length, 1);
  assertEquals(readEvents("o", made, "UTC")[0].title, "Después END:VEVENT");
});

Deno.test("webdav: namespaces with any prefix; entities, DOCTYPE and depth are refused", () => {
  const { responses, syncToken } = multistatus(
    '<?xml version="1.0"?><x:multistatus xmlns:x="DAV:"><x:response><x:href>/a&amp;b</x:href>' +
      '<x:propstat><x:prop><x:getetag>"1"</x:getetag></x:prop><x:status>HTTP/1.1 200 OK</x:status></x:propstat>' +
      "<x:propstat><x:prop><x:displayname/></x:prop><x:status>HTTP/1.1 404 Not Found</x:status></x:propstat></x:response>" +
      "<response xmlns='DAV:'><href><![CDATA[/c<d]]></href><status>HTTP/1.1 404 Not Found</status></response>" +
      "<x:sync-token>t</x:sync-token></x:multistatus>",
  );
  assertEquals(responses.map((r) => [r.href, r.status, [...r.props.keys()]]), [
    ["/a&b", 0, ["{DAV:}getetag"]],
    ["/c<d", 404, []],
  ]);
  assertEquals(syncToken, "t");
  for (
    const bad of [
      '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>',
      "<a><b></a></b>",
      "<a>",
      "not xml",
      "<a>".repeat(1000),
      `<a ${"b".repeat(1_000_000)}>`,
    ]
  ) assertThrows(() => parseXml(bad));
});
