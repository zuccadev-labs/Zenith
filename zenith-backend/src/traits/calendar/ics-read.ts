/**
 * @module @zenith/traits/calendar/ics-read
 *
 * Reads the events of an iCalendar object (RFC 5545) of a calendar server, and changes one without losing what Zenith
 * does not know (alarms, organizer, properties of other programs): lines are kept as they came. What it reads is not
 * trusted: depth, lines and events have a limit, and every value is checked before it becomes a field.
 */
import { foldLine, icsParam, icsText, validEmail, validHttpUrl, validRRule } from "./ics.ts";
import { dateLine, stamp, vtimezone } from "./ics-dates.ts";
import { fromLocal, knownZone, occurrences, parseIcsDate, Work } from "./recurrence.ts";
import type { CalendarEvent } from "./calendar.sync.trait.ts";

const MAX_LINES = 50_000;
const MAX_DEPTH = 10;
const MAX_EVENTS = 1000;
const MAX_ATTENDEES = 500;
const MAX_EXDATES = 2000;
const DAY_MS = 86_400_000;
/** Steps ({@link Work}) to read the dates of one object, and what asking for the hour of a zone costs. */
const OBJECT_WORK = 4_000_000;
const ZONE_STEPS = 450;

export class IcsError extends Error {}

interface Line {
  name: string;
  params: Map<string, string>;
  value: string;
  /** As it came, unfolded. */
  raw: string;
}
interface Component {
  name: string;
  lines: Line[];
  children: Component[];
}
/** What the dates of an object are read with. */
interface Calendar extends Component {
  work: Work;
  /** The zones it defines, read once each. */
  zones: Map<string, Observance[]>;
}
/** The clocks of a zone from `start` on, each year when it has `yearly`. */
interface Observance {
  start: number;
  offset: number;
  before: number;
  yearly?: string;
}

/** Counts `steps` of the work of reading `calendar`: an object made to take long is refused. */
function spend(calendar: Calendar, steps: number): void {
  calendar.work.left -= steps;
  if (calendar.work.left < 0) throw new IcsError("The calendar object takes too long to read.");
}

/** `NAME;PARAM=VALUE;PARAM="VALUE":value`. */
function parseLine(raw: string): Line | null {
  const head = /^[A-Za-z0-9-]{1,100}/.exec(raw)?.[0];
  if (!head) return null;
  const params = new Map<string, string>();
  let at = head.length;
  while (raw[at] === ";") {
    const eq = raw.indexOf("=", at);
    if (eq < 0) return null;
    const name = raw.slice(at + 1, eq).toUpperCase();
    let value = "";
    at = eq + 1;
    // Several values are joined with commas; a quoted one may hold any separator.
    while (at < raw.length && raw[at] !== ";" && raw[at] !== ":") {
      if (raw[at] === '"') {
        const end = raw.indexOf('"', at + 1);
        if (end < 0) return null;
        value += raw.slice(at + 1, end);
        at = end + 1;
      } else {
        const rest = raw.slice(at, at + 2000);
        const stop = rest.search(/[";:]/);
        if (stop < 0) return null;
        value += rest.slice(0, stop);
        at += stop;
      }
    }
    if (params.size < 100) params.set(name, value);
  }
  if (raw[at] !== ":") return null;
  return { name: head.toUpperCase(), params, value: raw.slice(at + 1), raw };
}

export function parseIcs(text: string): Calendar {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  if (lines.length > MAX_LINES) throw new IcsError("The calendar object is too large.");
  const root: Component = { name: "", lines: [], children: [] };
  const stack = [root];
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const l = parseLine(raw);
    const open = stack[stack.length - 1];
    if (!l) continue; // A line nobody understands does not spoil the event.
    if (l.name === "BEGIN") {
      if (stack.length > MAX_DEPTH) throw new IcsError("The calendar object is too deep.");
      const c = { name: l.value.trim().toUpperCase(), lines: [], children: [] };
      open.children.push(c);
      stack.push(c);
    } else if (l.name === "END") {
      if (stack.length === 1 || l.value.trim().toUpperCase() !== open.name) {
        throw new IcsError("The calendar object is not well formed.");
      }
      stack.pop();
    } else {
      open.lines.push(l);
    }
  }
  const calendar = root.children[0];
  if (stack.length !== 1 || calendar?.name !== "VCALENDAR") {
    throw new IcsError("The calendar object is not well formed.");
  }
  return { ...calendar, work: new Work(OBJECT_WORK), zones: new Map() };
}

const writeComponent = (c: Component): string[] => [
  `BEGIN:${c.name}`,
  ...c.lines.map((l) => foldLine(l.raw)),
  ...c.children.flatMap(writeComponent),
  `END:${c.name}`,
];

const first = (c: Component, name: string) => c.lines.find((l) => l.name === name);
const eventsOf = (calendar: Component) => calendar.children.filter((c) => c.name === "VEVENT");

const unescapeText = (s: string): string =>
  s.replace(/\\([\\;,nN])/g, (_, c) => c === "n" || c === "N" ? "\n" : c);
// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
/** A text of the event, without control characters and up to `max`. Several lines only in a description. */
const textOf = (l: Line | undefined, max: number, lines = false): string | undefined => {
  if (!l) return undefined;
  const t = unescapeText(l.value.slice(0, max * 2)).replace(CONTROL, "");
  return (lines ? t : t.replace(/\s+/g, " ")).trim().slice(0, max) || undefined;
};

// ── Time zones ───────────────────────────────────────────────────────────────

/** `+0130` in milliseconds. */
const offsetOf = (l: Line | undefined): number | null => {
  const m = /^([+-])(\d\d)(\d\d)(\d\d)?$/.exec(l?.value.trim() ?? "");
  if (!m) return null;
  const ms = (Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] ?? 0)) * 1000;
  return m[1] === "-" ? -ms : ms;
};

/** What the VTIMEZONE of `zone` in the object says. */
function observances(calendar: Calendar, zone: string): Observance[] {
  const known = calendar.zones.get(zone);
  if (known) return known;
  spend(calendar, 10 * calendar.children.length);
  const definition = calendar.children.find((c) =>
    c.name === "VTIMEZONE" && first(c, "TZID")?.value.trim() === zone
  );
  const out = definition?.children.slice(0, 100).flatMap((o): Observance[] => {
    const start = parseIcsDate(first(o, "DTSTART")?.value ?? "");
    const offset = offsetOf(first(o, "TZOFFSETTO")), before = offsetOf(first(o, "TZOFFSETFROM"));
    if (!start || offset === null || before === null) return [];
    const rule = first(o, "RRULE")?.value.trim();
    // Clocks change once a year: any other rule is not one of a time zone.
    const yearly = rule && validRRule(rule) && /(?:^|;)FREQ=YEARLY(?:;|$)/i.test(rule)
      ? rule.replace(/(UNTIL=\d{8}T\d{6})Z/i, "$1")
      : undefined;
    return [{ start: start.at, offset, before, yearly }];
  }) ?? [];
  calendar.zones.set(zone, out);
  return out;
}

/** Reads a local time of `zone` when the platform does not know its name: with the VTIMEZONE of the object. */
function fromVtimezone(calendar: Calendar, zone: string, local: number): number | null {
  let best: { at: number; offset: number } | null = null;
  let earliest: Observance | null = null;
  for (const o of observances(calendar, zone)) {
    if (!earliest || o.start < earliest.start) earliest = o;
    if (local < o.start) continue;
    let at = o.start;
    if (o.yearly) {
      const starts = occurrences(
        {
          startAt: new Date(o.start),
          endAt: new Date(o.start),
          recurrence: o.yearly,
        },
        new Date(local - 800 * DAY_MS),
        new Date(local + 1),
        undefined,
        calendar.work,
      );
      spend(calendar, 0);
      at = starts.length ? Date.parse(starts.at(-1)!.startAt) : o.start;
    }
    if (!best || at > best.at) best = { at, offset: o.offset };
  }
  const offset = best?.offset ?? earliest?.before;
  return offset === undefined ? null : local - offset;
}

interface When {
  at: number;
  allDay: boolean;
  /** The zone it was written in, when the platform knows it. */
  zone?: string;
}

/** A date of the object. Without a zone (a floating time, or an unknown one), it is of the calendar's. */
function whenOf(calendar: Calendar, l: Line | undefined, ownZone: string): When | null {
  const d = parseIcsDate(l?.value ?? "");
  if (!l || !d) return null;
  if (d.allDay) return { at: d.at, allDay: true };
  if (d.utc) return { at: d.at, allDay: false };
  spend(calendar, ZONE_STEPS);
  // Some programs write a path before the name: /citadel.org/20210210_1/Europe/Madrid
  const tzid = l.params.get("TZID")?.trim();
  const name = [tzid, tzid?.split("/").slice(-2).join("/")].find((z) => knownZone(z));
  if (knownZone(name)) return { at: fromLocal(d.at, name), allDay: false, zone: name };
  const at = tzid ? fromVtimezone(calendar, tzid, d.at) : null;
  return at !== null
    ? { at, allDay: false }
    : { at: fromLocal(d.at, ownZone), allDay: false, zone: ownZone };
}

/** `P1DT2H30M` in milliseconds. */
function durationOf(v: string): number | null {
  const m =
    /^\+?P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,8})S)?)?$/
      .exec(v.trim());
  if (!m) return null;
  const [w, d, h, mi, s] = m.slice(1).map((x) => Number(x ?? 0));
  return ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000;
}

// ── Reading ──────────────────────────────────────────────────────────────────

const PARTSTAT: Record<string, "accepted" | "declined" | "tentative"> = {
  ACCEPTED: "accepted",
  DECLINED: "declined",
  TENTATIVE: "tentative",
};
const STATUS: Record<string, CalendarEvent["status"]> = {
  CANCELLED: "cancelled",
  TENTATIVE: "tentative",
};
const MEETING = ["URL", "X-GOOGLE-CONFERENCE", "CONFERENCE"];

function readEvent(calendar: Calendar, c: Component, ownZone: string) {
  const start = whenOf(calendar, first(c, "DTSTART"), ownZone);
  if (!start) return null;
  const until = whenOf(calendar, first(c, "DTEND"), ownZone);
  const length = durationOf(first(c, "DURATION")?.value ?? "");
  const end = until?.at ?? start.at + (length ?? (start.allDay ? DAY_MS : 0));
  const attendees: CalendarEvent["attendees"] = [];
  for (const l of c.lines) {
    if (l.name !== "ATTENDEE" || attendees.length >= MAX_ATTENDEES) continue;
    const email = l.value.trim().replace(/^mailto:/i, "");
    if (!validEmail(email)) continue;
    const name = l.params.get("CN")?.replace(CONTROL, "").slice(0, 200);
    attendees.push({
      email,
      ...(name && name !== email ? { name } : {}),
      status: PARTSTAT[l.params.get("PARTSTAT")?.toUpperCase() ?? ""] ?? "unknown",
    });
  }
  const rule = first(c, "RRULE")?.value.trim();
  const exdates = c.lines.filter((l) => l.name === "EXDATE").flatMap((l) =>
    l.value.split(",").slice(0, MAX_EXDATES).map((value) =>
      whenOf(calendar, { ...l, value }, ownZone)?.at
    )
  ).filter((at) => at !== undefined).slice(0, MAX_EXDATES);
  const recurrence = rule && validRRule(rule) ? rule : undefined;
  return {
    recurrenceId: whenOf(calendar, first(c, "RECURRENCE-ID"), ownZone)?.at,
    exdates,
    event: {
      title: textOf(first(c, "SUMMARY"), 500) ?? "Sin título",
      description: textOf(first(c, "DESCRIPTION"), 10_000, true) ?? null,
      location: textOf(first(c, "LOCATION"), 500) ?? null,
      startAt: new Date(start.at).toISOString(),
      endAt: new Date(Math.max(end, start.at)).toISOString(),
      isAllDay: start.allDay,
      status: STATUS[first(c, "STATUS")?.value.trim().toUpperCase() ?? ""] ?? "confirmed",
      attendees,
      recurrence: recurrence ?? null,
      timezone: recurrence && !start.allDay ? start.zone ?? null : null,
      meetingUrl: c.lines.filter((l) => MEETING.includes(l.name)).map((l) => l.value.trim())
        .find((v) => v.length <= 2000 && validHttpUrl(v)) ?? null,
    },
  };
}

/** The id of one occurrence that is an event of its own, in the object `id`. */
export const occurrenceId = (id: string, at: number): string =>
  `${id}#${new Date(at).toISOString()}`;

/**
 * The events of the object `id`: the event, or the series and each occurrence somebody changed. Those are `exdates` of
 * the series, which does not happen then. `zone` is the one of the calendar, for times without any.
 */
export function readEvents(id: string, text: string, zone: string): Array<Record<string, any>> {
  const calendar = parseIcs(text);
  const own = knownZone(zone) ? zone : "UTC";
  const out: Array<Record<string, any>> = [];
  const changed: number[] = [];
  let series: Record<string, any> | null = null;
  const all = eventsOf(calendar);
  if (all.length > MAX_EVENTS) throw new IcsError("The calendar object has too many events.");
  for (const c of all) {
    const read = readEvent(calendar, c, own);
    if (!read) continue;
    if (read.recurrenceId !== undefined) {
      changed.push(read.recurrenceId);
      out.push({ externalId: occurrenceId(id, read.recurrenceId), ...read.event, exdates: null });
    } else if (!series) {
      series = { externalId: id, ...read.event, exdates: read.exdates };
      out.push(series);
    }
  }
  if (series) {
    const dates = [...new Set([...series.exdates, ...changed])].sort((a, b) => a - b);
    series.exdates = series.recurrence && dates.length
      ? dates.map((at) => new Date(at).toISOString())
      : null;
  }
  // The same occurrence twice is one: the last one.
  return [...new Map(out.map((e) => [e.externalId, e])).values()];
}

// ── Writing ──────────────────────────────────────────────────────────────────

/** The lines of a property from the fields of an event. An empty value is no line. */
type Writer = (ev: Record<string, any>, zone?: string | null) => string[];
const text = (name: string, v: unknown) => v ? [`${name}:${icsText(v)}`] : [];
const WRITERS: Record<string, Writer> = {
  DTSTART: (ev, zone) => [dateLine("DTSTART", ev.startAt, ev.isAllDay === true, zone)],
  DTEND: (ev, zone) => [dateLine("DTEND", ev.endAt, ev.isAllDay === true, zone)],
  SUMMARY: (ev) => [`SUMMARY:${icsText(ev.title)}`],
  DESCRIPTION: (ev) => text("DESCRIPTION", ev.description),
  LOCATION: (ev) => text("LOCATION", ev.location),
  URL: (ev) => ev.meetingUrl && validHttpUrl(ev.meetingUrl) ? [`URL:${ev.meetingUrl}`] : [],
  RRULE: (ev) => ev.recurrence && validRRule(ev.recurrence) ? [`RRULE:${ev.recurrence}`] : [],
  STATUS: (ev) => [`STATUS:${String(ev.status ?? "confirmed").toUpperCase()}`],
  ATTENDEE: (ev) =>
    (ev.attendees ?? []).filter((a: any) => validEmail(a?.email)).map((a: any) => {
      const answer = Object.entries(PARTSTAT).find(([, v]) => v === a.status)?.[0];
      return `ATTENDEE;CN=${icsParam(a.name ?? a.email)}${answer ? `;PARTSTAT=${answer}` : ""}` +
        `:mailto:${a.email}`;
    }),
};

const now = () => `${stamp(Date.now())}Z`;

/** A new object with one event. With attendees, `organizer` invites them. */
export function newObject(
  uid: string,
  ev: Record<string, any>,
  organizer: string,
  zone: string,
): string {
  const own = ev.recurrence && !ev.isAllDay && zone !== "UTC" && knownZone(zone) ? zone : null;
  const invites = WRITERS.ATTENDEE(ev).length > 0 && validEmail(organizer);
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Zenith BaaS//Calendar//EN",
    ...(own ? vtimezone(own, new Date(ev.startAt)) : []),
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${now()}`,
    ...Object.values(WRITERS).flatMap((write) => write(ev, own)),
    ...(invites ? [`ORGANIZER:mailto:${organizer}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ].map(foldLine).join("\r\n") + "\r\n";
}

/** The properties that each field of an event writes. */
const PROPERTY: Record<string, string[]> = {
  title: ["SUMMARY"],
  description: ["DESCRIPTION"],
  location: ["LOCATION"],
  startAt: ["DTSTART", "DTEND"],
  endAt: ["DTSTART", "DTEND"],
  isAllDay: ["DTSTART", "DTEND"],
  status: ["STATUS"],
  attendees: ["ATTENDEE"],
  recurrence: ["RRULE"],
  meetingUrl: ["URL"],
};

/**
 * The object `text` with `changes` in the event `externalId` of the object `id`, and the rest as it was. `event` is the
 * whole event with the changes. `null` when the event is not there any more.
 */
export function changeObject(
  id: string,
  text: string,
  externalId: string,
  event: Record<string, any>,
  changes: Record<string, any>,
  zone: string,
): string | null {
  const calendar = parseIcs(text);
  const own = knownZone(zone) ? zone : "UTC";
  const target = eventsOf(calendar).find((c) => {
    const occurrence = whenOf(calendar, first(c, "RECURRENCE-ID"), own);
    return externalId === (occurrence ? occurrenceId(id, occurrence.at) : id);
  });
  if (!target) return null;
  const names = new Set(Object.keys(changes).flatMap((k) => PROPERTY[k] ?? []));
  // The hour stays in the zone the event had, whose VTIMEZONE is in the object.
  const tzid = first(target, "DTSTART")?.params.get("TZID");
  const replaced = [...names].flatMap((n) => WRITERS[n](event, knownZone(tzid) ? tzid : null));
  // DURATION and DTEND exclude each other.
  if (names.has("DTEND")) names.add("DURATION");
  const sequence = Number(first(target, "SEQUENCE")?.value) || 0;
  for (const n of ["DTSTAMP", "LAST-MODIFIED", "SEQUENCE"]) names.add(n);
  target.lines = [
    ...target.lines.filter((l) => !names.has(l.name)),
    ...[...replaced, `DTSTAMP:${now()}`, `LAST-MODIFIED:${now()}`, `SEQUENCE:${sequence + 1}`]
      .map((raw) => parseLine(raw)!),
  ];
  return writeComponent(calendar).join("\r\n") + "\r\n";
}
