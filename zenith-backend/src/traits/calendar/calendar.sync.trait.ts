/**
 * Calendar Sync Trait — Sincronización con Google Calendar / CalDAV / iCal.
 *
 * Arquitectura:
 *   CalendarChannel → conexión OAuth2/CalDAV por cuenta
 *   CalendarEvent   → evento sincronizado, vinculado a Contact/Deal/Lead via Target
 *   CalendarSlot    → slot de disponibilidad para meeting booking
 *
 * Patrón adaptador: el núcleo define el contrato y trae el de CalDAV (caldav.adapter.ts, provider `caldav`); los demás
 * (Google, Outlook, Calendly…) los registra la app con `registerAdapter`, que también puede sustituir el de `caldav`.
 *
 * Capacidades únicas vs. Twenty:
 *   - Vinculación automática evento → CRM record (attendees → Contacts)
 *   - Booking de slots (appointment scheduling)
 *   - iCal feed público por Contact/Deal
 *   - Detección de conflictos
 */
import { AppMap } from "../../core/app-scope.ts";
import {
  content,
  describeAnswers,
  describeBodies,
  listOf,
  object,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import { checkEventFields, generateICS, validEmail } from "./ics.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { channelCredentials } from "../rest/channel-credentials.ts";
import {
  channelConnect,
  channelOAuth,
  type ChannelOAuthConfig,
  CONNECT_RULES,
  CONNECTED_RULES,
  refuseWrittenOAuth,
} from "../rest/channel-oauth.ts";
import {
  AdapterFailure,
  isDuplicate,
  leaseChannel,
  LeaseLostError,
  stableId,
  SYNC_BUDGET_MS,
  SYNC_HARD_MS,
} from "../rest/channel-sync.ts";
import {
  checkOutboundUrl,
  OutboundBlockedError,
  resolvePublicAddresses,
} from "../../security/outbound-http.ts";
import { caldavAdapter } from "./caldav.adapter.ts";
import { engineCalendarAdapter } from "./engine-calendar.adapter.ts";
import { type ChannelEngineConfig, openChannelEngine } from "../rest/channel-engines.ts";
import { CONFLICT_WORK, knownZone, occurrences, occurrencesOf, Work } from "./recurrence.ts";
import { newObjectId } from "../fieldencryption/field-crypto.ts";
import {
  type Access,
  accessOf,
  accessOfUser,
  checkWorkspace,
  isOwner,
  readQuery,
  recordAcl,
  recordFor,
} from "../rest/owned-records.ts";
import {
  aclBackfillMigration,
  aclFor,
  userIdOf,
  viaChannel,
} from "../rest/owned-records-migration.ts";
import {
  defineTraitClasses,
  errRes,
  findPage,
  jsonRes,
  now,
  parsePage,
  pathParams,
  ptr,
  queryParams,
  sortResults,
} from "../../core/trait-utils.ts";

const DAY_MS = 86_400_000;

// ── Tipos públicos ─────────────────────────────────────────────────────────────

/** A connected calendar account (OAuth2, CalDAV or iCal feed) that events are synced from. */
export interface CalendarChannel {
  /** Unique id of the channel record. */
  objectId: string;
  /** Display name of the channel. */
  name: string;
  /** Email address of the calendar account. */
  email: string;
  /** Calendar provider; selects the registered {@link CalendarAdapterDef} used to sync. */
  provider: "google" | "outlook" | "caldav" | "ical" | "custom";
  /** Sync state: `error` after a failed fetch, `paused` skips syncing. */
  status: "active" | "error" | "paused";
  /** IANA time zone of the calendar (for example `Europe/Madrid`). */
  timezone: string;
  /** Interval between automatic syncs, in seconds. */
  syncInterval: number;
  /** ISO 8601 timestamp of the last sync attempt. */
  lastSyncAt?: string;
  /** Id of the calendar on the provider side. */
  calendarId?: string;
  /** Address of the calendar (https), for `caldav`. */
  url?: string;
  /** Error message of the last failed fetch, cleared by the next successful sync. */
  errorMsg?: string;
  /**
   * Set by the server when the master key wrote `url` last: its host may be private (an internal server). Otherwise it
   * must be public, and is resolved and checked again each time the server connects.
   */
  hostsTrusted?: boolean;
  /**
   * Set by the server just before it calls the adapter, for a `url` that is not trusted: the addresses its host resolved to,
   * all public. An adapter should connect to one of these instead of resolving the name again.
   */
  resolvedAddresses?: string[];
  /** What the user wrote to enter its account (a password, OAuth tokens), in clear. Only an adapter gets it. */
  credentials?: any;
}

/** A calendar event synced from (or pushed to) a provider, optionally linked to a CRM record. */
export interface CalendarEvent {
  /** Unique id of the event record. */
  objectId: string;
  /** Id of the {@link CalendarChannel} the event belongs to. */
  channelId: string;
  /** Id of the event on the provider (for example the Google event id). */
  externalId: string;
  /** Event title. */
  title: string;
  /** Free-text description. */
  description?: string;
  /** Physical location of the event. */
  location?: string;
  /** Start time, ISO 8601. */
  startAt: string;
  /** End time, ISO 8601. */
  endAt: string;
  /** Whether the event spans whole days instead of a time range. */
  isAllDay: boolean;
  /** Event status as reported by the provider. */
  status: "confirmed" | "tentative" | "cancelled";
  /** Invited people and their response; their emails are matched against CRM records on sync. */
  attendees: Array<
    { email: string; name?: string; status: "accepted" | "declined" | "tentative" | "unknown" }
  >;
  /** Class of the linked CRM record (polymorphic target), for example `Contact` or `Deal`. */
  targetClassName?: string;
  /** Id of the linked CRM record. */
  targetId?: string;
  /** Recurrence rule as an RFC 5545 RRULE string. The dates of the event are those of its first time. */
  recurrence?: string;
  /** IANA time zone of a series: its hour stays when the clocks change. UTC without one. */
  timezone?: string;
  /** Starts of a series that do not happen, or that are an event of their own because somebody changed them. */
  exdates?: string[];
  /** Video meeting link (Google Meet, Teams, Zoom). */
  meetingUrl?: string;
  /** Reminders to fire before the event starts. */
  reminders?: Array<{ method: "email" | "popup"; minutesBefore: number }>;
  /** Creation timestamp, ISO 8601. */
  createdAt: string;
  /** Last update timestamp, ISO 8601. */
  updatedAt: string;
}

/** An availability slot that an external person can book as a meeting. */
export interface CalendarSlot {
  /** Unique id of the slot record. */
  objectId: string;
  /** Id of the {@link CalendarChannel} the booked event is created in. */
  channelId: string;
  /** Slot start, ISO 8601. */
  startAt: string;
  /** Slot end, ISO 8601. */
  endAt: string;
  /** Meeting length in minutes (defaults to 30). */
  duration: number;
  /** Title given to the booked event, for example `"30-min Sales Call"`. */
  title: string;
  /** Whether the slot has already been booked. */
  isBooked: boolean;
  /** Email of the person who booked the slot. */
  bookedBy?: string;
  /** `objectId` of the {@link CalendarEvent} created when the slot was booked. */
  eventId?: string;
  /** Buffer time kept free before and after the meeting, in minutes. */
  bufferMins: number;
}

/** Registry of the calendar adapters of the app, keyed by provider. They win over the ones of the engine. */
const CALENDAR_ADAPTERS = new AppMap<string, CalendarAdapterDef>();
/** The adapters the engine brings. */
const CALDAV = caldavAdapter();
const BUILT_IN = ["caldav", "google"];

/** Where a calendar was left, for {@link CalendarAdapterDef.syncEvents}. */
export interface CalendarSyncPosition {
  /** The last `state` that was saved; `null` the first time, or when the account changed. */
  state: unknown;
  /** Without `state`: what ends after this. */
  since: Date;
  /** Aborted when the sync has taken too long. */
  signal: AbortSignal;
  /** The `version` of the objects of `ids` that are whole here. */
  versions(ids: string[]): Promise<Map<string, string>>;
  /** The objects kept here that end after `since`, or repeat after it. */
  known(): Promise<string[]>;
}

/** A batch of changes of a calendar. */
export interface CalendarSyncPage {
  /** Objects of the provider as they are now, each with all its events (a series and its changed occurrences). */
  objects: Array<{ id: string; version: string; events: Array<Record<string, any>> }>;
  /** Objects that are gone: their events are cancelled. */
  removed: string[];
  /** Objects that could not be read. */
  skipped?: number;
  /** Saved once the page is written: the next sync goes on from it. Only when nothing before it is missing. */
  state?: unknown;
}

/** What a sync of a calendar did. */
export interface CalendarSyncResult {
  synced: number;
  created: number;
  updated: number;
  /** Events cancelled because they are not in the provider any more. */
  removed?: number;
  /** Objects of the provider that could not be read. */
  skipped?: number;
  /** It ran out of time: another sync goes on. */
  more?: boolean;
  /** Another sync of this channel is running, here or on another replica. */
  busy?: boolean;
}

/**
 * Contract a calendar provider integration implements (Google, Outlook, CalDAV...).
 * Registered at runtime with `calendarSync.registerAdapter()`; channels whose `provider`
 * has no adapter answer 501 to a sync and keep their events only here.
 */
export interface CalendarAdapterDef {
  /** Provider name this adapter handles; matched against {@link CalendarChannel.provider}. */
  provider: string;
  /** Fetches the provider's events of `channel` between `from` and `to`. */
  fetchEvents: (
    channel: CalendarChannel,
    from: Date,
    to: Date,
  ) => Promise<Partial<CalendarEvent>[]>;
  /**
   * Optional, and used instead of `fetchEvents`: reads what changed by pages, from a position the engine keeps. Each page
   * is written before the next one is asked for, and what the provider deleted is cancelled here.
   */
  syncEvents?: (
    channel: CalendarChannel,
    position: CalendarSyncPosition,
  ) => AsyncIterable<CalendarSyncPage>;
  /**
   * Creates the event on the provider and returns its external id and meeting link. With `syncEvents`, `externalId` is the
   * `id` of its object, and `version` the one it has.
   */
  createEvent: (
    channel: CalendarChannel,
    event: Partial<CalendarEvent>,
  ) => Promise<{ externalId: string; meetingUrl?: string; version?: string }>;
  /** Pushes changes of a local event to the provider event `externalId`. `changes` has only what changes. */
  updateEvent: (
    channel: CalendarChannel,
    externalId: string,
    event: Partial<CalendarEvent>,
    changes?: Partial<CalendarEvent>,
  ) => Promise<void>;
  /** Deletes the provider event `externalId`. */
  deleteEvent: (channel: CalendarChannel, externalId: string) => Promise<void>;
}

const CALENDAR_SCHEMA = {
  CalendarChannel: {
    name: "String",
    email: "String",
    provider: "String",
    status: "String",
    timezone: "String",
  },
  CalendarEvent: {
    channelId: "String",
    externalId: "String",
    title: "String",
    startAt: "Date",
    endAt: "Date",
    status: "String",
    isAllDay: "Boolean",
  },
  CalendarSlot: {
    channelId: "String",
    startAt: "Date",
    endAt: "Date",
    duration: "Number",
    isBooked: "Boolean",
    title: "String",
  },
};

const ID = { type: "string", max: 64 } as const;
const OPT_TEXT = (max: number) => ({ type: "string", max, nullable: true }) as const;

/** What a user may write on a channel. `createdBy`, `status`, `lastSyncAt` and the ACL the owner keeps are the server's. */
export const CHANNEL_RULES: FieldRules = {
  name: { type: "string", max: 200 },
  email: { type: "string", max: 320 },
  provider: { type: "enum", values: ["google", "outlook", "caldav", "ical", "custom"] },
  timezone: { type: "string", max: 64 },
  syncInterval: { type: "number", min: 60, max: 86_400, integer: true },
  calendarId: OPT_TEXT(256),
  /** The address of the calendar, for `caldav`. */
  url: OPT_TEXT(2000),
  /** The provider's tokens, for the adapter. Written, never returned, encrypted at rest. */
  credentials: { type: "json", maxBytes: 16 * 1024 },
  workspaceId: OPT_TEXT(64),
  ACL: { type: "json", maxBytes: 16 * 1024 },
};
const MASTER_CHANNEL_RULES: FieldRules = { ...CHANNEL_RULES, ownerId: OPT_TEXT(64) };
/** What the owner may change later. Who may see it is chosen when it is created. */
export const CHANNEL_CHANGES: FieldRules = {
  name: CHANNEL_RULES.name,
  timezone: CHANNEL_RULES.timezone,
  syncInterval: CHANNEL_RULES.syncInterval,
  calendarId: CHANNEL_RULES.calendarId,
  url: CHANNEL_RULES.url,
  credentials: CHANNEL_RULES.credentials,
};

/** Series looked at to answer a range or a conflict. */
const MAX_SERIES = 2000;

/** A host refused by the outbound policy, as a 400 of the field. */
const urlRefused = (e: unknown): never => {
  if (e instanceof OutboundBlockedError) throw ZenithErrors.validationFailed(`url: ${e.message}`);
  throw e;
};

/**
 * `channel` as the adapter gets it. Unless the master key wrote its `url`, the host is resolved again and must be public;
 * the addresses go to the adapter, which connects to them.
 */
export async function connectableCalendar(
  channel: CalendarChannel,
  resolve?: (host: string) => Promise<string[]>,
): Promise<CalendarChannel> {
  if (!channel.url) return channel;
  const dns = resolve ? { resolve } : {};
  if (channel.hostsTrusted === true) {
    // Private is fine here; the metadata of the cloud never is.
    await checkOutboundUrl(channel.url, { allowPrivate: true, ...dns }).catch(urlRefused);
    return channel;
  }
  await checkOutboundUrl(channel.url, dns).catch(urlRefused);
  const resolvedAddresses = await resolvePublicAddresses(new URL(channel.url).hostname, dns)
    .catch(urlRefused);
  return { ...channel, resolvedAddresses };
}

/** What a user may write on an event. `externalId`, `conflicts`, the ACL and the channel's fields are the server's. */
export const EVENT_RULES: FieldRules = {
  title: { type: "string", max: 500 },
  description: OPT_TEXT(10_000),
  location: OPT_TEXT(500),
  startAt: { type: "date" },
  endAt: { type: "date" },
  isAllDay: { type: "boolean" },
  status: { type: "enum", values: ["confirmed", "tentative", "cancelled"] },
  attendees: { type: "json", maxBytes: 64 * 1024 },
  targetClassName: { type: "enum", values: ["Contact", "Lead", "Deal", "Account"] },
  targetId: OPT_TEXT(64),
  recurrence: OPT_TEXT(500),
  meetingUrl: OPT_TEXT(2000),
  reminders: { type: "json", maxBytes: 8 * 1024 },
};
/** The master key links an event to a record of any class. */
const MASTER_EVENT_RULES: FieldRules = { ...EVENT_RULES, targetClassName: OPT_TEXT(64) };

const SLOT_RULES: FieldRules = {
  startAt: { type: "date" },
  endAt: { type: "date" },
  duration: { type: "number", min: 1, max: 1440, integer: true },
  title: { type: "string", max: 200 },
  bufferMins: { type: "number", min: 0, max: 1440, integer: true },
};

/** A file name for `content-disposition`: letters, digits, `_` and `-` only. */
const icsName = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 200);

/**
 * Old channels get an ACL from their `createdBy`; their events and slots, the one of their channel. A channel
 * without a creator (and what hangs off it) stays the master key's.
 */
export const calendarOwnerAclMigration = aclBackfillMigration(
  "calendar_001_owner_acl",
  "Calendar",
  () => {
    const fromChannel = viaChannel("CalendarChannel");
    return [
      { className: "CalendarChannel", aclOf: (doc) => aclFor([userIdOf(doc, "createdBy")]) },
      { className: "CalendarEvent", aclOf: fromChannel },
      { className: "CalendarSlot", aclOf: fromChannel },
    ];
  },
);

/**
 * Calendar sync trait: connects calendar channels through pluggable provider adapters, links
 * synced events to CRM records by attendee email, manages bookable slots, detects conflicts and
 * serves iCal feeds. Provides the `calendarSync` API and the `/zen/calendar/*` routes; consumes
 * `cloud` and `db`.
 *
 * @barrits-trait ZenithCalendarSync
 * @barrits-summary ZenithCalendarSync
 * @barrits-provides calendar_routes, calendarSync
 * @barrits-consumes db
 * @barrits-tags uses:events, uses:schema, uses:migrations
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const CalendarSyncTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCalendarSync",
  provides: ["calendar_routes", "calendarSync"],
  consumes: ["db"],
  tags: ["uses:events", "uses:schema", "uses:migrations"],
  state: [],
  runtimes: ["deno"],
  summary:
    "Calendar sync (Google/Outlook/CalDAV). Events linked to CRM records via Target. Booking slots, iCal feeds, conflict detection. Adapter pattern for provider swap.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];
    /** DNS for the check of the host when connecting; tests pass their own. */
    const hostResolver: ((host: string) => Promise<string[]>) | undefined = deps.resolveHost;

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithCalendarSync", CALENDAR_SCHEMA, {
      CalendarEvent: [
        "channelId,startAt",
        "channelId,endAt",
        "channelId,externalId",
        "channelId,providerObject",
        "channelId,recurrence",
        "targetId",
      ],
      CalendarSlot: ["channelId,isBooked,startAt"],
    });
    // Channels, events and slots written before the routes were open to users get the ACL of their owner.
    deps.traits["migrations"]?.register?.(calendarOwnerAclMigration);

    // ── Match attendees → CRM records ────────────────────────────────────────

    /**
     * Attendee emails → CRM records. With `owner` (the channel's creator), only records that user may read: a
     * sync must not reveal another user's contacts through the links it writes.
     */
    async function matchAttendeesToCRM(
      attendeeEmails: string[],
      owner: Access | null,
    ): Promise<Map<string, { className: string; objectId: string }>> {
      const scope = (where: Record<string, any>) => owner ? readQuery(where, owner) : where;
      const found = new Map<string, { className: string; objectId: string }>();
      const emails = [...new Set(attendeeEmails)];
      for (let i = 0; i < emails.length; i += 500) {
        // A contact wins over a lead with the same address.
        for (const className of ["Contact", "Lead"]) {
          const email = { $in: emails.slice(i, i + 500).filter((e) => !found.has(e)) };
          if (!email.$in.length) continue;
          for (const row of await db.find(className, scope({ email })).catch(() => [])) {
            if (!found.has(row.email)) {
              found.set(row.email, { className, objectId: row.objectId });
            }
          }
        }
      }
      return found;
    }

    // ── Detección de conflictos ──────────────────────────────────────────────

    /**
     * Rows whose `field` is on the right side of `at`, give or take a day: what the database can decide from an
     * index whatever way the date was written (UTC, with an offset, or a Date). The caller compares exactly.
     */
    const near = (field: string, op: "$gte" | "$lte", at: Date) => {
      const edge = new Date(at.getTime() + (op === "$lte" ? DAY_MS : -DAY_MS));
      return { $or: [{ [field]: { [op]: edge.toISOString() } }, { [field]: { [op]: edge } }] };
    };

    /**
     * The events that clash. `incomplete` when there were too many repeated ones to look at all: then nobody may say that
     * the time is free.
     */
    async function detectConflicts(
      channelId: string,
      startAt: string,
      endAt: string,
    ): Promise<{ conflicts: any[]; incomplete: boolean }> {
      const [from, to] = [new Date(startAt), new Date(endAt)];
      const [nStart, nEnd] = [from.getTime(), to.getTime()];
      if (Number.isNaN(nStart) || Number.isNaN(nEnd)) {
        throw ZenithErrors.validationFailed("startAt and endAt must be dates.");
      }
      const existing = await db.find("CalendarEvent", {
        channelId,
        status: "confirmed",
        $and: [near("startAt", "$lte", to), near("endAt", "$gte", from)],
      });
      const overlapping = existing.filter((e: any) => {
        const eStart = new Date(e.startAt).getTime();
        const eEnd = new Date(e.endAt).getTime();
        return !e.recurrence && !(nEnd <= eStart || nStart >= eEnd); // solapamiento
      });
      const { series, incomplete } = await seriesIn(
        { channelId, status: "confirmed" },
        from,
        to,
        1,
        new Work(CONFLICT_WORK),
      );
      const repeated = series.filter((s) => s.times.length > 0).map((s) => s.event);
      return {
        conflicts: [...overlapping, ...repeated],
        incomplete: incomplete || series.some((s) => s.short),
      };
    }

    /**
     * The events of `where` that repeat, with their times in the range. `incomplete` when there are more than the limit:
     * the last ones that started are the ones that come.
     */
    const seriesIn = async (
      where: Record<string, any>,
      from: Date,
      to: Date,
      max?: number,
      work?: Work,
    ) => {
      const found: any[] = await db.find("CalendarEvent", {
        $and: [where, { recurrence: { $ne: null } }, near("startAt", "$lte", to)],
      }, { order: "-startAt", limit: MAX_SERIES + 1 });
      return {
        series: await occurrencesOf(found.slice(0, MAX_SERIES), from, to, max, work),
        incomplete: found.length > MAX_SERIES,
      };
    };

    // ── Generador iCal: ics.ts (every value escaped for its type, lines folded) ──

    // ── Who may do what ───────────────────────────────────────────────────────
    // Routes are open to signed-in users (access user, no scope: an API key is a service, not an owner). A user
    // connects its own calendar: the channel's `createdBy` is the session user and its ACL lets that user read and
    // write it. The owner may share it with users, roles or a workspace where it may write (`owned-records.ts`).
    // Events and slots carry the ACL and workspace of their channel, also when a sync writes them. `credentials`
    // (the provider's tokens) are written by the client and never returned. Only the owner deletes a channel.
    // Booking a slot for someone else stays with the master key.

    const oauth = channelOAuth("calendar", () => credentials.secret());
    const credentials = channelCredentials(db, "CalendarChannel", { access: oauth.access });

    /** A channel as the routes return it: never its credentials, nor how far its sync is. */
    const publicChannel = (c: any) => {
      if (!c || typeof c !== "object") return c;
      const { credentials: _hidden, syncState: _state, syncLease: _lease, ...rest } = c;
      return rest;
    };

    /** What a channel's records inherit: its ACL and workspace. */
    const inherited = (channel: any) => ({
      ...(channel?.ACL ? { ACL: channel.ACL } : {}),
      ...(channel?.workspaceId ? { workspaceId: channel.workspaceId } : {}),
    });

    /** The access of a channel's owner, for work the server does on its behalf (a sync). */
    const ownerAccess = (channel: any) => {
      const ownerId = userIdOf(channel ?? {}, "createdBy");
      return ownerId ? accessOfUser(db, ownerId) : Promise.resolve(null);
    };

    // ── Sync job ──────────────────────────────────────────────────────────────

    /** The adapter of the channel's provider: the app's, or the engine's for a channel that says where it is. */
    let ownAdapter = CALDAV;
    const adapterOf = (channel: any): CalendarAdapterDef | undefined =>
      CALENDAR_ADAPTERS.get(channel.provider) ??
        (channel.url && BUILT_IN.includes(channel.provider) ? ownAdapter : undefined);

    /** The channel with what an adapter needs to connect. */
    const connectable = async (opened: any) => await connectableCalendar(opened, hostResolver);

    /** What an event of the provider writes here. The link somebody made by hand stays. */
    const payloadOf = (channel: any, ev: any, target: any, before?: any) => ({
      channelId: channel.objectId,
      externalId: ev.externalId,
      title: ev.title ?? "Sin título",
      description: ev.description,
      location: ev.location,
      startAt: ev.startAt,
      endAt: ev.endAt,
      isAllDay: ev.isAllDay ?? false,
      status: ev.status ?? "confirmed",
      attendees: ev.attendees ?? [],
      meetingUrl: ev.meetingUrl,
      recurrence: ev.recurrence,
      reminders: ev.reminders,
      targetClassName: target?.className ?? before?.targetClassName ?? null,
      targetId: target?.objectId ?? before?.targetId ?? null,
      ...inherited(channel),
      updatedAt: now(),
    });

    /** Writes events of the provider, once each: the ones known by their `externalId` are updated. */
    async function writeEvents(
      channel: any,
      list: Array<{ ev: any; extra?: Record<string, unknown> }>,
      owner: Access | null,
    ): Promise<{ created: number; updated: number }> {
      const channelId = channel.objectId;
      let created = 0, updated = 0;
      const emailsOf = (ev: any): string[] =>
        (ev.attendees ?? []).map((a: any) => a.email).filter(Boolean);
      // Match attendees → CRM records the channel's owner may read
      const crm = await matchAttendeesToCRM(list.flatMap(({ ev }) => emailsOf(ev)), owner);
      const known = new Map<string, any>();
      for (let i = 0; i < list.length; i += 500) {
        const externalId = { $in: list.slice(i, i + 500).map(({ ev }) => ev.externalId) };
        for (const row of await db.find("CalendarEvent", { channelId, externalId })) {
          if (!known.has(row.externalId)) known.set(row.externalId, row);
        }
      }
      for (const { ev, extra = {} } of list) {
        const target = emailsOf(ev).map((email) => crm.get(email)).find(Boolean);
        const before = known.get(ev.externalId);
        if (before) {
          await db.update("CalendarEvent", { objectId: before.objectId }, {
            ...payloadOf(channel, ev, target, before),
            ...extra,
          });
          updated++;
          continue;
        }
        const payload = { ...payloadOf(channel, ev, target), ...extra };
        const objectId = stableId("event", channelId, String(ev.externalId));
        try {
          const row = await db.create("CalendarEvent", { ...payload, objectId, createdAt: now() });
          known.set(ev.externalId, row);
          created++;
          if (events) events.emit("Calendar.eventCreated", payload);
        } catch (e) {
          // Written meanwhile by whoever created it here.
          if (!isDuplicate(e)) throw e;
          await db.update("CalendarEvent", { objectId }, payload);
          updated++;
        }
      }
      return { created, updated };
    }

    /** Cancels events that are not in the provider any more. */
    async function cancelRows(channelId: string, rows: any[]): Promise<number> {
      let n = 0;
      for (const row of rows) {
        await db.update("CalendarEvent", { objectId: row.objectId }, {
          status: "cancelled",
          providerVersion: null,
          updatedAt: now(),
        });
        if (row.status === "cancelled") continue;
        n++;
        if (events) events.emit("Calendar.eventCancelled", { objectId: row.objectId, channelId });
      }
      return n;
    }

    const rowsOf = (channelId: string, ids: string[]): Promise<any[]> =>
      ids.length
        ? db.find("CalendarEvent", { channelId, providerObject: { $in: ids } })
        : Promise.resolve([]);

    /** Writes a page of an adapter that reads by objects. */
    async function writePage(channel: any, page: CalendarSyncPage, owner: Access | null) {
      const channelId = channel.objectId;
      const before = await rowsOf(channelId, [
        ...page.removed,
        ...page.objects.map((o) => o.id),
      ]);
      const list = page.objects.flatMap((o) =>
        o.events.map((ev) => ({
          ev,
          extra: {
            timezone: ev.timezone ?? null,
            exdates: ev.exdates ?? null,
            providerObject: o.id,
            // Of several events, the version is written when all of them are: a cut before that reads it again.
            providerVersion: o.events.length === 1 ? o.version || null : null,
          },
        }))
      );
      const kept = new Set(list.map(({ ev }) => ev.externalId));
      // Before writing the version of their object: after a cut, it is read again and they go.
      const removed = await cancelRows(channelId, before.filter((r) => !kept.has(r.externalId)));
      const done = await writeEvents(channel, list, owner);
      const several = page.objects.filter((o) => o.events.length > 1 && o.version);
      for (const row of await rowsOf(channelId, several.map((o) => o.id))) {
        if (!kept.has(row.externalId)) continue;
        await db.update("CalendarEvent", { objectId: row.objectId }, {
          providerVersion: several.find((o) => o.id === row.providerObject)!.version,
        });
      }
      return { ...done, removed };
    }

    /** What the adapter throws comes as an {@link AdapterFailure}, apart from what the engine does. */
    async function* pagesOf(
      adapter: CalendarAdapterDef,
      channel: any,
      open: () => Promise<any>,
    ): AsyncGenerator<CalendarSyncPage> {
      const channelId = channel.objectId;
      const last = channel.lastSyncAt ? new Date(channel.lastSyncAt).getTime() : NaN;
      const since = new Date((Number.isNaN(last) ? Date.now() : last) - 7 * DAY_MS);
      try {
        yield* adapter.syncEvents!(await open(), {
          state: channel.syncState ?? null,
          since,
          signal: AbortSignal.timeout(SYNC_HARD_MS),
          async versions(ids) {
            const found = new Map<string, string>();
            const partial = new Set<string>();
            for (const row of await rowsOf(channelId, ids)) {
              // A changed occurrence that is not in the object any more has no version, and does not count.
              if (row.status === "cancelled" && !row.providerVersion) continue;
              if (row.providerVersion) found.set(row.providerObject, row.providerVersion);
              else partial.add(row.providerObject);
            }
            for (const id of partial) found.delete(id);
            return found;
          },
          async known() {
            const rows: any[] = await db.find("CalendarEvent", {
              channelId,
              providerObject: { $ne: null },
              status: { $ne: "cancelled" },
            });
            const work = new Work();
            const horizon = new Date(since.getTime() + 3650 * DAY_MS);
            /** A series that ended is like an event that ended: the server does not list it, and it is not gone. */
            const goesOn = (r: any) =>
              r.recurrence
                ? occurrences(r, since, horizon, 1, work).length > 0 || work.short
                : new Date(r.endAt) > since;
            return [
              ...new Set(
                rows.filter(goesOn)
                  .map((r) => r.providerObject as string),
              ),
            ];
          },
        });
      } catch (e) {
        throw new AdapterFailure(e);
      }
    }

    async function syncChannel(
      channelId: string,
      fromDays = 7,
      toDays = 30,
    ): Promise<CalendarSyncResult> {
      const read = await db.read("CalendarChannel", channelId);
      if (!read) throw ZenithErrors.notFound("CalendarChannel", channelId);
      if (read.status === "paused") return { synced: 0, created: 0, updated: 0 };

      const adapter = adapterOf(read);
      if (!adapter) {
        if (read.provider === "caldav") {
          throw ZenithErrors.validationFailed("The channel has no url.");
        }
        throw ZenithErrors.missingProvider(
          `There is no adapter for the calendar provider ${read.provider} (calendarSync.registerAdapter).`,
        );
      }
      const startedAt = now();
      const lease = await leaseChannel(db, "CalendarChannel", channelId);
      if (!lease) return { synced: 0, created: 0, updated: 0, busy: true };
      const channel = lease.channel;
      const stopAt = Date.now() + SYNC_BUDGET_MS;
      let opened: any = channel;
      const open = async () => {
        opened = await credentials.open(channel);
        return await connectable(opened);
      };
      const total: CalendarSyncResult = { synced: 0, created: 0, updated: 0 };
      try {
        const owner = await ownerAccess(channel);
        if (adapter.syncEvents) {
          let removed = 0, skipped = 0;
          for await (const page of pagesOf(adapter, channel, open)) {
            const done = await writePage(channel, page, owner);
            total.synced += page.objects.reduce((n, o) => n + o.events.length, 0);
            total.created += done.created;
            total.updated += done.updated;
            removed += done.removed;
            skipped += page.skipped ?? 0;
            // Only now: a cut before this reads the page again, and what is written is known by its version.
            await lease.save(page.state === undefined ? {} : { syncState: page.state });
            if (page.state === undefined && Date.now() > stopAt) {
              total.more = true;
              break;
            }
          }
          if (removed) total.removed = removed;
          if (skipped) total.skipped = skipped;
        } else {
          const from = new Date(Date.now() - fromDays * DAY_MS);
          const to = new Date(Date.now() + toDays * DAY_MS);
          const fetchRemote = async () => await adapter.fetchEvents(await open(), from, to);
          const remote = await fetchRemote().catch((e) => {
            throw new AdapterFailure(e);
          });
          const valid = remote.filter((ev: any) => ev.externalId && ev.startAt && ev.endAt);
          const done = await writeEvents(channel, valid.map((ev) => ({ ev })), owner);
          Object.assign(total, done, { synced: remote.length });
        }
        await lease.release({
          ...(total.more ? {} : { lastSyncAt: startedAt }),
          status: "active",
          errorMsg: null,
          updatedAt: now(),
        });
        return total;
      } catch (e) {
        if (e instanceof LeaseLostError) return { ...total, busy: true };
        if (!(e instanceof AdapterFailure)) {
          await lease.release();
          throw e;
        }
        const reason = e.reason as Error;
        await lease.release({
          status: "error",
          errorMsg: credentials.redact(opened, reason?.message ?? String(reason)),
          updatedAt: now(),
        });
        if (reason instanceof ZenithError) throw reason;
        // Not "0 synced": the caller would take it for an empty calendar.
        throw ZenithErrors.providerFailed(
          "The calendar could not be read: see the channel's errorMsg.",
        );
      }
    }

    /** An event the provider refused is not changed here either: the two calendars would no longer agree. */
    const refused = (opened: any) => (e: unknown): never => {
      if (e instanceof ZenithError) throw e;
      const why = credentials.redact(opened, (e as Error)?.message ?? String(e));
      console.warn(`[calendarSync] ${opened.provider}: ${why}`);
      throw ZenithErrors.providerFailed("The calendar provider did not take the change.");
    };

    /** Creates an event in `channel` (and on the provider), with the channel's ACL and workspace. */
    async function insertEvent(channel: any, data: Record<string, any>, createdBy: string | null) {
      if (new Date(data.startAt) >= new Date(data.endAt)) {
        throw ZenithErrors.validationFailed("startAt must be before endAt.");
      }
      const { conflicts, incomplete } = await detectConflicts(
        channel.objectId,
        data.startAt,
        data.endAt,
      );
      let externalId = `zenith_${crypto.randomUUID()}`;
      let meetingUrl: string | undefined;
      let ofProvider: Record<string, unknown> = {};
      const adapter = adapterOf(channel);
      if (adapter) {
        const opened = await credentials.open(channel);
        const res = await adapter.createEvent(await connectable(opened), data)
          .catch(refused(opened));
        externalId = res.externalId ?? externalId;
        meetingUrl = res.meetingUrl;
        if (adapter.syncEvents) {
          ofProvider = { providerObject: externalId, providerVersion: res.version ?? null };
        }
      }
      const objectId = stableId("event", channel.objectId, externalId);
      const row = {
        ...data,
        ...ofProvider,
        // The hour of a series is the one of its calendar.
        ...(data.recurrence && !data.isAllDay && knownZone(channel.timezone)
          ? { timezone: channel.timezone }
          : {}),
        channelId: channel.objectId,
        externalId,
        meetingUrl: meetingUrl ?? data.meetingUrl,
        isAllDay: data.isAllDay ?? false,
        status: data.status ?? "confirmed",
        attendees: data.attendees ?? [],
        conflicts: conflicts.length,
        createdBy: createdBy ? ptr("_User", createdBy) : null,
        ...inherited(channel),
        createdAt: now(),
        updatedAt: now(),
      };
      const created = await db.create("CalendarEvent", { ...row, objectId }).catch(
        async (e: any) => {
          // A sync read it from the provider before it was written here: it is the same event.
          if (!isDuplicate(e)) throw e;
          const { createdAt: _at, ...changes } = row;
          return await db.update("CalendarEvent", { objectId }, changes);
        },
      );
      if (events) events.emit("Calendar.eventCreated", created);
      return {
        ...created,
        conflictsDetected: conflicts.length > 0 || incomplete,
        conflicts: conflicts.length,
        ...(incomplete ? { conflictsIncomplete: true } : {}),
      };
    }

    /** Whether the provider has `ev`: one written before the calendar had an address is only here. */
    const inProvider = (adapter: CalendarAdapterDef, ev: any) =>
      !adapter.syncEvents || !!ev.providerObject;

    /** A user links an event only to a CRM record it may read; the master key to any record. */
    const checkTarget = async (data: Record<string, any>, a: Access) => {
      if (a.caller.master || !data.targetClassName || !data.targetId) return;
      await recordFor(db, data.targetClassName, data.targetId, a, "r");
    };

    /** The `url` a user writes must be https to a public host; the master key's may be private. */
    const checkUrl = async (url: unknown, a: Access) => {
      if (typeof url !== "string") return;
      const checked = await checkOutboundUrl(url, {
        ...(a.caller.master ? { allowPrivate: true } : {}),
        ...(hostResolver ? { resolve: hostResolver } : {}),
      }).catch(urlRefused);
      if (checked.search || checked.hash) {
        throw ZenithErrors.validationFailed("url is the address of the calendar, without ? nor #.");
      }
    };

    const eventRules = (a: Access) => a.caller.master ? MASTER_EVENT_RULES : EVENT_RULES;

    const api = {
      /** `channelOAuth` of the project: the applications people connect their account with. */
      useOAuth: (config?: ChannelOAuthConfig) => oauth.configure(config),
      /** `channelEngines.calendar`: from now on, engine-calendar instead of the adapter of Zenith. */
      useEngine(config?: boolean | ChannelEngineConfig) {
        if (!config) return;
        const own = config === true ? {} : config;
        ownAdapter = engineCalendarAdapter(openChannelEngine("calendar", own), own);
      },
      /** Encrypts the credentials saved before there was a key. */
      async startBackground(): Promise<void> {
        await credentials.sealStored();
      },
      registerAdapter: (def: CalendarAdapterDef) => {
        CALENDAR_ADAPTERS.set(def.provider, def);
        return def;
      },
      syncChannel,

      // ── Channels ───────────────────────────────────────────────────────────
      async listChannels(ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        return { results: await db.find("CalendarChannel", readQuery({}, a)) };
      },
      async createChannel(body: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const data = pickFields(
          body,
          a.caller.master ? MASTER_CHANNEL_RULES : CHANNEL_RULES,
          ["email", "provider"],
        );
        const { ACL: requested, workspaceId, ownerId, ...rest } = data;
        const owner = a.caller.master
          ? (ownerId ?? (ctx?.user?.objectId ? String(ctx.user.objectId) : null))
          : a.caller.user!.objectId;
        checkWorkspace(a, workspaceId);
        await checkUrl(rest.url, a);
        refuseWrittenOAuth(rest.credentials);
        const objectId = newObjectId();
        return db.create("CalendarChannel", {
          ...rest,
          objectId,
          ...(rest.credentials === undefined
            ? {}
            : { credentials: await credentials.protect(objectId, rest.credentials) }),
          ...(rest.url && a.caller.master ? { hostsTrusted: true } : {}),
          status: "active",
          timezone: rest.timezone ?? "UTC",
          syncInterval: rest.syncInterval ?? 300,
          createdBy: owner ? ptr("_User", owner) : null,
          ACL: recordAcl(a, owner, requested),
          ...(workspaceId ? { workspaceId } : {}),
          createdAt: now(),
          updatedAt: now(),
        });
      },
      async updateChannel(
        objectId: string,
        body: Record<string, any>,
        ctx: any = { master: true },
      ) {
        const a = await accessOf(db, ctx);
        const channel = await recordFor(db, "CalendarChannel", objectId, a, "w");
        if (!isOwner(channel, a, "createdBy")) {
          throw ZenithErrors.forbidden("Only the owner of a channel may change it.");
        }
        const patch = pickFields(body, CHANNEL_CHANGES);
        await checkUrl(patch.url, a);
        refuseWrittenOAuth(patch.credentials);
        if (patch.credentials !== undefined) {
          patch.credentials = await credentials.protect(objectId, patch.credentials);
        }
        if (patch.url !== undefined) patch.hostsTrusted = a.caller.master;
        if (patch.url !== undefined || patch.credentials !== undefined) {
          patch.syncState = null;
          patch.syncLease = null; // a sync of the old account that is running stops at its next page
        }
        return await db.update("CalendarChannel", { objectId }, { ...patch, updatedAt: now() });
      },
      async deleteChannel(objectId: string, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const channel = await recordFor(db, "CalendarChannel", objectId, a, "w");
        if (!isOwner(channel, a, "createdBy")) {
          throw ZenithErrors.forbidden("Only the owner of a channel may delete it.");
        }
        await db.delete("CalendarChannel", { objectId });
        return { success: true };
      },
      async syncChannelFor(objectId: string, ctx: any) {
        const a = await accessOf(db, ctx);
        await recordFor(db, "CalendarChannel", objectId, a, "w");
        return syncChannel(objectId);
      },

      // ── Events ─────────────────────────────────────────────────────────────
      async listEvents(q: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const where: Record<string, any> = {};
        for (const k of ["channelId", "targetClassName", "targetId", "status"]) {
          if (typeof q[k] === "string" && q[k]) where[k] = q[k];
        }
        const { limit, skip } = parsePage(q);
        if (!q.from && !q.to) {
          return await findPage(db, "CalendarEvent", readQuery(where, a), "startAt", {
            limit,
            skip,
          });
        }
        const from = q.from ? new Date(q.from) : null;
        const to = q.to ? new Date(q.to) : null;
        if ([from, to].some((d) => d && Number.isNaN(d.getTime()))) {
          throw ZenithErrors.validationFailed("from and to must be dates.");
        }
        where.$and = [
          ...(from ? [near("endAt", "$gte", from)] : []),
          ...(to ? [near("startAt", "$lte", to)] : []),
        ];
        const once = (await db.find("CalendarEvent", readQuery(where, a))).filter((e: any) =>
          !e.recurrence && (!from || new Date(e.endAt) >= from) &&
          (!to || new Date(e.startAt) <= to)
        );
        // An event that repeats comes once, with the times it happens in the range. Without an end, a year of them.
        const { $and: _range, ...rest } = where;
        const start = from ?? new Date(0);
        const end = to ?? new Date(Math.max(start.getTime(), Date.now()) + 366 * DAY_MS);
        const repeated = await seriesIn(readQuery(rest, a), start, end);
        // One that was not looked at to the end comes too, and says so.
        const series = repeated.series.filter((s) => s.times.length > 0 || s.short).map((s) => ({
          ...s.event,
          occurrences: s.times,
          ...(s.short ? { occurrencesIncomplete: true } : {}),
        }));
        const filtered = [...once, ...series];
        const incomplete = repeated.incomplete || repeated.series.some((s) => s.short);
        return {
          results: sortResults(filtered, "startAt").slice(skip, skip + limit),
          total: filtered.length,
          ...(incomplete ? { incomplete: true } : {}),
        };
      },

      async getEvent(objectId: string, ctx: any = { master: true }) {
        return recordFor(db, "CalendarEvent", objectId, await accessOf(db, ctx));
      },

      async createEvent(body: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const data = pickFields(body, { ...eventRules(a), channelId: ID }, [
          "channelId",
          "title",
          "startAt",
          "endAt",
        ]);
        checkEventFields(data);
        const channel = await recordFor(db, "CalendarChannel", data.channelId, a, "w");
        await checkTarget(data, a);
        const { channelId: _c, ...fields } = data;
        return insertEvent(channel, fields, a.caller.user?.objectId ?? null);
      },

      async updateEvent(objectId: string, body: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const ev = await recordFor(db, "CalendarEvent", objectId, a, "w");
        const data = pickFields(body, eventRules(a));
        checkEventFields(data);
        await checkTarget(data, a);

        const startAt = data.startAt ?? ev.startAt;
        const endAt = data.endAt ?? ev.endAt;
        if (new Date(startAt) >= new Date(endAt)) {
          throw ZenithErrors.validationFailed("startAt must be before endAt.");
        }

        const channel = await db.read("CalendarChannel", ev.channelId);
        if (channel) {
          const adapter = adapterOf(channel);
          if (adapter && inProvider(adapter, ev)) {
            const opened = await credentials.open(channel);
            await adapter.updateEvent(
              await connectable(opened),
              ev.externalId,
              { ...ev, ...data },
              data,
            ).catch(refused(opened));
          }
        }

        const updated = await db.update("CalendarEvent", { objectId }, {
          ...data,
          updatedAt: now(),
        });
        if (events) events.emit("Calendar.eventUpdated", updated);
        return updated;
      },

      async deleteEvent(objectId: string, ctx: any = { master: true }) {
        const ev = await recordFor(db, "CalendarEvent", objectId, await accessOf(db, ctx), "w");
        const channel = await db.read("CalendarChannel", ev.channelId);
        if (channel) {
          const adapter = adapterOf(channel);
          if (adapter && inProvider(adapter, ev)) {
            const opened = await credentials.open(channel);
            await adapter.deleteEvent(await connectable(opened), ev.externalId)
              .catch(refused(opened));
          }
        }
        await db.update("CalendarEvent", { objectId }, { status: "cancelled", updatedAt: now() });
        if (events) events.emit("Calendar.eventCancelled", { objectId, channelId: ev.channelId });
        return { success: true };
      },

      async checkConflicts(
        channelId: string,
        startAt: string,
        endAt: string,
        ctx: any = { master: true },
      ) {
        await recordFor(db, "CalendarChannel", channelId, await accessOf(db, ctx), "r");
        const { conflicts, incomplete } = await detectConflicts(channelId, startAt, endAt);
        return {
          // What was not looked at may clash: never "free".
          hasConflicts: conflicts.length > 0 || incomplete,
          conflicts,
          ...(incomplete ? { incomplete: true } : {}),
        };
      },

      // ── Booking Slots ──────────────────────────────────────────────────────
      async listSlots(channelId: string, ctx: any = { master: true }) {
        await recordFor(db, "CalendarChannel", channelId, await accessOf(db, ctx), "r");
        const at = new Date();
        const slots = await db.find("CalendarSlot", {
          channelId,
          isBooked: false,
          ...near("startAt", "$gte", at),
        });
        const future = slots.filter((s: any) => new Date(s.startAt) > at);
        return { results: sortResults(future, "startAt") };
      },

      async createSlot(channelId: string, body: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const channel = await recordFor(db, "CalendarChannel", channelId, a, "w");
        const data = pickFields(body, SLOT_RULES, ["startAt", "endAt"]);
        if (new Date(data.startAt) >= new Date(data.endAt)) {
          throw ZenithErrors.validationFailed("startAt must be before endAt.");
        }
        return db.create("CalendarSlot", {
          ...data,
          channelId,
          isBooked: false,
          duration: data.duration ?? 30,
          bufferMins: data.bufferMins ?? 0,
          title: data.title ?? "Meeting",
          ...inherited(channel),
          createdAt: now(),
          updatedAt: now(),
        });
      },

      async bookSlot(objectId: string, bookerEmail: string, bookerName?: string) {
        if (!validEmail(bookerEmail)) {
          throw ZenithErrors.validationFailed("email must be an email address.");
        }
        if (bookerName !== undefined && bookerName !== null) {
          checkEventFields({ attendees: [{ email: bookerEmail, name: bookerName }] });
        }
        const slot = await db.read("CalendarSlot", objectId);
        if (!slot) throw ZenithErrors.notFound("CalendarSlot", objectId);
        if (slot.isBooked) throw ZenithErrors.validationFailed("Este slot ya fue reservado.");
        if (new Date(slot.startAt) <= new Date()) {
          throw ZenithErrors.validationFailed("El slot ya expiró.");
        }
        const channel = await db.read("CalendarChannel", slot.channelId);
        if (!channel) throw ZenithErrors.notFound("CalendarChannel", slot.channelId);

        // Taken first and in one step: of two bookings at once, only one gets the slot.
        const taken = await db.updateIf("CalendarSlot", objectId, { isBooked: false }, {
          isBooked: true,
          bookedBy: bookerEmail,
          updatedAt: now(),
        });
        if (!taken) throw ZenithErrors.validationFailed("Este slot ya fue reservado.");

        // Crear evento de calendario confirmado
        const event = await insertEvent(channel, {
          title: slot.title,
          startAt: slot.startAt,
          endAt: slot.endAt,
          isAllDay: false,
          status: "confirmed",
          attendees: [{ email: bookerEmail, name: bookerName, status: "accepted" }],
        }, null).catch(async (e) => {
          await db.update("CalendarSlot", { objectId }, { isBooked: false, bookedBy: null });
          throw e;
        });

        await db.update("CalendarSlot", { objectId }, { eventId: event.objectId });

        if (events) {
          events.emit("Calendar.slotBooked", {
            slotId: objectId,
            bookerEmail,
            eventId: event.objectId,
          });
        }
        return { slot: { ...slot, isBooked: true }, event };
      },

      // ── iCal feed ─────────────────────────────────────────────────────────
      async icsForRecord(
        targetClassName: string,
        targetId: string,
        ctx: any = { master: true },
      ): Promise<Response> {
        const a = await accessOf(db, ctx);
        const confirmed = await db.find(
          "CalendarEvent",
          readQuery({ targetClassName, targetId, status: { $ne: "cancelled" } }, a),
        );
        const ics = generateICS(confirmed, `${targetClassName} — ${targetId}`);
        return new Response(ics, {
          headers: {
            "content-type": "text/calendar; charset=utf-8",
            "content-disposition": `attachment; filename="${
              icsName(`${targetClassName}_${targetId}`)
            }.ics"`,
          },
        });
      },

      async icsForChannel(channelId: string, ctx: any = { master: true }): Promise<Response> {
        const channel = await recordFor(db, "CalendarChannel", channelId, await accessOf(db, ctx));
        const live = await db.find("CalendarEvent", { channelId, status: { $ne: "cancelled" } });
        const ics = generateICS(live, channel.name);
        return new Response(ics, {
          headers: {
            "content-type": "text/calendar; charset=utf-8",
            "content-disposition": `attachment; filename="${icsName(`channel_${channelId}`)}.ics"`,
          },
        });
      },
    };

    /** The handler of a route: `fn` with the path params, errors as Parse errors. */
    const route = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      summary: string,
      fn: (req: Request, ctx: any, p: Record<string, string>) => Promise<Response>,
      access: "user" | "master" = "user",
    ) => ({
      access,
      method,
      path,
      // Read-only master access reads these classes through /classes, which checks them.
      readOnly: false,
      _openapi: { summary, tags: ["Calendar"] },
      handler: async (req: Request, ctx: any) => {
        try {
          return await fn(req, ctx, pathParams(path, req.url) ?? {});
        } catch (e) {
          return errRes(e);
        }
      },
    });

    const connection = channelConnect({
      db,
      className: "CalendarChannel",
      oauth,
      credentials,
      create: (fields, ctx) => api.createChannel(fields, ctx),
    });

    const calendar_routes = [
      // Channels
      route(
        "GET",
        "/zen/calendar/channels",
        "Lista los canales de calendario",
        async (_r, c) => {
          const { results } = await api.listChannels(c);
          return jsonRes({ results: results.map(publicChannel) });
        },
      ),
      route(
        "POST",
        "/zen/calendar/channels",
        "Crea un canal de calendario",
        async (r, c) => jsonRes(publicChannel(await api.createChannel(await r.json(), c)), 201),
      ),
      route(
        "PUT",
        "/zen/calendar/channels/:objectId",
        "Actualiza un canal de calendario",
        async (r, c, p) =>
          jsonRes(publicChannel(await api.updateChannel(p.objectId, await r.json(), c))),
      ),
      route(
        "DELETE",
        "/zen/calendar/channels/:objectId",
        "Borra un canal de calendario",
        async (_r, c, p) => {
          await api.deleteChannel(p.objectId, c);
          return new Response(null, { status: 204 });
        },
      ),
      route(
        "POST",
        "/zen/calendar/channels/connect",
        "Empieza a conectar un calendario de Google: la dirección donde la persona da permiso",
        async (r, c) => jsonRes(await connection.connect(await r.json(), c)),
      ),
      route(
        "POST",
        "/zen/calendar/channels/connect/finish",
        "Termina la conexión con lo que el proveedor devolvió a tu página",
        async (r, c) => jsonRes(publicChannel(await connection.connected(await r.json(), c))),
      ),
      route(
        "POST",
        "/zen/calendar/channels/:objectId/sync",
        "Sincroniza ya un canal de calendario",
        async (_r, c, p) => jsonRes(await api.syncChannelFor(p.objectId, c)),
      ),
      // Events
      route(
        "GET",
        "/zen/calendar/events",
        "Lista los eventos (filtros: from, to, targetId, status)",
        async (r, c) => jsonRes(await api.listEvents(queryParams(new URL(r.url)), c)),
      ),
      route(
        "GET",
        "/zen/calendar/events/:objectId",
        "Lee un evento",
        async (_r, c, p) => jsonRes(await api.getEvent(p.objectId, c)),
      ),
      route(
        "POST",
        "/zen/calendar/events",
        "Crea un evento y lo envía al proveedor",
        async (r, c) => jsonRes(await api.createEvent(await r.json(), c), 201),
      ),
      route(
        "PUT",
        "/zen/calendar/events/:objectId",
        "Actualiza un evento",
        async (r, c, p) => jsonRes(await api.updateEvent(p.objectId, await r.json(), c)),
      ),
      route(
        "DELETE",
        "/zen/calendar/events/:objectId",
        "Cancela un evento",
        async (_r, c, p) => jsonRes(await api.deleteEvent(p.objectId, c)),
      ),
      route(
        "POST",
        "/zen/calendar/conflicts",
        "Detecta conflictos de horario",
        async (r, c) => {
          const b = pickFields(await r.json(), {
            channelId: ID,
            startAt: { type: "date" },
            endAt: { type: "date" },
          }, ["channelId", "startAt", "endAt"]);
          return jsonRes(await api.checkConflicts(b.channelId, b.startAt, b.endAt, c));
        },
      ),
      // Slots / Booking
      route(
        "GET",
        "/zen/calendar/channels/:channelId/slots",
        "Lista los huecos disponibles",
        async (_r, c, p) => jsonRes(await api.listSlots(p.channelId, c)),
      ),
      route(
        "POST",
        "/zen/calendar/channels/:channelId/slots",
        "Crea un hueco de disponibilidad",
        async (r, c, p) => jsonRes(await api.createSlot(p.channelId, await r.json(), c), 201),
      ),
      route(
        "POST",
        "/zen/calendar/slots/:objectId/book",
        "Reserva un hueco",
        async (r, _c, p) => {
          const b = await r.json();
          return jsonRes(await api.bookSlot(p.objectId, b.email, b.name));
        },
        "master",
      ),
      // iCal feeds
      route(
        "GET",
        "/zen/calendar/ics/record/:targetClassName/:targetId",
        "Feed iCal de un registro del CRM (.ics)",
        (_r, c, p) => api.icsForRecord(p.targetClassName, p.targetId, c),
      ),
      route(
        "GET",
        "/zen/calendar/ics/channel/:channelId",
        "Feed iCal de un canal (.ics)",
        (_r, c, p) => api.icsForChannel(p.channelId, c),
      ),
    ];

    describeBodies(calendar_routes, {
      "POST /zen/calendar/channels": ruled(CHANNEL_RULES, ["email", "provider"], {
        ownerId: "string Solo con la master key",
      }),
      "POST /zen/calendar/channels/connect": ruled(CONNECT_RULES, ["provider", "redirectURI"]),
      "POST /zen/calendar/channels/connect/finish": ruled(CONNECTED_RULES, ["state", "code"]),
      "PUT /zen/calendar/channels/:objectId": ruled(CHANNEL_CHANGES),
      "POST /zen/calendar/channels/:objectId/sync": null,
      "POST /zen/calendar/events": ruled(EVENT_RULES, ["title", "startAt", "endAt"], {
        channelId: "string!",
      }),
      "PUT /zen/calendar/events/:objectId": ruled(EVENT_RULES),
      "POST /zen/calendar/conflicts": object({
        channelId: "string!",
        startAt: "date!",
        endAt: "date!",
      }),
      "POST /zen/calendar/channels/:channelId/slots": ruled(SLOT_RULES, ["startAt", "endAt"]),
      "POST /zen/calendar/slots/:objectId/book": object({
        email: "string! Quien reserva",
        name: "string",
      }),
    });

    const channel = stored(CALENDAR_SCHEMA.CalendarChannel);
    const event = stored(CALENDAR_SCHEMA.CalendarEvent);
    const slot = stored(CALENDAR_SCHEMA.CalendarSlot);
    describeAnswers(calendar_routes, {
      "GET /zen/calendar/channels": results(channel),
      "POST /zen/calendar/channels": { 201: channel },
      "PUT /zen/calendar/channels/:objectId": channel,
      "POST /zen/calendar/channels/connect": object({ url: "string!" }),
      "POST /zen/calendar/channels/connect/finish": channel,
      "DELETE /zen/calendar/channels/:objectId": null,
      "POST /zen/calendar/channels/:objectId/sync": object({
        synced: "integer!",
        created: "integer!",
        updated: "integer!",
        removed: "integer Cancelados aquí porque ya no están en el proveedor",
        skipped: "integer Objetos del proveedor que no se han podido leer",
        more: "boolean Queda por leer: vuelve a llamar",
        busy: "boolean Otra sincronización de este canal está en marcha",
      }),
      "GET /zen/calendar/events": results(event, {
        total: "integer!",
        incomplete: "boolean Con un rango: hay demasiadas repeticiones y no se han mirado todas",
      }),
      "GET /zen/calendar/events/:objectId": event,
      "POST /zen/calendar/events": {
        201: stored(CALENDAR_SCHEMA.CalendarEvent, {
          conflictsDetected: "boolean!",
          conflictsIncomplete:
            "boolean Hay demasiadas repeticiones y no se han mirado todas: puede que no choque",
        }),
      },
      "PUT /zen/calendar/events/:objectId": event,
      "DELETE /zen/calendar/events/:objectId": object({ success: "boolean!" }),
      "POST /zen/calendar/conflicts": object({
        hasConflicts: "boolean!",
        conflicts: listOf(event),
        incomplete:
          "boolean Hay demasiadas repeticiones y no se han mirado todas: puede que esté libre",
      }),
      "GET /zen/calendar/channels/:channelId/slots": results(slot),
      "POST /zen/calendar/channels/:channelId/slots": { 201: slot },
      "POST /zen/calendar/slots/:objectId/book": object({ slot, event }),
      "GET /zen/calendar/ics/record/:targetClassName/:targetId": content("text/calendar"),
      "GET /zen/calendar/ics/channel/:channelId": content("text/calendar"),
    });

    return { calendar_routes, calendarSync: api };
  },
});
