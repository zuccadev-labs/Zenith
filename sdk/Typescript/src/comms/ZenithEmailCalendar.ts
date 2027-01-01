/**
 * ZenithEmail — SDK client for /zen/email
 * Channel management + threads + send
 */
import { Zenith } from "../core/Zenith.js";
import { RESTController } from "../rest/RESTController.js";

export interface EmailChannel  { objectId: string; name: string; email: string; provider: string; status: string; syncInterval: number; lastSyncAt?: string; }
export interface MessageThread { objectId: string; subject: string; channelId: string; targetClassName: string; targetId: string; participants: string[]; messageCount: number; status: string; isRead: boolean; lastMessageAt: string; assignedTo?: any; }
export interface EmailMessage  { objectId: string; threadId: string; from: string; to: string[]; subject: string; bodyText: string; bodyHtml?: string; direction: "inbound" | "outbound"; sentAt: string; isRead: boolean; attachments: any[]; /** The body was longer than the limit. */ truncated?: boolean; /** Recipients the server refused. */ rejected?: string[]; }

const enc = encodeURIComponent;

/**
 * What a mailbox needs. For `imap`, the engine connects by itself with `credentials: { user?, password, smtp? }` (`user` is
 * the email when left out, `smtp` when sending uses others). `credentials` are written and never come back.
 */
export interface EmailChannelInput {
  name: string;
  email: string;
  provider: "imap" | "gmail" | "outlook" | "sendgrid" | "ses" | "mailgun" | "custom";
  imapHost?: string;
  imapPort?: number;
  /** How the connection is encrypted; by the port when left out. It is never in clear. */
  imapTls?: "implicit" | "starttls";
  smtpHost?: string;
  smtpPort?: number;
  smtpTls?: "implicit" | "starttls";
  credentials?: Record<string, any>;
  syncInterval?: number;
}

/** `more`: it ran out of time, call again. `busy`: another sync of the same channel is running. */
export interface EmailSyncResult { synced: number; threads: number; more?: boolean; busy?: boolean; }

export class ZenithEmail {
  // Every call goes through RESTController.send: the server's refusal is a ZenithError, a 209 ends the session and a
  // cookie session renews first.
  constructor(_z?: typeof Zenith) {}

  // ── Channels ───────────────────────────────────────────────────────────────
  async listChannels(): Promise<{ results: EmailChannel[] }> {
    return await RESTController.send("GET", "/zen/email/channels");
  }

  async createChannel(data: EmailChannelInput): Promise<EmailChannel> {
    return await RESTController.send("POST", "/zen/email/channels", { body: data });
  }

  async updateChannel(objectId: string, data: Partial<EmailChannel> | Partial<EmailChannelInput>): Promise<EmailChannel> {
    return await RESTController.send("PUT", `/zen/email/channels/${enc(objectId)}`, { body: data });
  }

  async deleteChannel(objectId: string): Promise<void> {
    await RESTController.send("DELETE", `/zen/email/channels/${enc(objectId)}`);
  }

  /** Forzar sync inmediato de un canal */
  async sync(channelId: string): Promise<EmailSyncResult> {
    return await RESTController.send("POST", `/zen/email/channels/${enc(channelId)}/sync`);
  }

  // ── Threads ────────────────────────────────────────────────────────────────
  async listThreads(opts?: { channelId?: string; targetClassName?: string; targetId?: string; status?: string; limit?: number; skip?: number }): Promise<{ results: MessageThread[]; total: number }> {
    return await RESTController.send("GET", "/zen/email/threads", { query: opts });
  }

  async getThread(objectId: string): Promise<MessageThread> {
    return await RESTController.send("GET", `/zen/email/threads/${enc(objectId)}`);
  }

  async closeThread(objectId: string): Promise<MessageThread> {
    return await RESTController.send("POST", `/zen/email/threads/${enc(objectId)}/close`);
  }

  async assignThread(objectId: string, userId: string): Promise<MessageThread> {
    return await RESTController.send("POST", `/zen/email/threads/${enc(objectId)}/assign`, { body: { userId } });
  }

  // ── Messages ───────────────────────────────────────────────────────────────
  async listMessages(threadId: string, opts?: { limit?: number; skip?: number }): Promise<{ results: EmailMessage[]; total: number }> {
    return await RESTController.send("GET", `/zen/email/threads/${enc(threadId)}/messages`, { query: opts });
  }

  /** Enviar email outbound */
  async send(data: { channelId: string; to: string[]; subject: string; body: string; html?: string; threadId?: string }): Promise<EmailMessage> {
    return await RESTController.send("POST", "/zen/email/send", { body: data });
  }
}

/**
 * ZenithCalendar — SDK client for /zen/calendar
 * Channel management + events + slots/booking + iCal feeds
 */
export interface CalendarChannel { objectId: string; name: string; email: string; provider: string; status: string; timezone: string; lastSyncAt?: string; }
export interface CalendarEvent   { objectId: string; channelId: string; externalId: string; title: string; startAt: string; endAt: string; isAllDay: boolean; status: string; attendees: any[]; targetClassName?: string; targetId?: string; meetingUrl?: string; conflicts?: number; recurrence?: string; timezone?: string; /** Of one that repeats, in a list with a range: the times it happens in it. */ occurrences?: Array<{ startAt: string; endAt: string }>; /** Some of them may be missing: the rule takes too long. */ occurrencesIncomplete?: boolean; }
export interface CalendarSlot    { objectId: string; channelId: string; startAt: string; endAt: string; duration: number; title: string; isBooked: boolean; bookedBy?: string; }

/**
 * What a calendar needs. For `caldav`, the engine connects by itself with `url` (https, the address of the calendar) and
 * `credentials: { user?, password }`. `credentials` are written and never come back.
 */
export interface CalendarChannelInput {
  name: string;
  email: string;
  provider: "google" | "outlook" | "caldav" | "ical" | "custom";
  timezone?: string;
  syncInterval?: number;
  calendarId?: string;
  url?: string;
  credentials?: Record<string, any>;
}

/**
 * `removed`: cancelled because they are not in the provider any more. `skipped`: could not be read. `more`: it ran out of
 * time, call again. `busy`: another sync of the same channel is running.
 */
export interface CalendarSyncResult { synced: number; created: number; updated: number; removed?: number; skipped?: number; more?: boolean; busy?: boolean; }

export class ZenithCalendar {
  // Every call goes through RESTController.send (see ZenithEmail).
  constructor(_z?: typeof Zenith) {}

  // ── Channels ───────────────────────────────────────────────────────────────
  async listChannels(): Promise<{ results: CalendarChannel[] }> {
    return await RESTController.send("GET", "/zen/calendar/channels");
  }

  async createChannel(data: CalendarChannelInput): Promise<CalendarChannel> {
    return await RESTController.send("POST", "/zen/calendar/channels", { body: data });
  }

  /** Only its owner. Another `url` or other `credentials` read the calendar from the start. */
  async updateChannel(objectId: string, data: Partial<Omit<CalendarChannelInput, "email" | "provider">>): Promise<CalendarChannel> {
    return await RESTController.send("PUT", `/zen/calendar/channels/${enc(objectId)}`, { body: data });
  }

  async deleteChannel(objectId: string): Promise<void> {
    await RESTController.send("DELETE", `/zen/calendar/channels/${enc(objectId)}`);
  }

  async sync(channelId: string): Promise<CalendarSyncResult> {
    return await RESTController.send("POST", `/zen/calendar/channels/${enc(channelId)}/sync`);
  }

  // ── Events ─────────────────────────────────────────────────────────────────
  async listEvents(opts?: { channelId?: string; from?: string; to?: string; targetId?: string; status?: string; limit?: number }): Promise<{ results: CalendarEvent[]; total: number; incomplete?: boolean }> {
    return await RESTController.send("GET", "/zen/calendar/events", { query: opts });
  }

  async getEvent(objectId: string): Promise<CalendarEvent> {
    return await RESTController.send("GET", `/zen/calendar/events/${enc(objectId)}`);
  }

  async createEvent(data: { channelId: string; title: string; startAt: string; endAt: string; description?: string; location?: string; attendees?: any[]; isAllDay?: boolean; recurrence?: string }): Promise<CalendarEvent> {
    return await RESTController.send("POST", "/zen/calendar/events", { body: data });
  }

  async updateEvent(objectId: string, data: Partial<CalendarEvent>): Promise<CalendarEvent> {
    return await RESTController.send("PUT", `/zen/calendar/events/${enc(objectId)}`, { body: data });
  }

  async cancelEvent(objectId: string): Promise<{ success: boolean }> {
    return await RESTController.send("DELETE", `/zen/calendar/events/${enc(objectId)}`);
  }

  /** `incomplete`: there are too many repeated events to look at all. Then `hasConflicts` is true, also without any found. */
  async checkConflicts(channelId: string, startAt: string, endAt: string): Promise<{ hasConflicts: boolean; conflicts: CalendarEvent[]; incomplete?: boolean }> {
    return await RESTController.send("POST", "/zen/calendar/conflicts", { body: { channelId, startAt, endAt } });
  }

  // ── Slots / Booking ────────────────────────────────────────────────────────
  async listSlots(channelId: string): Promise<{ results: CalendarSlot[] }> {
    return await RESTController.send("GET", `/zen/calendar/channels/${enc(channelId)}/slots`);
  }

  async createSlot(channelId: string, data: { startAt: string; endAt: string; title?: string; duration?: number; bufferMins?: number }): Promise<CalendarSlot> {
    return await RESTController.send("POST", `/zen/calendar/channels/${enc(channelId)}/slots`, { body: data });
  }

  async bookSlot(objectId: string, email: string, name?: string): Promise<{ slot: CalendarSlot; event: CalendarEvent }> {
    return await RESTController.send("POST", `/zen/calendar/slots/${enc(objectId)}/book`, { body: { email, name }, useMasterKey: true });
  }

  // ── iCal feeds ────────────────────────────────────────────────────────────
  /**
   * URL del feed iCal (.ics) de un registro del CRM. Pide la sesión en una cabecera: un calendario como el de Google no
   * puede suscribirse a ella (401); dale una ruta de tu servidor que lo sirva.
   */
  icsUrlForRecord(targetClassName: string, targetId: string): string {
    return `${Zenith.getConfig().serverURL}/zen/calendar/ics/record/${enc(targetClassName)}/${enc(targetId)}`;
  }

  /** URL del feed iCal de un calendario, con la misma condición que {@link icsUrlForRecord}. */
  icsUrlForChannel(channelId: string): string {
    return `${Zenith.getConfig().serverURL}/zen/calendar/ics/channel/${enc(channelId)}`;
  }
}
