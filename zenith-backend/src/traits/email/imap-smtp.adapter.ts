/**
 * @module @zenith/traits/email/imap-smtp
 *
 * The adapter the engine brings for the mail provider `imap`: it reads the inbox by IMAP (imapflow) and sends by SMTP
 * (nodemailer). An app that registers its own adapter for `imap` replaces it.
 *
 * - **Where it connects:** only to the addresses the channel's host was checked with (`resolvedHosts`), never by
 *   resolving the name again, and for a host a user wrote only to the ports of mail.
 * - **TLS always**, with the certificate checked against the host name: from the first byte, or by STARTTLS (required) on
 *   143, 25, 587 and 2525 and where the channel says so. The credentials are never sent before it, and there is no
 *   switch to turn it off.
 * - **What it reads is not trusted:** text and HTML up to a limit, attachments only by name, type and size, and every
 *   response of the server under a limit. A message it cannot read is filed as such instead of stopping the mailbox.
 * - **Errors** say what failed without repeating the server's words or the credentials.
 */
import { asRequest } from "../../core/context.ts";
import { createHash } from "node:crypto";
import type { FetchMessageObject, ImapFlow, MessageStructureObject } from "imapflow";
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import { parseIp } from "../../core/net.ts";
import type {
  EmailAdapterDef,
  EmailChannel,
  EmailMessage,
  EmailReply,
  EmailSyncPage,
  EmailSyncPosition,
} from "./email.sync.trait.ts";

/** Limits of what one message and one connection may take. */
export interface MailLimits {
  /** Bytes of the plain text and of the HTML kept from a message. */
  readonly textBytes: number;
  readonly htmlBytes: number;
  /** Messages filed before the position is saved. */
  readonly pageSize: number;
  /** Milliseconds to connect, and of silence before a connection is given up. */
  readonly connectMs: number;
  readonly idleMs: number;
  /** PEM of a CA to trust instead of the ones of the system. */
  readonly ca?: string;
}

export const MAIL_LIMITS: MailLimits = {
  textBytes: 1_000_000,
  htmlBytes: 2_000_000,
  pageSize: 20,
  connectMs: 15_000,
  idleMs: 30_000,
};

/** Bytes read from the start of a message: its headers, to know it again and for `References`. */
const HEAD_BYTES = 64 * 1024;
const MAX_ADDRESSES = 200;
const MAX_ATTACHMENTS = 100;
const MAX_REFERENCES = 20;
const MAX_PARTS = 500;
const ADDRESSES_TRIED = 3;

/** Ports a user's channel may use: a host is public, but any port of it is not mail. */
const USER_PORTS = { imap: [993, 143], smtp: [465, 587, 2525] } as const;

const STARTTLS_PORTS = [143, 25, 587, 2525];

const ADDRESS = /^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+$/;
// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;
// deno-lint-ignore no-control-regex
const BODY_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** One line of text from a message: without control characters, up to `max` characters. */
const line = (v: unknown, max: number): string =>
  typeof v === "string" ? v.slice(0, max * 2).replace(CONTROL, " ").trim().slice(0, max) : "";

// ── Connection ───────────────────────────────────────────────────────────────

interface Target {
  host: string;
  port: number;
  /** TLS from the first byte; otherwise STARTTLS, required. */
  implicit: boolean;
  /** What to connect to: the checked addresses, or the name when the operator (master key) wrote it. */
  addresses: string[];
}

export function targetOf(channel: EmailChannel, kind: "imap" | "smtp"): Target {
  const host = kind === "imap" ? channel.imapHost : channel.smtpHost;
  if (!host) throw ZenithErrors.validationFailed(`The channel has no ${kind}Host.`);
  const port = (kind === "imap" ? channel.imapPort : channel.smtpPort) ??
    (kind === "imap" ? 993 : 465);
  if (channel.hostsTrusted !== true && !(USER_PORTS[kind] as readonly number[]).includes(port)) {
    throw ZenithErrors.validationFailed(
      `${kind}Port must be one of ${USER_PORTS[kind].join(", ")}.`,
    );
  }
  const tls = kind === "imap" ? channel.imapTls : channel.smtpTls;
  const checked = channel.resolvedHosts?.[kind];
  if (channel.hostsTrusted !== true && !checked?.length) {
    throw ZenithErrors.validationFailed(`${kind}Host was not checked.`);
  }
  return {
    host,
    port,
    implicit: tls ? tls === "implicit" : !STARTTLS_PORTS.includes(port),
    addresses: checked?.length ? checked.slice(0, ADDRESSES_TRIED) : [host],
  };
}

/** The name the certificate must have. An address has no name to ask for: the certificate must be for the address. */
const tlsOf = (target: Target, limits: MailLimits) => ({
  minVersion: "TLSv1.2" as const,
  rejectUnauthorized: true,
  ...(parseIp(target.host) ? {} : { servername: target.host }),
  ...(limits.ca ? { ca: limits.ca } : {}),
});

/** `credentials` of a channel: `{ user, accessToken }`, or `{ user?, password }` and `smtp: { user?, password }` when sending uses others. */
export function loginOf(
  channel: EmailChannel,
  kind: "imap" | "smtp",
): { user: string; pass: string; accessToken?: undefined } | { user: string; accessToken: string } {
  const all = channel.credentials ?? {};
  if (typeof all.accessToken === "string") return { user: all.user, accessToken: all.accessToken };
  const own = kind === "smtp" && all.smtp && typeof all.smtp === "object" ? all.smtp : all;
  const user = own.user ?? channel.email;
  if (typeof own.password !== "string" || !own.password || typeof user !== "string" || !user) {
    throw ZenithErrors.validationFailed(
      "The channel needs credentials: { user, password } (user is its email when left out).",
    );
  }
  return { user, pass: own.password };
}

const CERTIFICATE = /CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_(?:VERIFY|GET)|ISSUER/;
const TIMEOUT = /TIMEOUT|TIMEDOUT/i;

/**
 * What failed, for the owner of the channel. Never the server's own words: they are not trusted, and may repeat what
 * was sent to it.
 */
function failure(kind: "IMAP" | "SMTP", target: Target, e: unknown): ZenithError {
  if (e instanceof ZenithError) return e;
  const err = (e ?? {}) as Record<string, any>;
  const code = [err.code, err.cause?.code].find((c) => typeof c === "string") ?? "";
  const text = `${code} ${String(err.message ?? "")} ${String(err.cause?.message ?? "")}`;
  const where = `${target.host}:${target.port}`;
  const say = (what: string) => ZenithErrors.providerFailed(`${kind} ${where}: ${what}`);
  if (err.authenticationFailed || code === "EAUTH") {
    return say("the server did not accept the user, or its password or permission.");
  }
  if (CERTIFICATE.test(code) || /certificate/i.test(text)) {
    return say("the certificate is not valid for this host, so nothing was sent to it.");
  }
  if (err.tlsFailed || code === "ETLS" || /STARTTLS/i.test(text)) {
    return say("the server does not offer TLS, and without it nothing is sent.");
  }
  if (TIMEOUT.test(code)) return say("the server did not answer in time.");
  if (/TooLarge|TooMany/.test(code)) return say("an answer of the server passed the limit.");
  const reply = Number(err.responseCode);
  if (kind === "SMTP" && reply >= 400 && reply < 600) {
    return say(`the server did not take the message (${reply}).`);
  }
  return say(`the connection failed${/^[A-Za-z_]{1,40}$/.test(code) ? ` (${code})` : ""}.`);
}

/** Runs `connect` on each address until one answers. A refusal of the server itself is not tried again. */
async function firstAddress<T>(target: Target, connect: (address: string) => Promise<T>) {
  let last: unknown;
  for (const address of target.addresses) {
    try {
      return await connect(address);
    } catch (e) {
      last = e;
      if (!/ECONN|EHOST|ENET|ETIMEDOUT|CONNECT_TIMEOUT/.test(String((e as any)?.code ?? ""))) break;
    }
  }
  throw last;
}

async function openImap(channel: EmailChannel, limits: MailLimits, signal: AbortSignal) {
  const target = targetOf(channel, "imap");
  const auth = loginOf(channel, "imap");
  const { ImapFlow } = await asRequest(() => import("imapflow"));
  /** Why the connection broke: what was running then only learns that there is no connection. */
  let broken: unknown;
  const connect = async (address: string): Promise<ImapFlow> => {
    signal.throwIfAborted();
    const client = new ImapFlow({
      host: address,
      port: target.port,
      ...(parseIp(target.host) ? {} : { servername: target.host }),
      secure: target.implicit,
      ...(target.implicit ? {} : { doSTARTTLS: true }),
      auth,
      tls: tlsOf(target, limits),
      logger: false,
      disableAutoIdle: true,
      disableCompression: true, // a small answer must not become a large one
      clientInfo: { name: "Zenith" },
      connectionTimeout: limits.connectMs,
      greetingTimeout: limits.connectMs,
      socketTimeout: limits.idleMs,
      maxLiteralSize: 1024 * 1024,
      maxLineLength: 8 * 1024 * 1024,
      maxResponseSize: 10 * 1024 * 1024,
      maxResponseTokens: 200_000,
    });
    // Without a listener, a connection that breaks between two commands would stop the process.
    client.on("error", (e) => broken ??= e);
    const stop = () => client.close();
    signal.addEventListener("abort", stop, { once: true });
    client.on("close", () => signal.removeEventListener("abort", stop));
    try {
      await client.connect();
      return client;
    } catch (e) {
      client.close();
      throw e;
    }
  };
  try {
    const client = await firstAddress(target, connect);
    return { target, client, why: (e: unknown) => broken ?? e };
  } catch (e) {
    throw failure("IMAP", target, e);
  }
}

// ── Reading a message ────────────────────────────────────────────────────────

interface Parts {
  text?: MessageStructureObject;
  html?: MessageStructureObject;
  attachments: EmailMessage["attachments"];
}

/** The body of a message and its attachments, from its structure. A message inside another is an attachment. */
function partsOf(root: MessageStructureObject | undefined): Parts {
  const out: Parts = { attachments: [] };
  const queue = root ? [root] : [];
  for (let seen = 0; queue.length && seen < MAX_PARTS; seen++) {
    const node = queue.shift()!;
    const type = line(node.type, 120).toLowerCase() || "application/octet-stream";
    if (type.startsWith("multipart/")) {
      queue.unshift(...(node.childNodes ?? []));
      continue;
    }
    const name = node.dispositionParameters?.filename ?? node.parameters?.name;
    const attached = node.disposition?.toLowerCase() === "attachment" || !!name;
    if (!attached && type === "text/plain" && !out.text) out.text = node;
    else if (!attached && type === "text/html" && !out.html) out.html = node;
    else if (out.attachments.length < MAX_ATTACHMENTS) {
      out.attachments.push({
        // A name, never a path.
        name: line(name, 255).replace(/[\\/]/g, "_") || "adjunto",
        size: Number(node.size) || 0,
        mimeType: type,
        url: "",
      });
    }
  }
  return out;
}

const addressesOf = (list: Array<{ address?: string }> | undefined): string[] =>
  (list ?? []).map((a) => line(a.address, 320)).filter((a) => ADDRESS.test(a)).slice(
    0,
    MAX_ADDRESSES,
  );

/** The ids in `References` and `In-Reply-To`, the last ones. */
function referencesOf(head: string): string[] {
  const end = head.search(/\r?\n\r?\n/);
  const unfolded = (end < 0 ? head : head.slice(0, end)).replace(/\r?\n[ \t]+/g, " ");
  const ids: string[] = [];
  for (const l of unfolded.split(/\r?\n/)) {
    if (!/^(?:references|in-reply-to):/i.test(l)) continue;
    ids.push(...(l.match(/<[^<>\s]{1,900}>/g) ?? []));
  }
  return [...new Set(ids)].slice(-MAX_REFERENCES);
}

/** What is filed for a message of which nothing could be read, so that it is not lost without a trace. */
function unreadable(uidValidity: string, uid: number): Partial<EmailMessage> {
  const id = `${uidValidity}.${uid}@imap.invalid`;
  return {
    from: "desconocido@invalid",
    to: [],
    cc: [],
    subject: "(correo que no se ha podido leer)",
    bodyText: "",
    messageId: `<${id}>`,
    sourceId: id,
    references: [],
    sentAt: new Date().toISOString(),
    attachments: [],
    truncated: true,
  };
}

async function readPart(
  client: ImapFlow,
  uid: number,
  part: MessageStructureObject | undefined,
  max: number,
): Promise<{ text?: string; cut: boolean }> {
  if (!part) return { cut: false };
  // A message with a single part is its part 1.
  const res = await client.download(String(uid), part.part ?? "1", { uid: true, maxBytes: max });
  if (!("content" in res) || !res.content) return { cut: true };
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.content as AsyncIterable<Uint8Array>) {
    if (size + chunk.length > max) {
      chunks.push(chunk.subarray(0, max - size));
      size = max;
      break;
    }
    chunks.push(chunk);
    size += chunk.length;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return {
    text: new TextDecoder().decode(all).replace(BODY_CONTROL, ""),
    cut: size >= max || Number(part.size) > max,
  };
}

async function readMessage(
  client: ImapFlow,
  m: FetchMessageObject,
  limits: MailLimits,
): Promise<Partial<EmailMessage>> {
  const head = m.source ?? new Uint8Array(0);
  // Known again after the server renumbers the mailbox: the start of a message (its headers) and its size do not
  // change. Not its Message-ID, which its sender chooses: a second message with a used one would be taken as filed.
  const sourceId = createHash("sha256").update(`${m.size ?? 0}\n`).update(head).digest("hex");
  const envelope = m.envelope ?? {};
  const parts = partsOf(m.bodyStructure);
  const text = await readPart(client, m.uid, parts.text, limits.textBytes);
  const html = await readPart(client, m.uid, parts.html, limits.htmlBytes);
  const received = m.internalDate ? new Date(m.internalDate) : new Date();
  return {
    from: addressesOf(envelope.from)[0] ?? addressesOf(envelope.sender)[0] ?? "desconocido@invalid",
    to: addressesOf(envelope.to),
    cc: addressesOf(envelope.cc),
    subject: line(envelope.subject, 998) || "(sin asunto)",
    bodyText: text.text ?? "",
    bodyHtml: html.text,
    messageId: line(envelope.messageId, 998) || `<${sourceId}@imap.invalid>`,
    sourceId,
    references: referencesOf(new TextDecoder("latin1").decode(head)),
    // When it arrived, not the date its sender wrote.
    sentAt: (Number.isNaN(received.getTime()) ? new Date() : received).toISOString(),
    attachments: parts.attachments,
    truncated: text.cut || html.cut,
  };
}

// ── Reading a mailbox ────────────────────────────────────────────────────────

/**
 * How far a mailbox has been read: every message up to `uid`, while `uidValidity` is the same. `failing` is the next
 * one when it could not be read, and how many syncs have tried.
 */
interface ImapState {
  uidValidity: string;
  uid: number;
  failing?: { uid: number; times: number };
}

/** Syncs that try a message before it is filed as unreadable: one message must not stop the mailbox for good. */
const TRIES = 3;

const stateOf = (v: unknown): ImapState | null => {
  const s = v as ImapState | null;
  return s && typeof s.uidValidity === "string" && Number.isSafeInteger(s.uid) ? s : null;
};

const QUERY = {
  uid: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
  source: { start: 0, maxLength: HEAD_BYTES },
} as const;

async function* readInbox(
  channel: EmailChannel,
  position: EmailSyncPosition,
  limits: MailLimits,
): AsyncGenerator<EmailSyncPage> {
  const { target, client, why } = await openImap(channel, limits, position.signal);
  try {
    const box = await client.mailboxOpen("INBOX", { readOnly: true });
    const uidValidity = String(box.uidValidity);
    const saved = stateOf(position.state);
    // The server renumbered the mailbox (or this is the first time): from `since`, and what is filed is known.
    const from = saved?.uidValidity === uidValidity ? saved.uid : null;
    const found = from === null
      ? await client.search({ since: position.since }, { uid: true })
      : !(box.uidNext <= from + 1)
      ? await client.search({ uid: `${from + 1}:*` }, { uid: true })
      : [];
    if (!Array.isArray(found)) throw new Error("search failed");
    // `n:*` answers the last message even when it is before `n`.
    const uids = found.filter((u) => u > (from ?? 0)).sort((a, b) => a - b);
    const failing = from === null ? undefined : saved?.failing;

    let messages: Partial<EmailMessage>[] = [];
    let read = from ?? (uids.length ? uids[0] - 1 : 0);
    for (const uid of uids) {
      if (failing?.uid === uid && failing.times >= TRIES) {
        messages.push(unreadable(uidValidity, uid));
      } else {
        try {
          const m = await client.fetchOne(String(uid), QUERY, { uid: true });
          // Gone since the search: there is nothing to file.
          if (m) messages.push(await readMessage(client, m, limits));
        } catch (e) {
          // Its turn comes again in the next sync, which starts here. Running out of time is not the message's fault.
          const times = (failing?.uid === uid ? failing.times : 0) +
            (position.signal.aborted ? 0 : 1);
          yield { messages, state: { uidValidity, uid: read, failing: { uid, times } } };
          throw e;
        }
      }
      read = uid;
      if (messages.length >= limits.pageSize) {
        yield { messages, state: { uidValidity, uid: read } };
        messages = [];
      }
    }
    // Up to the last number given when the mailbox was opened: what is before and was not found is not to be read.
    yield { messages, state: { uidValidity, uid: Math.max(read, (box.uidNext || 0) - 1) } };
  } catch (e) {
    throw failure("IMAP", target, position.signal.aborted ? { code: "ETIMEDOUT" } : why(e));
  } finally {
    // No LOGOUT to wait for: nothing was changed.
    client.close();
  }
}

// ── Sending ──────────────────────────────────────────────────────────────────

async function send(
  channel: EmailChannel,
  to: string[],
  subject: string,
  body: string,
  html: string | undefined,
  reply: EmailReply | undefined,
  limits: MailLimits,
): Promise<{ messageId: string; rejected?: string[] }> {
  if (!ADDRESS.test(channel.email)) {
    throw ZenithErrors.validationFailed("The email of the channel is not an address.");
  }
  const target = targetOf(channel, "smtp");
  const auth = loginOf(channel, "smtp");
  const domain = channel.email.split("@")[1];
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const { createTransport } = await asRequest(() => import("nodemailer"));
  const deliver = async (address: string) => {
    const transport = createTransport({
      host: address,
      port: target.port,
      secure: target.implicit,
      requireTLS: !target.implicit,
      tls: tlsOf(target, limits),
      auth: auth.accessToken === undefined ? auth : { type: "OAuth2" as const, ...auth },
      name: domain, // not the name of this machine
      connectionTimeout: limits.connectMs,
      greetingTimeout: limits.connectMs,
      socketTimeout: limits.idleMs,
      // The text is text: never a path or a URL to read.
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      return await transport.sendMail({
        messageId,
        from: { name: line(channel.name, 200), address: channel.email },
        to,
        subject: line(subject, 998),
        text: String(body ?? ""),
        ...(html ? { html: String(html) } : {}),
        ...(reply ? { inReplyTo: reply.inReplyTo, references: reply.references } : {}),
      });
    } finally {
      transport.close();
    }
  };
  try {
    const info = await firstAddress(target, deliver);
    const rejected = (info.rejected ?? []).map((r: any) => String(r?.address ?? r));
    return { messageId, ...(rejected.length ? { rejected } : {}) };
  } catch (e) {
    throw failure("SMTP", target, e);
  }
}

/** The adapter of the provider `imap`. `limits` (with the CA of a server that is not public) are for the tests. */
export function imapSmtpAdapter(limits: MailLimits = MAIL_LIMITS): EmailAdapterDef {
  const syncMessages = (channel: EmailChannel, position: EmailSyncPosition) =>
    readInbox(channel, position, limits);
  return {
    provider: "imap",
    syncMessages,
    async fetchMessages(channel, since) {
      const messages: Partial<EmailMessage>[] = [];
      const position = { state: null, since, signal: AbortSignal.timeout(120_000) };
      for await (const page of syncMessages(channel, position)) messages.push(...page.messages);
      return messages;
    },
    sendMessage: (channel, to, subject, body, html, reply) =>
      send(channel, to, subject, body, html, reply, limits),
  };
}
