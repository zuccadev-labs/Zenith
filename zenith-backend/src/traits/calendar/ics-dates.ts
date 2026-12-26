/**
 * @module @zenith/traits/calendar/ics-dates
 *
 * Dates as iCalendar writes them (RFC 5545 §3.3.5), and the definition of a time zone that goes with them.
 */
import { knownZone, toLocal } from "./recurrence.ts";

const DAY_MS = 86_400_000;

const two = (n: number) => String(n).padStart(2, "0");
/** `at` as `20270201T100000`, read as if it were UTC. */
export const stamp = (at: number, allDay = false) => {
  const d = new Date(at);
  const day = `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`;
  return allDay
    ? day
    : `${day}T${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}`;
};
const offsetText = (ms: number) => {
  const min = Math.round(Math.abs(ms) / 60_000);
  return `${ms < 0 ? "-" : "+"}${two(Math.floor(min / 60))}${two(min % 60)}`;
};

/** A date property, in `zone` when it is given. */
export function dateLine(name: string, iso: string, allDay: boolean, zone?: string | null): string {
  const at = Date.parse(iso);
  if (allDay) return `${name};VALUE=DATE:${stamp(at, true)}`;
  return zone && zone !== "UTC" && knownZone(zone)
    ? `${name};TZID=${zone}:${stamp(toLocal(at, zone))}`
    : `${name}:${stamp(at)}Z`;
}

/**
 * The VTIMEZONE of `zone`: each change of its clocks from a year before `from` (five years ago, at most) until ten years
 * after it and after today.
 */
export function vtimezone(zone: string, from: Date): string[] {
  const today = new Date().getUTCFullYear();
  const firstYear = Math.max(from.getUTCFullYear() - 1, today - 5);
  const lastYear = Math.min(Math.max(firstYear, today) + 10, firstYear + 50);
  const offset = (at: number) => toLocal(at, zone) - at;
  const start = Date.UTC(firstYear, 0, 1);
  const out = [`BEGIN:VTIMEZONE`, `TZID:${zone}`];
  const observance = (at: number, before: number, after: number) => {
    const kind = after > before ? "DAYLIGHT" : "STANDARD";
    out.push(
      `BEGIN:${kind}`,
      `DTSTART:${stamp(at + before)}`,
      `TZOFFSETFROM:${offsetText(before)}`,
      `TZOFFSETTO:${offsetText(after)}`,
      `END:${kind}`,
    );
  };
  observance(start, offset(start), offset(start));
  const step = 7 * DAY_MS;
  for (let at = start; at < Date.UTC(lastYear + 1, 0, 1); at += step) {
    if (offset(at) === offset(at + step)) continue;
    let lo = at, hi = at + step;
    while (hi - lo > 60_000) {
      const mid = Math.floor((lo + hi) / 120_000) * 60_000;
      if (offset(mid) === offset(lo)) lo = mid;
      else hi = mid;
    }
    observance(hi, offset(lo), offset(hi));
  }
  out.push("END:VTIMEZONE");
  return out;
}
