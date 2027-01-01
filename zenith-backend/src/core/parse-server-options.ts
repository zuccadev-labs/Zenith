/**
 * The options of Parse Server that Zenith does not read, with what does the same here. A `zen.config.ts` made from a
 * Parse Server configuration would otherwise lose them in silence, the ones that protect it included.
 */

const IN_ENGINE_AUTH = "engine-auth decides it, in its config.json: ";
const VERIFY = IN_ENGINE_AUTH + "emailVerification.mode (required or grace).";
const KEYS = "clients send no key; a service uses an API key with scopes (POST /zen/api-keys).";
const FILES = "use files (maxBytes, allowedTypes, publicRead, allowAnonymous).";
const MASTER_IPS =
  "the master key only works from this machine; over the network, use API keys with a list of addresses.";

/** Option of Parse Server to its equivalent, as the end of a sentence in the log. */
const EQUIVALENT: Readonly<Record<string, string>> = {
  masterKeyIps: MASTER_IPS,
  readOnlyMasterKeyIps: MASTER_IPS,
  maintenanceKey: "there is none: the master key already has that access.",
  maintenanceKeyIps: "there is no maintenanceKey.",
  javascriptKey: KEYS,
  clientKey: KEYS,
  restAPIKey: KEYS,
  dotNetKey: KEYS,
  accountLockout:
    "engine-auth stops an account for 15 minutes after 10 failed sign-ins; it cannot be changed.",
  passwordPolicy:
    "only the length: passwordMinLength, in engine-auth's config.json and in engineAuth.",
  verifyUserEmails: VERIFY,
  preventLoginWithUnverifiedEmail: VERIFY,
  preventSignupWithUnverifiedEmail: VERIFY,
  auth: "list the providers in engineAuth.social.providers, and configure them in engine-auth.",
  enableAnonymousUsers: "there are no anonymous users.",
  sessionLength: "use engineAuth.sessionLength.",
  extendSessionOnUse: "sessions are not extended: see engineAuth.sessionLength.",
  expireInactiveSessions: "sessions always expire.",
  revokeSessionOnPasswordReset: "a password reset always ends the sessions.",
  enforcePrivateUsers: "users are always private.",
  protectedFields: "use protectedFields in the permissions (CLP) of each class.",
  userSensitiveFields: "use protectedFields in the permissions (CLP) of _User.",
  requestKeywordDenylist: "there is no list: refuse keys in a beforeSave.",
  requestComplexity: "the limits of a query are fixed; maxLimit caps its results.",
  routeAllowList: "there is none: turn off the pieces you do not use, in features.",
  trustProxy: "use trustedProxies, with the address of the proxy.",
  allowOrigin: "every origin may call, without cookies; see engineAuth.cookieSessions.",
  idempotencyOptions: "use idempotency.",
  fileUpload: FILES,
  maxUploadSize: "use files.maxBytes, in bytes.",
  filesAdapter: "use the ZENITH_FILES_S3_* variables.",
  encryptionKey: "files are not encrypted by Zenith: encrypt the disk or the bucket.",
  emailAdapter: "use email and accountLinks.",
  cacheAdapter: "use cacheURI.",
  push: "turn on features.push and configure enginePush.",
  cloud: "use cloudCodePath.",
  schema: "declare the classes with Zen.Cloud.defineSchema.",
  defaultLimit: "a query without limit brings 100.",
  collectionPrefix: "there is none: the database of an app holds only its classes.",
};

/** One line per option of `config` that is Parse Server's and does nothing here. */
export function parseOptionWarnings(config: object): string[] {
  const given = config as Record<string, unknown>;
  const out = Object.keys(EQUIVALENT).filter((k) => given[k] !== undefined).map((k) => [
    k,
    EQUIVALENT[k],
  ]);
  if (Array.isArray(given.rateLimit)) {
    out.push([
      "rateLimit as a list",
      "set rateLimit in the validator of each function or trigger.",
    ]);
  }
  return out.map(([k, what]) =>
    `[ZenithBoot] ${k} is an option of Parse Server that Zenith does NOT read: ${what}`
  );
}
