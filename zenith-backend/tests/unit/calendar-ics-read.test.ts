/**
 * iCalendar objects of anybody: what is read of them, what is refused, and that a rule without end, or one that never
 * happens, costs little. And the XML of a CalDAV server.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { changeObject, newObject, readEvents } from "../../src/traits/calendar/ics-read.ts";
import {
  CONFLICT_WORK,
  occurrences,
  occurrencesOf,
  REQUEST_WORK,
  SERIES_WORK,
  Work,
} from "../../src/traits/calendar/recurrence.ts";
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

const EVERY_DAY = "BYDAY=MO,TU,WE,TH,FR,SA,SU";
const DAY = 86_400_000;
/** Series that make whoever answers walk far, each in its own way, for a window of 2027. */
const HOSTILE = [
  at("0100-01-01T09:00:00Z", `FREQ=MONTHLY;${EVERY_DAY};COUNT=999999`),
  at("0100-01-01T09:00:00Z", `FREQ=YEARLY;${EVERY_DAY};COUNT=9999999`),
  at("0100-01-01T09:00:00Z", "FREQ=DAILY;BYMONTH=1;COUNT=999999"),
  at("0100-01-01T09:00:00Z", `FREQ=MONTHLY;BYDAY=${Array(110).fill("5SU")};BYSETPOS=9;COUNT=9999`),
  at("0100-01-01T09:00:00Z", `FREQ=YEARLY;${EVERY_DAY};BYSETPOS=${Array(200).fill(1)};COUNT=9999`),
  // Each time lasts a century, and none of them happens.
  at("1990-01-01T09:00:00Z", "FREQ=DAILY", {
    endAt: "2090-01-01T00:00:00Z",
    exdates: Array.from(
      { length: 15_000 },
      (_, i) => new Date(Date.UTC(1990, 0, 1, 9) + i * DAY).toISOString(),
    ),
  }),
].map((e) => ({ ...e, timezone: "Europe/Madrid" }));

Deno.test("recurrence: 2,000 hostile series share one limit, are told, and leave room for others", async () => {
  const many = Array.from({ length: 2000 }, (_, i) => HOSTILE[i % HOSTILE.length]);
  const [from, to] = [new Date("2027-03-01"), new Date("2027-03-02")];
  const work = new Work();
  let others = 0;
  const other = setInterval(() => others++, 0);
  const looked = await occurrencesOf(many, from, to, 1, work);
  clearInterval(other);
  assertEquals(looked.length, 2000);
  // Steps, not time: the last one may pass the limit by what one step costs, and no more.
  const spent = REQUEST_WORK - work.left;
  assert(spent <= REQUEST_WORK + 2000 * 1000, `${spent} steps`);
  assert(others >= REQUEST_WORK / SERIES_WORK / 4, `${others} turns for others`);
  // Whatever was not looked at to the end says so.
  assert(looked.every((s) => s.short || s.times.length === 1));
  assert(looked.at(-1)!.short);
  // Alone, each has its own limit.
  for (const e of HOSTILE) {
    const own = new Work();
    occurrences(e, from, to, 1, own);
    assert(REQUEST_WORK - own.left <= SERIES_WORK + 1000);
  }
});

Deno.test("recurrence: 2,000 ordinary series fit in the limit, over a whole year", async () => {
  const rules = [
    "FREQ=DAILY",
    "FREQ=WEEKLY;BYDAY=MO,WE,FR",
    "FREQ=WEEKLY;COUNT=500",
    "FREQ=DAILY;COUNT=5000",
    "FREQ=MONTHLY;BYDAY=-1FR;COUNT=300",
    "FREQ=YEARLY",
  ];
  const many = Array.from(
    { length: 2000 },
    (_, i) =>
      at(new Date(Date.UTC(2018, 0, 1 + i % 600, 9)).toISOString(), rules[i % rules.length], {
        timezone: "Europe/Madrid",
      }),
  );
  const work = new Work();
  const looked = await occurrencesOf(
    many,
    new Date("2027-01-01"),
    new Date("2028-01-01"),
    366,
    work,
  );
  assertEquals(looked.filter((s) => s.short).length, 0);
  assert(work.left > 0);
  const check = new Work(CONFLICT_WORK);
  await occurrencesOf(many, new Date("2027-03-01"), new Date("2027-03-02"), 1, check);
  assert(check.left > CONFLICT_WORK / 2, `${CONFLICT_WORK - check.left} steps`);
});

Deno.test("recurrence: COUNT by arithmetic gives the same as walking", () => {
  for (
    const [rule, walked] of [
      // The same rule, with a filter that takes nothing out and makes it walk.
      ["FREQ=DAILY;INTERVAL=3;COUNT=700", "BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12"],
      ["FREQ=WEEKLY;BYDAY=TU,TH;COUNT=600", "BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12"],
      [
        "FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,SA;COUNT=301",
        "BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12",
      ],
      ["FREQ=WEEKLY;COUNT=313", "BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12"],
    ]
  ) {
    for (let year = 2015; year < 2028; year++) {
      const window = [`${year}-01-01`, `${year}-12-31`] as const;
      assertEquals(
        starts(at("2015-01-07T09:00:00Z", rule), ...window),
        starts(at("2015-01-07T09:00:00Z", `${rule};${walked}`), ...window),
        `${rule} ${year}`,
      );
    }
  }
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
      // A zone of its own that makes each date walk centuries.
      object(
        "BEGIN:VTIMEZONE",
        "TZID:Mine",
        ...Array(100).fill(
          `BEGIN:STANDARD\r\nDTSTART:10000101T000000\r\nTZOFFSETFROM:+0000\r\nTZOFFSETTO:+0100\r\n` +
            `RRULE:FREQ=YEARLY;${EVERY_DAY};COUNT=999999\r\nEND:STANDARD`,
        ),
        "END:VTIMEZONE",
        "BEGIN:VEVENT",
        "DTSTART;TZID=Mine:20270101T100000",
        `EXDATE;TZID=Mine:${Array(2000).fill("20270101T100000")}`,
        "END:VEVENT",
      ),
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
