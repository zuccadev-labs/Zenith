/**
 * The mail provider `imap` through syncbin's engine-mail (`channelEngines.mail`), instead of `imap-smtp.adapter.ts`. The
 * engine resolves the host itself and reaches only public addresses and the ports of mail, always with TLS; a host the
 * operator wrote (`hostsTrusted`) may be any. It keeps nothing: the account goes with each call.
 *
 * Its `id` of a message is our `sourceId`, so a mailbox may change of adapter without filing anything twice.
 */
import { type ZenithError, ZenithErrors } from "../../core/errors.ts";
import {
  callEngine,
  type ChannelEngine,
  type ChannelEngineConfig,
  engineCode,
} from "../rest/channel-engines.ts";
import type {
  EmailAdapterDef,
  EmailChannel,
  EmailMessage,
  EmailSyncPage,
  EmailSyncPosition,
} from "./email.sync.trait.ts";
import { loginOf, MAIL_LIMITS, targetOf } from "./imap-smtp.adapter.ts";

/** Seconds one call may take. */
const READ_SECONDS = 60;
const SEND_SECONDS = 60;
const MAX_REFERENCES = 20;

interface EngineMessage {
  id: string;
  from: { address: string } | null;
  to: Array<{ address: string }>;
  cc: Array<{ address: string }>;
  subject: string;
  text: string;
  html: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  receivedAt: string | null;
  attachments: Array<{ name: string | null; size: number; mime: string }>;
  truncated: boolean;
  unreadable: boolean;
}

interface EnginePage {
  messages: EngineMessage[];
  cursor: string;
  more: boolean;
  stopped: { code: string } | null;
}

/** The account as the engine takes it, with only the server this call needs. */
function connectionOf(channel: EmailChannel, kind: "imap" | "smtp", ca?: string) {
  const target = targetOf(channel, kind);
  const login = loginOf(channel, kind);
  const host = target.host.includes(":") ? `[${target.host}]` : target.host;
  const origin = `${kind}${target.implicit ? "s" : ""}://${host}:${target.port}`;
  return {
    where: `${kind.toUpperCase()} ${target.host}:${target.port}`,
    connection: {
      service: "imap",
      address: channel.email,
      user: login.user,
      ...(login.accessToken === undefined
        ? { password: login.pass }
        : { token: login.accessToken }),
      [kind]: origin,
      ...(channel.hostsTrusted === true ? { allowHosts: [origin] } : {}),
      ...(ca ? { ca } : {}),
    },
  };
}

/** What failed, for the owner of the channel: our own words, from the engine's code. */
function failure(where: string, code: string, detail = ""): ZenithError {
  const say = (what: string) => ZenithErrors.providerFailed(`${where}: ${what}`);
  switch (code) {
    case "bad_key":
    case "token_expired":
      return say("the server did not accept the user, or its password or permission.");
    case "blocked_address":
      return say("the address is not public, or its port is not one of mail.");
    case "unsupported":
      return say(
        "the server does not offer TLS or a way to sign in, and without it nothing is sent.",
      );
    case "timeout":
      return say("the server did not answer in time.");
    case "rate_limited":
    case "quota_exceeded":
      return say("the server asks to wait: too many requests, or no space left.");
    case "request_refused":
      return say("the server did not take the message.");
    case "unknown_outcome":
      return say("the connection was cut while sending: the message may have been sent.");
    case "bad_certificate": // after 0.1.0; before, in the text of the next one
    case "upstream_unavailable":
      return /certificate/.test(detail)
        ? say("the certificate is not valid for this host, so nothing was sent to it.")
        : say("the connection failed.");
    default:
      return say(`the connection failed${code ? ` (${code})` : ""}.`);
  }
}

function messageOf(m: EngineMessage): Partial<EmailMessage> {
  const references = [...new Set([...m.references, ...(m.inReplyTo ? [m.inReplyTo] : [])])];
  return {
    from: m.from?.address || "desconocido@invalid",
    to: m.to.map((a) => a.address),
    cc: m.cc.map((a) => a.address),
    subject: m.subject || (m.unreadable ? "(correo que no se ha podido leer)" : "(sin asunto)"),
    bodyText: m.text,
    bodyHtml: m.html ?? undefined,
    messageId: m.messageId || `<${m.id}@imap.invalid>`,
    sourceId: m.id,
    references: references.slice(-MAX_REFERENCES),
    sentAt: new Date(m.receivedAt ?? Date.now()).toISOString(),
    attachments: m.attachments.map((a) => ({
      name: a.name || "adjunto",
      size: a.size,
      mimeType: a.mime,
      url: "",
    })),
    truncated: m.truncated || m.unreadable,
  };
}

/** The adapter of `imap` over the engine's library. */
export function engineMailAdapter(
  engine: ChannelEngine,
  { ca }: ChannelEngineConfig = {},
): EmailAdapterDef {
  async function* syncMessages(
    channel: EmailChannel,
    position: EmailSyncPosition,
  ): AsyncGenerator<EmailSyncPage> {
    const { where, connection } = connectionOf(channel, "imap", ca);
    // The state of our own adapter has no cursor: it is read from `since`, and what is filed is known.
    let cursor = (position.state as { cursor?: unknown } | null)?.cursor;
    for (let more = true; more;) {
      let page: EnginePage;
      try {
        page = await callEngine<EnginePage>(engine, "sync", {
          connection,
          ...(typeof cursor === "string" ? { cursor } : {}),
          since: position.since.toISOString(),
          limit: MAIL_LIMITS.pageSize,
          timeoutSeconds: READ_SECONDS,
        }, position.signal);
      } catch (e) {
        if (position.signal.aborted) throw failure(where, "timeout");
        throw failure(where, engineCode(e), (e as Error).message);
      }
      cursor = page.cursor;
      yield { messages: page.messages.map(messageOf), state: { cursor } };
      // One it could not read. The cursor counts the tries, and it is filed as unreadable after three.
      if (page.stopped) throw failure(where, page.stopped.code);
      more = page.more;
    }
  }
  return {
    provider: "imap",
    syncMessages,
    async fetchMessages(channel, since) {
      const messages: Partial<EmailMessage>[] = [];
      const position = { state: null, since, signal: AbortSignal.timeout(120_000) };
      for await (const page of syncMessages(channel, position)) messages.push(...page.messages);
      return messages;
    },
    async sendMessage(channel, to, subject, body, html, reply) {
      const { where, connection } = connectionOf(channel, "smtp", ca);
      try {
        const sent = await callEngine<{ messageId: string; rejected: string[] }>(engine, "send", {
          connection,
          name: channel.name,
          to,
          subject,
          text: String(body ?? ""),
          ...(html ? { html: String(html) } : {}),
          ...(reply ? { inReplyTo: reply.inReplyTo, references: reply.references } : {}),
          timeoutSeconds: SEND_SECONDS,
        });
        return {
          messageId: sent.messageId,
          ...(sent.rejected.length ? { rejected: sent.rejected } : {}),
        };
      } catch (e) {
        throw failure(where, engineCode(e), (e as Error).message);
      }
    },
  };
}
