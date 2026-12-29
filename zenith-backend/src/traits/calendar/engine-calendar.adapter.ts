/**
 * The calendar provider `caldav` through syncbin's engine-calendar (`channelEngines.calendar`), instead of
 * `caldav.adapter.ts`. The engine resolves the host itself and reaches only public addresses over https; a `url` the
 * operator wrote (`hostsTrusted`) may be private. It keeps nothing: the account goes with each call.
 *
 * The ids of its objects and their versions are ours, so a calendar may change of adapter without repeating anything.
 */
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import {
  callEngine,
  type ChannelEngine,
  type ChannelEngineConfig,
  engineCode,
} from "../rest/channel-engines.ts";
import type {
  CalendarAdapterDef,
  CalendarChannel,
  CalendarSyncPage,
  CalendarSyncPosition,
} from "./calendar.sync.trait.ts";
import { validHttpUrl, validRRule } from "./ics.ts";
import { occurrenceId } from "./ics-read.ts";
import { knownZone } from "./recurrence.ts";

const DAY_MS = 86_400_000;
const PAGE = 200;
const WRITE_MS = 60_000;

interface EngineEvent {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  start: string;
  end: string;
  allDay: boolean;
  timeZone: string | null;
  status: "confirmed" | "tentative" | "cancelled";
  recurrence: string | null;
  exdates: string[];
  series: string | null;
  occurrence: string | null;
  url: string | null;
  attendees: Array<{ email: string; name: string | null; status: string }>;
}
interface EngineObject {
  id: string;
  version: string | null;
  events: EngineEvent[];
}
interface EnginePage {
  objects: EngineObject[];
  removed: string[];
  skipped: string[];
  cursor: string;
  more: boolean;
  full: boolean;
}

const zoneOf = (channel: CalendarChannel): string =>
  knownZone(channel.timezone) ? channel.timezone : "UTC";

function connectionOf(channel: CalendarChannel, ca?: string) {
  if (!channel.url) throw ZenithErrors.validationFailed("The channel has no url.");
  const url = new URL(channel.url);
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  const { user = channel.email, password, accessToken } = channel.credentials ?? {};
  if (
    accessToken === undefined &&
    (typeof password !== "string" || !password || typeof user !== "string")
  ) {
    throw ZenithErrors.validationFailed(
      "The channel needs credentials: { user, password } (user is its email when left out).",
    );
  }
  return {
    host: url.host,
    connection: {
      service: "caldav",
      base: url.href,
      ...(accessToken ? { token: accessToken } : { user, password }),
      ...(channel.hostsTrusted === true ? { allowHosts: [url.origin] } : {}),
      ...(ca ? { ca } : {}),
    },
  };
}

/** What failed, for the owner of the channel: our own words, from the engine's code. */
function failure(host: string, e: unknown): ZenithError {
  if (e instanceof ZenithError) return e;
  const say = (what: string) => ZenithErrors.providerFailed(`CalDAV ${host}: ${what}`);
  const detail = e instanceof Error ? e.message : "";
  switch (engineCode(e)) {
    case "bad_key":
    case "token_expired":
      return say("the server did not accept the user, or its password or permission.");
    case "request_refused":
      return /not the one of a calendar/.test(detail)
        ? say("that url is not the one of a calendar.")
        : say("the server refused it: that user may not do it, or the url is not the final one.");
    case "not_found":
      return say("the calendar or the event is not there any more.");
    case "conflict":
      return say("somebody changed the event at the same time.");
    case "blocked_address":
      return say("the address is not a public one, or it sends to another server.");
    case "rate_limited":
    case "quota_exceeded":
      return say("the server asks to wait: too many requests, or no space left.");
    case "timeout":
      return say("the server did not answer in time.");
    case "bad_answer":
      return say("the answer is not CalDAV, or it passed the limit.");
    case "unsupported":
      return say("the server cannot do it.");
    case "unknown_outcome":
      return say("the connection was cut while writing: the change may have been made.");
    default:
      return /certificate/.test(detail)
        ? say("the certificate is not valid for this host, so nothing was sent to it.")
        : say("the connection failed.");
  }
}

// ── Reading ──────────────────────────────────────────────────────────────────

const iso = (v: string) => new Date(v).toISOString();
const cut = (v: string | null, max: number) => v?.trim().slice(0, max) || null;

function eventsOf(o: EngineObject): Array<Record<string, any>> {
  const changed = o.events.flatMap((e) => e.series && e.occurrence ? [iso(e.occurrence)] : []);
  return o.events.map((e) => {
    const occurrence = e.series && e.occurrence ? iso(e.occurrence) : null;
    const recurrence = e.recurrence && validRRule(e.recurrence) ? e.recurrence : null;
    const exdates = [...new Set([...e.exdates.map(iso), ...changed])].sort();
    return {
      externalId: occurrence ? occurrenceId(o.id, Date.parse(occurrence)) : o.id,
      title: cut(e.title, 500) ?? "Sin título",
      description: cut(e.description, 10_000),
      location: cut(e.location, 500),
      startAt: iso(e.start),
      endAt: iso(e.end),
      isAllDay: e.allDay,
      status: e.status,
      attendees: e.attendees.map(({ email, name, status }) => ({
        email,
        ...(name && name !== email ? { name } : {}),
        status,
      })),
      recurrence,
      timezone: recurrence && !e.allDay ? e.timeZone : null,
      // A changed day is an event of its own: the series does not happen then.
      exdates: recurrence && exdates.length ? exdates : null,
      meetingUrl: e.url && e.url.length <= 2000 && validHttpUrl(e.url) ? e.url : null,
    };
  });
}

async function* readCalendar(
  engine: ChannelEngine,
  channel: CalendarChannel,
  position: CalendarSyncPosition,
  ca?: string,
): AsyncGenerator<CalendarSyncPage> {
  let host = "";
  try {
    const { connection, ...where } = connectionOf(channel, ca);
    host = where.host;
    // The state of our own adapter has no cursor: it is read from the start, and what did not change is known.
    const saved = (position.state as { cursor?: unknown } | null)?.cursor;
    let cursor = typeof saved === "string" ? saved : undefined;
    /** Reading from the start: what was here and has not come yet. */
    let missing: Set<string> | null = null;
    for (;;) {
      // Before reading: an event made meanwhile is not one that is gone.
      if (cursor === undefined) missing = new Set(await position.known());
      const page: EnginePage = await callEngine<EnginePage>(engine, "sync", {
        connection,
        timeZone: zoneOf(channel),
        limit: PAGE,
        ...(cursor === undefined
          // Two days more than what is compared: server and Zenith may not agree on where a day ends.
          ? { from: new Date(position.since.getTime() - 2 * DAY_MS).toISOString() }
          : { cursor }),
      }, position.signal);
      if (page.full && !missing) {
        // The server forgot the position.
        cursor = undefined;
        continue;
      }
      for (const id of [...page.objects.map((o) => o.id), ...page.skipped]) missing?.delete(id);
      const known = await position.versions(page.objects.map((o) => o.id));
      const objects = page.objects.filter((o) => !o.version || known.get(o.id) !== o.version);
      yield {
        objects: objects.map((o) => ({ id: o.id, version: o.version ?? "", events: eventsOf(o) })),
        removed: page.removed,
        skipped: page.skipped.length,
      };
      cursor = page.cursor;
      if (!page.more) break;
    }
    // Only now is nothing missing. A cut before this starts again, over what is written already.
    yield { objects: [], removed: [...missing ?? []], state: { cursor } };
  } catch (e) {
    throw failure(host, position.signal.aborted ? new Error("timeout: ") : e);
  }
}

// ── Writing ──────────────────────────────────────────────────────────────────

/** The fields of `changes` as the engine takes them. `event` is the whole event. */
function fieldsOf(
  event: Record<string, any>,
  changes: Record<string, any>,
  zone: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const has = (...keys: string[]) => keys.some((k) => changes[k] !== undefined);
  if (has("title")) out.title = String(event.title);
  if (has("description")) out.description = event.description || null;
  if (has("location")) out.location = event.location || null;
  if (has("meetingUrl")) out.url = event.meetingUrl || null;
  if (has("status")) out.status = event.status ?? "confirmed";
  if (has("recurrence")) out.recurrence = event.recurrence || null;
  if (has("startAt", "endAt", "isAllDay")) {
    const [start, end] = [iso(event.startAt), iso(event.endAt)];
    if (event.isAllDay) {
      out.start = start.slice(0, 10);
      // The day after the last one: of an event inside one day, the next.
      out.end = end.slice(0, 10) > start.slice(0, 10)
        ? end.slice(0, 10)
        : new Date(Date.parse(start) + DAY_MS).toISOString().slice(0, 10);
    } else Object.assign(out, { start, end });
  }
  // A series keeps its hour in the zone it has.
  if (event.recurrence && !event.isAllDay && (out.start || out.recurrence)) {
    out.timeZone = knownZone(event.timezone) ? event.timezone : zone;
  }
  if (has("attendees")) {
    out.attendees = (event.attendees ?? []).map((a: any) => ({
      email: a.email,
      ...(a.name ? { name: String(a.name).slice(0, 200) } : {}),
      ...(a.status ? { status: a.status } : {}),
    }));
  }
  return out;
}

/** `id` of an object, or `id#start` of one of its days. */
const targetOf = (externalId: string) => {
  const [id, occurrence] = externalId.split("#");
  return { id, ...(occurrence ? { occurrence } : {}) };
};

/** The adapter of `caldav` over the engine's library. */
export function engineCalendarAdapter(
  engine: ChannelEngine,
  { ca }: ChannelEngineConfig = {},
): CalendarAdapterDef {
  const write = async <T>(channel: CalendarChannel, op: string, args: Record<string, unknown>) => {
    const { host, connection } = connectionOf(channel, ca);
    const signal = AbortSignal.timeout(WRITE_MS);
    try {
      return await callEngine<T>(engine, op, { connection, ...args }, signal);
    } catch (e) {
      // The engine goes on with it.
      throw failure(host, signal.aborted ? new Error("unknown_outcome: ") : e);
    }
  };
  return {
    provider: "caldav",
    syncEvents: (channel, position) => readCalendar(engine, channel, position, ca),
    async fetchEvents(channel, from) {
      const events: Record<string, any>[] = [];
      const pages = readCalendar(engine, channel, {
        state: null,
        since: from,
        signal: AbortSignal.timeout(150_000),
        versions: () => Promise.resolve(new Map()),
        known: () => Promise.resolve([]),
      }, ca);
      for await (const page of pages) events.push(...page.objects.flatMap((o) => o.events));
      return events;
    },
    async createEvent(channel, event) {
      const fields = fieldsOf(event, event, zoneOf(channel));
      for (const [k, v] of Object.entries(fields)) if (v === null) delete fields[k];
      const invites = !!event.attendees?.length;
      const { object } = await write<{ object: EngineObject }>(channel, "create_event", {
        event: { ...fields, ...(invites ? { organizer: channel.email } : {}) },
      });
      return { externalId: object.id, version: object.version ?? undefined };
    },
    async updateEvent(channel, externalId, event, changes) {
      const fields = fieldsOf(event, changes ?? event, zoneOf(channel));
      if (!Object.keys(fields).length) return;
      const timeZone = zoneOf(channel);
      const args = { ...targetOf(externalId), event: fields, timeZone };
      await write(channel, "update_event", args);
    },
    async deleteEvent(channel, externalId) {
      const args = { ...targetOf(externalId), timeZone: zoneOf(channel) };
      await write(channel, "delete_event", args);
    },
  };
}
