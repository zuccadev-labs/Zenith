/**
 * Email Sync Trait — Sincronización IMAP/SMTP con hilos CRM.
 *
 * Arquitectura:
 *   EmailChannel → credenciales IMAP/SMTP por cuenta
 *   MessageThread → hilo de conversación vinculado a Contact/Lead/Deal/Account
 *   Message       → email individual dentro del hilo
 *
 * Patrón adaptador: el trait define el contrato; el adaptador real (imap.adapter.ts)
 * puede ser sustituido por SendGrid, Mailgun, AWS SES, Postmark, etc.
 * zen plugin install @zenith/imap-adapter
 *
 * Flujo de sync:
 *   1. El usuario crea un EmailChannel con credenciales
 *   2. El job de sync busca emails nuevos en IMAP
 *   3. Matchea sender/receiver con Contacts existentes
 *   4. Crea o actualiza MessageThreads y Messages
 *   5. Emite eventos para Webhooks y Notificaciones
 */
import {
  describeAnswers,
  describeBodies,
  object,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { channelCredentials } from "../rest/channel-credentials.ts";
import { newObjectId } from "../fieldencryption/field-crypto.ts";
import {
  checkOutboundUrl,
  OutboundBlockedError,
  resolvePublicAddresses,
} from "../../security/outbound-http.ts";
import {
  type Access,
  accessOf,
  accessOfUser,
  canRead,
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
} from "../../core/trait-utils.ts";

// ── Tipos públicos ─────────────────────────────────────────────────────────────

/**
 * A mailbox connected to Zenith for synchronization (`EmailChannel` class). Credentials are
 * never stored in plain text on this record; only the connection endpoints are kept here.
 */
export interface EmailChannel {
  /** Unique identifier of the channel record. */
  objectId: string;
  /** Human-readable name of the mailbox, e.g. "Sales Inbox" or "Support". */
  name: string;
  /** Address of the mailbox, e.g. `sales@company.com`. */
  email: string;
  /** Provider that serves the mailbox; selects the registered {@linkcode EmailAdapterDef}. */
  provider: "imap" | "gmail" | "outlook" | "sendgrid" | "ses" | "mailgun" | "custom";
  /**
   * Sync state: `active` is synchronized, `paused` is skipped by the sync job and `error`
   * means the last fetch failed (see {@linkcode EmailChannel.errorMsg}).
   */
  status: "active" | "error" | "paused";
  /** IMAP server host used to fetch incoming mail. */
  imapHost?: string;
  /** IMAP server port. */
  imapPort?: number;
  /** SMTP server host used to send outgoing mail. */
  smtpHost?: string;
  /** SMTP server port. */
  smtpPort?: number;
  /** ISO timestamp of the last completed sync; the next sync fetches messages since then. */
  lastSyncAt?: string;
  /** Error message of the last failed fetch, cleared by the next successful sync. */
  errorMsg?: string;
  /** Seconds between syncs of this channel (300 by default). */
  syncInterval: number;
  /**
   * Set by the server when the master key wrote the hosts last: they may be private (an internal mail server).
   * Otherwise the hosts must be public, and are resolved and checked again each time the server connects (sync,
   * send), not only when written.
   */
  hostsTrusted?: boolean;
  /**
   * Set by the server just before it calls the adapter, for a channel whose hosts are not trusted: the addresses
   * `imapHost` and `smtpHost` resolved to, all public. An adapter should connect to one of these (with the host
   * name for TLS) instead of resolving the name again, which could now answer a private address (DNS rebinding).
   */
  resolvedHosts?: { imap?: string[]; smtp?: string[] };
  /** What the user wrote to enter its account (a password, OAuth tokens), in clear. Only an adapter gets it. */
  credentials?: any;
}

/**
 * A conversation of email messages linked to a CRM record (`MessageThread` class). Messages
 * are grouped by channel and subject.
 */
export interface MessageThread {
  /** Unique identifier of the thread record. */
  objectId: string;
  /** Subject shared by the messages of the thread. */
  subject: string;
  /** Class of the linked CRM record: `Contact`, `Lead`, `Deal` or `Account`. */
  targetClassName: string;
  /** `objectId` of the linked CRM record. */
  targetId: string;
  /** `objectId` of the {@linkcode EmailChannel} the thread belongs to. */
  channelId: string;
  /** Email addresses taking part in the conversation. */
  participants: string[];
  /** Number of messages in the thread. */
  messageCount: number;
  /** ISO timestamp of the most recent message. */
  lastMessageAt: string;
  /** Workflow state of the conversation. */
  status: "open" | "closed" | "snoozed";
  /** Pointer to the `_User` the thread is assigned to, if any. */
  assignedTo?: { objectId: string };
  /** Whether every message in the thread has been read; a new inbound message clears it. */
  isRead: boolean;
}

/** A single email inside a {@linkcode MessageThread} (`EmailMessage` class). */
export interface EmailMessage {
  /** Unique identifier of the message record. */
  objectId: string;
  /** `objectId` of the thread the message belongs to. */
  threadId: string;
  /** `objectId` of the channel the message was received on or sent from. */
  channelId: string;
  /** Sender address. */
  from: string;
  /** Recipient addresses. */
  to: string[];
  /** Carbon-copy recipient addresses. */
  cc: string[];
  /** Subject line. */
  subject: string;
  /** Plain-text body. */
  bodyText: string;
  /** HTML body, when the message has one. */
  bodyHtml?: string;
  /** RFC 2822 `Message-ID` header, or the id the provider returned when sending. */
  messageId: string;
  /** `inbound` for messages fetched by the sync job, `outbound` for messages sent through Zenith. */
  direction: "inbound" | "outbound";
  /** ISO timestamp the message was sent. */
  sentAt: string;
  /** Whether the message has been read; outbound messages are created as read. */
  isRead: boolean;
  /** Attached files with their name, size in bytes, MIME type and download URL. */
  attachments: Array<{ name: string; size: number; mimeType: string; url: string }>;
}

/** Registry of pluggable email adapters, keyed by provider. */
const EMAIL_ADAPTERS = new Map<string, EmailAdapterDef>();

/**
 * Contract of an email provider adapter (IMAP, Gmail, SendGrid, SES, ...). Register one with
 * `emailSync.registerAdapter`; channels whose `provider` matches use it to fetch and send mail.
 * Without one, reading and sending answer 501.
 */
export interface EmailAdapterDef {
  /** Provider name this adapter serves; matched against {@linkcode EmailChannel.provider}. */
  provider: string;
  /** Fetches the messages received on `channel` since `since`. */
  fetchMessages: (channel: EmailChannel, since: Date) => Promise<Partial<EmailMessage>[]>;
  /** Sends a message through `channel` and resolves to the provider's message id. */
  sendMessage: (
    channel: EmailChannel,
    to: string[],
    subject: string,
    body: string,
    html?: string,
  ) => Promise<{ messageId: string }>;
}

const EMAIL_SCHEMA = {
  EmailChannel: {
    name: "String",
    email: "String",
    provider: "String",
    status: "String",
    syncInterval: "Number",
    lastSyncAt: "Date",
  },
  MessageThread: {
    subject: "String",
    targetClassName: "String",
    targetId: "String",
    channelId: "String",
    participants: "Array",
    messageCount: "Number",
    status: "String",
    isRead: "Boolean",
  },
  EmailMessage: {
    threadId: "String",
    channelId: "String",
    from: "String",
    to: "Array",
    subject: "String",
    bodyText: "String",
    messageId: "String",
    direction: "String",
    sentAt: "Date",
    isRead: "Boolean",
  },
};

const OPT_TEXT = (max: number) => ({ type: "string", max, nullable: true }) as const;
const PORT = { type: "number", min: 1, max: 65_535, integer: true } as const;

/**
 * What a user may write on a channel. `createdBy`, `status`, `lastSyncAt`, `errorMsg` and the ACL the owner keeps
 * are the server's.
 */
export const CHANNEL_RULES: FieldRules = {
  name: { type: "string", max: 200 },
  email: { type: "string", max: 320 },
  provider: {
    type: "enum",
    values: ["imap", "gmail", "outlook", "sendgrid", "ses", "mailgun", "custom"],
  },
  imapHost: OPT_TEXT(253),
  imapPort: PORT,
  smtpHost: OPT_TEXT(253),
  smtpPort: PORT,
  syncInterval: { type: "number", min: 60, max: 86_400, integer: true },
  /** The mailbox's credentials or OAuth tokens, for the adapter. Written, never returned, encrypted at rest. */
  credentials: { type: "json", maxBytes: 16 * 1024 },
  workspaceId: OPT_TEXT(64),
  ACL: { type: "json", maxBytes: 16 * 1024 },
};
const MASTER_CHANNEL_RULES: FieldRules = { ...CHANNEL_RULES, ownerId: OPT_TEXT(64) };

const SEND_RULES: FieldRules = {
  channelId: { type: "string", max: 64 },
  to: { type: "strings", max: 50, maxLength: 320 },
  subject: { type: "string", max: 998 },
  body: { type: "string", max: 1_000_000 },
  html: OPT_TEXT(2_000_000),
  threadId: OPT_TEXT(64),
};

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

/**
 * A user's IMAP or SMTP host must resolve to public addresses only: the adapter connects to it from the server.
 * It is checked when written, and again before each connection ({@link connectableChannel}): a name that resolved
 * to a public address when it was saved can later answer 127.0.0.1 or an internal one.
 */
async function checkPublicHost(field: string, host: string): Promise<void> {
  if (!HOST.test(host)) throw ZenithErrors.validationFailed(`${field} must be a host name.`);
  try {
    await checkOutboundUrl(`https://${host}`);
  } catch (e) {
    if (e instanceof OutboundBlockedError) {
      throw ZenithErrors.validationFailed(`${field}: ${e.message}`);
    }
    throw e;
  }
}

/**
 * `channel` as the adapter gets it. Unless the master key wrote its hosts, each one used here is resolved again and
 * must be public; the addresses go to the adapter in `resolvedHosts`. A host that now resolves to a private address
 * is a 400 (and, for a sync, the channel's error).
 */
export async function connectableChannel(
  channel: EmailChannel,
  use: Array<"imap" | "smtp">,
  resolve?: (host: string) => Promise<string[]>,
): Promise<EmailChannel> {
  if (channel.hostsTrusted === true) return channel;
  const resolvedHosts: { imap?: string[]; smtp?: string[] } = {};
  for (const kind of use) {
    const host = kind === "imap" ? channel.imapHost : channel.smtpHost;
    if (!host) continue;
    try {
      resolvedHosts[kind] = await resolvePublicAddresses(host, resolve ? { resolve } : {});
    } catch (e) {
      if (e instanceof OutboundBlockedError) {
        throw ZenithErrors.validationFailed(`${kind}Host: ${e.message}`);
      }
      throw e;
    }
  }
  return { ...channel, resolvedHosts };
}

/**
 * Old channels get an ACL from their `createdBy`; their threads and messages, the one of their channel. A channel
 * without a creator (and what hangs off it) stays the master key's.
 */
export const emailOwnerAclMigration = aclBackfillMigration(
  "email_001_owner_acl",
  "Email",
  () => {
    const fromChannel = viaChannel("EmailChannel");
    return [
      { className: "EmailChannel", aclOf: (doc) => aclFor([userIdOf(doc, "createdBy")]) },
      { className: "MessageThread", aclOf: fromChannel },
      { className: "EmailMessage", aclOf: fromChannel },
    ];
  },
);

/**
 * Email sync trait: connects mailboxes ({@linkcode EmailChannel}), fetches new mail through the
 * registered {@linkcode EmailAdapterDef}, matches senders to CRM records and files messages into
 * {@linkcode MessageThread}s. Provides the `emailSync` API (adapters, channels, threads, send,
 * sync) and the `/zen/email/*` routes (channels CRUD and manual sync, threads list/detail/close/
 * assign, thread messages and send).
 *
 * @barrits-trait ZenithEmailSync
 * @barrits-summary ZenithEmailSync
 * @barrits-provides email_routes, emailSync
 * @barrits-consumes db
 * @barrits-tags uses:events, uses:schema, uses:migrations
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const EmailSyncTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithEmailSync",
  provides: ["email_routes", "emailSync"],
  consumes: ["db"],
  tags: ["uses:events", "uses:schema", "uses:migrations"],
  state: [],
  runtimes: ["deno"],
  summary:
    "IMAP/SMTP email sync with CRM threads. Adapter pattern: swap provider (Gmail, Outlook, SES) without changing API. Threads linked to Contact/Lead/Deal via polymorphic Target.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];
    /** DNS for the connect-time host check; tests pass their own. */
    const hostResolver: ((host: string) => Promise<string[]>) | undefined = deps.resolveHost;

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithEmailSync", EMAIL_SCHEMA, {
      MessageThread: ["channelId,-lastMessageAt,objectId", "channelId,subject", "targetId"],
      EmailMessage: ["threadId,sentAt,objectId", "channelId,messageId"],
    });
    // Channels, threads and messages written before the routes were open to users get the ACL of their owner.
    deps.traits["migrations"]?.register?.(emailOwnerAclMigration);

    // ── Who may do what ───────────────────────────────────────────────────────
    // Routes are open to signed-in users (access user, no scope: an API key is a service, not an owner). A user
    // connects its own mailbox: the channel's `createdBy` is the session user and its ACL lets that user read and
    // write it; the owner may share it with users, roles or a workspace where it may write (`owned-records.ts`).
    // Threads and messages carry the ACL and workspace of their channel, also when a sync writes them.
    // `credentials` are written by the client and never returned. Only the owner changes or deletes a channel.

    const credentials = channelCredentials(db, "EmailChannel");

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

    /**
     * Gives every thread and message of `channelId` the channel's ACL and workspace. Who may read a channel's mail
     * is who may read the channel: before, sharing a channel and then taking it back left the threads and messages
     * already written readable by the user it was taken from, and new mail kept landing in those threads.
     */
    async function propagateAccess(
      channelId: string,
      access: { ACL?: unknown; workspaceId?: unknown },
    ) {
      const patch: Record<string, unknown> = {};
      if ("ACL" in access) patch.ACL = access.ACL;
      if ("workspaceId" in access) patch.workspaceId = access.workspaceId ?? null;
      if (!Object.keys(patch).length) return;
      for (const cls of ["MessageThread", "EmailMessage"]) {
        const rows: any[] = await db.find(cls, { channelId });
        for (const row of rows) await db.update(cls, { objectId: row.objectId }, patch);
      }
    }

    /** The access of a channel's owner, for work the server does on its behalf (a sync, a send). */
    const ownerAccess = (channel: any) => {
      const ownerId = userIdOf(channel ?? {}, "createdBy");
      return ownerId ? accessOfUser(db, ownerId) : Promise.resolve(null);
    };

    // ── Match email → CRM record ─────────────────────────────────────────────

    // With `owner` (the channel's creator), only records that user may read: a sync must not reveal another
    // user's contacts through the links it writes.
    async function matchToCRM(
      email: string,
      owner: Access | null,
    ): Promise<{ className: string; objectId: string } | null> {
      const scope = (where: Record<string, any>) => owner ? readQuery(where, owner) : where;
      // Two reads for a lead, not one `$or`: an encrypted `email` takes equality only.
      for (
        const [className, field] of [
          ["Contact", "email"],
          ["Lead", "email"],
          ["Lead", "contact.email"],
          ["Account", "email"],
        ]
      ) {
        const [found] = await db.find(className, scope({ [field]: email }), { limit: 1 })
          .catch(() => []);
        if (found) return { className, objectId: found.objectId };
      }
      return null;
    }

    // ── Obtener o crear hilo ──────────────────────────────────────────────────

    async function getOrCreateThread(
      channel: any,
      subject: string,
      participants: string[],
      target: { className: string; objectId: string } | null,
    ): Promise<MessageThread> {
      const channelId = channel.objectId;
      const baseSubject = subject.replace(/^(re:|fwd?:)\s*/i, "").trim();
      const existing = await db.find("MessageThread", { channelId, subject: baseSubject });
      if (existing[0]) {
        // A thread written before the channel's access last changed takes the channel's current one.
        const current = inherited(channel);
        if (JSON.stringify(existing[0].ACL ?? null) !== JSON.stringify(current.ACL ?? null)) {
          await db.update("MessageThread", { objectId: existing[0].objectId }, {
            ACL: current.ACL ?? null,
            workspaceId: current.workspaceId ?? null,
          });
          return { ...existing[0], ACL: current.ACL, workspaceId: current.workspaceId };
        }
        return existing[0];
      }
      return db.create("MessageThread", {
        subject: baseSubject,
        channelId,
        targetClassName: target?.className ?? "Contact",
        targetId: target?.objectId ?? "unknown",
        participants,
        messageCount: 0,
        status: "open",
        isRead: false,
        lastMessageAt: now(),
        ...inherited(channel),
        createdAt: now(),
        updatedAt: now(),
      });
    }

    // ── Sync job ──────────────────────────────────────────────────────────────

    /** The adapter of the channel's provider. Without one nothing is read or sent, and the answer says so. */
    const adapterFor = (channel: any): EmailAdapterDef => {
      const adapter = EMAIL_ADAPTERS.get(channel.provider);
      if (adapter) return adapter;
      throw ZenithErrors.missingProvider(
        `There is no adapter for the mail provider ${channel.provider} (emailSync.registerAdapter).`,
      );
    };

    async function syncChannel(channelId: string): Promise<{ synced: number; threads: number }> {
      const channel = await db.read("EmailChannel", channelId);
      if (!channel) throw ZenithErrors.notFound("EmailChannel", channelId);
      if (channel.status === "paused") return { synced: 0, threads: 0 };

      const adapter = adapterFor(channel);

      const since = channel.lastSyncAt
        ? new Date(channel.lastSyncAt)
        : new Date(Date.now() - 7 * 86400000);
      let messages: Partial<EmailMessage>[];
      let opened = channel;
      try {
        opened = await credentials.open(channel);
        messages = await adapter.fetchMessages(
          await connectableChannel(opened, ["imap"], hostResolver),
          since,
        );
      } catch (e) {
        // The failure stays as the channel's state: before, the end of the sync set it back to active.
        await db.update("EmailChannel", { objectId: channelId }, {
          status: "error",
          errorMsg: credentials.redact(opened, (e as Error)?.message ?? String(e)),
          updatedAt: now(),
        });
        // Not "0 synced": the caller would take it for an empty mailbox. The reason is in the channel's errorMsg.
        if (e instanceof ZenithError) throw e;
        throw ZenithErrors.providerFailed(
          "The mailbox could not be read: see the channel's errorMsg.",
        );
      }

      const owner = await ownerAccess(channel);
      let synced = 0, newThreads = 0;
      for (const msg of messages) {
        if (!msg.from || !msg.subject) continue;
        // What an earlier sync already filed: an adapter may answer from a little before `since`.
        if (msg.messageId) {
          const [filed] = await db.find("EmailMessage", { channelId, messageId: msg.messageId }, {
            limit: 1,
          });
          if (filed) continue;
        }
        const crmRecord = await matchToCRM(msg.from!, owner);
        const thread = await getOrCreateThread(channel, msg.subject, [
          msg.from!,
          ...(msg.to ?? []),
        ], crmRecord);
        const isNewThread = thread.messageCount === 0;

        const created = await db.create("EmailMessage", {
          threadId: thread.objectId,
          channelId,
          from: msg.from,
          to: msg.to ?? [],
          cc: msg.cc ?? [],
          subject: msg.subject,
          bodyText: msg.bodyText ?? "",
          bodyHtml: msg.bodyHtml,
          messageId: msg.messageId ?? `auto_${Date.now()}`,
          direction: "inbound",
          sentAt: msg.sentAt ?? now(),
          isRead: false,
          attachments: msg.attachments ?? [],
          ...inherited(channel),
          createdAt: now(),
        });

        await db.update("MessageThread", { objectId: thread.objectId }, {
          messageCount: thread.messageCount + 1,
          lastMessageAt: created.sentAt,
          isRead: false,
          updatedAt: now(),
        });

        if (events) {
          events.emit("Email.received", {
            channel: channelId,
            thread: thread.objectId,
            message: created.objectId,
            from: msg.from,
          });
          if (isNewThread && crmRecord) {
            events.emit("CRM.emailReceived", {
              targetClassName: crmRecord.className,
              targetId: crmRecord.objectId,
              email: msg.from,
              subject: msg.subject,
            });
          }
        }
        synced++;
        if (isNewThread) newThreads++;
      }

      await db.update("EmailChannel", { objectId: channelId }, {
        lastSyncAt: now(),
        status: "active",
        errorMsg: null,
        updatedAt: now(),
      });
      return { synced, threads: newThreads };
    }

    /** Sends through `channel` and files the message in a thread of that channel (with its ACL). */
    async function sendThrough(
      channel: any,
      to: string[],
      subject: string,
      body: string,
      html?: string,
      threadId?: string,
    ) {
      const channelId = channel.objectId;
      const adapter = adapterFor(channel);
      const opened = await credentials.open(channel);
      const ready = await connectableChannel(opened, ["smtp"], hostResolver);
      const { messageId } = await adapter.sendMessage(ready, to, subject, body, html).catch((e) => {
        if (e instanceof ZenithError) throw e;
        const why = credentials.redact(opened, (e as Error)?.message ?? String(e));
        console.warn(`[emailSync] ${channel.provider}: ${why}`);
        throw ZenithErrors.providerFailed("The mail provider did not take the message.");
      });

      let resolvedThreadId = threadId;
      if (!resolvedThreadId) {
        const crmRecord = await matchToCRM(to[0], await ownerAccess(channel));
        const thread = await getOrCreateThread(channel, subject, [channel.email, ...to], crmRecord);
        resolvedThreadId = thread.objectId;
        await db.update("MessageThread", { objectId: resolvedThreadId }, {
          messageCount: thread.messageCount + 1,
          lastMessageAt: now(),
          updatedAt: now(),
        });
      }

      const message = await db.create("EmailMessage", {
        threadId: resolvedThreadId,
        channelId,
        from: channel.email,
        to,
        cc: [],
        subject,
        bodyText: body,
        bodyHtml: html,
        messageId,
        direction: "outbound",
        sentAt: now(),
        isRead: true,
        attachments: [],
        ...inherited(channel),
        createdAt: now(),
      });

      if (events) {
        events.emit("Email.sent", { channelId, threadId: resolvedThreadId, to, subject });
      }
      return message;
    }

    /** The client fields of a channel write; a user's hosts must be public addresses. */
    const channelFields = async (body: unknown, a: Access, creating: boolean) => {
      const data = pickFields(
        body,
        a.caller.master ? MASTER_CHANNEL_RULES : CHANNEL_RULES,
        creating ? ["email", "provider"] : [],
      );
      if (!a.caller.master) {
        for (const k of ["imapHost", "smtpHost"]) {
          if (data[k]) await checkPublicHost(k, data[k]);
        }
      }
      return data;
    };

    const api = {
      /** Encrypts the credentials saved before there was a key. */
      async startBackground(): Promise<void> {
        await credentials.sealStored();
      },
      // Adaptadores
      registerAdapter: (def: EmailAdapterDef) => {
        EMAIL_ADAPTERS.set(def.provider, def);
        return def;
      },

      // Channels
      async listChannels(ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        return { results: await db.find("EmailChannel", readQuery({}, a)) };
      },
      async createChannel(body: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const data = await channelFields(body, a, true);
        const { ACL: requested, workspaceId, ownerId, ...rest } = data;
        const owner = a.caller.master
          ? (ownerId ?? (ctx?.user?.objectId ? String(ctx.user.objectId) : null))
          : a.caller.user!.objectId;
        checkWorkspace(a, workspaceId);
        const objectId = newObjectId();
        return db.create("EmailChannel", {
          ...rest,
          objectId,
          ...(rest.credentials === undefined
            ? {}
            : { credentials: await credentials.protect(objectId, rest.credentials) }),
          // Hosts the master key wrote may be private; a user's are checked again at each connection.
          ...(a.caller.master && (rest.imapHost || rest.smtpHost) ? { hostsTrusted: true } : {}),
          status: "active",
          messageCount: 0,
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
        const channel = await recordFor(db, "EmailChannel", objectId, a, "w");
        if (!isOwner(channel, a, "createdBy")) {
          throw ZenithErrors.forbidden("Only the owner of a channel may change it.");
        }
        const { ACL: requested, workspaceId, ownerId, ...rest } = await channelFields(
          body,
          a,
          false,
        );
        const patch: Record<string, any> = { ...rest };
        if (rest.credentials !== undefined) {
          patch.credentials = await credentials.protect(objectId, rest.credentials);
        }
        // Hosts are trusted (may be private) only while every host was last written by the master key.
        if (rest.imapHost !== undefined || rest.smtpHost !== undefined) {
          const untouchedUserHost = channel.hostsTrusted !== true &&
            ((channel.imapHost && rest.imapHost === undefined) ||
              (channel.smtpHost && rest.smtpHost === undefined));
          patch.hostsTrusted = a.caller.master && !untouchedUserHost;
        }
        const owner = ownerId !== undefined ? ownerId : (userIdOf(channel, "createdBy") ?? null);
        if (ownerId !== undefined) patch.createdBy = ownerId ? ptr("_User", ownerId) : null;
        if (requested !== undefined) patch.ACL = recordAcl(a, owner, requested);
        if (workspaceId !== undefined) {
          checkWorkspace(a, workspaceId);
          patch.workspaceId = workspaceId;
        }
        const updated = await db.update("EmailChannel", { objectId }, {
          ...patch,
          updatedAt: now(),
        });
        await propagateAccess(objectId, {
          ...("ACL" in patch ? { ACL: patch.ACL } : {}),
          ...("workspaceId" in patch ? { workspaceId: patch.workspaceId } : {}),
        });
        return updated;
      },
      async deleteChannel(objectId: string, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const channel = await recordFor(db, "EmailChannel", objectId, a, "w");
        if (!isOwner(channel, a, "createdBy")) {
          throw ZenithErrors.forbidden("Only the owner of a channel may delete it.");
        }
        await db.delete("EmailChannel", { objectId });
        return { success: true };
      },
      syncChannel,
      async syncChannelFor(objectId: string, ctx: any) {
        await recordFor(db, "EmailChannel", objectId, await accessOf(db, ctx), "w");
        return syncChannel(objectId);
      },

      // Threads
      async listThreads(q: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const where: Record<string, any> = {};
        for (const k of ["channelId", "targetClassName", "targetId", "status"]) {
          if (typeof q[k] === "string" && q[k]) where[k] = q[k];
        }
        if (q.isRead) where.isRead = q.isRead === "true";
        return await findPage(
          db,
          "MessageThread",
          readQuery(where, a),
          "-lastMessageAt",
          parsePage(q),
        );
      },
      async getThread(objectId: string, ctx: any = { master: true }) {
        return recordFor(db, "MessageThread", objectId, await accessOf(db, ctx));
      },
      async closeThread(objectId: string, ctx: any = { master: true }) {
        await recordFor(db, "MessageThread", objectId, await accessOf(db, ctx), "w");
        return db.update("MessageThread", { objectId }, { status: "closed", updatedAt: now() });
      },
      /**
       * Assigns a thread. A user assigns it to itself or, in a thread shared to a workspace, to an active member of
       * that workspace: the assignee must be able to read it already.
       */
      async assignThread(objectId: string, userId: string, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        const thread = await recordFor(db, "MessageThread", objectId, a, "w");
        if (typeof userId !== "string" || !userId || userId.length > 64) {
          throw ZenithErrors.validationFailed("userId is required.");
        }
        if (!a.caller.master && userId !== a.caller.user!.objectId) {
          const theirs = await accessOfUser(db, userId);
          if (!canRead(thread, theirs)) throw ZenithErrors.notFound("_User", userId);
        }
        return db.update("MessageThread", { objectId }, {
          assignedTo: ptr("_User", userId),
          updatedAt: now(),
        });
      },

      // Messages
      async listMessages(threadId: string, q: Record<string, any>, ctx: any = { master: true }) {
        const a = await accessOf(db, ctx);
        await recordFor(db, "MessageThread", threadId, a);
        // Each message by its own ACL too: reading the thread is not enough.
        return await findPage(
          db,
          "EmailMessage",
          readQuery({ threadId }, a),
          "sentAt",
          parsePage(q),
        );
      },

      /** Server-side send through any channel (automations, Cloud Code). */
      async sendEmail(
        channelId: string,
        to: string[],
        subject: string,
        body: string,
        html?: string,
        threadId?: string,
      ) {
        const channel = await db.read("EmailChannel", channelId);
        if (!channel) throw ZenithErrors.notFound("EmailChannel", channelId);
        return sendThrough(channel, to, subject, body, html, threadId);
      },

      /** A send from a client: through a channel it may write, into a thread of that channel. */
      async send(body: unknown, ctx: any) {
        const a = await accessOf(db, ctx);
        const b = pickFields(body, SEND_RULES, ["channelId", "to", "subject"]);
        if (!b.to.every((x: string) => EMAIL.test(x))) {
          throw ZenithErrors.validationFailed("to must be a list of email addresses.");
        }
        const channel = await recordFor(db, "EmailChannel", b.channelId, a, "w");
        if (b.threadId) {
          const thread = await recordFor(db, "MessageThread", b.threadId, a, "w");
          if (thread.channelId !== channel.objectId) {
            throw ZenithErrors.validationFailed("The thread belongs to another channel.");
          }
        }
        return sendThrough(channel, b.to, b.subject, b.body ?? "", b.html, b.threadId);
      },
    };

    /** A route open to users: `fn` with the path params, errors as Parse errors. */
    const route = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      summary: string,
      fn: (req: Request, ctx: any, p: Record<string, string>) => Promise<Response>,
    ) => ({
      access: "user" as const,
      method,
      path,
      // Read-only master access reads these classes through /classes, which checks them.
      readOnly: false,
      _openapi: { summary, tags: ["Email"] },
      handler: async (req: Request, ctx: any) => {
        try {
          return await fn(req, ctx, pathParams(path, req.url) ?? {});
        } catch (e) {
          return errRes(e);
        }
      },
    });

    const email_routes = [
      // Channels
      route("GET", "/zen/email/channels", "Lista los canales de email", async (_r, c) => {
        const { results } = await api.listChannels(c);
        return jsonRes({ results: results.map(publicChannel) });
      }),
      route(
        "POST",
        "/zen/email/channels",
        "Crea un canal IMAP/SMTP",
        async (r, c) => jsonRes(publicChannel(await api.createChannel(await r.json(), c)), 201),
      ),
      route(
        "PUT",
        "/zen/email/channels/:objectId",
        "Actualiza un canal de email",
        async (r, c, p) =>
          jsonRes(publicChannel(await api.updateChannel(p.objectId, await r.json(), c))),
      ),
      route(
        "DELETE",
        "/zen/email/channels/:objectId",
        "Borra un canal de email",
        async (_r, c, p) => {
          await api.deleteChannel(p.objectId, c);
          return new Response(null, { status: 204 });
        },
      ),
      route(
        "POST",
        "/zen/email/channels/:objectId/sync",
        "Sincroniza ya un canal de email",
        async (_r, c, p) => jsonRes(await api.syncChannelFor(p.objectId, c)),
      ),
      // Threads
      route(
        "GET",
        "/zen/email/threads",
        "Lista los hilos de email",
        async (r, c) => jsonRes(await api.listThreads(queryParams(new URL(r.url)), c)),
      ),
      route(
        "GET",
        "/zen/email/threads/:objectId",
        "Lee un hilo de email",
        async (_r, c, p) => jsonRes(await api.getThread(p.objectId, c)),
      ),
      route(
        "POST",
        "/zen/email/threads/:objectId/close",
        "Cierra un hilo",
        async (_r, c, p) => jsonRes(await api.closeThread(p.objectId, c)),
      ),
      route(
        "POST",
        "/zen/email/threads/:objectId/assign",
        "Asigna un hilo a un usuario",
        async (r, c, p) => {
          const b = await r.json();
          return jsonRes(await api.assignThread(p.objectId, b?.userId, c));
        },
      ),
      // Messages
      route(
        "GET",
        "/zen/email/threads/:threadId/messages",
        "Mensajes de un hilo",
        async (r, c, p) =>
          jsonRes(await api.listMessages(p.threadId, queryParams(new URL(r.url)), c)),
      ),
      route(
        "POST",
        "/zen/email/send",
        "Envía un email",
        async (r, c) => jsonRes(await api.send(await r.json(), c), 201),
      ),
    ];

    describeBodies(email_routes, {
      "POST /zen/email/channels": ruled(CHANNEL_RULES, ["email", "provider"], {
        ownerId: "string Solo con la master key",
      }),
      "PUT /zen/email/channels/:objectId": ruled(CHANNEL_RULES),
      "POST /zen/email/channels/:objectId/sync": null,
      "POST /zen/email/threads/:objectId/close": null,
      "POST /zen/email/threads/:objectId/assign": object({ userId: "string!" }),
      "POST /zen/email/send": ruled(SEND_RULES, ["channelId", "to", "subject", "body"]),
    });

    const channel = stored(EMAIL_SCHEMA.EmailChannel);
    const thread = stored(EMAIL_SCHEMA.MessageThread);
    const message = stored(EMAIL_SCHEMA.EmailMessage);
    describeAnswers(email_routes, {
      "GET /zen/email/channels": results(channel),
      "POST /zen/email/channels": { 201: channel },
      "PUT /zen/email/channels/:objectId": channel,
      "DELETE /zen/email/channels/:objectId": null,
      "POST /zen/email/channels/:objectId/sync": object({
        synced: "integer!",
        threads: "integer!",
      }),
      "GET /zen/email/threads": results(thread, { total: "integer!" }),
      "GET /zen/email/threads/:objectId": thread,
      "POST /zen/email/threads/:objectId/close": thread,
      "POST /zen/email/threads/:objectId/assign": thread,
      "GET /zen/email/threads/:threadId/messages": results(message, { total: "integer!" }),
      "POST /zen/email/send": { 201: message },
    });

    return { email_routes, emailSync: api };
  },
});
