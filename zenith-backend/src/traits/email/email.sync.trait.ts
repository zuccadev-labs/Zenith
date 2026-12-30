/**
 * Email Sync Trait — Sincronización IMAP/SMTP con hilos CRM.
 *
 * Arquitectura:
 *   EmailChannel → credenciales IMAP/SMTP por cuenta
 *   MessageThread → hilo de conversación vinculado a Contact/Lead/Deal/Account
 *   Message       → email individual dentro del hilo
 *
 * Patrón adaptador: el trait define el contrato y trae el de IMAP y SMTP (imap-smtp.adapter.ts, provider `imap`);
 * los demás (SendGrid, Mailgun, AWS SES, Postmark…) los registra la app con `registerAdapter`, que también puede
 * sustituir el de `imap`.
 *
 * Flujo de sync:
 *   1. El usuario crea un EmailChannel con credenciales
 *   2. El job de sync busca emails nuevos en IMAP
 *   3. Matchea sender/receiver con Contacts existentes
 *   4. Crea o actualiza MessageThreads y Messages
 *   5. Emite eventos para Webhooks y Notificaciones
 */
import { AppMap } from "../../core/app-scope.ts";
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
import { engineMailAdapter } from "./engine-mail.adapter.ts";
import { imapSmtpAdapter } from "./imap-smtp.adapter.ts";
import { type ChannelEngineConfig, openChannelEngine } from "../rest/channel-engines.ts";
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
  /**
   * TLS from the first byte (`implicit`) or by STARTTLS, required. Left out, by the port: STARTTLS on 143, 25, 587 and
   * 2525, `implicit` on any other.
   */
  imapTls?: "implicit" | "starttls";
  /** Like `imapTls`, for sending. */
  smtpTls?: "implicit" | "starttls";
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
  /**
   * Attached files with their name, size in bytes, MIME type and download URL. The adapter of `imap` does not
   * download them: its `url` is empty.
   */
  attachments: Array<{ name: string; size: number; mimeType: string; url: string }>;
  /**
   * What tells this message from any other of its mailbox, for an adapter that has something better than
   * `messageId`, which is chosen by the sender. A message with a `sourceId` already filed is not filed again.
   */
  sourceId?: string;
  /**
   * `Message-ID`s this message answers. An adapter that sets it (even empty) has its messages filed with the ones they
   * answer; without it, they are filed by subject.
   */
  references?: string[];
  /** Part of the body was left out: it is larger than what is kept, or could not be read. */
  truncated?: boolean;
  /** Recipients the server refused, when it took the message for others. */
  rejected?: string[];
}

/** Registry of the email adapters of the app, keyed by provider. They win over the ones of the engine. */
const EMAIL_ADAPTERS = new AppMap<string, EmailAdapterDef>();
/** The adapters the engine brings. */
const BUILT_IN = imapSmtpAdapter();
/** `gmail` and `outlook` too, for a channel that says where it is (connected, or with an app password). */
const isImap = (channel: any): boolean =>
  channel.provider === "imap" ||
  (["gmail", "outlook"].includes(channel.provider) && !!channel.imapHost);

/** Where a mailbox was left, for {@linkcode EmailAdapterDef.syncMessages}. */
export interface EmailSyncPosition {
  /** The `state` of the last page that was filed; `null` the first time, or when the account changed. */
  state: unknown;
  /** Without `state`: read what arrived after this. */
  since: Date;
  /** Aborted when the sync has taken too long. */
  signal: AbortSignal;
}

/** A batch of new messages and where the mailbox is left after them. */
export interface EmailSyncPage {
  messages: Partial<EmailMessage>[];
  /** Saved once `messages` are filed (a small JSON value): after a cut, the next sync goes on from it. */
  state: unknown;
}

/** The message an outgoing one answers. */
export interface EmailReply {
  inReplyTo: string;
  references: string[];
}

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
  /**
   * Optional, and used instead of `fetchMessages`: reads what is new by pages, from a position the engine keeps. Each
   * page is filed before the next one is asked for.
   */
  syncMessages?: (
    channel: EmailChannel,
    position: EmailSyncPosition,
  ) => AsyncIterable<EmailSyncPage>;
  /**
   * Sends a message through `channel` and resolves to the provider's message id. `reply` comes when the message goes
   * into a thread that has others.
   */
  sendMessage: (
    channel: EmailChannel,
    to: string[],
    subject: string,
    body: string,
    html?: string,
    reply?: EmailReply,
  ) => Promise<{ messageId: string; rejected?: string[] }>;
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
const TLS = { type: "enum", values: ["implicit", "starttls"] } as const;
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
  imapTls: TLS,
  smtpTls: TLS,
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
const MESSAGE_ID = /^<[^<>\s]{1,900}>$/;
const DAY_MS = 86_400_000;

/** What a sync did. */
export interface EmailSyncResult {
  /** Messages filed now, and threads opened for them. */
  synced: number;
  threads: number;
  /** It ran out of time: another sync goes on from where this one stopped. */
  more?: boolean;
  /** Another sync of this channel is running, here or on another replica. */
  busy?: boolean;
}

/** The fields that say which mailbox it is and how to enter: once changed, how far it was read is not known. */
const ACCOUNT_FIELDS = ["email", "provider", "imapHost", "imapPort", "credentials"];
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
  if (channel.hostsTrusted === true) {
    for (const kind of use) {
      const host = kind === "imap" ? channel.imapHost : channel.smtpHost;
      if (!host) continue;
      // Private is fine here; the metadata of the cloud never is.
      await checkOutboundUrl(`https://${host}`, {
        allowPrivate: true,
        ...(resolve ? { resolve } : {}),
      }).catch((e) => {
        if (e instanceof OutboundBlockedError) {
          throw ZenithErrors.validationFailed(`${kind}Host: ${e.message}`);
        }
        throw e;
      });
    }
    return channel;
  }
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
 * {@linkcode EmailAdapterDef} of its provider (the engine brings the one of `imap`), matches senders to CRM records and files messages into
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

    const oauth = channelOAuth("mail", () => credentials.secret());
    const credentials = channelCredentials(db, "EmailChannel", { access: oauth.access });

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
      // As it came, then in lower case: Marta@Example.com is marta@example.com.
      for (const address of new Set([email, email.toLowerCase()])) {
        for (
          const [className, field] of [
            ["Contact", "email"],
            ["Lead", "email"],
            ["Lead", "contact.email"],
            ["Account", "email"],
          ]
        ) {
          const [found] = await db.find(className, scope({ [field]: address }), { limit: 1 })
            .catch(() => []);
          if (found) return { className, objectId: found.objectId };
        }
      }
      return null;
    }

    // ── Obtener o crear hilo ──────────────────────────────────────────────────

    const PREFIX = /^(?:(?:re|rv|fwd?|aw|sv)\s{0,3}:\s{0,3})+/i;

    /** A thread written before the channel's access last changed takes the channel's current one. */
    async function withAccess(channel: any, thread: any): Promise<any> {
      const current = inherited(channel);
      if (JSON.stringify(thread.ACL ?? null) === JSON.stringify(current.ACL ?? null)) return thread;
      const access = { ACL: current.ACL ?? null, workspaceId: current.workspaceId ?? null };
      await db.update("MessageThread", { objectId: thread.objectId }, access);
      return { ...thread, ...access };
    }

    /**
     * The thread of a message. With `references` (even empty), the one of a message it answers; else, for an answer
     * whose program did not say to what, the one of that subject with that person. Without `references`, the one of
     * that subject. A new one takes `objectId`, when given: filing the same message twice does not open two.
     */
    async function getOrCreateThread(
      channel: any,
      subject: string,
      participants: string[],
      target: { className: string; objectId: string } | null,
      by: { references?: string[]; answer?: boolean; objectId?: string } = {},
    ): Promise<any> {
      const channelId = channel.objectId;
      const byReference = by.references !== undefined;
      const baseSubject = byReference
        ? subject.replace(PREFIX, "").trim() || subject
        : subject.replace(/^(re:|fwd?:)\s*/i, "").trim();
      if (by.references?.length) {
        const [answered] = await db.find("EmailMessage", {
          channelId,
          messageId: { $in: by.references },
        }, { limit: 1, order: "-sentAt" });
        const thread = answered && await db.read("MessageThread", answered.threadId);
        if (thread) return await withAccess(channel, thread);
      }
      if (!byReference || by.answer) {
        const same = await db.find("MessageThread", {
          channelId,
          subject: baseSubject,
          ...(byReference ? { participants: participants[0] } : {}),
        }, { limit: 1, order: "-lastMessageAt" });
        if (same[0]) return await withAccess(channel, same[0]);
      }
      try {
        return await db.create("MessageThread", {
          ...(by.objectId ? { objectId: by.objectId } : {}),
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
      } catch (e) {
        // A cut after opening the thread and before filing its message.
        const opened = by.objectId && isDuplicate(e) && await db.read("MessageThread", by.objectId);
        if (opened) return opened;
        throw e;
      }
    }

    /** What a thread says of its messages, from the messages: right again after a cut half way. */
    async function refreshThread(thread: any, extra: Record<string, unknown> = {}) {
      const threadId = thread.objectId;
      const [last] = await db.find("EmailMessage", { threadId }, { order: "-sentAt", limit: 1 });
      await db.update("MessageThread", { objectId: threadId }, {
        messageCount: await db.count("EmailMessage", { threadId }),
        lastMessageAt: last?.sentAt ?? thread.lastMessageAt ?? now(),
        ...extra,
        updatedAt: now(),
      });
    }

    // ── Sync job ──────────────────────────────────────────────────────────────

    /** The adapter of the channel's provider: the app's, or the engine's. Without one, the answer says so. */
    let ownAdapter = BUILT_IN;
    const adapterFor = (channel: any): EmailAdapterDef => {
      const adapter = EMAIL_ADAPTERS.get(channel.provider) ??
        (isImap(channel) ? ownAdapter : undefined);
      if (adapter) return adapter;
      throw ZenithErrors.missingProvider(
        `There is no adapter for the mail provider ${channel.provider} (emailSync.registerAdapter).`,
      );
    };

    /** The new messages of a channel by pages. What the adapter throws comes as an {@link AdapterFailure}. */
    async function* pagesOf(
      adapter: EmailAdapterDef,
      channel: any,
      open: () => Promise<any>,
    ): AsyncGenerator<EmailSyncPage> {
      const last = channel.lastSyncAt ? new Date(channel.lastSyncAt).getTime() : NaN;
      const first = Date.now() - 7 * DAY_MS;
      try {
        const ready = await open();
        if (!adapter.syncMessages) {
          const since = new Date(Number.isNaN(last) ? first : last);
          yield { messages: await adapter.fetchMessages(ready, since), state: null };
          return;
        }
        yield* adapter.syncMessages(ready, {
          state: channel.syncState ?? null,
          // Two days before the last one that ended: what is filed already is known.
          since: new Date(Number.isNaN(last) ? first : last - 2 * DAY_MS),
          signal: AbortSignal.timeout(SYNC_HARD_MS),
        });
      } catch (e) {
        throw new AdapterFailure(e);
      }
    }

    /** The message of an earlier sync, if this one is filed: a sync may start from a little before. */
    async function filedMessage(channelId: string, msg: Partial<EmailMessage>, id?: string) {
      const same = id && await db.read("EmailMessage", id);
      if (same) return same;
      if (!msg.messageId) return null;
      const rows: any[] = await db.find("EmailMessage", { channelId, messageId: msg.messageId }, {
        limit: 50,
      });
      // With a `sourceId`, only a row from before there was one: the sender chooses the Message-ID, and an answer to
      // yourself or a repeated one is another message.
      return rows.find((r) => !msg.sourceId || (r.direction === "inbound" && !r.sourceId)) ?? null;
    }

    /** Files a message in its thread, once. Answers whether it opened the thread, or null if it was filed already. */
    async function file(channel: any, msg: Partial<EmailMessage>, owner: Access | null) {
      const channelId = channel.objectId;
      const key = msg.sourceId ?? msg.messageId;
      const objectId = key ? stableId("message", channelId, key) : undefined;
      const filed = await filedMessage(channelId, msg, objectId);
      if (filed) {
        const thread = await db.read("MessageThread", filed.threadId);
        if (thread) await refreshThread(thread);
        return null;
      }
      const from = msg.from!, subject = msg.subject!;
      const crmRecord = await matchToCRM(from, owner);
      const participants = [from, ...(msg.to ?? [])];
      const thread = await getOrCreateThread(channel, subject, participants, crmRecord, {
        references: msg.references,
        answer: PREFIX.test(subject),
        ...(key ? { objectId: stableId("thread", channelId, key) } : {}),
      });
      const isNewThread = thread.messageCount === 0;
      let created;
      try {
        created = await db.create("EmailMessage", {
          ...(objectId ? { objectId } : {}),
          threadId: thread.objectId,
          channelId,
          from,
          to: msg.to ?? [],
          cc: msg.cc ?? [],
          subject,
          bodyText: msg.bodyText ?? "",
          bodyHtml: msg.bodyHtml,
          messageId: msg.messageId ?? `auto_${crypto.randomUUID()}`,
          ...(msg.sourceId ? { sourceId: msg.sourceId } : {}),
          ...(msg.references ? { references: msg.references } : {}),
          ...(msg.truncated ? { truncated: true } : {}),
          direction: "inbound",
          sentAt: msg.sentAt ?? now(),
          isRead: false,
          attachments: msg.attachments ?? [],
          ...inherited(channel),
          createdAt: now(),
        });
      } catch (e) {
        if (isDuplicate(e)) return null;
        throw e;
      }
      const known: string[] = thread.participants ?? [];
      await refreshThread(thread, {
        isRead: false,
        ...(known.includes(from) || known.length >= 200 ? {} : { participants: [...known, from] }),
      });

      if (events) {
        events.emit("Email.received", {
          channel: channelId,
          thread: thread.objectId,
          message: created.objectId,
          from,
        });
        if (isNewThread && crmRecord) {
          events.emit("CRM.emailReceived", {
            targetClassName: crmRecord.className,
            targetId: crmRecord.objectId,
            email: from,
            subject,
          });
        }
      }
      return { isNewThread };
    }

    async function syncChannel(channelId: string): Promise<EmailSyncResult> {
      const found = await db.read("EmailChannel", channelId);
      if (!found) throw ZenithErrors.notFound("EmailChannel", channelId);
      if (found.status === "paused") return { synced: 0, threads: 0 };
      const adapter = adapterFor(found);
      const startedAt = now();
      const lease = await leaseChannel(db, "EmailChannel", channelId);
      if (!lease) return { synced: 0, threads: 0, busy: true };
      const channel = lease.channel;
      const stopAt = Date.now() + SYNC_BUDGET_MS;
      let opened = channel;
      let synced = 0, newThreads = 0, more = false;
      try {
        const owner = await ownerAccess(channel);
        const open = async () => {
          opened = await credentials.open(channel);
          return await connectableChannel(opened as EmailChannel, ["imap"], hostResolver);
        };
        for await (const page of pagesOf(adapter, channel, open)) {
          for (const msg of page.messages) {
            if (!msg.from || !msg.subject) continue;
            const done = await file(channel, msg, owner);
            if (!done) continue;
            synced++;
            if (done.isNewThread) newThreads++;
          }
          // Only now: a cut before this repeats the page, and what was filed is known.
          await lease.save({ syncState: page.state ?? null });
          if (adapter.syncMessages && Date.now() > stopAt) {
            more = true;
            break;
          }
        }
        await lease.release({
          // When it started: what arrived meanwhile is for the next one. While there is more, it has not ended.
          ...(more ? {} : { lastSyncAt: startedAt }),
          status: "active",
          errorMsg: null,
          updatedAt: now(),
        });
        return { synced, threads: newThreads, ...(more ? { more } : {}) };
      } catch (e) {
        if (e instanceof LeaseLostError) return { synced, threads: newThreads, busy: true };
        if (!(e instanceof AdapterFailure)) {
          await lease.release();
          throw e;
        }
        const reason = e.reason as Error;
        // The failure stays as the channel's state: before, the end of the sync set it back to active.
        await lease.release({
          status: "error",
          errorMsg: credentials.redact(opened, reason?.message ?? String(reason)),
          updatedAt: now(),
        });
        // Not "0 synced": the caller would take it for an empty mailbox. The reason is in the channel's errorMsg.
        if (reason instanceof ZenithError) throw reason;
        throw ZenithErrors.providerFailed(
          "The mailbox could not be read: see the channel's errorMsg.",
        );
      }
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
      // What it answers, so that the other side sees it in the same conversation.
      const [last] = threadId
        ? await db.find("EmailMessage", { threadId }, { order: "-sentAt", limit: 1 })
        : [];
      const reply = MESSAGE_ID.test(last?.messageId ?? "")
        ? {
          inReplyTo: last.messageId,
          references: [
            ...(last.references ?? []).filter((r: unknown) => MESSAGE_ID.test(String(r))),
            last.messageId,
          ].slice(-20),
        }
        : undefined;
      const { messageId, rejected } = await adapter.sendMessage(
        ready,
        to,
        subject,
        body,
        html,
        reply,
      ).catch((e) => {
        if (e instanceof ZenithError) throw e;
        const why = credentials.redact(opened, (e as Error)?.message ?? String(e));
        console.warn(`[emailSync] ${channel.provider}: ${why}`);
        throw ZenithErrors.providerFailed("The mail provider did not take the message.");
      });

      const thread = threadId ? await db.read("MessageThread", threadId) : await getOrCreateThread(
        channel,
        subject,
        adapter.syncMessages ? [...to, channel.email] : [channel.email, ...to],
        await matchToCRM(to[0], await ownerAccess(channel)),
        adapter.syncMessages ? { references: [], answer: true } : {},
      );
      const resolvedThreadId = thread?.objectId ?? threadId;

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
        ...(reply ? { references: reply.references } : {}),
        ...(rejected?.length ? { rejected } : {}),
        direction: "outbound",
        sentAt: now(),
        isRead: true,
        attachments: [],
        ...inherited(channel),
        createdAt: now(),
      });
      if (thread) await refreshThread(thread);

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
      refuseWrittenOAuth(data.credentials);
      if (!a.caller.master) {
        for (const k of ["imapHost", "smtpHost"]) {
          if (data[k]) await checkPublicHost(k, data[k]);
        }
      }
      return data;
    };

    const api = {
      /** `channelOAuth` of the project: the applications people connect their account with. */
      useOAuth: (config?: ChannelOAuthConfig) => oauth.configure(config),
      /** `channelEngines.mail`: from now on, engine-mail instead of the adapter of Zenith. */
      useEngine(config?: boolean | ChannelEngineConfig) {
        if (!config) return;
        const own = config === true ? {} : config;
        ownAdapter = engineMailAdapter(openChannelEngine("mail", own), own);
      },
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
        if (ACCOUNT_FIELDS.some((k) => rest[k] !== undefined)) {
          patch.syncState = null;
          patch.syncLease = null; // a sync of the old account that is running stops at its next page
        }
        // Hosts are trusted (may be private) only while every host was last written by the master key.
        if (rest.imapHost !== undefined || rest.smtpHost !== undefined) {
          const untouchedUserHost = channel.hostsTrusted !== true &&
            ((channel.imapHost && rest.imapHost === undefined) ||
              (channel.smtpHost && rest.smtpHost === undefined));
          patch.hostsTrusted = a.caller.master && !untouchedUserHost;
        } else if (
          !a.caller.master && channel.hostsTrusted === true &&
          (rest.imapPort !== undefined || rest.smtpPort !== undefined)
        ) {
          // Nor another port of a private host: only of a public one.
          patch.hostsTrusted = false;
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

    const connection = channelConnect({
      db,
      className: "EmailChannel",
      oauth,
      credentials,
      create: (fields, ctx) => api.createChannel(fields, ctx),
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
        "/zen/email/channels/connect",
        "Empieza a conectar un buzón de Google o Microsoft: la dirección donde la persona da permiso",
        async (r, c) => jsonRes(await connection.connect(await r.json(), c)),
      ),
      route(
        "POST",
        "/zen/email/channels/connect/finish",
        "Termina la conexión con lo que el proveedor devolvió a tu página",
        async (r, c) => jsonRes(publicChannel(await connection.connected(await r.json(), c))),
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
      "POST /zen/email/channels/connect": ruled(CONNECT_RULES, ["provider", "redirectURI"]),
      "POST /zen/email/channels/connect/finish": ruled(CONNECTED_RULES, ["state", "code"]),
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
      "POST /zen/email/channels/connect": object({ url: "string!" }),
      "POST /zen/email/channels/connect/finish": channel,
      "DELETE /zen/email/channels/:objectId": null,
      "POST /zen/email/channels/:objectId/sync": object({
        synced: "integer!",
        threads: "integer!",
        more: "boolean Queda por leer: vuelve a llamar",
        busy: "boolean Otra sincronización de este canal está en marcha",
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
