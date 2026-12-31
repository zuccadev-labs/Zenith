/**
 * The credentials a user writes on an email or calendar channel, encrypted at rest (AES-256-GCM, `core/crypto.ts`)
 * with `ZENITH_CHANNEL_SECRETS_KEY` and bound to the class and id of their channel: copied to another one, they do
 * not open. Only the adapter gets them in clear.
 *
 * - Production without the key does not store credentials (503). Development stores them as they come, with a warning.
 * - Credentials stored before the key was set keep working. They are encrypted when the engine starts, and whenever
 *   the channel is used. So are the ones of the key before (`ZENITH_CHANNEL_SECRETS_KEY_PREVIOUS`), with the new one.
 */
import { isSealed, previousKey, seal, unsealEither } from "../../core/crypto.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { productionMode } from "../../core/pipeline.ts";

export const CHANNEL_SECRETS_KEY_ENV = "ZENITH_CHANNEL_SECRETS_KEY";
const MIN_LENGTH = 32;
const PAGE = 200;

type Doc = Record<string, any>;

export interface ChannelCredentials {
  /** `credentials` as they are stored in the channel `objectId`. */
  protect(objectId: string, credentials: unknown): Promise<unknown>;
  /** The channel as its adapter gets it, with the credentials in clear. */
  open<T extends Doc>(channel: T): Promise<T>;
  /** The key, to seal something else of the channels; 503 without it. */
  secret(): string;
  /** `message` without any value of the credentials: adapters quote them in their errors. */
  redact(channel: Doc, message: string): string;
  /** Encrypts the credentials stored in clear or with the key before. Returns how many. Without the key it does nothing. */
  sealStored(): Promise<number>;
}

function fromEnv(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

const sealedValue = (v: unknown): v is string => typeof v === "string" && isSealed(v);

/** Every string and number inside `v`. */
function* leaves(v: unknown): Generator<string> {
  if (typeof v === "string" || typeof v === "number") yield String(v);
  else if (v && typeof v === "object") { for (const x of Object.values(v)) yield* leaves(x); }
}

export function channelCredentials(
  db: any,
  className: string,
  options: {
    env?: (name: string) => string | undefined;
    production?: boolean;
    /** The last step of `open`: what the adapter gets, and how to keep new credentials (`channel-oauth.ts`). */
    access?: <T extends Doc>(
      channel: T,
      save: (credentials: any) => Promise<unknown>,
    ) => Promise<T>;
  } = {},
): ChannelCredentials {
  const env = options.env ?? fromEnv;
  const context = (objectId: string) => `${className}:${objectId}`;
  let warned = false;

  const warnPlain = () => {
    if (warned) return;
    warned = true;
    console.warn(
      `[${className}] ${CHANNEL_SECRETS_KEY_ENV} is not set: credentials are stored unencrypted.`,
    );
  };
  const refuse = (message: string) =>
    new ZenithError(ZenithErrorCode.NOT_INITIALIZED, message, 503);
  const key = (): string | undefined => {
    const k = env(CHANNEL_SECRETS_KEY_ENV)?.trim();
    if (!k) return undefined;
    if (k.length < MIN_LENGTH) {
      throw refuse(`${CHANNEL_SECRETS_KEY_ENV} needs ${MIN_LENGTH} characters or more.`);
    }
    return k;
  };
  const sealWith = (k: string, objectId: string, credentials: unknown) =>
    seal(k, JSON.stringify(credentials), context(objectId));
  /** Only over the value that was read: a write made meanwhile stays. */
  const sealRow = async (k: string, row: Doc) =>
    await db.updateIf(className, row.objectId, { credentials: row.credentials }, {
      credentials: await sealWith(k, row.objectId, row.credentials),
    });

  /** Seals with the key of now what the key before had sealed; undefined when somebody else wrote meanwhile. */
  const renew = async (k: string, row: Doc, clear: string): Promise<string | undefined> => {
    const credentials = await seal(k, clear, context(row.objectId));
    const done = await db.updateIf(className, row.objectId, { credentials: row.credentials }, {
      credentials,
    });
    return done ? credentials : undefined;
  };

  const access = <T extends Doc>(channel: T, stored: unknown): Promise<T> | T =>
    options.access?.(
      channel,
      async (next) =>
        await db.updateIf(className, channel.objectId, { credentials: stored }, {
          credentials: await protect(channel.objectId, next),
        }),
    ) ?? channel;

  const protect: ChannelCredentials["protect"] = async (objectId, credentials) => {
    if (credentials === undefined || credentials === null) return credentials;
    const k = key();
    if (k) return await sealWith(k, objectId, credentials);
    if (options.production ?? productionMode()) {
      throw refuse(
        `${CHANNEL_SECRETS_KEY_ENV} is not set: credentials are not stored unencrypted in production.`,
      );
    }
    warnPlain();
    return credentials;
  };

  return {
    protect,
    secret() {
      const k = key();
      if (!k) throw refuse(`${CHANNEL_SECRETS_KEY_ENV} is not set.`);
      return k;
    },
    async open(channel) {
      const stored = channel.credentials;
      if (stored === undefined || stored === null) return channel;
      const k = key();
      if (!sealedValue(stored)) {
        if (k) await sealRow(k, channel);
        else warnPlain();
        return channel;
      }
      if (!k) {
        throw refuse(
          `The credentials are encrypted and ${CHANNEL_SECRETS_KEY_ENV} is not set.`,
        );
      }
      let clear: string;
      let now: string = stored;
      try {
        const opened = await unsealEither(
          k,
          previousKey(CHANNEL_SECRETS_KEY_ENV, env),
          stored,
          context(channel.objectId),
        );
        clear = opened.text;
        if (opened.old) now = await renew(k, channel, clear) ?? stored;
      } catch {
        throw refuse(
          `The credentials do not open with this ${CHANNEL_SECRETS_KEY_ENV}: set the key they were saved with, or save them again.`,
        );
      }
      return await access({ ...channel, credentials: JSON.parse(clear) }, now);
    },
    redact(channel, message) {
      let out = message;
      const secrets = [...leaves(channel.credentials)].filter((s) => s.length >= 4);
      for (const s of secrets.sort((a, b) => b.length - a.length)) out = out.replaceAll(s, "***");
      return out;
    },
    async sealStored() {
      const k = key();
      if (!k) return 0;
      const before = previousKey(CHANNEL_SECRETS_KEY_ENV, env);
      let sealed = 0;
      for (let skip = 0;; skip += PAGE) {
        const page: Doc[] = await db.find(className, { credentials: { $exists: true } }, {
          limit: PAGE,
          skip,
          order: "objectId",
        });
        for (const row of page) {
          const c = row.credentials;
          if (c === null) continue;
          if (!sealedValue(c)) {
            if (await sealRow(k, row)) sealed++;
          } else if (before) {
            const opened = await unsealEither(k, before, c, context(row.objectId)).catch(() =>
              null
            );
            if (opened?.old && await renew(k, row, opened.text)) sealed++;
          }
        }
        if (page.length < PAGE) {
          if (sealed) {
            console.log(
              `[${className}] ${sealed} credential(s) encrypted with ${CHANNEL_SECRETS_KEY_ENV}.`,
            );
          }
          return sealed;
        }
      }
    },
  };
}
