/**
 * @module @zenith/traits/calendar/ics
 *
 * iCalendar (RFC 5545) output for the calendar trait, and the checks its event fields pass on write. Every value is
 * escaped for its type before it goes into a line, and each line is folded at 75 octets: a field that carried a CR
 * or LF used to end its line and start new properties or events of the client's choosing (`recurrence:
 * "FREQ=DAILY\r\nEND:VEVENT\r\nBEGIN:VEVENT…"`). Writes refuse those values first; the output escapes again, for
 * events a provider's sync wrote.
 */
import { ZenithErrors } from "../../core/errors.ts";

/** CR, LF and the other control characters, which no single-line value may hold. */
// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f]/;
// deno-lint-ignore no-control-regex
const CONTROL_ALL = /[\u0000-\u0008\u000a-\u001f\u007f]/g;
/** Control characters other than CR and LF (a description may hold line breaks). */
// deno-lint-ignore no-control-regex
const DESCRIPTION_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** What a quoted parameter value may not hold: the quote and control characters. */
// deno-lint-ignore no-control-regex
const PARAM_STRIP = /["\u0000-\u001f\u007f]/g;

/** An RRULE value: `NAME=VALUE` parts joined by `;`, with FREQ (RFC 5545 §3.3.10). */
const RRULE = /^[A-Z]+=[A-Za-z0-9,+\-:]+(?:;[A-Z]+=[A-Za-z0-9,+\-:]+)*$/;
const RRULE_FREQ = /(?:^|;)FREQ=(?:SECONDLY|MINUTELY|HOURLY|DAILY|WEEKLY|MONTHLY|YEARLY)(?:;|$)/;
/** An address an ATTENDEE may carry: no spaces, quotes, angle brackets or separators of the format. */
const EMAIL = /^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+\.[^\s@<>,;:"\\]+$/;

/** Whether `rule` is a well-formed RRULE value. */
export const validRRule = (rule: string): boolean =>
  rule.length <= 500 && RRULE.test(rule) && RRULE_FREQ.test(rule);

/** Whether `url` is an absolute http(s) URL without control characters. */
export function validHttpUrl(url: string): boolean {
  if (CONTROL.test(url) || /\s/.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** Whether `email` is an address an ATTENDEE line may carry. */
export const validEmail = (email: unknown): email is string =>
  typeof email === "string" && email.length <= 320 && EMAIL.test(email);

/**
 * Refuses (400) event fields that would not survive an iCalendar line: control characters in single-line text, an
 * RRULE that is not one, a meeting URL that is not http(s), attendees without a valid email. Description may hold
 * line breaks (they are escaped as `\n`), not other control characters.
 */
export function checkEventFields(data: Record<string, unknown>): void {
  for (const k of ["title", "location", "recurrence", "meetingUrl", "targetId"]) {
    const v = data[k];
    if (typeof v === "string" && CONTROL.test(v)) {
      throw ZenithErrors.validationFailed(
        `${k} may not contain line breaks or control characters.`,
      );
    }
  }
  if (
    typeof data.description === "string" &&
    DESCRIPTION_CONTROL.test(data.description)
  ) {
    throw ZenithErrors.validationFailed("description may not contain control characters.");
  }
  if (typeof data.recurrence === "string" && data.recurrence && !validRRule(data.recurrence)) {
    throw ZenithErrors.validationFailed(
      "recurrence must be an RRULE value such as FREQ=WEEKLY;BYDAY=MO.",
    );
  }
  if (typeof data.meetingUrl === "string" && data.meetingUrl && !validHttpUrl(data.meetingUrl)) {
    throw ZenithErrors.validationFailed("meetingUrl must be an http(s) URL.");
  }
  if (data.attendees !== undefined && data.attendees !== null) {
    if (!Array.isArray(data.attendees)) {
      throw ZenithErrors.validationFailed("attendees must be a list.");
    }
    for (const a of data.attendees) {
      if (!a || typeof a !== "object" || !validEmail((a as Record<string, unknown>).email)) {
        throw ZenithErrors.validationFailed("Each attendee needs a valid email.");
      }
      const name = (a as Record<string, unknown>).name;
      if (name !== undefined && name !== null && (typeof name !== "string" || CONTROL.test(name))) {
        throw ZenithErrors.validationFailed("An attendee name may not contain control characters.");
      }
    }
  }
}

/** A TEXT value (§3.3.11): backslash, `;`, `,` and line breaks escaped; other control characters dropped. */
export function icsText(s: unknown): string {
  return String(s ?? "")
    .replace(/[\\;,]/g, "\\$&")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(CONTROL_ALL, "");
}

/** A parameter value (§3.2): quoted, without the quote itself or control characters. */
export const icsParam = (s: unknown): string => `"${String(s ?? "").replace(PARAM_STRIP, "")}"`;

/** A line folded at 75 octets (§3.1): continuation lines start with a space. */
export function foldLine(line: string): string {
  const bytes = new TextEncoder();
  if (bytes.encode(line).length <= 75) return line;
  const out: string[] = [];
  let current = "";
  let size = 0;
  for (const ch of line) {
    const n = bytes.encode(ch).length;
    const max = out.length === 0 ? 75 : 74;
    if (size + n > max) {
      out.push(current);
      current = "";
      size = 0;
    }
    current += ch;
    size += n;
  }
  out.push(current);
  return out.join("\r\n ");
}

/** What {@link generateICS} reads from an event. */
export interface IcsEvent {
  objectId: string;
  externalId?: string;
  title: string;
  description?: string;
  location?: string;
  startAt: string;
  endAt: string;
  isAllDay?: boolean;
  status?: string;
  meetingUrl?: string;
  recurrence?: string;
  attendees?: Array<{ email: string; name?: string }>;
}

const dt = (iso: string, allDay = false) =>
  allDay
    ? iso.slice(0, 10).replace(/-/g, "")
    : iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "") + (iso.endsWith("Z") ? "" : "Z");
/** A DATE or DATE-TIME as the format writes it, or null if `iso` is not a date. */
const date = (iso: unknown, allDay = false): string | null => {
  if (typeof iso !== "string" || Number.isNaN(Date.parse(iso))) return null;
  return dt(new Date(iso).toISOString(), allDay);
};
const STATUSES = new Set(["CONFIRMED", "TENTATIVE", "CANCELLED"]);

/** A VCALENDAR with `events`, every value escaped for its type and every line folded. */
export function generateICS(events: IcsEvent[], calName: string, stamp = new Date()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Zenith BaaS//Calendar//EN",
    `X-WR-CALNAME:${icsText(calName)}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  for (const ev of events) {
    const start = date(ev.startAt, ev.isAllDay);
    const end = date(ev.endAt, ev.isAllDay);
    if (!start || !end) continue;
    const status = String(ev.status ?? "confirmed").toUpperCase();
    lines.push(
      "BEGIN:VEVENT",
      `UID:${icsText(ev.externalId || ev.objectId)}@zenith`,
      `DTSTAMP:${dt(stamp.toISOString())}`,
      `DTSTART${ev.isAllDay ? ";VALUE=DATE" : ""}:${start}`,
      `DTEND${ev.isAllDay ? ";VALUE=DATE" : ""}:${end}`,
      `SUMMARY:${icsText(ev.title)}`,
    );
    if (ev.description) lines.push(`DESCRIPTION:${icsText(ev.description)}`);
    if (ev.location) lines.push(`LOCATION:${icsText(ev.location)}`);
    if (ev.meetingUrl && validHttpUrl(ev.meetingUrl)) lines.push(`URL:${ev.meetingUrl}`);
    if (ev.recurrence && validRRule(ev.recurrence)) lines.push(`RRULE:${ev.recurrence}`);
    if (STATUSES.has(status)) lines.push(`STATUS:${status}`);
    for (const a of ev.attendees ?? []) {
      if (!validEmail(a?.email)) continue;
      lines.push(`ATTENDEE;CN=${icsParam(a.name ?? a.email)}:mailto:${a.email}`);
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
