/** The cron parser every schedule of the engine uses: fields, timezones and clock changes. */
import { assertEquals, assertThrows } from "@std/assert";
import { nextCron, parseCron } from "../../src/core/cron.ts";
import { cronTiming, nextRun, parseSchedule } from "../../src/core/cloud-schedule.ts";

const runs = (expression: string, from: string, n: number, timezone?: string) => {
  const cron = parseCron(expression, timezone);
  const out: string[] = [];
  let t = Date.parse(from);
  for (let i = 0; i < n; i++) {
    t = nextCron(cron, t)!;
    out.push(new Date(t).toISOString().slice(0, 16));
  }
  return out;
};

Deno.test("cron: the standard fields, in UTC", () => {
  // 2026-01-10 is a Saturday.
  assertEquals(runs("*/5 * * * *", "2026-01-10T10:57:30Z", 3), [
    "2026-01-10T11:00",
    "2026-01-10T11:05",
    "2026-01-10T11:10",
  ]);
  // A step that does not divide the hour starts again at each hour.
  assertEquals(runs("*/25 * * * *", "2026-01-10T10:30:00Z", 4), [
    "2026-01-10T10:50",
    "2026-01-10T11:00",
    "2026-01-10T11:25",
    "2026-01-10T11:50",
  ]);
  assertEquals(runs("30 9-17/4 * * MON-FRI", "2026-01-10T00:00:00Z", 4), [
    "2026-01-12T09:30",
    "2026-01-12T13:30",
    "2026-01-12T17:30",
    "2026-01-13T09:30",
  ]);
  assertEquals(runs("0 0 1,15 * *", "2026-01-10T00:00:00Z", 3), [
    "2026-01-15T00:00",
    "2026-02-01T00:00",
    "2026-02-15T00:00",
  ]);
  // Both days restricted: either one is enough.
  assertEquals(runs("0 0 13 * 5", "2026-01-10T00:00:00Z", 3), [
    "2026-01-13T00:00",
    "2026-01-16T00:00",
    "2026-01-23T00:00",
  ]);
  assertEquals(
    runs("0 0 * * 7", "2026-01-10T00:00:00Z", 1),
    runs("0 0 * * 0", "2026-01-10T00:00:00Z", 1),
  );
  assertEquals(runs("0 0 29 2 *", "2026-01-10T00:00:00Z", 2), [
    "2028-02-29T00:00",
    "2032-02-29T00:00",
  ]);
  // Strictly after: a run never gives itself back.
  assertEquals(runs("0 12 * * *", "2026-01-10T12:00:00Z", 1), ["2026-01-11T12:00"]);
});

Deno.test("cron: a timezone, and the days its clock changes", () => {
  assertEquals(runs("0 9 * * *", "2026-03-28T12:00:00Z", 2, "Europe/Madrid"), [
    "2026-03-29T07:00",
    "2026-03-30T07:00",
  ]);
  assertEquals(runs("0 9 * * *", "2026-03-27T12:00:00Z", 1, "Europe/Madrid"), ["2026-03-28T08:00"]);
  // Forward (2026-03-29 02:00 → 03:00): 02:30 does not exist and runs once the clock has jumped.
  assertEquals(runs("30 2 * * *", "2026-03-28T12:00:00Z", 2, "Europe/Madrid"), [
    "2026-03-29T01:00",
    "2026-03-30T00:30",
  ]);
  // Back (2026-10-25 03:00 → 02:00): 02:30 happens twice and runs once.
  assertEquals(runs("30 2 * * *", "2026-10-24T12:00:00Z", 2, "Europe/Madrid"), [
    "2026-10-25T00:30",
    "2026-10-26T01:30",
  ]);
  // Every hour follows the clock: no hour missing and none repeated.
  assertEquals(runs("0 * * * *", "2026-10-24T23:30:00Z", 4, "Europe/Madrid"), [
    "2026-10-25T00:00",
    "2026-10-25T01:00",
    "2026-10-25T02:00",
    "2026-10-25T03:00",
  ]);
  // A zone whose midnight is the hour that does not exist.
  assertEquals(runs("0 0 * * *", "2024-04-25T12:00:00Z", 2, "Africa/Cairo"), [
    "2024-04-25T22:00",
    "2024-04-26T21:00",
  ]);
});

Deno.test("cron: agrees with checking every minute, in several zones", () => {
  for (const zone of ["UTC", "America/New_York", "Australia/Lord_Howe", "Asia/Kolkata"]) {
    for (const expression of ["*/20 * * * *", "15 */6 * * *", "5 * 1-7 * MON"]) {
      const cron = parseCron(expression, zone);
      const from = Date.UTC(2026, 9, 1), to = Date.UTC(2026, 10, 8);
      const naive: number[] = [];
      const f = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        weekday: "short",
        day: "numeric",
        month: "numeric",
        hour: "numeric",
        minute: "numeric",
      });
      for (let t = from + 60_000; t < to; t += 60_000) {
        const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value]));
        const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
        const [day, isWeekday] = [cron.days.has(Number(p.day)), cron.weekdays.has(weekday)];
        if (
          cron.minutes.has(Number(p.minute)) && cron.hours.has(Number(p.hour)) &&
          cron.months.has(Number(p.month)) && (cron.eitherDay ? day || isWeekday : day && isWeekday)
        ) naive.push(t);
      }
      const got: number[] = [];
      for (let t = nextCron(cron, from)!; t < to; t = nextCron(cron, t)!) got.push(t);
      assertEquals(got, naive, `${expression} ${zone}`);
    }
  }
});

Deno.test("cron: what is wrong is refused, never read as something else", () => {
  for (
    const bad of [
      "",
      "* * * *",
      "* * * * * *",
      "60 * * * *",
      "* 24 * * *",
      "* * 0 * *",
      "* * * 13 *",
      "* * * * 8",
      "*/0 * * * *",
      "*/90 * * * *",
      "5/10 * * * *",
      "9-5 * * * *",
      "1,,2 * * * *",
      "@daily",
      "0 0 * * FUNDAY",
      "0 0 30 2 *",
    ]
  ) assertThrows(() => parseCron(bad), Error, "cron:", bad);
  assertThrows(() => parseCron("* * * * *", "Nowhere/City"), Error, "timezone:");
});

Deno.test("Zen.Cloud.schedule: cron and a timezone; the simple shapes keep their signature", () => {
  const next = (o: Parameters<typeof parseSchedule>[1], from: string) =>
    new Date(nextRun(parseSchedule("s", o).timing, Date.parse(from))!).toISOString();
  assertEquals(
    next({ cron: "0 9 * * 1", timezone: "Europe/Madrid", job: "j" }, "2026-01-10T00:00:00Z"),
    "2026-01-12T08:00:00.000Z",
  );
  assertEquals(
    next({ at: "09:00", timezone: "Europe/Madrid", job: "j" }, "2026-07-10T12:00:00Z"),
    "2026-07-11T07:00:00.000Z",
  );
  assertEquals(cronTiming("*/15 * * * *"), { kind: "every", ms: 900_000 });
  assertEquals(cronTiming("*/7 * * * *").kind, "cron");
});
