/**
 * @module @zenith/traits/sms/providers
 *
 * Who delivers the messages of the `sms` piece: Twilio, an HTTP endpoint of the project's own, syncbin's engine-push, or
 * an object with `name` and `send`. Credentials are read from the environment, by the name the configuration gives.
 */
import { toBase64 } from "../../core/crypto.ts";
import { type OutboundPolicy, outboundRequest } from "../../security/outbound-http.ts";
import { type EnginePushClient, EnginePushError } from "../push/engine-push-client.ts";

/** One message, already checked. */
export interface SmsMessage {
  /** E.164: `+34600000000`. */
  to: string;
  text: string;
}

/** Why a provider did not take a message. Its text can reach a client: never the number, nor a credential. */
export class SmsProviderError extends Error {
  override name = "SmsProviderError";
  constructor(
    message: string,
    /** `recipient`: this number cannot get it. `unknown`: it may have been sent. `provider`: anything else. */
    readonly kind: "recipient" | "provider" | "unknown" = "provider",
  ) {
    super(message);
  }
}

/** A service that sends SMS. */
export interface SmsProvider {
  readonly name: string;
  /** Hands the message over; throws `SmsProviderError` when it was not taken. */
  send(message: SmsMessage): Promise<{ id?: string }>;
}

/** Twilio's Messages API. */
export interface TwilioConfig {
  readonly type: "twilio";
  /** `AC…` */
  readonly accountSid: string;
  /** A number of the account (`+1…`) or an alphanumeric sender; or, instead, a messaging service. */
  readonly from?: string;
  /** `MG…` */
  readonly messagingServiceSid?: string;
  /** An API key (`SK…`) to sign in with instead of the account; `secretEnv` is then its secret. */
  readonly apiKeySid?: string;
  /** The environment variable with the auth token, or the API key's secret (default `TWILIO_AUTH_TOKEN`). */
  readonly secretEnv?: string;
}

/** An endpoint of the project's own: `POST url` with `{to, text}`. Any 2xx is a message taken. */
export interface HttpSmsConfig {
  readonly type: "http";
  readonly url: string;
  /** The environment variable with the whole `Authorization` header (`Bearer …`), if the endpoint wants one. */
  readonly authorizationEnv?: string;
}

/**
 * syncbin's engine-push 0.1.9 or later, at the socket of `enginePush`: the service and its credential are in the engine's
 * configuration (`sms`), which has limits of its own besides the ones of this piece.
 */
export interface EnginePushSmsConfig {
  readonly type: "engine-push";
}

/** What a provider is built with. */
export interface SmsProviderDeps {
  /** engine-push's client, and whose limit the messages count in. */
  push?: { client: Pick<EnginePushClient, "call">; scope: string };
  env?: (name: string) => string | undefined;
  /** Which destinations the HTTP provider may reach (`webhookOutboundPolicy`). */
  policy?: OutboundPolicy;
  /** For tests: Twilio's address and policy. */
  twilio?: { base: string; policy: OutboundPolicy };
}

const TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 64 * 1024;

/** Twilio's codes about the recipient: not a valid number, not reachable, or it answered STOP. */
const TWILIO_RECIPIENT = new Set([21211, 21214, 21217, 21610, 21612, 21614]);

/** POSTs through the SSRF guard; the answer's JSON, or null. A failure never carries the URL or the body. */
async function post(
  url: string,
  headers: Record<string, string>,
  body: string,
  policy: OutboundPolicy,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  let answer;
  try {
    answer = await outboundRequest(url, { method: "POST", headers, body }, {
      ...policy,
      timeoutMs: TIMEOUT_MS,
      maxResponseBytes: MAX_ANSWER_BYTES,
    });
  } catch (e) {
    console.warn(`[sms] the provider could not be reached: ${(e as Error)?.name}`);
    throw new SmsProviderError("The SMS provider could not be reached.");
  }
  let json: unknown = null;
  try {
    json = JSON.parse(new TextDecoder().decode(answer.body));
  } catch { /* not JSON */ }
  return {
    status: answer.status,
    json: json && typeof json === "object" ? json as Record<string, unknown> : null,
  };
}

const id = (v: unknown) => typeof v === "string" && v ? { id: v.slice(0, 200) } : {};

function twilio(c: TwilioConfig, deps: SmsProviderDeps, env: (n: string) => string): SmsProvider {
  if (!/^AC[0-9a-fA-F]{32}$/.test(c.accountSid ?? "")) {
    throw new Error("sms.provider.accountSid: the account's SID (AC…).");
  }
  if (c.apiKeySid !== undefined && !/^SK[0-9a-fA-F]{32}$/.test(c.apiKeySid)) {
    throw new Error("sms.provider.apiKeySid: the API key's SID (SK…).");
  }
  if (!c.from === !c.messagingServiceSid) {
    throw new Error("sms.provider: one of `from` or `messagingServiceSid`.");
  }
  const secret = env(c.secretEnv ?? "TWILIO_AUTH_TOKEN");
  const auth = toBase64(new TextEncoder().encode(`${c.apiKeySid ?? c.accountSid}:${secret}`));
  const base = deps.twilio?.base ?? "https://api.twilio.com";
  return {
    name: "twilio",
    async send({ to, text }) {
      const { status, json } = await post(
        `${base}/2010-04-01/Accounts/${c.accountSid}/Messages.json`,
        { authorization: `Basic ${auth}`, "content-type": "application/x-www-form-urlencoded" },
        new URLSearchParams({
          To: to,
          Body: text,
          ...(c.messagingServiceSid
            ? { MessagingServiceSid: c.messagingServiceSid }
            : { From: c.from! }),
        }).toString(),
        deps.twilio?.policy ?? {},
      );
      if (status >= 200 && status < 300) return id(json?.sid);
      const code = Number(json?.code);
      console.warn(`[sms] twilio refused a message: HTTP ${status}, code ${code || "none"}`);
      if (TWILIO_RECIPIENT.has(code)) {
        throw new SmsProviderError("This number cannot receive the message.", "recipient");
      }
      throw new SmsProviderError("The SMS provider did not take the message.");
    },
  };
}

function http(c: HttpSmsConfig, deps: SmsProviderDeps, env: (n: string) => string): SmsProvider {
  if (!URL.canParse(c.url)) throw new Error("sms.provider.url: an absolute URL.");
  const authorization = c.authorizationEnv ? env(c.authorizationEnv) : undefined;
  return {
    name: "http",
    async send(message) {
      const { status, json } = await post(
        c.url,
        { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
        JSON.stringify({ to: message.to, text: message.text }),
        deps.policy ?? {},
      );
      if (status >= 200 && status < 300) return id(json?.id);
      console.warn(`[sms] the endpoint refused a message: HTTP ${status}`);
      throw new SmsProviderError("The SMS provider did not take the message.");
    },
  };
}

function enginePush({ push }: SmsProviderDeps): SmsProvider {
  if (!push) throw new Error("sms.provider: engine-push is off (enginePush.enabled).");
  return {
    name: "engine-push",
    async send({ to, text }) {
      try {
        return id(
          (await push.client.call<{ id?: string }>("sms/send", { to, text, scope: push.scope })).id,
        );
      } catch (e) {
        const { code, message } = e instanceof EnginePushError
          ? e
          : { code: "error", message: (e as Error)?.name };
        // The code, and the word the engine's text starts with. It carries neither the number nor the text.
        const word = /^[a-z_]+: ([a-z_]+)\b/.exec(message)?.[1];
        console.warn(
          `[sms] engine-push did not take a message: ${code}${word ? ` (${word})` : ""}`,
        );
        if (code === "bad_recipient") {
          throw new SmsProviderError("This number cannot receive the message.", "recipient");
        }
        // Cut after asking: by the service, or by the engine itself.
        if (word === "unknown_outcome" || /no answer to|closed the connection/.test(message)) {
          throw new SmsProviderError(
            "The message may have been sent: do not send it again.",
            "unknown",
          );
        }
        throw new SmsProviderError("The SMS provider did not take the message.");
      }
    },
  };
}

/** The provider of the configuration; throws when it is not valid or its credential is missing. */
export function smsProvider(
  config: TwilioConfig | HttpSmsConfig | EnginePushSmsConfig | SmsProvider,
  deps: SmsProviderDeps = {},
): SmsProvider {
  if (typeof (config as SmsProvider)?.send === "function") return config as SmsProvider;
  const read = deps.env ?? ((n: string) => Deno.env.get(n));
  const env = (name: string) => {
    const v = read(name)?.trim();
    if (!v) throw new Error(`sms.provider: set ${name} in the environment.`);
    return v;
  };
  const c = config as TwilioConfig | HttpSmsConfig | EnginePushSmsConfig | undefined;
  if (c?.type === "twilio") return twilio(c, deps, env);
  if (c?.type === "http") return http(c, deps, env);
  if (c?.type === "engine-push") return enginePush(deps);
  throw new Error(
    "sms.provider: { type: twilio | http | engine-push, … } or an object with send().",
  );
}
