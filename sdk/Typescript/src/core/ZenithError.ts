export enum ZenithErrorCode {
  // Parse Standard API Issues (100 - 199)
  INTERNAL_SERVER_ERROR      = 1,
  CONNECTION_FAILED          = 100,
  OBJECT_NOT_FOUND           = 101,
  INVALID_QUERY              = 102,
  INVALID_CLASS_NAME         = 103,
  MISSING_OBJECT_ID          = 104,
  INVALID_KEY_NAME           = 105,
  INVALID_POINTER            = 106,
  INVALID_JSON               = 107,
  COMMAND_UNAVAILABLE        = 108,
  NOT_INITIALIZED            = 109,
  INCORRECT_TYPE             = 111,
  INVALID_CHANNEL_NAME       = 112,
  PUSH_MISCONFIGURED         = 115,
  OBJECT_TOO_LARGE           = 116,
  INVALID_LIMIT_ERROR        = 117,
  INVALID_SKIP_ERROR         = 118,
  OPERATION_FORBIDDEN        = 119,
  CACHE_MISS                 = 120,
  INVALID_NESTED_KEY         = 121,
  INVALID_FILE_NAME          = 122,
  INVALID_ACL                = 123,
  TIMEOUT                    = 124,
  INVALID_EMAIL_ADDRESS      = 125,
  FILE_SAVE_ERROR            = 130,
  DUPLICATE_VALUE            = 137,
  INVALID_ROLE_NAME          = 139,
  EXCEEDED_COLLECTION_QUOTA  = 140,
  SCRIPT_FAILED              = 141,
  VALIDATION_ERROR           = 142,
  WEBHOOK_ERROR              = 143,
  INVALID_IMAGE_DATA         = 150,
  UNSAVED_FILE_ERROR         = 151,
  INVALID_PUSH_TIME_ERROR    = 152,
  FILE_DELETE_ERROR          = 153,
  REQUEST_LIMIT_EXCEEDED     = 155, // Also RATE_LIMIT_EXCEEDED
  DUPLICATE_REQUEST          = 159,
  INVALID_EVENT_NAME         = 160,
  CLASS_NOT_EMPTY            = 255,

  // Parse Standard Auth Issues (200 - 299)
  USERNAME_MISSING           = 200,
  PASSWORD_MISSING           = 201,
  USERNAME_TAKEN             = 202,
  EMAIL_TAKEN                = 203,
  MISSING_EMAIL              = 204,
  AUTH_DATA_ERROR            = 205,
  SESSION_MISSING            = 206,
  MUST_CREATE_USER           = 207,
  ACCOUNT_ALREADY_LINKED     = 208,
  INVALID_SESSION_TOKEN      = 209,
  MFA_REQUIRED               = 210,
  ACCOUNT_LOCKED             = 211,
  UNAUTHORIZED               = 212,

  // ─── Zenith Custom Extensions ───

  // Zenith WebSockets & LiveQuery (300 - 349)
  LIVEQUERY_SOCKET_CLOSED       = 300,
  LIVEQUERY_SUBSCRIPTION_ERROR  = 301,
  LIVEQUERY_UNAUTHORIZED        = 302,
  LIVEQUERY_QUOTA_EXCEEDED      = 303,

  // Zenith Media & Streaming (350 - 399)
  STREAM_NOT_FOUND              = 350,
  STREAM_CODEC_UNSUPPORTED      = 351,
  STREAM_QUOTA_EXCEEDED         = 352,
  RECORDING_FAILED              = 353,
  SFRAME_KEY_NEGOTIATION_FAILED = 354,
  MEDIA_UNAUTHORIZED            = 355,

  // Zenith Enterprise & LDAP (400 - 449)
  LDAP_CONNECTION_FAILED        = 400,
  LDAP_BIND_FAILED              = 401,
  LDAP_USER_NOT_FOUND           = 402,
  OAUTH_PROVIDER_UNAVAILABLE    = 403,

  // Zenith Abuse protection (450 - 499)
  /** A CAPTCHA answer is missing, not valid or could not be checked: `error.data.reason` says which. */
  CAPTCHA_FAILED                = 450,

  // Zenith Barrits Trait Engine (500 - 599)
  TRAIT_CONTRACT_VIOLATION      = 500,
  TRAIT_CONFLICT                = 501,
  MISSING_PROVIDER              = 502,

  // Zenith data (650 - 699)
  OBJECT_CHANGED                = 650,
}

export class ZenithError extends Error {
  public code: number;
  /**
   * The other fields of the server's error answer besides `code` and `error`, when it sent any (for example
   * `mfaSetupRequired` on a 210). `undefined` otherwise.
   */
  public data?: Record<string, any>;
  /** The HTTP status of the server's answer; `undefined` when the error did not come from one. */
  public status?: number;

  constructor(code: number, message: string, data?: Record<string, any>) {
    super(message);
    this.name = 'ZenithError';
    this.code = code;
    if (data && Object.keys(data).length > 0) this.data = data;
    Object.setPrototypeOf(this, ZenithError.prototype);
  }
}

/**
 * `ZenithUser.logIn` of an account with two-factor sign-in: the password was right and the server waits for the
 * second step. Pass {@link ZenithMfaRequiredError.mfaToken} to `ZenithUser.logInWithMfa` with the authenticator's
 * code (or a recovery code) within {@link ZenithMfaRequiredError.expiresIn} seconds. Its `code` is
 * `ZenithErrorCode.MFA_REQUIRED` (210), so code that only checks `ZenithError` keeps working.
 */
export class ZenithMfaRequiredError extends ZenithError {
  /** Single use, valid `expiresIn` seconds and 5 wrong codes. Keep it in memory only; never log it. */
  public readonly mfaToken: string;
  public readonly expiresIn: number;
  /** What the second step accepts: `totp` (the app's code), `recovery` (a recovery code) and `webauthn` (a passkey). */
  public readonly methods: string[];

  constructor(message: string, data: { mfaToken: string; expiresIn?: number; methods?: string[] }) {
    super(ZenithErrorCode.MFA_REQUIRED, message);
    this.name = 'ZenithMfaRequiredError';
    this.mfaToken = data.mfaToken;
    this.expiresIn = typeof data.expiresIn === "number" ? data.expiresIn : 300;
    this.methods = Array.isArray(data.methods) ? data.methods.map(String) : ["totp", "recovery"];
    Object.setPrototypeOf(this, ZenithMfaRequiredError.prototype);
  }
}

/**
 * The step needs a recent sign-in: the session is older than the server's window (`engineAuth.reauthWindowSeconds`
 * for the account routes, or what a Cloud Code function asked with `Zen.Auth.requireRecentAuth`). Sign in again
 * (password, passkey or second factor) and retry with the new session; `ZenithUser.withRecentAuth` does both. Its
 * `code` is 210 (`MFA_REQUIRED`) and `reason` is `"reauth_required"`, as the server sends them.
 */
export class ZenithReauthRequiredError extends ZenithError {
  public readonly reason = "reauth_required" as const;

  constructor(message: string, data?: Record<string, any>) {
    super(ZenithErrorCode.MFA_REQUIRED, message, data);
    this.name = 'ZenithReauthRequiredError';
    Object.setPrototypeOf(this, ZenithReauthRequiredError.prototype);
  }
}

/**
 * The device key (`dk_…`) sent with the request has expired (401, code 212, `reason: "device_key_expired"`): run the
 * device flow again (`requestDeviceCode`, `pollDeviceToken`) and use the new key. A revoked or unknown key is a plain
 * `ZenithError` with code 212 and no reason.
 */
export class ZenithDeviceKeyExpiredError extends ZenithError {
  public readonly reason = "device_key_expired" as const;

  constructor(message: string, data?: Record<string, any>) {
    super(ZenithErrorCode.UNAUTHORIZED, message, data);
    this.name = 'ZenithDeviceKeyExpiredError';
    Object.setPrototypeOf(this, ZenithDeviceKeyExpiredError.prototype);
  }
}

/** The RFC 8628 answers of `POST /device/token` that end a device flow. */
export type ZenithDeviceFlowErrorKind =
  | "access_denied"
  | "expired_token"
  | "invalid_request"
  | "unsupported_grant_type";

/**
 * `pollDeviceToken` stopped: the person denied the device or the key could not be issued (`access_denied`), the code
 * is unknown, used or expired (`expired_token`: start again with `requestDeviceCode`), or the request was malformed.
 * `code` is the server's Parse code (119, 101 or 142).
 */
export class ZenithDeviceFlowError extends ZenithError {
  public readonly error: ZenithDeviceFlowErrorKind;

  constructor(code: number, error: ZenithDeviceFlowErrorKind, message: string) {
    super(code, message);
    this.name = 'ZenithDeviceFlowError';
    this.error = error;
    Object.setPrototypeOf(this, ZenithDeviceFlowError.prototype);
  }
}

/**
 * The Cloud Code function called does not exist on this server (code 141, `Invalid function`). Its `code` stays 141, as
 * Parse sends it; `functionName` says which one. `Zenith.AI.prompt` and `Zenith.Web3.call` throw it when the app has
 * not defined the functions they call (`ai_prompt`, `web3_call`).
 */
export class ZenithCloudFunctionMissingError extends ZenithError {
  public readonly functionName: string | undefined;

  constructor(message: string, functionName?: string, data?: Record<string, any>) {
    super(ZenithErrorCode.SCRIPT_FAILED, message, data);
    this.name = 'ZenithCloudFunctionMissingError';
    this.functionName = functionName;
    Object.setPrototypeOf(this, ZenithCloudFunctionMissingError.prototype);
  }
}

/**
 * A query filtered, sorted or `select`ed a field the class's `protectedFields` hide from the caller (code 119, as
 * Parse). Reads leave those fields out, and matching on one would reveal its value. Its `code` stays 119; `field` and
 * `className` say which.
 */
export class ZenithProtectedFieldError extends ZenithError {
  public readonly field: string | undefined;
  public readonly className: string | undefined;

  constructor(message: string, field?: string, className?: string, data?: Record<string, any>) {
    super(ZenithErrorCode.OPERATION_FORBIDDEN, message, data);
    this.name = 'ZenithProtectedFieldError';
    this.field = field;
    this.className = className;
    Object.setPrototypeOf(this, ZenithProtectedFieldError.prototype);
  }
}

/**
 * The typed error for a server refusal: {@link ZenithReauthRequiredError} and {@link ZenithDeviceKeyExpiredError}
 * where the answer says so, a plain {@link ZenithError} otherwise.
 */
export function errorFromAnswer(code: number, message: string, data?: Record<string, any>): ZenithError {
  if (code === ZenithErrorCode.MFA_REQUIRED && data?.reason === "reauth_required") {
    return new ZenithReauthRequiredError(message, data);
  }
  if (code === ZenithErrorCode.UNAUTHORIZED && data?.reason === "device_key_expired") {
    return new ZenithDeviceKeyExpiredError(message, data);
  }
  const hidden = code === ZenithErrorCode.OPERATION_FORBIDDEN
    ? /^This user is not allowed to query (\S+) on class (\S+)$/.exec(message)
    : null;
  if (hidden) return new ZenithProtectedFieldError(message, hidden[1], hidden[2], data);
  if (code === ZenithErrorCode.SCRIPT_FAILED && /^Invalid function\b/.test(message)) {
    return new ZenithCloudFunctionMissingError(message, /"([^"]+)"/.exec(message)?.[1], data);
  }
  return new ZenithError(code, message, data);
}
