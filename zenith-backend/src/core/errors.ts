/**
 * @module @zenith/core/errors
 * Enterprise-grade Error Management System for Zenith Backend.
 *
 * 100% compliant with Parse Server standard error codes, extended with custom
 * namespaces (300+) for Zenith's specialized corporate features (Media, Streaming, LDAP, Traits).
 * All errors are immutable (readonly properties).
 */

// ─── Enum de Códigos de Error (Parse Server Parity + Zenith Extensions) ───────────────

/**
 * Error codes Zenith answers with: Parse Server's codes (1, 100–199, and 200–299 for users)
 * plus Zenith's own ranges from 300 up. They travel as `{code, error}` in the response body.
 */
export enum ZenithErrorCode {
  // Parse Standard API Issues (100 - 199)
  INTERNAL_SERVER_ERROR = 1,
  CONNECTION_FAILED = 100,
  OBJECT_NOT_FOUND = 101,
  INVALID_QUERY = 102,
  INVALID_CLASS_NAME = 103,
  MISSING_OBJECT_ID = 104,
  INVALID_KEY_NAME = 105,
  INVALID_POINTER = 106,
  INVALID_JSON = 107,
  COMMAND_UNAVAILABLE = 108,
  NOT_INITIALIZED = 109,
  INCORRECT_TYPE = 111,
  INVALID_CHANNEL_NAME = 112,
  PUSH_MISCONFIGURED = 115,
  OBJECT_TOO_LARGE = 116,
  INVALID_LIMIT_ERROR = 117,
  INVALID_SKIP_ERROR = 118,
  OPERATION_FORBIDDEN = 119,
  CACHE_MISS = 120,
  INVALID_NESTED_KEY = 121,
  INVALID_FILE_NAME = 122,
  INVALID_ACL = 123,
  TIMEOUT = 124,
  INVALID_EMAIL_ADDRESS = 125,
  FILE_SAVE_ERROR = 130,
  DUPLICATE_VALUE = 137,
  INVALID_ROLE_NAME = 139,
  EXCEEDED_COLLECTION_QUOTA = 140,
  SCRIPT_FAILED = 141,
  VALIDATION_ERROR = 142,
  WEBHOOK_ERROR = 143,
  INVALID_IMAGE_DATA = 150,
  UNSAVED_FILE_ERROR = 151,
  INVALID_PUSH_TIME_ERROR = 152,
  FILE_DELETE_ERROR = 153,
  REQUEST_LIMIT_EXCEEDED = 155, // Also RATE_LIMIT_EXCEEDED
  DUPLICATE_REQUEST = 159,
  INVALID_EVENT_NAME = 160,
  CLASS_NOT_EMPTY = 255,

  // Parse Standard Auth Issues (200 - 299)
  USERNAME_MISSING = 200,
  PASSWORD_MISSING = 201,
  USERNAME_TAKEN = 202,
  EMAIL_TAKEN = 203,
  MISSING_EMAIL = 204,
  AUTH_DATA_ERROR = 205,
  SESSION_MISSING = 206,
  MUST_CREATE_USER = 207,
  ACCOUNT_ALREADY_LINKED = 208,
  INVALID_SESSION_TOKEN = 209,
  MFA_REQUIRED = 210,
  ACCOUNT_LOCKED = 211,
  UNAUTHORIZED = 212,

  // ─── Zenith Custom Extensions ───

  // Zenith WebSockets & LiveQuery (300 - 349)
  LIVEQUERY_SOCKET_CLOSED = 300,
  LIVEQUERY_SUBSCRIPTION_ERROR = 301,
  LIVEQUERY_UNAUTHORIZED = 302,
  LIVEQUERY_QUOTA_EXCEEDED = 303,

  // Zenith Media & Streaming (350 - 399)
  STREAM_NOT_FOUND = 350,
  STREAM_CODEC_UNSUPPORTED = 351,
  STREAM_QUOTA_EXCEEDED = 352,
  RECORDING_FAILED = 353,
  SFRAME_KEY_NEGOTIATION_FAILED = 354,
  MEDIA_UNAUTHORIZED = 355,

  // Zenith Enterprise & LDAP (400 - 449)
  LDAP_CONNECTION_FAILED = 400,
  LDAP_BIND_FAILED = 401,
  LDAP_USER_NOT_FOUND = 402,
  OAUTH_PROVIDER_UNAVAILABLE = 403,

  // Zenith Abuse protection (450 - 499)
  CAPTCHA_FAILED = 450,

  // Zenith Barrits Trait Engine (500 - 599)
  TRAIT_CONTRACT_VIOLATION = 500,
  TRAIT_CONFLICT = 501,
  MISSING_PROVIDER = 502,

  // Zenith Shell & Plugins (600 - 649)
  SHELL_COMMAND_NOT_ALLOWED = 600,
  SHELL_EXECUTION_FAILED = 601,
  PLUGIN_INITIALIZATION_ERROR = 602,

  // Zenith data (650 - 699)
  OBJECT_CHANGED = 650,
}

// ─── Clase de Error Estándar ───────────────────────────────────────────────────

/**
 * An error with a Parse-compatible code and an HTTP status. Thrown from Cloud Code, triggers or a
 * route, it reaches the client as `{code, error}` (plus any `extra` fields).
 *
 * @example
 * ```ts
 * import { ZenithError, ZenithErrorCode } from "@zuccadev-labs/zenith";
 *
 * throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "Order not found", 404);
 * ```
 */
export class ZenithError extends Error {
  /** The Parse-compatible error code sent as `code`. */
  readonly code: ZenithErrorCode;
  /** The HTTP status of the response (400 by default). */
  readonly httpStatus: number;
  /** Fields the answer carries besides `code` and `error`, such as `reason`. */
  readonly extra?: Readonly<Record<string, unknown>>;

  /**
   * Creates the error.
   *
   * @param code The Parse-compatible code.
   * @param message The text sent as `error`.
   * @param httpStatus HTTP status of the response (default 400).
   * @param extra Fields to add to the answer besides `code` and `error`.
   */
  constructor(
    code: ZenithErrorCode,
    message: string,
    httpStatus = 400,
    extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ZenithError";
    this.code = code;
    this.httpStatus = httpStatus;
    if (extra) this.extra = extra;
    // Captura el stack trace en Deno/V8 si está disponible
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, ZenithError);
    }
  }

  /** The answer body: `extra` fields, then `code` and `error`. */
  toJSON(): Record<string, unknown> {
    return {
      ...(this.extra ?? {}),
      code: this.code,
      error: this.message,
    };
  }

  /** The error as a JSON `Response` with `httpStatus`. */
  toResponse(): Response {
    return new Response(JSON.stringify(this.toJSON()), {
      status: this.httpStatus,
      headers: { "Content-Type": "application/json" },
    });
  }
}

// ─── Constructores de Errores Comunes (Factory Methods) ───────────────────────

export const ZenithErrors = {
  internal: (detail?: string) =>
    new ZenithError(
      ZenithErrorCode.INTERNAL_SERVER_ERROR,
      detail ?? "An internal server error occurred.",
      500,
    ),

  notFound: (className: string, objectId?: string) =>
    new ZenithError(
      ZenithErrorCode.OBJECT_NOT_FOUND,
      objectId
        ? `Object ${className}(${objectId}) not found.`
        : `No object of class '${className}' found.`,
      404,
    ),

  invalidQuery: (detail: string) => new ZenithError(ZenithErrorCode.INVALID_QUERY, detail, 400),

  validationFailed: (detail: string) =>
    new ZenithError(ZenithErrorCode.VALIDATION_ERROR, detail, 400),

  unauthorized: (reason = "Unauthorized") =>
    new ZenithError(ZenithErrorCode.UNAUTHORIZED, reason, 401),

  forbidden: (reason = "Forbidden") =>
    new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, reason, 403),

  invalidSession: () =>
    new ZenithError(
      ZenithErrorCode.INVALID_SESSION_TOKEN,
      "Invalid session token.",
      401,
    ),

  /** A provider the operation needs and nobody has set up: 501, never a success. */
  missingProvider: (detail: string) =>
    new ZenithError(ZenithErrorCode.MISSING_PROVIDER, detail, 501),
  /** The provider was asked and did not do it. */
  providerFailed: (detail: string) =>
    new ZenithError(ZenithErrorCode.CONNECTION_FAILED, detail, 502),
  rateLimited: (message = "Too many requests. Please slow down.") =>
    new ZenithError(
      ZenithErrorCode.REQUEST_LIMIT_EXCEEDED,
      message,
      429,
    ),

  ldapConnectionFailed: (host: string) =>
    new ZenithError(
      ZenithErrorCode.LDAP_CONNECTION_FAILED,
      `Failed to connect to LDAP server at '${host}'.`,
      503,
    ),

  /** 400 — Generic invalid input or missing required field */
  invalidRequest: (detail: string) => new ZenithError(ZenithErrorCode.INVALID_QUERY, detail, 400),

  /** 401 — API key is invalid, expired, or not found */
  apiKeyInvalid: () =>
    new ZenithError(ZenithErrorCode.UNAUTHORIZED, "Invalid or revoked API key.", 401),

  /**
   * 401 — a device key (`dk_…`) whose secret is right but whose time is up: `reason: "device_key_expired"`, so the
   * device runs the device authorization flow again. An unknown or revoked key gets {@link ZenithErrors.apiKeyInvalid}.
   */
  deviceKeyExpired: () =>
    new ZenithError(ZenithErrorCode.UNAUTHORIZED, "This device key has expired.", 401, {
      reason: "device_key_expired",
    }),

  /** 409 — Duplicate entry (e.g., username taken, email taken) */
  duplicate: (field: string, value?: string) =>
    new ZenithError(
      ZenithErrorCode.DUPLICATE_VALUE,
      value
        ? `The value "${value}" for field "${field}" is already in use.`
        : `Duplicate value for "${field}".`,
      409,
    ),
} as const;
