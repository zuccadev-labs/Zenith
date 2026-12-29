/**
 * Text messages from Cloud Code (`sms` piece, off by default): `Zen.SMS.send({ to, text })`.
 *
 * Every message costs money, and sending them to expensive numbers is a known fraud (SMS pumping), so nothing goes out
 * without a limit:
 *
 * - **Per country:** only the prefixes in `sms.countries`, each with its messages per day. The longest prefix wins, so
 *   a cheap country can be open and an expensive range inside it closed (`"+1": 500, "+1876": 0`).
 * - **Per number:** 5 an hour and 10 a day, unless `sms.perNumber` says otherwise.
 *
 * The counts are in `_SmsUsage`, shared by every replica, with a hash instead of the number. They are taken before the
 * message goes to the provider and not given back if it fails: a retry loop is limited too. If the count cannot be
 * written, the message is not sent.
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { sha256Hex } from "../../core/crypto.ts";
import {
  type EnginePushSmsConfig,
  type HttpSmsConfig,
  type SmsProvider,
  smsProvider,
  type SmsProviderDeps,
  SmsProviderError,
  type TwilioConfig,
} from "./providers.ts";

export const SMS_USAGE_CLASS = "_SmsUsage";
/** Longest text: what Twilio takes (about ten billed parts). */
export const MAX_SMS_LENGTH = 1600;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** `sms` in the configuration. */
export interface SmsConfig {
  /** Twilio, an endpoint of your own, syncbin's engine-push, or an object with `send`. */
  readonly provider: TwilioConfig | HttpSmsConfig | EnginePushSmsConfig | SmsProvider;
  /** Messages a day (UTC) by calling prefix: `{ "+34": 500, "+1": 200, "+1876": 0 }`. Any other prefix is refused. */
  readonly countries: Readonly<Record<string, number>>;
  /** Messages one number gets: 5 an hour and 10 a day by default. */
  readonly perNumber?: { readonly hour?: number; readonly day?: number };
}

/** What `Zen.SMS.send` takes. */
export interface SmsDraft {
  /** E.164, with `+` and the country: `+34600000000`. Spaces, dots, hyphens and parentheses are ignored. */
  to: string;
  /** Up to 1600 characters. */
  text: string;
}

/** The `sms` capability, and `Zen.SMS`. */
export interface SmsApi {
  /**
   * Sends one message. Errors: 142 (number or text not valid, or a number that cannot receive it), 119 (a country that
   * is not open), 155 (a limit reached) and 100 (the provider did not take it).
   */
  send(draft: SmsDraft): Promise<{ id?: string }>;
}

interface Settings {
  appId: string;
  provider: SmsProvider;
  /** Longest prefix first. */
  countries: ReadonlyArray<readonly [prefix: string, perDay: number]>;
  hour: number;
  day: number;
}

/** Checks the configuration; throws, so the app does not boot without limits. */
export function smsSettings(
  config: SmsConfig | undefined,
  deps: SmsProviderDeps & { appId: string },
): Settings {
  if (!config) {
    throw new Error("sms: the piece is on (features.sms) but there is no `sms` configuration.");
  }
  const whole = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;
  const countries = Object.entries(config.countries ?? {});
  for (const [prefix, perDay] of countries) {
    if (!/^\+[1-9]\d{0,9}$/.test(prefix) || !whole(perDay)) {
      throw new Error(
        `sms.countries: ${
          JSON.stringify(prefix)
        } must be a prefix (+34) with its messages per day.`,
      );
    }
  }
  if (!countries.some(([, n]) => n > 0)) {
    throw new Error(
      'sms.countries: open at least one country, with its messages per day ({ "+34": 500 }).',
    );
  }
  const { hour = 5, day = 10 } = config.perNumber ?? {};
  if (!whole(hour) || !whole(day)) {
    throw new Error("sms.perNumber: hour and day are whole numbers.");
  }
  return {
    appId: deps.appId,
    provider: smsProvider(config.provider, deps),
    countries: countries.sort(([a], [b]) => b.length - a.length),
    hour,
    day,
  };
}

/**
 * @barrits-trait ZenithSms
 * @barrits-summary ZenithSms
 * @barrits-provides sms
 * @barrits-consumes db
 * @barrits-state smsSettings
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const SmsTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithSms",
  provides: ["sms"],
  consumes: ["db"],
  tags: ["uses:runtime-features"],
  state: ["smsSettings"],
  runtimes: ["deno"],
  summary: "Text messages from Cloud Code (Twilio or HTTP), limited per number and per country.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    let settings: Settings | null = null;
    let indexed: Promise<void> | undefined;

    /** Counts one in the current window of `key`; false, without counting, when `max` were already. */
    const take = async (key: string, max: number, windowMs: number): Promise<boolean> => {
      if (max < 1) return false;
      const start = Math.floor(Date.now() / windowMs) * windowMs;
      const objectId = (await sha256Hex(`sms\0${key}\0${windowMs}\0${start}`)).slice(0, 32);
      const add = () =>
        db.updateIf(SMS_USAGE_CLASS, objectId, { n: { $lte: max - 1 } }, {
          n: { __op: "Increment", amount: 1 },
        });
      if (await add()) return true;
      if (!await db.read(SMS_USAGE_CLASS, objectId)) {
        try {
          await db.create(SMS_USAGE_CLASS, {
            objectId,
            n: 1,
            expiresAt: { __type: "Date", iso: new Date(start + 2 * windowMs).toISOString() },
          });
          return true;
        } catch (e) {
          if (!await db.read(SMS_USAGE_CLASS, objectId)) throw e;
        }
      }
      // The row is there: full, or opened by another request since the first try. Only the update tells.
      return await add();
    };

    const send = async (draft: SmsDraft): Promise<{ id?: string }> => {
      const features = deps.traits["runtime-features"];
      if (!settings || (features?.isEnabled && !features.isEnabled("sms"))) {
        throw new Error("Zen.SMS: the sms piece is off.");
      }
      const s = settings;
      const to = typeof draft?.to === "string" ? draft.to.replace(/[\s().-]/g, "") : "";
      if (!/^\+[1-9]\d{6,14}$/.test(to)) {
        throw ZenithErrors.validationFailed(
          "to: a phone number with + and its country (+34600000000).",
        );
      }
      const text = typeof draft.text === "string" ? draft.text : "";
      if (!text.trim() || text.length > MAX_SMS_LENGTH) {
        throw ZenithErrors.validationFailed(`text: 1 to ${MAX_SMS_LENGTH} characters.`);
      }
      const [prefix, perDay] = s.countries.find(([p]) => to.startsWith(p)) ?? ["", 0];
      if (!perDay) {
        throw new ZenithError(
          ZenithErrorCode.OPERATION_FORBIDDEN,
          "SMS to this country are not open.",
          403,
        );
      }
      indexed ??= ensureIndexes(db, "sms", [
        [SMS_USAGE_CLASS, { expiresAt: 1 }, { expireAfterSeconds: 0 }],
      ]);
      const limited = (why: string) =>
        new ZenithError(ZenithErrorCode.REQUEST_LIMIT_EXCEEDED, why, 429);
      // The number first: one number over its limit does not use up its country's.
      const number = `${s.appId}\0to\0${to}`;
      if (!await take(number, s.hour, HOUR) || !await take(number, s.day, DAY)) {
        throw limited("Too many messages to this number; try again later.");
      }
      if (!await take(`${s.appId}\0country\0${prefix}`, perDay, DAY)) {
        console.warn(`[sms] ${prefix}: the day's ${perDay} messages are used up.`);
        throw limited("No more messages can be sent today.");
      }
      try {
        return await s.provider.send({ to, text });
      } catch (e) {
        if (!(e instanceof SmsProviderError)) {
          console.error(`[sms] ${s.provider.name} failed: ${(e as Error)?.name}`);
        }
        if (e instanceof SmsProviderError && e.kind === "recipient") {
          throw ZenithErrors.validationFailed(e.message);
        }
        throw new ZenithError(
          ZenithErrorCode.CONNECTION_FAILED,
          e instanceof SmsProviderError ? e.message : "The SMS provider did not take the message.",
          502,
          e instanceof SmsProviderError && e.kind === "unknown"
            ? { reason: "unknown_outcome" }
            : undefined,
        );
      }
    };

    return {
      sms: {
        /** Reads `sms` from the configuration (createZenithApp, at boot); throws if it is invalid. */
        configure: (config: SmsConfig | undefined, d: SmsProviderDeps & { appId: string }) => {
          settings = smsSettings(config, d);
        },
        send,
      },
    };
  },
});
