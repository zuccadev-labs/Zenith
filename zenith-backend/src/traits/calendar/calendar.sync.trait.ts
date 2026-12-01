/**
 * Calendar Sync Trait — Sincronización con Google Calendar / CalDAV / iCal.
 *
 * Arquitectura:
 *   CalendarChannel → conexión OAuth2/CalDAV por cuenta
 *   CalendarEvent   → evento sincronizado, vinculado a Contact/Deal/Lead via Target
 *   CalendarSlot    → slot de disponibilidad para meeting booking
 *
 * Patrón adaptador: el núcleo define el contrato; adaptadores externos
 * implementan la integración real (Google, Outlook, Calendly).
 * zen plugin install @zenith/google-calendar-adapter
 *
 * Capacidades únicas vs. Twenty:
 *   - Vinculación automática evento → CRM record (attendees → Contacts)
 *   - Booking de slots (appointment scheduling)
 *   - iCal feed público por Contact/Deal
 *   - Detección de conflictos
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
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
  jsonRes,
  now,
  parsePage,
  pathParams,
  ptr,
  queryParams,
  sortResults,
} from "../../core/trait-utils.ts";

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
  /** Recurrence rule as an RFC 5545 RRULE string. */
  recurrence?: string;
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

/** Registry of pluggable calendar adapters, keyed by provider. */
const CALENDAR_ADAPTERS = new Map<string, CalendarAdapterDef>();

/**
 * Contract a calendar provider integration implements (Google, Outlook, CalDAV...).
 * Registered at runtime with `calendarSync.registerAdapter()`; channels whose `provider`
 * has no adapter are only marked as synced.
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
  /** Creates the event on the provider and returns its external id and meeting link. */
  createEvent: (
    channel: CalendarChannel,
    event: Partial<CalendarEvent>,
  ) => Promise<{ externalId: string; meetingUrl?: string }>;
  /** Pushes changes of a local event to the provider event `externalId`. */
  updateEvent: (
    channel: CalendarChannel,
    externalId: string,
    event: Partial<CalendarEvent>,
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
  /** The provider's tokens, for the adapter. Written, never returned. */
  credentials: { type: "json", maxBytes: 16 * 1024 },
  workspaceId: OPT_TEXT(64),
  ACL: { type: "json", maxBytes: 16 * 1024 },
};
const MASTER_CHANNEL_RULES: FieldRules = { ...CHANNEL_RULES, ownerId: OPT_TEXT(64) };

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

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithCalendarSync", CALENDAR_SCHEMA);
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
    ): Promise<Array<{ email: string; className: string; objectId: string }>> {
      const scope = (where: Record<string, any>) => owner ? readQuery(where, owner) : where;
      const results: Array<{ email: string; className: string; objectId: string }> = [];
      for (const email of attendeeEmails) {
        const contacts = await db.find("Contact", scope({ email })).catch(() => []);
        if (contacts[0]) {
          results.push({ email, className: "Contact", objectId: contacts[0].objectId });
          continue;
        }
        const leads = await db.find("Lead", scope({ email })).catch(() => []);
        if (leads[0]) results.push({ email, className: "Lead", objectId: leads[0].objectId });
      }
      return results;
    }

    // ── Detección de conflictos ──────────────────────────────────────────────

    async function detectConflicts(
      channelId: string,
      startAt: string,
      endAt: string,
      excludeId?: string,
    ) {
      const existing = await db.find("CalendarEvent", { channelId, status: "confirmed" });
      return existing.filter((e: any) => {
        if (excludeId && e.objectId === excludeId) return false;
        const eStart = new Date(e.startAt).getTime();
        const eEnd = new Date(e.endAt).getTime();
        const nStart = new Date(startAt).getTime();
        const nEnd = new Date(endAt).getTime();
        return !(nEnd <= eStart || nStart >= eEnd); // solapamiento
      });
    }

    // ── Generador iCal ────────────────────────────────────────────────────────

    function generateICS(eventsArr: CalendarEvent[], calName: string): string {
      const esc = (s: string) => s.replace(/[,;\\]/g, "\\$&").replace(/\n/g, "\\n");
      const dt = (iso: string, allDay = false) =>
        allDay
          ? iso.slice(0, 10).replace(/-/g, "")
          : iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "") + (iso.endsWith("Z") ? "" : "Z");

      const vevents = eventsArr.map((ev) =>
        [
          "BEGIN:VEVENT",
          `UID:${ev.externalId || ev.objectId}@zenith`,
          `DTSTAMP:${dt(now())}`,
          `DTSTART${ev.isAllDay ? ";VALUE=DATE" : ""}:${dt(ev.startAt, ev.isAllDay)}`,
          `DTEND${ev.isAllDay ? ";VALUE=DATE" : ""}:${dt(ev.endAt, ev.isAllDay)}`,
          `SUMMARY:${esc(ev.title)}`,
          ev.description ? `DESCRIPTION:${esc(ev.description)}` : "",
          ev.location ? `LOCATION:${esc(ev.location)}` : "",
          ev.meetingUrl ? `URL:${ev.meetingUrl}` : "",
          ev.recurrence ? `RRULE:${ev.recurrence}` : "",
          `STATUS:${ev.status.toUpperCase()}`,
          ...(ev.attendees ?? []).map((a) => `ATTENDEE;CN=${a.name ?? a.email}:mailto:${a.email}`),
          "END:VEVENT",
        ].filter(Boolean).join("\r\n")
      ).join("\r\n");

      return [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Zenith BaaS//Calendar//EN",
        `X-WR-CALNAME:${esc(calName)}`,
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        vevents,
        "END:VCALENDAR",
      ].join("\r\n");
    }

    // ── Who may do what ───────────────────────────────────────────────────────
    // Routes are open to signed-in users (access user, no scope: an API key is a service, not an owner). A user
    // connects its own calendar: the channel's `createdBy` is the session user and its ACL lets that user read and
    // write it. The owner may share it with users, roles or a workspace where it may write (`owned-records.ts`).
    // Events and slots carry the ACL and workspace of their channel, also when a sync writes them. `credentials`
    // (the provider's tokens) are written by the client and never returned. Only the owner deletes a channel.
    // Booking a slot for someone else stays with the master key.

    /** A channel as the routes return it: never its credentials. */
    const publicChannel = (c: any) => {
      if (!c || typeof c !== "object") return c;
      const { credentials: _hidden, ...rest } = c;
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

    async function syncChannel(
      channelId: string,
      fromDays = 7,
      toDays = 30,
    ): Promise<{ synced: number; created: number; updated: number }> {
      const channel = await db.read("CalendarChannel", channelId);
      if (!channel) throw ZenithErrors.notFound("CalendarChannel", channelId);
      if (channel.status === "paused") return { synced: 0, created: 0, updated: 0 };

      const adapter = CALENDAR_ADAPTERS.get(channel.provider);
      if (!adapter) {
        await db.update("CalendarChannel", { objectId: channelId }, {
          lastSyncAt: now(),
          updatedAt: now(),
        });
        return { synced: 0, created: 0, updated: 0 };
      }

      const from = new Date(Date.now() - fromDays * 86400000);
      const to = new Date(Date.now() + toDays * 86400000);
      const remote = await adapter.fetchEvents(channel, from, to).catch((e: Error) => {
        db.update("CalendarChannel", { objectId: channelId }, {
          status: "error",
          errorMsg: e.message,
          updatedAt: now(),
        });
        return [];
      });

      const owner = await ownerAccess(channel);
      let created = 0, updated = 0;
      for (const ev of remote) {
        if (!ev.externalId || !ev.startAt || !ev.endAt) continue;

        // Match attendees → CRM records the channel's owner may read
        const crmMatches = await matchAttendeesToCRM(
          (ev.attendees ?? []).map((a: any) => a.email).filter(Boolean),
          owner,
        );
        const primaryTarget = crmMatches[0];

        const existing = await db.find("CalendarEvent", { channelId, externalId: ev.externalId });
        const payload = {
          channelId,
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
          targetClassName: primaryTarget?.className ?? null,
          targetId: primaryTarget?.objectId ?? null,
          ...inherited(channel),
          updatedAt: now(),
        };

        if (existing[0]) {
          await db.update("CalendarEvent", { objectId: existing[0].objectId }, payload);
          updated++;
        } else {
          await db.create("CalendarEvent", { ...payload, createdAt: now() });
          created++;
          if (events) events.emit("Calendar.eventCreated", payload);
        }
      }

      await db.update("CalendarChannel", { objectId: channelId }, {
        lastSyncAt: now(),
        status: "active",
        updatedAt: now(),
      });
      return { synced: remote.length, created, updated };
    }

    /** Creates an event in `channel` (and on the provider), with the channel's ACL and workspace. */
    async function insertEvent(channel: any, data: Record<string, any>, createdBy: string | null) {
      if (new Date(data.startAt) >= new Date(data.endAt)) {
        throw ZenithErrors.validationFailed("startAt debe ser anterior a endAt.");
      }
      const conflicts = await detectConflicts(channel.objectId, data.startAt, data.endAt);
      let externalId = `zenith_${crypto.randomUUID()}`;
      let meetingUrl: string | undefined;
      const adapter = CALENDAR_ADAPTERS.get(channel.provider);
      if (adapter) {
        const res = await adapter.createEvent(channel, data).catch((): {
          externalId: string;
          meetingUrl?: string;
        } => ({ externalId }));
        externalId = res.externalId ?? externalId;
        meetingUrl = res.meetingUrl;
      }
      const created = await db.create("CalendarEvent", {
        ...data,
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
      });
      if (events) events.emit("Calendar.eventCreated", created);
      return { ...created, conflictsDetected: conflicts.length > 0, conflicts: conflicts.length };
    }

    /** A user links an event only to a CRM record it may read; the master key to any record. */
    const checkTarget = async (data: Record<string, any>, a: Access) => {
      if (a.caller.master || !data.targetClassName || !data.targetId) return;
      await recordFor(db, data.targetClassName, data.targetId, a, "r");
    };

    const eventRules = (a: Access) => a.caller.master ? MASTER_EVENT_RULES : EVENT_RULES;

    const api = {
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
        return db.create("CalendarChannel", {
          ...rest,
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
        const all = await db.find("CalendarEvent", readQuery(where, a));
        // Filtrar por rango de fechas si se especifica
        let filtered = all;
        if (q.from) filtered = filtered.filter((e: any) => new Date(e.endAt) >= new Date(q.from));
        if (q.to) filtered = filtered.filter((e: any) => new Date(e.startAt) <= new Date(q.to));
        return {
          results: sortResults(filtered, "startAt").slice(skip, skip + limit),
          total: filtered.length,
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
        const channel = await recordFor(db, "CalendarChannel", data.channelId, a, "w");
        await checkTarget(data, a);
        const { channelId: _c, ...fields } = data;
        return insertEvent(channel, fields, a.caller.user?.objectId ?? null);
      },

      async updateEvent(objectId: string, body: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const ev = await recordFor(db, "CalendarEvent", objectId, a, "w");
        const data = pickFields(body, eventRules(a));
        await checkTarget(data, a);

        const startAt = data.startAt ?? ev.startAt;
        const endAt = data.endAt ?? ev.endAt;
        if (new Date(startAt) >= new Date(endAt)) {
          throw ZenithErrors.validationFailed("startAt debe ser anterior a endAt.");
        }

        const channel = await db.read("CalendarChannel", ev.channelId);
        if (channel) {
          const adapter = CALENDAR_ADAPTERS.get(channel.provider);
          if (adapter) {
            await adapter.updateEvent(channel, ev.externalId, { ...ev, ...data }).catch(() => {});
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
          const adapter = CALENDAR_ADAPTERS.get(channel.provider);
          if (adapter) await adapter.deleteEvent(channel, ev.externalId).catch(() => {});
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
        const conflicts = await detectConflicts(channelId, startAt, endAt);
        return { hasConflicts: conflicts.length > 0, conflicts };
      },

      // ── Booking Slots ──────────────────────────────────────────────────────
      async listSlots(channelId: string, ctx: any = { master: true }) {
        await recordFor(db, "CalendarChannel", channelId, await accessOf(db, ctx), "r");
        const slots = await db.find("CalendarSlot", { channelId, isBooked: false });
        const future = slots.filter((s: any) => new Date(s.startAt) > new Date());
        return { results: sortResults(future, "startAt") };
      },

      async createSlot(channelId: string, body: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const channel = await recordFor(db, "CalendarChannel", channelId, a, "w");
        const data = pickFields(body, SLOT_RULES, ["startAt", "endAt"]);
        if (new Date(data.startAt) >= new Date(data.endAt)) {
          throw ZenithErrors.validationFailed("startAt debe ser anterior a endAt.");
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
        const slot = await db.read("CalendarSlot", objectId);
        if (!slot) throw ZenithErrors.notFound("CalendarSlot", objectId);
        if (slot.isBooked) throw ZenithErrors.validationFailed("Este slot ya fue reservado.");
        if (new Date(slot.startAt) <= new Date()) {
          throw ZenithErrors.validationFailed("El slot ya expiró.");
        }
        const channel = await db.read("CalendarChannel", slot.channelId);
        if (!channel) throw ZenithErrors.notFound("CalendarChannel", slot.channelId);

        // Crear evento de calendario confirmado
        const event = await insertEvent(channel, {
          title: slot.title,
          startAt: slot.startAt,
          endAt: slot.endAt,
          isAllDay: false,
          status: "confirmed",
          attendees: [{ email: bookerEmail, name: bookerName, status: "accepted" }],
        }, null);

        await db.update("CalendarSlot", { objectId }, {
          isBooked: true,
          bookedBy: bookerEmail,
          eventId: event.objectId,
          updatedAt: now(),
        });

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
        const evArr = await db.find("CalendarEvent", readQuery({ targetClassName, targetId }, a));
        const confirmed = evArr.filter((e: any) => e.status !== "cancelled");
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
        const evArr = await db.find("CalendarEvent", { channelId });
        const ics = generateICS(evArr.filter((e: any) => e.status !== "cancelled"), channel.name);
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
      _openapi: { summary, tags: ["Calendar"] },
      handler: async (req: Request, ctx: any) => {
        try {
          return await fn(req, ctx, pathParams(path, req.url) ?? {});
        } catch (e) {
          return errRes(e);
        }
      },
    });

    const calendar_routes = [
      // Channels
      route(
        "GET",
        "/zen/calendar/channels",
        "Listar canales de calendario",
        async (_r, c) => {
          const { results } = await api.listChannels(c);
          return jsonRes({ results: results.map(publicChannel) });
        },
      ),
      route(
        "POST",
        "/zen/calendar/channels",
        "Crear canal de calendario",
        async (r, c) => jsonRes(publicChannel(await api.createChannel(await r.json(), c)), 201),
      ),
      route("DELETE", "/zen/calendar/channels/:objectId", "Eliminar canal", async (_r, c, p) => {
        await api.deleteChannel(p.objectId, c);
        return new Response(null, { status: 204 });
      }),
      route(
        "POST",
        "/zen/calendar/channels/:objectId/sync",
        "Forzar sync de canal",
        async (_r, c, p) => jsonRes(await api.syncChannelFor(p.objectId, c)),
      ),
      // Events
      route(
        "GET",
        "/zen/calendar/events",
        "Listar eventos (filtros: from, to, targetId, status)",
        async (r, c) => jsonRes(await api.listEvents(queryParams(new URL(r.url)), c)),
      ),
      route(
        "GET",
        "/zen/calendar/events/:objectId",
        "Obtener evento",
        async (_r, c, p) => jsonRes(await api.getEvent(p.objectId, c)),
      ),
      route(
        "POST",
        "/zen/calendar/events",
        "Crear evento (+ push al proveedor)",
        async (r, c) => jsonRes(await api.createEvent(await r.json(), c), 201),
      ),
      route(
        "PUT",
        "/zen/calendar/events/:objectId",
        "Actualizar evento",
        async (r, c, p) => jsonRes(await api.updateEvent(p.objectId, await r.json(), c)),
      ),
      route(
        "DELETE",
        "/zen/calendar/events/:objectId",
        "Cancelar evento",
        async (_r, c, p) => jsonRes(await api.deleteEvent(p.objectId, c)),
      ),
      route(
        "POST",
        "/zen/calendar/conflicts",
        "Detectar conflictos de horario",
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
        "Listar slots disponibles",
        async (_r, c, p) => jsonRes(await api.listSlots(p.channelId, c)),
      ),
      route(
        "POST",
        "/zen/calendar/channels/:channelId/slots",
        "Crear slot de disponibilidad",
        async (r, c, p) => jsonRes(await api.createSlot(p.channelId, await r.json(), c), 201),
      ),
      route(
        "POST",
        "/zen/calendar/slots/:objectId/book",
        "Reservar slot (appointment booking)",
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
        "Feed iCal por record CRM (.ics)",
        (_r, c, p) => api.icsForRecord(p.targetClassName, p.targetId, c),
      ),
      route(
        "GET",
        "/zen/calendar/ics/channel/:channelId",
        "Feed iCal completo del canal (.ics)",
        (_r, c, p) => api.icsForChannel(p.channelId, c),
      ),
    ];

    return { calendar_routes, calendarSync: api };
  },
});
