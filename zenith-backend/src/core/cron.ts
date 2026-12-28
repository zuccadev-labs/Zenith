/**
 * @module @zenith/core/cron
 *
 * The one cron parser of the engine: Cloud Code schedules, the schedules of `/cloud_code/jobs` and workflows read
 * their expressions here. Standard five fields, `minute hour day-of-month month day-of-week`:
 *
 * - `*`, a number, a range `a-b`, a step `*\/n` or `a-b/n`, and lists of those with commas;
 * - months and days of the week also by name (`JAN`, `MON`), Sunday as `0` or `7`;
 * - with both days given (neither starts with `*`), either of them matches, as cron does.
 *
 * Times are those of an IANA timezone (UTC by default). When the clock goes forward, a run at a fixed hour that the
 * day does not have happens as soon as the clock has jumped; when it goes back, it happens once. An expression with
 * `*` hours just follows the clock.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** February 29 may be eight years away (2096 to 2104). */
const HORIZON = 8 * 366 * DAY;

const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
const WEEKDAYS = "SUN MON TUE WED THU FRI SAT".split(" ");

/** A parsed expression with its timezone. */
export interface Cron {
  /** The expression, with single spaces. */
  expression: string;
  timezone: string;
  minutes: ReadonlySet<number>;
  hours: ReadonlySet<number>;
  days: ReadonlySet<number>;
  months: ReadonlySet<number>;
  weekdays: ReadonlySet<number>;
  /** Whether the hours are named: such a run is neither lost nor repeated when the clock changes. */
  fixedHours: boolean;
  /** Either day field is enough (both are restricted), or both must match. */
  eitherDay: boolean;
}

function field(text: string, what: string, min: number, max: number, names: string[] = []) {
  const bad = (why: string) => new Error(`cron: ${what} ${JSON.stringify(text)} ${why}.`);
  const number = (s: string): number => {
    const name = names.indexOf(s.toUpperCase());
    const n = name >= 0 ? name + min : /^\d{1,2}$/.test(s) ? Number(s) : NaN;
    if (!(n >= min && n <= max)) throw bad(`is not between ${min} and ${max}`);
    return n;
  };
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(\*|[A-Za-z0-9]+)(?:-([A-Za-z0-9]+))?(?:\/([0-9]+))?$/.exec(part);
    if (!m || (m[1] === "*" && m[2] !== undefined)) throw bad("is not valid");
    if (m[3] !== undefined && m[1] !== "*" && m[2] === undefined) {
      throw bad("has a step of nothing");
    }
    const from = m[1] === "*" ? min : number(m[1]);
    const to = m[1] === "*" ? max : m[2] === undefined ? from : number(m[2]);
    if (from > to) throw bad("has a range that goes backwards");
    const step = m[3] === undefined ? 1 : Number(m[3]);
    // A step longer than the field only ever matches its first value: never what whoever wrote it meant.
    if (step < 1 || step > max - min + 1) throw bad(`has a step that is not 1 to ${max - min + 1}`);
    for (let i = from; i <= to; i += step) out.add(i);
  }
  return out;
}

const zones = new Map<string, Intl.DateTimeFormat>();
function formatter(timezone: string): Intl.DateTimeFormat {
  let f = zones.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    zones.set(timezone, f);
  }
  return f;
}

/** The wall clock of `timezone` at `t`, as if it were UTC (to the minute). */
function wallAt(timezone: string, t: number): number {
  if (timezone === "UTC") return t;
  const p: Record<string, number> = {};
  for (const { type, value } of formatter(timezone).formatToParts(t)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
}

/** The timezone's name when the runtime knows it; an Error otherwise. */
export function checkTimezone(timezone: unknown): string {
  if (typeof timezone === "string" && /^[A-Za-z0-9_+\-/]{1,64}$/.test(timezone)) {
    try {
      formatter(timezone);
      return timezone;
    } catch { /* unknown to the runtime */ }
  }
  throw new Error(
    `timezone: an IANA name such as "Europe/Madrid", not ${JSON.stringify(timezone)}.`,
  );
}

/** Parses an expression; throws an Error that names what is wrong, also when no date matches it. */
export function parseCron(expression: string, timezone = "UTC"): Cron {
  const f = typeof expression === "string" ? expression.trim().split(/\s+/) : [];
  if (f.length !== 5) {
    throw new Error(
      `cron: five fields (minute hour day month weekday), not ${JSON.stringify(expression)}.`,
    );
  }
  const weekdays = field(f[4], "weekday", 0, 7, WEEKDAYS);
  if (weekdays.has(7)) weekdays.add(0);
  const cron: Cron = {
    expression: f.join(" "),
    timezone: checkTimezone(timezone),
    minutes: field(f[0], "minute", 0, 59),
    hours: field(f[1], "hour", 0, 23),
    days: field(f[2], "day", 1, 31),
    months: field(f[3], "month", 1, 12, MONTHS),
    weekdays,
    fixedHours: !f[1].startsWith("*"),
    eitherDay: !f[2].startsWith("*") && !f[4].startsWith("*"),
  };
  if (nextCron({ ...cron, timezone: "UTC" }, Date.UTC(2024, 0, 1)) === null) {
    throw new Error(`cron: ${JSON.stringify(cron.expression)} never happens.`);
  }
  return cron;
}

/** The first run strictly after `after` (ms since the epoch), or null when there is none in eight years. */
export function nextCron(cron: Cron, after: number): number | null {
  const wall = (t: number) => wallAt(cron.timezone, t);
  const dayMatches = (w: number) => {
    const d = new Date(w);
    if (!cron.months.has(d.getUTCMonth() + 1)) return false;
    const day = cron.days.has(d.getUTCDate());
    const weekday = cron.weekdays.has(d.getUTCDay());
    return cron.eitherDay ? day || weekday : day && weekday;
  };
  const matches = (w: number) =>
    dayMatches(w) && cron.hours.has(new Date(w).getUTCHours()) &&
    cron.minutes.has(new Date(w).getUTCMinutes());
  /** The clock jumped forward just before `t`: whether one of the minutes it skipped was a run. */
  const skipped = (t: number, w: number) => {
    for (let m = wall(t - MINUTE) + MINUTE; m < w; m += MINUTE) if (matches(m)) return true;
    return false;
  };
  /** The clock went back and already showed this time before. */
  const repeated = (t: number, w: number) => {
    const earlier = w - (wall(t - 3 * HOUR) - (t - 3 * HOUR));
    return earlier < t && wall(earlier) === w;
  };
  /** The instant the clock shows `target`, or the first one after it when the clock skips it. */
  const jump = (t: number, w: number, target: number) => {
    const to = t + target - w;
    const over = wall(to) - target;
    return over > 0 && wall(to - over) >= target ? to - over : to;
  };

  let t = (Math.floor(after / MINUTE) + 1) * MINUTE;
  while (t <= after + HORIZON) {
    const w = wall(t);
    if (cron.fixedHours && cron.timezone !== "UTC" && skipped(t, w)) return t;
    if (!dayMatches(w)) t = jump(t, w, (Math.floor(w / DAY) + 1) * DAY);
    else if (!cron.hours.has(new Date(w).getUTCHours())) {
      t = jump(t, w, (Math.floor(w / HOUR) + 1) * HOUR);
    } else if (!cron.minutes.has(new Date(w).getUTCMinutes())) t += MINUTE;
    else if (cron.fixedHours && cron.timezone !== "UTC" && repeated(t, w)) t += MINUTE;
    else return t;
  }
  return null;
}

/** The parser as JavaScript, for the cells that run outside Zenith (cells/cron-cell.ts). */
export const CRON_SOURCE: string = `const { parseCron, nextCron } = (() => {
const MINUTE = ${MINUTE}, HOUR = ${HOUR}, DAY = ${DAY}, HORIZON = ${HORIZON};
const MONTHS = ${JSON.stringify(MONTHS)}, WEEKDAYS = ${JSON.stringify(WEEKDAYS)};
const zones = new Map();
${[field, formatter, wallAt, checkTimezone, parseCron, nextCron].map(String).join("\n")}
return { parseCron, nextCron };
})();`;
