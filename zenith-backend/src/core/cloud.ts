/**
 * @module @zenith/core/cloud
 * Registro global de Cloud Code — API pública de Zenith.Cloud
 *
 * Equivale a Parse.Cloud pero con tipado estricto y composición de traits.
 * Los desarrolladores usan esta API en su archivo `cloud/main.ts` para
 * registrar funciones, hooks y validaciones personalizadas.
 *
 * Inspirado en 10 años de Parse Server:
 * - Parse.Cloud.define()     → Zen.Cloud.define()
 * - Parse.Cloud.beforeSave() → Zen.Cloud.beforeSave()
 * - Parse.Cloud.afterSave()  → Zen.Cloud.afterSave()
 * - Parse.Cloud.job()        → Zen.Cloud.job()
 *
 * La diferencia es que en Zenith, todo está tipado y las funciones
 * se registran en un store inmutable que el CloudCodeTrait consume.
 */

import type { CdnApi } from "../traits/cdn/cdn.trait.ts";
import type {
  AiApi,
  AiChatOptions,
  AiRagOptions,
  AiRunOptions,
  AiSource,
} from "../traits/ai/ai.trait.ts";
import type { AiTenantConnections } from "../traits/ai/tenant-connections.ts";
import type { FileTenantConnections } from "../traits/storage/tenant-connections.ts";
import type { AiRunResult } from "../traits/ai/tool-loop.ts";
import type { AiEvent, AiMessage, AiReply } from "../adapters/ai/types.ts";
import type {
  VectorCollection,
  VectorDBApi,
  VectorDistance,
  VectorHit,
  VectorQueryOptions,
} from "../traits/vectordb/vectordb.trait.ts";
import type {
  ZenithAuthContext,
  ZenithObject,
  ZenithPluginsRegistry,
  ZenithPrincipal,
} from "./types.ts";
import {
  createZenWorkers,
  registerInPiece,
  type ZenAutomationAPI,
  type ZenCalendarAPI,
  type ZenEmailAPI,
  type ZenQueueAPI,
  type ZenWorkflowsAPI,
} from "./cloud-registrations.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "./errors.ts";
import { forgetAppHandler } from "./in-process.ts";
import {
  applySchema,
  checkSchemaUpdate,
  defineSchema,
  getSchema,
  isTenantScoped,
} from "./cloud-schema.ts";
import {
  aclAllows,
  type Caller,
  normalizeCloudAcl,
  opsOnCreate,
  withReadAcl,
} from "../traits/rest/crud.guard.ts";
import {
  deleteInTenant,
  requireRequestTenant,
  stampTenant,
  TENANT_ID_PATTERN,
  tenantMemberOf,
  updateInTenant,
} from "../security/tenant-acl.ts";
import type { CloudRun } from "../traits/rest/crud.trait.ts";
import {
  createZenEvents,
  createZenNotifications,
  type ZenEventsAPI,
  type ZenEventsInternals,
  type ZenNotificationsAPI,
} from "./cloud-events.ts";
import type { ADKAgentDef, ADKTool } from "../traits/agents/adk.agents.trait.ts";
import type { AgentStep } from "../traits/agents/agent-run.ts";
import { createZenCells, type ZenCellsAPI } from "../traits/cells/registry.ts";
import { createZenCms, type ZenCmsAPI } from "./cloud-cms.ts";
import { invalidateRoleCaches, roleResolverFor } from "../security/roles.ts";
import type { RouteAccess, RouteScope } from "./route-collection.ts";
import { type GateContext, type GateResult, outcomeOfCode } from "./gates.ts";
import { functionScope, hasScope } from "../security/api-keys/scopes.ts";
import type { ApiKeyScope } from "../security/api-keys/types.ts";
import { asValidator, functionAccess } from "../traits/cloud/validator.ts";
import type { ZenithContext } from "./context.ts";
import { type ChannelRule, defineChannel } from "./channel-rules.ts";
import type { ChannelHub } from "../traits/realtime/channels.ts";
import type { ChannelMember } from "../traits/realtime/channel-presence.ts";

// ─── Multi-Tenant Context & App Registry ───────────────────────────────────────

/** The request context Cloud Code runs in (core/context.ts); re-exported for existing imports. */
export { zenithContext } from "./context.ts";
import { zenithContext } from "./context.ts";
import { productionMode } from "./pipeline.ts";
import { appOfFunction, appOfPath, translateTenantRole, ZenApps } from "./micro-apps.ts";
import { type CloudSchedule, type CloudScheduleOptions, parseSchedule } from "./cloud-schedule.ts";
import { redactParams, scrubText, sensitiveValues } from "../security/sanitize.ts";
import {
  OutboundBlockedError,
  outboundRequest,
  type OutboundRequestPolicy,
} from "../security/outbound-http.ts";
import { secretEquals, signHmac, verifyHmac } from "../security/inbound-signature.ts";
import {
  claimDelivery,
  type DeliveryClaim,
  type DeliveryDb,
  onceDelivery,
  withinTolerance,
} from "../security/inbound-replay.ts";
import { type InboundSpec, type RequestWithRawBody, withRawBody } from "./inbound.ts";
import type { SmsApi } from "../traits/sms/sms.trait.ts";
import type { MediaApi } from "../traits/media/sfu.trait.ts";
import type { SurrealStore } from "../traits/stores/surrealdb.ts";
import {
  declarePermissions,
  permissionCatalogue,
  type PermissionInfo,
} from "../security/permissions.ts";

export { ZenAppRegistry } from "./app-scope.ts";
import { AppMap, appToUse, forgetApp, registeringApp, ZenAppRegistry } from "./app-scope.ts";

// ─── Tipos del Cloud Code ──────────────────────────────────────────────────────

/** What a log method takes: a text and, if any, an object with the details. */
// deno-lint-ignore no-explicit-any
type CloudLogMethod = (msg: string, metadata?: any) => void;

/** `request.log`, with the levels of Parse Server's logger. The level goes to the console, which may filter it. */
export interface CloudLog {
  error: CloudLogMethod;
  warn: CloudLogMethod;
  info: CloudLogMethod;
  /** More detail than `info`: it goes out as `debug`, which the console has and `verbose` it does not. */
  verbose: CloudLogMethod;
  debug: CloudLogMethod;
}

/**
 * The request every Cloud Function or trigger receives.
 * The equivalent of `Parse.Cloud.FunctionRequest`.
 */
export interface CloudFunctionRequest {
  /** The name the function was called by, as it was defined. */
  readonly functionName: string;
  /** Parameters the client sent. */
  readonly params: Record<string, unknown>;
  /** The signed-in user, if any. */
  readonly user?: { objectId: string; username?: string };
  /** Authentication details of the request. */
  readonly auth?: ZenithAuthContext;
  /** Whether the request used the master key. */
  readonly master: boolean;
  /** The HTTP request headers, without the ones that carry credentials (session, keys, cookies). */
  readonly headers: Record<string, string>;
  /** The client's IP address. */
  readonly ip?: string;
  /** Where `ip` comes from (`ZenithRequestContext.clientIpSource`): `relayed` and `unknown` do not tell clients apart. */
  readonly ipSource?: "socket" | "forwarded" | "relayed" | "unknown";
  /** The client's installation id. */
  readonly installationId?: string;
  /** What the client sent as context (`X-Parse-Cloud-Context`, the SDKs' `context` option): data to check, as `params`. */
  readonly context?: Record<string, unknown>;
  /** Who calls: a user, an API key (with its metadata) or a customer's OAuth token (ADR-022). */
  readonly principal?: ZenithPrincipal;
  /** The customer of the request (ADR-022), when the multiTenant piece is on. */
  readonly tenantId?: string;
  /**
   * The customer's licence in force for the micro-app this function belongs to (licenses piece, ADR-022): plan,
   * status and effective limits. Absent outside a micro-app or without the piece.
   */
  readonly license?: Readonly<ZenEffectiveLicense>;
  /** Aborts when the function's `timeoutMs` is over; present only with one. Pass it to what waits (`fetch`). */
  readonly signal?: AbortSignal;
  /** The function's own logger (Parse parity). */
  readonly log: CloudLog;
}

/**
 * The request a Cloud Function receives: `params`, `user`, `master`, `principal` (with `tenantRole` for a user
 * acting in a customer), `tenantId` and `license`. The stable public name of {@link CloudFunctionRequest}.
 */
export type ZenCloudRequest = CloudFunctionRequest;

/**
 * Objeto de Request para Triggers (beforeSave, afterSave, etc.)
 * Equivalente a `Parse.Cloud.TriggerRequest`.
 */
export interface CloudTriggerRequest<T = ZenithObject> {
  /** El objeto que se está guardando/eliminando */
  object: T;
  /** El objeto original (antes de la mutación, solo en updates) */
  readonly original?: T;
  /** Usuario autenticado */
  readonly user?: { objectId: string; username?: string };
  /** Authentication details of the request. */
  readonly auth?: ZenithAuthContext;
  /** Whether the request used the master key. */
  readonly master: boolean;
  /**
   * The request has read-only master access: `master` is true and it may write nothing. The trigger's own code still
   * can: check this before writing.
   */
  readonly readOnly?: boolean;
  /**
   * Shared by the before and after triggers of one operation: what beforeSave puts here reaches afterSave. It starts
   * with what the client sent as context (`X-Parse-Cloud-Context`, the SDKs' `context` option), so a client can set
   * any key: do not take a permission from it.
   */
  context: Record<string, unknown>;
  /** The HTTP request headers, without credentials; absent when Cloud Code made the write. */
  readonly headers?: Record<string, string>;
  /** The client's IP address. */
  readonly ip?: string;
  /** The client's installation id. */
  readonly installationId?: string;
  /** Logueo nativo (Parse Parity) */
  readonly log: CloudLog;
  /** Propiedades específicas de _File (Parse Parity) */
  readonly fileSize?: number;
  readonly contentLength?: number;
}

/**
 * Objeto de Request para beforeFind triggers.
 */
export interface CloudBeforeFindRequest {
  /** Nombre de la clase */
  readonly className: string;
  /** The query: `where`, `order`, `limit` and `skip`. Change it or assign another; in a read by id, only `where` counts. */
  query: Record<string, unknown>;
  /** Usuario autenticado */
  readonly user?: { objectId: string; username?: string };
  /** Whether the request used the master key. */
  readonly master: boolean;
  /**
   * The request has read-only master access: `master` is true and it may write nothing. The trigger's own code still
   * can: check this before writing.
   */
  readonly readOnly?: boolean;
  /** Shared with afterFind; it starts with what the client sent as context, so a client can set any key. */
  readonly context: Record<string, unknown>;
  /** The client's IP address. */
  readonly ip?: string;
  /** The client's installation id. */
  readonly installationId?: string;
  /** The HTTP request headers, without credentials. */
  readonly headers?: Record<string, string>;
  /** Logueo nativo (Parse Parity) */
  readonly log: CloudLog;
  /** Whether it is a read by id. */
  readonly isGet?: boolean;
}

/**
 * The second argument of a Cloud Function: Parse Server's legacy `response` object, still callable as a function.
 *
 * - `response(code, message)`, `response.error(code, message)` and `response.error(message)` throw a
 *   {@link ZenithError}: the client gets HTTP 400 with that Parse code (141 when only a message is given).
 * - `response.success(value)` sets the result; it wins over what the handler returns.
 *
 * - `response.status(201)` and `response.header("Location", url)`, which can be chained, go with the result over HTTP.
 *   An error keeps its own status, and a call from code or MCP has no HTTP answer to put them on.
 *
 * They only count while the handler runs: the handler has to return (or await) its work. A `success` or `error`
 * called later, from a callback the handler did not wait for, is logged and ignored.
 */
export interface CloudFunctionResponse {
  (code: number, message: string): never;
  /**
   * Answers with a Parse error: `error(code, message)`, `error(message)` (code 141) or
   * `error({code, message})`. Throws a {@link ZenithError}.
   */
  error(
    codeOrMessage: number | string | { code?: number; message?: string },
    message?: string,
  ): never;
  /** Sets the function's result; it wins over what the handler returns. */
  success(value?: unknown): void;
  /** The HTTP status that goes with the result: from 200 to 599. */
  status(code: number): CloudFunctionResponse;
  /** An HTTP header that goes with the result. Not the type nor the length: the body is always the JSON result. */
  header(name: string, value: string): CloudFunctionResponse;
}

/** What a function sets on its HTTP answer besides the result. */
export interface CloudFunctionHead {
  status: number;
  headers: Headers;
}
const BODY_HEADERS = new Set([
  "content-type",
  "content-length",
  "content-encoding",
  "transfer-encoding",
]);

/** A Cloud Function handler: `(request, response)`; declaring `response` is optional. */
export type CloudFunctionHandler = (
  request: CloudFunctionRequest,
  response: CloudFunctionResponse,
) => Promise<unknown> | unknown;

/**
 * Runs a Cloud Function handler with its {@link CloudFunctionResponse}. The result is the value given to
 * `response.success()`, if it was called, else what the handler returned.
 */
export async function invokeCloudFunction(
  handler: CloudFunctionHandler,
  request: CloudFunctionRequest,
  name = "function",
  timeoutMs?: number,
  head: CloudFunctionHead = { status: 200, headers: new Headers() },
): Promise<unknown> {
  let running = true;
  let succeeded = false;
  let result: unknown;
  const raise = (code: number, message: string): never => {
    if (!running) {
      console.error(`[Cloud:${name}] response.error() after the function returned:`, message);
      return undefined as never;
    }
    throw new ZenithError(code as ZenithErrorCode, message);
  };
  const response =
    ((code: number, message: string) => raise(code, message)) as CloudFunctionResponse;
  response.error = (codeOrMessage, message) => {
    if (typeof codeOrMessage === "number") return raise(codeOrMessage, message ?? "");
    if (codeOrMessage && typeof codeOrMessage === "object") {
      const code = Number.isInteger(codeOrMessage.code) ? codeOrMessage.code! : 141;
      return raise(code, codeOrMessage.message ?? message ?? "Cloud function failed.");
    }
    return raise(141, String(codeOrMessage ?? message ?? "Cloud function failed."));
  };
  response.success = (value?: unknown) => {
    if (!running) {
      console.error(`[Cloud:${name}] response.success() after the function returned: ignored.`);
      return;
    }
    succeeded = true;
    result = value;
  };
  response.status = (code) => {
    if (!Number.isInteger(code) || code < 200 || code > 599) {
      throw new TypeError(`response.status takes a number from 200 to 599, not ${code}.`);
    }
    if (running) head.status = code;
    return response;
  };
  response.header = (key, value) => {
    if (BODY_HEADERS.has(key.toLowerCase())) {
      throw new TypeError(`response.header cannot set ${key}: the body is the JSON result.`);
    }
    if (!running) return response;
    // Each cookie is a header of its own.
    if (key.toLowerCase() === "set-cookie") head.headers.append(key, value);
    else head.headers.set(key, value);
    return response;
  };
  // The function's micro-app, for what it emits (Zen.Events): known from its name, never from the caller.
  const app = appOfFunction(name)?.id;
  const store = zenithContext.getStore();
  const run = async () => {
    if (!timeoutMs) return await handler(request, response);
    const stop = new AbortController();
    const { promise: late, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      const e = new ZenithError(
        ZenithErrorCode.TIMEOUT,
        `The function took more than ${timeoutMs} ms.`,
        504,
      );
      // The caller is answered first: a handler that rethrows the signal's reason does not change the answer.
      reject(e);
      stop.abort(e);
    }, timeoutMs);
    try {
      return await Promise.race([handler({ ...request, signal: stop.signal }, response), late]);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    // A function of no micro-app runs as none, even when a micro-app's code called it.
    const out = app && store
      ? await zenithContext.run({ ...store, microApp: app }, run)
      : app
      ? await zenithContext.run({ appId: "", microApp: app }, run)
      : store?.microApp
      ? await zenithContext.run({ ...store, microApp: undefined }, run)
      : await run();
    return succeeded ? result : out;
  } finally {
    running = false;
  }
}

/** What `Zen.Cloud.onLiveQueryEvent` receives (Parse Server's LiveQuery event handler request). */
export interface CloudLiveQueryEventRequest {
  /** What happened: a socket opened or closed, a client connected, (un)subscribed, or an error. */
  readonly event:
    | "ws_connect"
    | "ws_disconnect"
    | "connect"
    | "subscribe"
    | "unsubscribe"
    | "connect_error"
    | "subscribe_error";
  /** Open sockets on this process, after the event. */
  readonly clients: number;
  /** Subscriptions on this process, after the event. */
  readonly subscriptions: number;
  /** The LiveQuery client id of the socket. */
  readonly clientId?: string;
  /** The session token the client connected with, if any. */
  readonly sessionToken?: string;
  /** Whether the client connected with the master key. */
  readonly useMasterKey: boolean;
  /** The installation id the client sent, if any. */
  readonly installationId?: string;
  /** The signed-in user of the socket, with their roles. */
  readonly user?: { objectId: string; roles?: string[] };
  /** `subscribe`, `unsubscribe` and `subscribe_error`: the subscription. */
  readonly requestId?: number;
  /** `subscribe`, `unsubscribe` and `subscribe_error`: the class of the subscription. */
  readonly className?: string;
  /** `connect_error` and `subscribe_error`: what went wrong. */
  readonly error?: { code: number; message: string };
}

export type CloudLiveQueryEventHandler = (
  request: CloudLiveQueryEventRequest,
) => Promise<void> | void;

/** What `Zen.Cloud.beforeWatch` receives: somebody at the door of a media room. */
export interface CloudMediaWatchRequest extends CloudTriggerRequest {
  /** The media room. */
  readonly roomId: string;
  /** The customer the room belongs to (multiTenant piece), already checked: the user is a member. */
  readonly tenantId?: string;
  /** `sfu` in a room with a media server. */
  readonly transport?: "sfu";
  /**
   * With a media server: what the member may do. Change it here; empty `publish` is only listening, and `e2ee: true`
   * lets in only those who encrypt end to end.
   */
  permissions?: { publish: Array<"audio" | "video">; moderate: boolean; e2ee?: boolean };
}

/** The handler of `Zen.Cloud.beforeWatch`; throwing refuses the entry. */
export type CloudMediaWatchHandler = (request: CloudMediaWatchRequest) => Promise<void> | void;

/** What `Zen.Cloud.beforePublish` receives: an offer or answer a media room member is about to send. */
export interface CloudMediaPublishRequest {
  /** The media room. */
  readonly roomId: string;
  /** The customer the room belongs to, if any. */
  readonly tenantId?: string;
  /** The sender. */
  readonly participantId: string;
  /** The member the signal goes to; `*`, everybody, in a room with a media server. */
  readonly target: string;
  /**
   * Whether the signal is an SDP offer or an answer. `media`, without `sdp`, asks once at the door of a room with a
   * media server: throwing lets the member in only to listen.
   */
  readonly type: "offer" | "answer" | "media";
  /** The session description as the client sent it; replace it to change what the target receives. */
  sdp: unknown;
  /** The signed-in user sending the signal, with their roles. */
  readonly user?: { objectId: string; roles?: string[] };
  /** Whether the sender used the master key. */
  readonly master: boolean;
}

export type CloudMediaPublishHandler = (request: CloudMediaPublishRequest) => Promise<void> | void;

/** What `Zen.Cloud.onStreamEvent` receives: something that happened in a media room. */
export interface CloudStreamEventRequest {
  /** What happened in the room: a member joined, left or published an offer or answer. */
  readonly event: "join" | "leave" | "publish";
  /** The media room. */
  readonly roomId: string;
  /** The customer the room belongs to, if any. */
  readonly tenantId?: string;
  /** The member the event is about. */
  readonly participantId: string;
  /** Members of the room after the event. */
  readonly participants: number;
  /** `publish`: the member the offer or answer went to, and which one it was. */
  readonly target?: string;
  /** `publish`: whether it was an SDP offer or an answer. */
  readonly type?: "offer" | "answer";
  /** The signed-in user of the member, with their roles. */
  readonly user?: { objectId: string; roles?: string[] };
  /** Whether the member used the master key. */
  readonly master: boolean;
}

export type CloudStreamEventHandler = (request: CloudStreamEventRequest) => Promise<void> | void;

/** A lifecycle trigger handler. */
export type CloudTriggerHandler = (request: CloudTriggerRequest) => Promise<void> | void;

/** A `beforeFind` trigger handler. */
export type CloudBeforeFindHandler = (request: CloudBeforeFindRequest) => Promise<void> | void;

/** An `afterFind` trigger handler. */
export type CloudAfterFindHandler = (
  request: {
    className: string;
    objects: ZenithObject[];
    query: Record<string, unknown>;
    /** The request has read-only master access: it may write nothing, and this code still can. */
    readonly readOnly?: boolean;
  },
) => Promise<ZenithObject[]> | ZenithObject[];

/** A background job handler. */
export type CloudJobHandler = (
  request: {
    params: Record<string, unknown>;
    /** Changes the `message` of the run's `_JobStatus`. A string the handler returns is its last one. */
    message: (msg: string) => void;
    jobId?: string;
    /** The name the job was defined with. */
    jobName: string;
    /** The job's own logger, without the sensitive params (`redact`). */
    log: CloudLog;
    /** The customer a scheduled run is for (`Zen.Cloud.schedule(…, { tenant })`). */
    tenantId?: string;
    /** The schedule that started this run, if one did. */
    schedule?: string;
  },
) => unknown;

/** How a Cloud Code function shows as an MCP tool. */
export interface CloudMcpTool {
  /** What the tool does, for the agent that picks it. */
  description: string;
  /** Display name; the tool's name is the function's. */
  title?: string;
  /** JSON Schema of the arguments (an object schema). Without it, any object. */
  inputSchema?: Record<string, unknown>;
  /** MCP tool annotations: readOnlyHint, destructiveHint, idempotentHint, openWorldHint. */
  annotations?: Record<string, boolean>;
}

/** The rules of one field in a {@link CloudValidator}. */
export interface CloudFieldRule {
  required?: boolean;
  /** A type's name, or its constructor as in Parse: `String`, `Number`, `Boolean`, `Array`, `Object`, `Date`. */
  type?: string | { readonly name: string };
  default?: unknown;
  /** When true, the field cannot change after the object is created (Parse parity). */
  constant?: boolean;
  /** The values it takes: a list, the only one, or a check that throws or answers false to refuse. */
  // deno-lint-ignore no-explicit-any
  options?: unknown[] | string | number | boolean | ((val: any) => unknown);
  /** The message of the refusal. */
  error?: string;
}

/** A validator as a function: it gets the request and refuses by throwing. */
export type CloudValidatorFunction = (
  request: CloudFunctionRequest & CloudTriggerRequest,
) => unknown;

/** How many calls a function or a trigger takes from one caller, as Parse's `rateLimit` of a validator. */
export interface CloudRateLimit {
  /** Calls let through in each window. */
  requestCount: number;
  /** The length of the window, in milliseconds. */
  requestTimeWindow: number;
  /** The message past the limit. */
  errorResponseMessage?: string;
  /** Count the master key too. By default it has no limit. */
  includeMasterKey?: boolean;
  /**
   * Who shares a count: an address (`ip`, the default), a `user`, a `session`, or everybody (`global`). Without a
   * session, `user` and `session` count by address. On a trigger, `session` counts by user.
   */
  zone?: "ip" | "user" | "session" | "global";
}

/** Validation and access rules of a Cloud Function or trigger. */
export interface CloudValidator {
  /** Rejects the call without a signed-in user. */
  requireUser?: boolean;
  /** Only the master key may call it. */
  requireMaster?: boolean;
  /**
   * Functions only: anyone may call it, without a session (Parse's default). Zenith's default is master-only
   * (ADR-013); `requireUser` or a role requirement opens it to users. See traits/cloud/validator.ts.
   */
  public?: boolean;
  /** Validate master key requests too (Parse parity). By default the master key skips the validator. */
  validateMasterKey?: boolean;
  /** Triggers only: with the master key the trigger itself does not run, as in Parse Server. */
  skipWithMasterKey?: boolean;
  /** The user must hold at least one of these roles; a function gives them on each call (with `requireUser`). */
  requireAnyUserRoles?: string[] | (() => string[] | Promise<string[]>);
  /** The user must hold every one of these roles; a function gives them on each call (with `requireUser`). */
  requireAllUserRoles?: string[] | (() => string[] | Promise<string[]>);
  /**
   * Fields the caller's own `_User` must have: a list, or rules per field (`{ plan: { options: "pro" } }`). It does
   * not open a function by itself: add `requireUser`.
   */
  requireUserKeys?: string[] | Record<string, CloudFieldRule>;
  /**
   * Your own check, after the others: it gets the request and refuses by throwing. The same as passing the function
   * in place of the validator, which lets you open a function (`requireUser`) and check it with code. It runs with
   * the master key too, as in Parse.
   */
  validate?: CloudValidatorFunction;
  /**
   * How many calls are taken from each caller; past it, 155 (429). On a function, and on `beforeSave`, `beforeFind`
   * and `beforeDelete`, where each object of a batch counts. What Cloud Code itself calls, reads or writes does not count.
   */
  rateLimit?: CloudRateLimit;
  /**
   * Functions only: how long the caller waits, in milliseconds, one hour at most; past it, 124 (504). The code is not
   * stopped: it goes on until it ends or heeds `request.signal`, and what it returns then is dropped.
   */
  timeoutMs?: number;
  /**
   * Publishes the function as an MCP tool (mcp piece, ADR-022). Only functions that declare it are tools; who may
   * call them is still the function's own access.
   */
  mcp?: CloudMcpTool;
  /**
   * Functions only: param names whose values never reach a log or a record in clear (`request.log`, `_JobStatus`),
   * besides the built-in list (password, secret, token, apiKey, authorization, code, codeVerifier…; see
   * security/sanitize.ts). Names match at any depth, ignoring case, `_` and `-`.
   */
  redact?: string[];
  /**
   * The params (functions) or the object (triggers): the names that are required, or the rules of each one.
   */
  fields?: string[] | Record<string, CloudFieldRule | string>;
}

// ─── Trigger Categories ────────────────────────────────────────────────────────

type TriggerCategory =
  | "beforeSave"
  | "afterSave"
  | "beforeDelete"
  | "afterDelete"
  | "beforeFind"
  | "afterFind"
  | "beforeLogin"
  | "afterLogin"
  | "beforeLogout"
  | "afterLogout"
  | "beforePasswordResetRequest"
  | "beforeConnect"
  | "beforeSubscribe"
  | "afterLiveQueryEvent"
  | "onLiveQueryEvent"
  | "beforePublish"
  | "beforeWatch"
  | "onStreamEvent"
  | "beforeSaveFile"
  | "afterSaveFile"
  | "beforeDeleteFile"
  | "afterDeleteFile";

// ─── Store Global de Cloud Code ────────────────────────────────────────────────
// Shared by the apps of the process, except what one registers for itself (core/app-scope.ts).

/** Registro de Cloud Functions */
const _functions: Map<string, { handler: CloudFunctionHandler; validator?: CloudValidator }> =
  new AppMap();

/** Registro de Triggers (por categoría y className) */
const _triggers: Map<
  string,
  Map<
    string,
    {
      handler: CloudTriggerHandler | CloudBeforeFindHandler | CloudAfterFindHandler;
      validator?: CloudValidator;
    }
  >
> = new Map();

/** Registro de Background Jobs */
const _jobs: Map<string, CloudJobHandler> = new AppMap();

/** Schedules of jobs (`Zen.Cloud.schedule`), by name. */
const _schedules: Map<string, CloudSchedule> = new AppMap();

/**
 * `request.log` of a function, a job or a trigger: object arguments go out with the sensitive keys redacted, and text arguments without
 * the sensitive values of `params` (a password repeated inside a message).
 */
export function functionLog(
  name: string,
  redact: readonly string[] = [],
  params?: unknown,
): CloudLog {
  const secrets = params === undefined ? [] : sensitiveValues(params, redact);
  const clean = (args: unknown[]) =>
    args.map((a) => typeof a === "string" ? scrubText(a, secrets) : redactParams(a, redact));
  const at = (level: "error" | "warn" | "log" | "debug") => (...args: unknown[]) =>
    console[level](`[Cloud:${name}]`, ...clean(args));
  const debug = at("debug");
  return { error: at("error"), warn: at("warn"), info: at("log"), verbose: debug, debug };
}

/** A name defined with something that is not code would only fail when somebody calls it. */
export function checkHandler(what: string, handler: unknown): void {
  if (typeof handler !== "function") {
    throw new TypeError(`${what}: the handler is a function, not ${handler ?? "nothing"}.`);
  }
}

/** Options of a job (`Zen.Cloud.job(name, handler, options)`). */
export interface CloudJobOptions {
  /** Param names kept out of `_JobStatus` and its messages, besides the built-in list (as a function's `redact`). */
  redact?: string[];
}

/** Options of each job, by name. */
const _jobOptions: Map<string, CloudJobOptions> = new AppMap();

/** How deep `Zen.Cloud.run` may nest (a function calling a function calling…), so a loop ends with an error. */
export const MAX_RUN_DEPTH = 8;

/** What `Zen.Cloud.run` answers (119) when the chain's API key does not cover the target; the name only goes to the log. */
export const KEY_SCOPE_REFUSAL = "This API key's scopes do not cover a function this call needs.";

/** What `Zen.Cloud.run` uses of the metering piece: the same `record` and `check` MCP uses for a tool call. */
interface RunMetering {
  record?: (g: GateContext, result: GateResult) => void;
  check?: (g: GateContext) => Promise<Response | void> | Response | void;
}

/**
 * The metering of one `Zen.Cloud.run` inside a request, or undefined without the metering piece. It counts as the
 * gate counts `POST /functions/:name`: the request's app, customer and principal (the piece leaves out master and
 * anonymous callers), the target's micro-app and `fn:<name>`.
 */
function runMeter(
  engine: Record<string, unknown> | null,
  ctx: ZenithContext,
  name: string,
  tenantId: string | undefined,
  microApp: string | undefined,
):
  | { record(result: GateResult): void; check(): Promise<{ code: number; error: string } | null> }
  | undefined {
  const metering = engine?.["metering"] as RunMetering | undefined;
  if (!metering?.record) return undefined;
  const g: GateContext = {
    req: new Request(`http://zenith.internal/functions/${encodeURIComponent(name)}`, {
      method: "POST",
    }),
    ctx: {
      appId: ctx.appId,
      ...(tenantId ? { tenantId } : {}),
      ...(ctx.principal ? { principal: ctx.principal } : {}),
      ...(microApp ? { microApp } : {}),
      skipMetering: false,
    },
    route: { method: "POST", path: "/functions/:functionName", access: "user" },
    functionName: name,
  };
  return {
    record: (result) => {
      try {
        metering.record!(g, result);
      } catch (e) {
        // Counting never fails the call.
        console.warn(`[metering] Zen.Cloud.run ${name}: ${(e as Error).message}`);
      }
    },
    check: async () => {
      let cut: Response | void = undefined;
      try {
        cut = metering.check ? await metering.check(g) : undefined;
      } catch (e) {
        // A quota that cannot be checked never fails the call.
        console.warn(`[metering] Zen.Cloud.run ${name}: ${(e as Error).message}`);
      }
      if (!(cut instanceof Response)) return null;
      const body = await cut.json().catch(() => ({})) as { code?: unknown; error?: unknown };
      return {
        code: typeof body.code === "number" ? body.code : cut.status === 429 ? 155 : 119,
        error: typeof body.error === "string" ? body.error : "Quota exceeded.",
      };
    },
  };
}

/** A function's `redact` list: names (non-empty strings). A wrong one is a mistake at declaration, not at a log. */
function checkRedactList(name: string, redact: unknown): void {
  if (redact === undefined) return;
  if (
    !Array.isArray(redact) || redact.some((r) => typeof r !== "string" || !r || r.length > 128)
  ) {
    throw new Error(`Zen.Cloud.define(${JSON.stringify(name)}): redact is a list of param names.`);
  }
}

// Inicializar categorías de triggers
for (
  const cat of [
    "beforeSave",
    "afterSave",
    "beforeDelete",
    "afterDelete",
    "beforeFind",
    "afterFind",
    "beforeLogin",
    "afterLogin",
    "beforeLogout",
    "afterLogout",
    "beforePasswordResetRequest",
    "beforeConnect",
    "beforeSubscribe",
    "afterLiveQueryEvent",
    "onLiveQueryEvent",
    "beforePublish",
    "beforeWatch",
    "onStreamEvent",
    "beforeSaveFile",
    "afterSaveFile",
    "beforeDeleteFile",
    "afterDeleteFile",
  ] as const
) {
  _triggers.set(cat, new AppMap());
}

// ─── API Pública: Zenith.Cloud ──────────────────────────────────────────────────

/**
 * API principal de Cloud Code de Zenith.
 *
 * Uso desde `cloud/main.ts`:
 * ```typescript
 * import { Zen } from "@zenith/core";
 *
 * Zen.Cloud.define("hello", async (request) => {
 *   return { message: `Hello ${request.params.name}!` };
 * });
 *
 * Zen.Cloud.beforeSave("GameScore", async (request) => {
 *   if (request.object.score > 1000) {
 *     throw new Error("Score too high!");
 *   }
 * });
 * ```
 */
/** What `Zen.Cloud.run(name, params, options)` takes. */
export interface ZenCloudRunOptions {
  user?: { objectId: string; username?: string };
  /**
   * Run as the server. It never skips the target micro-app's licence when a customer is named, nor the calling API
   * key's scopes (see `asServer`).
   */
  master?: boolean;
  /**
   * Runs with the server's authority, ignoring the calling API key's scopes: without it, in a function chain an API
   * key started, the key must cover the target (`functions:invoke:<name>`, unless the target is public), else 119.
   * Use it only after your own authorization check. It covers this call only: the calls the target makes are
   * checked again against the key. The licence, the customer and metering still apply.
   */
  asServer?: true;
  installationId?: string;
  /**
   * The customer to run for. Inside a request it defaults to the request's and cannot name another one (119);
   * outside one (a job) it says whose run this is.
   */
  tenantId?: string;
}

/** `Zen.Cloud`: cloud functions, jobs and triggers (Parse `Parse.Cloud` parity). */
export interface ZenCloudAPI {
  /** Declares a class schema (see cloud-schema.ts). */
  defineSchema: typeof defineSchema;
  getSchema: typeof getSchema;
  define(
    name: string,
    handler: CloudFunctionHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  run(
    name: string,
    params?: Record<string, unknown>,
    options?: ZenCloudRunOptions,
  ): Promise<unknown>;
  job(name: string, handler: CloudJobHandler, options?: CloudJobOptions): void;
  /** Runs a job by itself, every N minutes/hours/days, daily at HH:MM or by a cron expression (core/cloud-schedule.ts). */
  schedule(name: string, options: CloudScheduleOptions): void;
  /** A copy of `value` fit for a log: sensitive keys (built-in list plus `extra`) as `[redacted]`. */
  redact(value: unknown, extra?: readonly string[]): unknown;
  beforeSave(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  afterSave(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeDelete(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  afterDelete(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeFind(
    className: string,
    handler: CloudBeforeFindHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  afterFind(
    className: string,
    handler: CloudAfterFindHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeLogin(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  afterLogin(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeLogout(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  afterLogout(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforePasswordResetRequest(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeConnect(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeSubscribe(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  afterLiveQueryEvent(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  onLiveQueryEvent(
    handler: CloudLiveQueryEventHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforePublish(
    handler: CloudMediaPublishHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeWatch(
    handler: CloudMediaWatchHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  onStreamEvent(
    handler: CloudStreamEventHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeSaveFile(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  afterSaveFile(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  beforeDeleteFile(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  afterDeleteFile(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void;
  httpRequest(options: CloudHttpRequestOptions): Promise<CloudHttpResponse>;
  sendEmail(
    data: { to: string; subject: string; text?: string; html?: string; from?: string },
  ): Promise<void>;
}

/**
 * Triggers Zenith registers but does not run yet (none today; `beforePasswordResetRequest` runs in
 * `POST /requestPasswordReset`). Registering one warns once instead of failing silently. The LiveQuery ones run in
 * traits/realtime/livequery.ts; `beforeWatch`, `beforePublish` and `onStreamEvent` in the media room
 * (traits/media/media-room.ts).
 */
const NOT_WIRED = new Set<string>([]);
const warned = new Set<string>();
function warnNotWired(category: string): void {
  if (!NOT_WIRED.has(category) || warned.has(category)) return;
  warned.add(category);
  console.warn(
    `[Zen.Cloud] ${category}: registered, but Zenith does not run this trigger yet.`,
  );
}

/** What `Zen.Cloud.httpRequest` takes. Parse's `url`, `method`, `headers`, `body`, `params` and `followRedirects`. */
export interface CloudHttpRequestOptions {
  /** The URL to call; private and loopback addresses are refused. */
  url: string;
  /** HTTP method (default `GET`). */
  method?: string;
  /** Request headers. */
  headers?: Record<string, string>;
  /** A string or bytes go as they are; anything else as JSON (with `content-type: application/json`). */
  // deno-lint-ignore no-explicit-any
  body?: any;
  /** Query parameters added to `url`. */
  params?: Record<string, string | number | boolean>;
  /** Milliseconds for the whole exchange. Default 10 000, at most 60 000. */
  timeoutMs?: number;
  /** Follows redirects (each one checked again). Default `false`, as in Parse. */
  followRedirects?: boolean;
  /** Redirects to follow when `followRedirects` is on. Default 5, at most 10. */
  maxRedirects?: number;
  /** Largest response body. Default 10 MiB, at most 50 MiB. */
  maxResponseBytes?: number;
}

/** What `Zen.Cloud.httpRequest` returns, Parse's shape plus the raw bytes. */
export interface CloudHttpResponse {
  /** HTTP status code of the response. */
  status: number;
  /** Response headers, lower-cased names. */
  headers: Record<string, string>;
  /** The body as UTF-8 text. */
  text: string;
  /** The body parsed as JSON, or the text when it is not JSON. */
  data: unknown;
  /** The body as received. */
  bytes: Uint8Array;
  /** Same as `bytes` (Parse's `buffer`). */
  buffer: Uint8Array;
  /** The body parsed as JSON; throws when it is not JSON. */
  json<T = unknown>(): T;
  /** The URL that answered, after any redirects. */
  url: string;
  /** Whether the response came after following at least one redirect. */
  redirected: boolean;
}

/**
 * Why `Zen.Cloud.httpRequest` failed, stable across versions (match on it, not on the message):
 *
 * - `invalid_request`: the options are wrong (no `url`, a URL that does not parse, a limit that is not a positive
 *   integer).
 * - `blocked`: the egress policy refused the destination or a redirect (not `https:`, a private or metadata address,
 *   a redirect to another origin that resends the body, a port fetch never opens…).
 * - `dns`: the host name does not resolve.
 * - `timeout`: no full answer within `timeoutMs`.
 * - `connection_refused`: nothing listens at the destination.
 * - `tls`: the TLS handshake failed (an expired, self-signed or mismatched certificate…).
 * - `too_large`: the response body is larger than `maxResponseBytes`; nothing of it is returned.
 * - `network`: any other failure of the connection (reset, unreachable network…).
 */
export type CloudHttpErrorCode =
  | "invalid_request"
  | "blocked"
  | "dns"
  | "timeout"
  | "connection_refused"
  | "tls"
  | "too_large"
  | "network";

/** Every {@link CloudHttpErrorCode}, in the order the docs list them. */
export const CLOUD_HTTP_ERROR_CODES: readonly CloudHttpErrorCode[] = [
  "invalid_request",
  "blocked",
  "dns",
  "timeout",
  "connection_refused",
  "tls",
  "too_large",
  "network",
];

/**
 * What `Zen.Cloud.httpRequest` throws: an `Error` whose `code` says why ({@link CloudHttpErrorCode}). The message
 * names the host at most, never the URL (a query string may carry a token); `cause` keeps the original error.
 *
 * @example
 * try {
 *   await Zen.Cloud.httpRequest({ url, maxResponseBytes: 1_000_000 });
 * } catch (e) {
 *   if (e instanceof CloudHttpError && e.code === "timeout") return retryLater();
 *   throw e;
 * }
 */
export class CloudHttpError extends Error {
  /** Always `"CloudHttpError"`. */
  override name = "CloudHttpError";
  /** Why the request failed; stable across releases, unlike the message. */
  readonly code: CloudHttpErrorCode;
  /** An error with its `code`, its message and, optionally, the original error as `cause`. */
  constructor(code: CloudHttpErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
  }
}

/** The text of a fetch failure: Deno puts the reason in `cause` ("tcp connect error: Connection refused…"). */
function failureText(e: unknown): string {
  const err = e as { message?: unknown; cause?: { message?: unknown } };
  return `${String(err?.message ?? "")} ${String(err?.cause?.message ?? "")}`;
}

/** A failure of `outboundRequest` as a {@link CloudHttpError}; only the host goes to the log and the message. */
function httpRequestError(
  e: unknown,
  host: string,
  timeoutMs: number,
  maxResponseBytes: number,
): CloudHttpError {
  if (e instanceof CloudHttpError) return e;
  if (e instanceof OutboundBlockedError) {
    if (e.reason === "too_large") {
      return new CloudHttpError(
        "too_large",
        `Zen.Cloud.httpRequest: the response is larger than ${maxResponseBytes} bytes (maxResponseBytes).`,
        { cause: e },
      );
    }
    ZenLogger.warn(
      `[Zen.Cloud.httpRequest] refused (${host}): ${e.message}${e.detail ? ` [${e.detail}]` : ""}`,
    );
    return new CloudHttpError(
      e.reason === "dns" ? "dns" : "blocked",
      `Zen.Cloud.httpRequest: refused by the egress policy (${e.message})`,
      { cause: e },
    );
  }
  const name = (e as Error)?.name;
  if (name === "TimeoutError" || name === "AbortError") {
    return new CloudHttpError(
      "timeout",
      `Zen.Cloud.httpRequest: no answer within ${timeoutMs} ms.`,
      { cause: e },
    );
  }
  const text = failureText(e);
  if (/requests to port \d+ are blocked/i.test(text)) {
    return new CloudHttpError(
      "blocked",
      `Zen.Cloud.httpRequest: refused by the egress policy (the port of ${host} is blocked).`,
      { cause: e },
    );
  }
  if (
    /dns error|failed to lookup address|name or service not known|no address associated/i.test(text)
  ) {
    return new CloudHttpError("dns", `Zen.Cloud.httpRequest: ${host} does not resolve.`, {
      cause: e,
    });
  }
  if (/connection refused|ECONNREFUSED|os error 111\b/i.test(text)) {
    return new CloudHttpError(
      "connection_refused",
      `Zen.Cloud.httpRequest: ${host} refused the connection.`,
      {
        cause: e,
      },
    );
  }
  if (/certificate|tls|ssl|handshake/i.test(text)) {
    return new CloudHttpError(
      "tls",
      `Zen.Cloud.httpRequest: the TLS handshake with ${host} failed.`,
      { cause: e },
    );
  }
  // Deno's message carries the URL, query string included: only the host goes to the log.
  const logged = text.trim().replace(/\(?https?:\/\/[^\s)]*\)?/g, `(${host})`);
  ZenLogger.warn(`[Zen.Cloud.httpRequest] failed (${host}): ${logged}`);
  return new CloudHttpError("network", `Zen.Cloud.httpRequest: the connection to ${host} failed.`, {
    cause: e,
  });
}

const HTTP_REQUEST_DEFAULT_TIMEOUT_MS = 10_000;
const HTTP_REQUEST_MAX_TIMEOUT_MS = 60_000;
const HTTP_REQUEST_DEFAULT_BYTES = 10 * 1024 * 1024;
const HTTP_REQUEST_MAX_BYTES = 50 * 1024 * 1024;
const HTTP_REQUEST_DEFAULT_REDIRECTS = 5;

function envFlag(name: string): boolean {
  try {
    return Deno.env.get(name) === "1";
  } catch {
    return false;
  }
}

/** A positive integer option within `[1, max]`, or `fallback` when absent; anything else throws. */
function boundedOption(name: string, value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new CloudHttpError(
      "invalid_request",
      `Zen.Cloud.httpRequest: ${name} must be a positive integer.`,
    );
  }
  return Math.min(value, max);
}

let warnedPrivateInProduction = false;

/**
 * The egress policy of Cloud Code's requests, from the environment:
 *
 * - `ZENITH_EGRESS_ALLOW_HOSTS`: internal destinations the operator opens one by one (`host`, `host:port` or a
 *   CIDR, comma-separated); they may be private and may use `http:`.
 * - `ZENITH_EGRESS_ALLOW_HTTP=1`: `http:` to public destinations.
 * - `ZENITH_EGRESS_ALLOW_PRIVATE=1`: any private or loopback destination, for development. Ignored in production.
 *
 * Cloud metadata endpoints stay closed whatever is set.
 */
export function cloudEgressPolicy(
  production: boolean = productionMode(),
): Pick<OutboundRequestPolicy, "allowHttp" | "allowPrivate" | "allowHosts"> {
  let allowPrivate = envFlag("ZENITH_EGRESS_ALLOW_PRIVATE");
  if (allowPrivate && production) {
    allowPrivate = false;
    if (!warnedPrivateInProduction) {
      warnedPrivateInProduction = true;
      ZenLogger.warn(
        "[Zen.Cloud.httpRequest] ZENITH_EGRESS_ALLOW_PRIVATE is ignored in production; list internal hosts in ZENITH_EGRESS_ALLOW_HOSTS.",
      );
    }
  }
  let hosts: string[] = [];
  try {
    hosts = (Deno.env.get("ZENITH_EGRESS_ALLOW_HOSTS") ?? "").split(",").map((h) => h.trim())
      .filter(Boolean);
  } catch { /* without --allow-env: none */ }
  return {
    allowHttp: allowPrivate || envFlag("ZENITH_EGRESS_ALLOW_HTTP"),
    allowPrivate,
    ...(hosts.length ? { allowHosts: hosts } : {}),
  };
}

/** `Zen.Cloud.httpRequest`, with an injectable policy for tests. */
export async function cloudHttpRequest(
  options: CloudHttpRequestOptions,
  policy: Pick<OutboundRequestPolicy, "allowHttp" | "allowPrivate" | "allowHosts" | "resolve"> =
    cloudEgressPolicy(),
): Promise<CloudHttpResponse> {
  if (!options || typeof options.url !== "string" || !options.url) {
    throw new CloudHttpError("invalid_request", "Zen.Cloud.httpRequest: url is required.");
  }
  const timeoutMs = boundedOption(
    "timeoutMs",
    options.timeoutMs,
    HTTP_REQUEST_DEFAULT_TIMEOUT_MS,
    HTTP_REQUEST_MAX_TIMEOUT_MS,
  );
  const maxResponseBytes = boundedOption(
    "maxResponseBytes",
    options.maxResponseBytes,
    HTTP_REQUEST_DEFAULT_BYTES,
    HTTP_REQUEST_MAX_BYTES,
  );
  const maxRedirects = options.followRedirects === true
    ? boundedOption("maxRedirects", options.maxRedirects, HTTP_REQUEST_DEFAULT_REDIRECTS, 10)
    : 0;
  let target: URL;
  try {
    target = new URL(options.url);
  } catch {
    throw new CloudHttpError("invalid_request", "Zen.Cloud.httpRequest: url is not a valid URL.");
  }
  for (const [k, v] of Object.entries(options.params ?? {})) {
    target.searchParams.append(k, String(v));
  }
  const headers = new Headers(options.headers ?? {});
  const raw = options.body;
  let body: BodyInit | undefined;
  if (raw === undefined || raw === null) body = undefined;
  else if (typeof raw === "string") body = raw;
  else if (raw instanceof Uint8Array) body = raw as BodyInit;
  else {
    body = JSON.stringify(raw);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  }
  let result;
  try {
    result = await outboundRequest(
      target.href,
      { method: (options.method ?? "GET").toUpperCase(), headers, body },
      // Cloud Code stays strict: a name DNS cannot resolve is refused, even in development.
      { ...policy, strictDns: true, timeoutMs, maxRedirects, maxResponseBytes },
    );
  } catch (e) {
    throw httpRequestError(e, target.host, timeoutMs, maxResponseBytes);
  }
  const bytes = result.body;
  const text = new TextDecoder().decode(bytes);
  // Parse's `data`: the parsed JSON, or the text when the body is not JSON (Cloud Code relies on it).
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch (_e) { /* not JSON: data stays the text */ }
  return {
    status: result.status,
    headers: Object.fromEntries(result.headers.entries()),
    text,
    data,
    bytes,
    buffer: bytes,
    json: <T = unknown>() => JSON.parse(text) as T,
    url: result.url,
    redirected: result.redirects > 0,
  };
}

/**
 * `Zen.Crypto`: checks for requests other services sign (security/inbound-signature.ts). Use them on the raw body
 * of a route (`req.rawBody`), never on a body parsed and serialized again.
 */
function deliveryDb(): DeliveryDb {
  const db = ZENITH_ENGINE.current?.["db"] as DeliveryDb | undefined;
  if (!db) throw new Error("Zen.Crypto.claimDelivery: the engine has not started (no database).");
  return db;
}

const INTEGRATION = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** The app, micro-app and customer of the request, and the integration: one customer cannot claim another's ids. */
function deliveryScope(integration: string): string {
  if (typeof integration !== "string" || !INTEGRATION.test(integration)) {
    throw new TypeError(
      "Zen.Crypto.claimDelivery: integration: letters, digits, _, ., : and - (up to 128).",
    );
  }
  const store = zenithContext.getStore();
  // In tenantFrom the customer is not decided yet: a claim there would land in the app's own namespace.
  if (!store?.appId || store.inboundUnverified) {
    throw new Error(
      "Zen.Crypto.claimDelivery: only in a request (a route's handler, not an inbound route's tenantFrom).",
    );
  }
  const microApp = store.principal?.kind === "inbound" ? store.principal.app : "";
  // A route without a customer (an app's own webhook) claims in the app's namespace.
  return JSON.stringify([store.appId, microApp, store.tenantId ?? "", integration]);
}

export const ZenCrypto = {
  /**
   * Whether `signatureHeader` is the HMAC (`sha1`, `sha256`, `sha384`, `sha512`) of `rawBody` with `secret`:
   * `sha256=<hex>` (GitHub), plain hex (Gitea) or base64 (Shopify). Constant-time; fails closed.
   */
  verifyHmac,
  /** The HMAC of `data`, in hex or base64. */
  signHmac,
  /** Constant-time equality of two secrets (a shared token such as GitLab's `X-Gitlab-Token`). */
  secretEquals,
  /**
   * Claims a delivery id for this request's app, micro-app and customer under `integration` (`github`): a claim the
   * first time, null when it was already claimed within `ttlSeconds` (one day). Kept in `_InboundDelivery`, shared
   * by replicas. Only replay protection when the sender signs the id (Standard Webhooks' `webhook-id`); an unsigned
   * id (`X-GitHub-Delivery`) only stops the sender's own retries. Prefer {@link ZenCrypto.onceDelivery}.
   */
  claimDelivery: async (
    integration: string,
    deliveryId: string,
    opts: { ttlSeconds?: number } = {},
  ): Promise<DeliveryClaim | null> =>
    await claimDelivery(deliveryDb(), deliveryScope(integration), deliveryId, opts),
  /**
   * Runs `fn` once per delivery (see `claimDelivery`): `{ first: false }` for a repeat, otherwise
   * `{ first: true, result }`. If `fn` throws, the claim is released so the sender's retry does the work.
   */
  onceDelivery: async <T>(
    integration: string,
    deliveryId: string,
    fn: () => T | Promise<T>,
    opts: { ttlSeconds?: number } = {},
  ): Promise<{ first: true; result: T } | { first: false }> =>
    await onceDelivery(deliveryDb(), deliveryScope(integration), deliveryId, fn, opts),
  /** Whether a signed timestamp (seconds, milliseconds or ISO) is within `toleranceSeconds` (300) of now. */
  withinTolerance: (
    timestamp: number | string | null | undefined,
    toleranceSeconds?: number,
  ): boolean => withinTolerance(timestamp, toleranceSeconds),
};

export const ZenCloud: ZenCloudAPI = {
  /**
   * Define una Cloud Function.
   * Equivalente a `Parse.Cloud.define()`.
   *
   * @param name - Nombre de la función (se invoca vía POST /functions/:name)
   * @param handler - Función que recibe el request y retorna el resultado
   * @param validator - Reglas opcionales de validación
   */
  define(
    name: string,
    handler: CloudFunctionHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    checkHandler(`Zen.Cloud.define(${JSON.stringify(name)})`, handler);
    const rules = asValidator(name, validator, "function");
    checkRedactList(name, rules?.redact);
    _functions.set(name, { handler, validator: rules });
  },

  /**
   * Registra los campos de una clase (y, en `options`, su CLP). `Zen.DB.insert()` aplica sus valores por defecto
   * y exige los campos requeridos; `Zen.DB.update()` no deja vaciar uno requerido. La clase aparece en `/schemas` y
   * el CRUD la conoce, solo para la master key salvo que `options.clp` la abra.
   */
  defineSchema,

  /** Devuelve los campos registrados de una clase, si los hay. */
  getSchema,

  /**
   * Runs a Cloud Code function from the server (`Parse.Cloud.run`), also one of another micro-app. The call keeps the
   * caller's customer and principal (the request it runs in), and the target's micro-app licence applies: with a
   * customer, it needs a licence in force for that app, else 119 (`license required: <app>`); without one, only
   * `master: true` may run a licensed app's function. The function's validator is not run (server call).
   *
   * A function chain started by an API key (`POST /functions/:name`, MCP `tools/call` of a function that is not
   * public) keeps that key's scopes: every call of the chain must be covered (`functions:invoke:<name>`) unless the
   * target is public, else 119 with a generic message. Inside a chain the key's scope is checked, not the target's
   * access: a key with `functions:invoke` reaches a master-only helper through a chain, as internal helpers are
   * reached. A public entry function, triggers, custom routes, LiveQuery and event handlers start no chain. `asServer: true`
   * skips the check after the caller's own authorization; `master: true` does not. With the metering piece, a call
   * into another micro-app inside a request is counted as `fn:<name>` for the target's micro-app (ok, error or
   * denied) and is subject to that micro-app's quotas (155), as the same call over HTTP.
   *
   * @example
   * // In a function of "inventory", for the same customer:
   * const ticket = await Zen.Cloud.run("sup_open_ticket", { title }, {});
   */
  async run(
    name: string,
    params?: Record<string, unknown>,
    options?: ZenCloudRunOptions,
  ): Promise<unknown> {
    const engine = ZENITH_ENGINE.current;
    const local = _functions.get(name);
    const fromEngine = local ? undefined : (engine?.["cloud"] as {
      entry?: (n: string) => { fn: CloudFunctionHandler; validator?: CloudValidator } | undefined;
    } | undefined)?.entry?.(name);
    const entry = local ??
      (fromEngine ? { handler: fromEngine.fn, validator: fromEngine.validator } : undefined);
    const ctx = zenithContext.getStore();
    // Inside a request (not a job or a schedule).
    const inRequest = !!ctx && !ctx.job;
    // The target's micro-app and its licence, as the licenses gate reads them for HTTP calls.
    const licenses = engine?.["licenses"] as {
      appOfFunction?: (
        n: string,
      ) => { id: string; tenantRoles?: Record<string, string> } | undefined;
      current?: (t: string, a: string) => Promise<unknown>;
      effective?: (l: unknown) => ZenEffectiveLicense;
    } | undefined;
    const app = licenses?.appOfFunction?.(name);
    // Metering, only for a call into another micro-app inside a request: what the gate counts for
    // POST /functions/:name, for the target's micro-app. HTTP and MCP run their function through the cloud piece,
    // never through here, so each execution is counted once. A helper of the caller's own micro-app, or a function
    // of none, is part of the caller's work and is not counted again.
    const targetApp = (app ?? appOfFunction(name))?.id;
    const crossApp = inRequest && !!targetApp && targetApp !== ctx!.microApp;
    const meterFor = (t: string | undefined) =>
      crossApp ? runMeter(engine, ctx!, name, t, targetApp) : undefined;

    // A chain an API key started (core/context.ts keyChain) reaches only what the key's scopes cover, at every
    // depth; a public target needs no scope. The key's scope is checked, not the target's access (a master-only
    // helper is reachable when the key covers it). An unknown name answers as an
    // uncovered one unless the scopes cover it, so a key cannot probe which functions exist. Only `asServer`
    // skips it; `master` is about licences.
    const chain = ctx?.keyChain;
    if (chain && options?.asServer !== true) {
      const covered = hasScope(chain.scopes as ApiKeyScope[], functionScope(name));
      const open = !!entry && functionAccess(entry.validator) === "public";
      if (!covered && !open) {
        console.warn(
          `[Cloud] Zen.Cloud.run refused ${name}: outside the scopes of the API key that started the call.`,
        );
        meterFor(ctx?.tenantId)?.record("denied");
        throw new ZenCloudError(119, KEY_SCOPE_REFUSAL);
      }
    }
    if (!entry) throw new ZenCloudError(141, `Invalid function: "${name}".`);

    const depth = (ctx?.runDepth ?? 0) + 1;
    if (depth > MAX_RUN_DEPTH) {
      throw new ZenCloudError(
        141,
        `Zen.Cloud.run: more than ${MAX_RUN_DEPTH} nested calls (${name}); a function calls itself?`,
      );
    }
    const asked = options?.tenantId;
    if (asked !== undefined && (typeof asked !== "string" || !asked)) {
      throw new ZenCloudError(142, "Zen.Cloud.run: tenantId must be a non-empty string.");
    }
    const master = options?.master === true;
    // Inside a request, the customer is the request's. Naming one is a confused deputy's door (a function
    // forwarding `params.org`): only the same customer, or, when the request has none, `master: true` or a user who
    // is a member of it.
    if (inRequest && asked !== undefined && asked !== ctx!.tenantId) {
      if (ctx!.tenantId) {
        throw new ZenCloudError(
          119,
          "Zen.Cloud.run: a function cannot run for another customer than its request's.",
        );
      }
      const userId = ctx!.auth?.userId ??
        (ctx!.principal?.kind === "user" ? ctx!.principal.userId : undefined);
      const members = engine?.["tenantManager"] as
        | { isMember?: (t: string, u: string) => Promise<boolean> }
        | undefined;
      const member = !!userId && typeof members?.isMember === "function" &&
        await members.isMember(asked, userId);
      if (!master && !member) {
        throw new ZenCloudError(
          119,
          `Zen.Cloud.run: this request may not act for customer ${asked} (master: true, or a member).`,
        );
      }
    }
    const tenantId = asked ?? ctx?.tenantId;
    // A customer that does not exist or is suspended runs nothing, as the tenant gate answers on HTTP.
    if (tenantId) {
      const tenants = engine?.["tenantManager"] as
        | { getTenant?: (t: string) => Promise<{ status?: string } | null> }
        | undefined;
      if (typeof tenants?.getTenant === "function") {
        const t = await tenants.getTenant(tenantId);
        if (!t) throw new ZenCloudError(101, "Tenant not found.");
        if (t.status === "suspended") throw new ZenCloudError(119, "This tenant is suspended.");
      }
    }

    const meter = meterFor(tenantId);
    const refuse = (code: number, message: string): never => deny(new ZenCloudError(code, message));
    const deny = (e: ZenCloudError): never => {
      meter?.record("denied");
      throw e;
    };
    let license: ZenEffectiveLicense | undefined;
    if (app) {
      const found = tenantId ? await licenses!.current!(tenantId, app.id) : null;
      if (found) license = licenses!.effective!(found);
      else if (tenantId || !master) deny(new ZenLicenseRequired(app.id));
    }
    // The target micro-app's quotas, as MCP checks them before a tool call.
    const cut = await meter?.check();
    if (cut) refuse(cut.code, cut.error);
    // The user's role in the customer as the TARGET app names it, from the stored role: never the caller app's
    // translation. Outside a micro-app, the stored role.
    let principal = ctx?.principal;
    if (principal?.kind === "user" && typeof principal.tenantRole === "string") {
      const raw = principal.tenantRoleRaw ?? principal.tenantRole;
      principal = {
        ...principal,
        tenantRole: app ? translateTenantRole(app, raw) : raw,
        tenantRoleRaw: raw,
      };
    }

    const redact = entry.validator?.redact ?? [];
    const callParams = { ...(params || {}) };
    const request: CloudFunctionRequest = {
      functionName: name,
      params: callParams,
      user: options?.user,
      master,
      headers: {},
      installationId: options?.installationId,
      ...(principal ? { principal } : {}),
      ...(tenantId ? { tenantId } : {}),
      ...(license ? { license } : {}),
      log: functionLog(name, redact, callParams),
    };
    const appId = appToUse("Zen.Cloud.run") ?? "";
    // Only the known fields pass to the nested call: nothing else in the caller's context is inherited.
    const execute = () =>
      zenithContext.run(
        {
          appId,
          ...(ctx?.auth ? { auth: ctx.auth } : {}),
          ...(ctx?.masterKey ? { masterKey: ctx.masterKey } : {}),
          ...(ctx?.job ? { job: ctx.job } : {}),
          ...(ctx?.inboundUnverified ? { inboundUnverified: true } : {}),
          ...(tenantId ? { tenantId } : {}),
          ...(principal ? { principal } : {}),
          // The chain keeps the scopes of the key that started it, also past an `asServer` call.
          ...(ctx?.keyChain ? { keyChain: ctx.keyChain } : {}),
          runDepth: depth,
        },
        () => invokeCloudFunction(entry.handler, request, name, entry.validator?.timeoutMs),
      );
    if (!meter) return await execute();
    try {
      const out = await execute();
      meter.record("ok");
      return out;
    } catch (e) {
      meter.record(outcomeOfCode((e as { code?: unknown })?.code));
      throw e;
    }
  },

  /**
   * Define un Background Job.
   * Equivalente a `Parse.Cloud.job()`.
   */
  job(name: string, handler: CloudJobHandler, options: CloudJobOptions = {}): void {
    checkHandler(`Zen.Cloud.job(${JSON.stringify(name)})`, handler);
    checkRedactList(name, options?.redact);
    _jobs.set(name, handler);
    _jobOptions.set(name, { ...(options ?? {}) });
  },

  /**
   * Runs the job `options.job` by itself: `every: "15m"` (a fixed interval, 1 minute to 7 days), `at: "03:30"`
   * (daily) or `cron: "0 9 * * MON-FRI"` (five fields), the last two in UTC or in `timezone`. With several instances,
   * one runs each tick (a lease on its `_JobSchedule` record); each run leaves a `_JobStatus` with
   * `source: "schedule"`. `tenant: "all"` runs it once per active customer, `tenant: "<id>"` for that one. A
   * declaration it cannot read throws; declaring the same name again replaces it.
   *
   * @example
   * Zen.Cloud.job("inv_expirations", async (req) => { … req.tenantId … });
   * Zen.Cloud.schedule("inv_expirations_daily", { at: "06:00", job: "inv_expirations", tenant: "all" });
   */
  schedule(name: string, options: CloudScheduleOptions): void {
    const parsed = parseSchedule(name, options);
    _schedules.set(parsed.name, parsed);
  },

  /** A copy of `value` fit for a log: the sensitive keys (built-in list plus `extra`) as `[redacted]`. */
  redact(value: unknown, extra: readonly string[] = []): unknown {
    return redactParams(value, extra);
  },

  /**
   * Trigger antes de guardar un objeto.
   * Equivalente a `Parse.Cloud.beforeSave()`.
   * El handler puede mutar `request.object` antes de que se persista.
   */
  beforeSave(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeSave")!.set(className, {
      handler,
      validator: asValidator(`beforeSave ${className}`, validator, "limited"),
    });
  },

  /**
   * Trigger después de guardar un objeto.
   * Equivalente a `Parse.Cloud.afterSave()`.
   */
  afterSave(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("afterSave")!.set(className, {
      handler,
      validator: asValidator(`afterSave ${className}`, validator),
    });
  },

  /**
   * Trigger antes de eliminar un objeto.
   * Equivalente a `Parse.Cloud.beforeDelete()`.
   */
  beforeDelete(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeDelete")!.set(className, {
      handler,
      validator: asValidator(`beforeDelete ${className}`, validator, "limited"),
    });
  },

  /**
   * Trigger después de eliminar un objeto.
   * Equivalente a `Parse.Cloud.afterDelete()`.
   */
  afterDelete(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("afterDelete")!.set(className, {
      handler,
      validator: asValidator(`afterDelete ${className}`, validator),
    });
  },

  /**
   * Trigger antes de ejecutar una query (find).
   * Permite mutar la query antes de que se ejecute.
   * Equivalente a `Parse.Cloud.beforeFind()`.
   */
  beforeFind(
    className: string,
    handler: CloudBeforeFindHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeFind")!.set(className, {
      handler: handler as any,
      validator: asValidator(`beforeFind ${className}`, validator, "limited"),
    });
  },

  /**
   * Trigger después de ejecutar una query (find).
   * Permite filtrar o transformar los resultados antes de enviarlos al cliente.
   * Equivalente a `Parse.Cloud.afterFind()`.
   */
  afterFind(
    className: string,
    handler: CloudAfterFindHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("afterFind")!.set(className, {
      handler: handler as any,
      validator: asValidator(`afterFind ${className}`, validator),
    });
  },

  /**
   * Trigger antes del login de un usuario.
   * Equivalente a `Parse.Cloud.beforeLogin()`.
   */
  beforeLogin(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeLogin")!.set("_User", {
      handler,
      validator: asValidator("beforeLogin", validator),
    });
  },

  /**
   * Trigger después del login de un usuario.
   * Equivalente a `Parse.Cloud.afterLogin()`.
   */
  afterLogin(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("afterLogin")!.set("_User", {
      handler,
      validator: asValidator("afterLogin", validator),
    });
  },

  /**
   * Trigger antes del logout de un usuario.
   * Equivalente a `Parse.Cloud.beforeLogout()`.
   */
  beforeLogout(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeLogout")!.set("_Session", {
      handler,
      validator: asValidator("beforeLogout", validator),
    });
  },

  /**
   * Trigger después del logout de un usuario.
   * Equivalente a `Parse.Cloud.afterLogout()`.
   */
  afterLogout(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("afterLogout")!.set("_Session", {
      handler,
      validator: asValidator("afterLogout", validator),
    });
  },

  /**
   * Trigger antes de un request de reseteo de contraseña.
   * Equivalente a `Parse.Cloud.beforePasswordResetRequest()`.
   */
  beforePasswordResetRequest(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    warnNotWired("beforePasswordResetRequest");
    _triggers.get("beforePasswordResetRequest")!.set("_User", {
      handler,
      validator: asValidator("beforePasswordResetRequest", validator),
    });
  },

  /**
   * Trigger antes de que un cliente se conecte al WebSocket de LiveQuery.
   * Permite rechazar la conexión WebSocket inicial.
   * Equivalente a `Parse.Cloud.beforeConnect()`.
   */
  beforeConnect(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    // "LiveQuery" as a pseudo-class name for connection events
    _triggers.get("beforeConnect")!.set("LiveQuery", {
      handler,
      validator: asValidator("beforeConnect", validator),
    });
  },

  /**
   * Trigger antes de que un cliente se suscriba a una clase en LiveQuery.
   * Equivalente a `Parse.Cloud.beforeSubscribe()`.
   */
  beforeSubscribe(
    className: string,
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeSubscribe")!.set(className, {
      handler,
      validator: asValidator(`beforeSubscribe ${className}`, validator),
    });
  },

  /**
   * Trigger genérico que se dispara ante eventos de LiveQuery.
   * Equivalente a `Parse.Cloud.afterLiveQueryEvent()`.
   */
  afterLiveQueryEvent(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("afterLiveQueryEvent")!.set("LiveQuery", {
      handler,
      validator: asValidator("afterLiveQueryEvent", validator),
    });
  },

  /**
   * LiveQuery server events, as `Parse.Cloud.onLiveQueryEvent()`: `ws_connect`, `ws_disconnect`, `connect`,
   * `subscribe`, `unsubscribe` and the errors `connect_error`, `subscribe_error`, with the open `clients` and
   * `subscriptions` of this process. It only observes: what it returns or throws changes nothing. Before, it was an
   * alias of `afterLiveQueryEvent`; that one still sees each object event.
   */
  onLiveQueryEvent(
    handler: CloudLiveQueryEventHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("onLiveQueryEvent")!.set("LiveQuery", {
      handler: handler as unknown as CloudTriggerHandler,
      validator: asValidator("onLiveQueryEvent", validator),
    });
  },

  /**
   * Before a member of a media room sends an offer or an answer to another one (`Zen.Cloud.beforePublish`): what it
   * describes is the media that member publishes to that peer. Throwing refuses that signal; changing `request.sdp`
   * changes what the peer receives.
   */
  beforePublish(
    handler: CloudMediaPublishHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforePublish")!.set("MediaStream", {
      handler: handler as unknown as CloudTriggerHandler,
      validator: asValidator("beforePublish", validator),
    });
  },

  /**
   * Trigger antes de que un usuario observe un stream.
   * Útil para paywalls o restricción por geolocalización.
   */
  beforeWatch(
    handler: CloudMediaWatchHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeWatch")!.set("MediaStream", {
      handler: handler as unknown as CloudTriggerHandler,
      validator: asValidator("beforeWatch", validator),
    });
  },

  /**
   * Media room events (`join`, `leave`, `publish`), after they happen. It only observes: what it returns or throws
   * changes nothing.
   */
  onStreamEvent(
    handler: CloudStreamEventHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("onStreamEvent")!.set("MediaStream", {
      handler: handler as unknown as CloudTriggerHandler,
      validator: asValidator("onStreamEvent", validator),
    });
  },

  /**
   * Trigger antes de guardar un archivo.
   * Equivalente a `Parse.Cloud.beforeSaveFile()`.
   */
  beforeSaveFile(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeSaveFile")!.set("_File", {
      handler,
      validator: asValidator("beforeSaveFile", validator),
    });
  },

  /**
   * Trigger después de guardar un archivo.
   * Equivalente a `Parse.Cloud.afterSaveFile()`.
   */
  afterSaveFile(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("afterSaveFile")!.set("_File", {
      handler,
      validator: asValidator("afterSaveFile", validator),
    });
  },

  /**
   * Trigger antes de eliminar un archivo.
   * Equivalente a `Parse.Cloud.beforeDeleteFile()`.
   */
  beforeDeleteFile(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("beforeDeleteFile")!.set("_File", {
      handler,
      validator: asValidator("beforeDeleteFile", validator),
    });
  },

  /**
   * Trigger después de eliminar un archivo.
   * Equivalente a `Parse.Cloud.afterDeleteFile()`.
   */
  afterDeleteFile(
    handler: CloudTriggerHandler,
    validator?: CloudValidator | CloudValidatorFunction,
  ): void {
    _triggers.get("afterDeleteFile")!.set("_File", {
      handler,
      validator: asValidator("afterDeleteFile", validator),
    });
  },

  /**
   * An HTTP request from Cloud Code (`Parse.Cloud.httpRequest`) under the engine's egress policy
   * (security/outbound-http.ts): `https:` only, every address of the host public (no loopback, private, link-local
   * or cloud metadata), each redirect checked again, a bounded response and a timeout. See
   * {@link CloudHttpRequestOptions}.
   */
  async httpRequest(options: CloudHttpRequestOptions): Promise<CloudHttpResponse> {
    return await cloudHttpRequest(options);
  },

  /**
   * Envía un email usando el MailAdapter configurado.
   * Equivalente a `Parse.Cloud.sendEmail()`.
   */
  async sendEmail(
    data: { to: string; subject: string; text?: string; html?: string; from?: string },
  ): Promise<void> {
    // Obtenemos la app activa en el clúster
    const ctx = zenithContext.getStore();
    if (!ctx || !ctx.appId) {
      throw new Error("Zen.Cloud.sendEmail cannot run outside an active AppContext");
    }
    const app = ZenAppRegistry.get(ctx.appId);
    if (!app || !app.mailAdapter) {
      ZenLogger.warn(`Zen.Cloud.sendEmail: No mailAdapter configured for app ${ctx.appId}`);
      throw new Error("No mail adapter configured for Parse Server.");
    }
    await app.mailAdapter.sendMail(data);
  },
} as const;

// ─── Acceso Interno (para CloudCodeTrait y RestCrudTrait) ──────────────────────

/**
 * Acceso interno para que los Traits del engine consulten las funciones y
 * triggers registrados. Los desarrolladores NO deben usar esto directamente.
 */
export const _cloudCodeRegistry = {
  /** Retorna una Cloud Function registrada o undefined */
  getFunction: (name: string) => _functions.get(name),

  /** Retorna un trigger registrado o undefined */
  getTrigger: (category: TriggerCategory, className: string) =>
    _triggers.get(category)?.get(className),

  /** Retorna un Background Job registrado o undefined */
  getJob: (name: string) => _jobs.get(name),

  /** A job's options (`redact`), or an empty object. */
  getJobOptions: (name: string): CloudJobOptions => _jobOptions.get(name) ?? {},

  /** Lista todas las funciones registradas */
  listFunctions: () => [..._functions.keys()],

  /** Lista todos los jobs registrados */
  listJobs: () => [..._jobs.keys()],

  /** Every job schedule (`Zen.Cloud.schedule`). */
  listSchedules: (): CloudSchedule[] => [..._schedules.values()],

  /** Removes a schedule (tests). */
  unschedule: (name: string) => _schedules.delete(name),

  /** Lista todos los triggers de una categoría */
  listTriggers: (category: TriggerCategory) => [...(_triggers.get(category)?.keys() || [])],

  /** Every category of trigger, with or without one registered. */
  triggerCategories: () => [..._triggers.keys()] as TriggerCategory[],
} as const;

// ─── Wrapper de Base de Datos para DX (Zen.DB) ────────────────────────────────

/**
 * Wrapper estático para que las funciones Cloud Code puedan interactuar con la Base de Datos.
 * Resuelve automáticamente el adaptador correcto basado en el AsyncLocalStorage (appId).
 */
/** `Zen.DB`: data access with ACL enforcement; `targetAppId` reaches another app on this server. */
export interface ZenDBAPI {
  // deno-lint-ignore no-explicit-any
  getAdapter(): any;
  _getUserRoles(userId: string): Promise<string[]>;
  // deno-lint-ignore no-explicit-any
  _enforceAclQuery(
    query: Record<string, any>,
    options?: { useMasterKey?: boolean; userRoles?: string[] },
  ): Record<string, any>;
  _enforceAclWrite(
    className: string,
    id: string,
    options?: { useMasterKey?: boolean; targetAppId?: string },
  ): Promise<void>;
  // deno-lint-ignore no-explicit-any
  find(
    className: string,
    query: Record<string, any>,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<any[]>;
  // deno-lint-ignore no-explicit-any
  findOne(
    className: string,
    query: Record<string, any>,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<any>;
  /** How many objects `{ where }` matches that the caller may read (the ACL applies, as in `find`). */
  count(
    className: string,
    // deno-lint-ignore no-explicit-any
    query?: Record<string, any>,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<number>;
  /**
   * Creates an object through the app's CRUD, as /classes does: class and CLP checks, the default ACL, beforeSave
   * and afterSave, events and LiveQuery, as the request's user (or as the server with `useMasterKey`).
   */
  // deno-lint-ignore no-explicit-any
  insert(
    className: string,
    document: Record<string, any>,
    options?: ZenDBWriteOptions,
  ): Promise<any>;
  /** Updates an object through the app's CRUD, as `insert` creates one: CLP, ACL and the save triggers. */
  // deno-lint-ignore no-explicit-any
  update(
    className: string,
    id: string,
    document: Record<string, any>,
    options?: ZenDBWriteOptions,
  ): Promise<any>;
  // deno-lint-ignore no-explicit-any
  updateIf(
    className: string,
    id: string,
    conditions: Record<string, unknown>,
    document: Record<string, any>,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<any>;
  /**
   * Adds `amount` (default 1; negative subtracts) to the numeric `field` of one object, atomically in the database
   * (MongoDB `$inc`, ScyllaDB a lightweight transaction), and returns the value it stored. Checks the class, the CLP
   * of `update` and the object's write ACL as `updateIf` does, and runs no triggers. 101 when the object is gone.
   */
  increment(
    className: string,
    id: string,
    field: string,
    amount?: number,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<number>;
  /** Deletes an object through the app's CRUD: CLP, ACL and the delete triggers. */
  delete(
    className: string,
    id: string,
    options?: ZenDBWriteOptions,
  ): Promise<void>;
}

/**
 * Options of a Zen.DB write. `useMasterKey` writes as the server: no CLP or ACL checks and no default ACL, the
 * triggers still run. `triggers: false`, with `useMasterKey` only, also skips the object's triggers: the write as
 * Zen.DB did it until 0.3.15.
 */
export interface ZenDBWriteOptions {
  targetAppId?: string;
  useMasterKey?: boolean;
  triggers?: boolean;
}

/**
 * The Zen.DB caller in CRUD terms (rest/crud.guard.ts): the session user of the request Cloud Code runs in, with the
 * roles and directory groups of its context plus `roles` (`role:Name` or `Name`).
 */
function zenCaller(roles: string[] = []): Caller {
  const store = zenithContext.getStore();
  const auth = store?.auth as
    | { userId?: string; roles?: string[]; groups?: string[] }
    | undefined;
  // `tenant:<id>` entries: the request's customer, when the caller is a member of it or its API key belongs to it.
  const tenantId = tenantMemberOf(store?.tenantId, store?.principal);
  const tenant = tenantId ? { tenantId } : {};
  if (!auth?.userId) return { master: false, user: null, ...tenant };
  const names = [...(auth.roles ?? []), ...(auth.groups ?? []), ...roles]
    .map((r) => String(r).replace(/^role:/, ""));
  return { master: false, user: { objectId: auth.userId, roles: [...new Set(names)] }, ...tenant };
}

/** The read options with the user's `_Role` roles resolved, unless the master key bypasses the ACL. */
async function readOptions(
  options?: { useMasterKey?: boolean; userRoles?: string[] },
): Promise<{ useMasterKey?: boolean; userRoles?: string[] }> {
  const ctx = zenithContext.getStore();
  if (options?.useMasterKey || ctx?.masterKey || options?.userRoles || !ctx?.auth?.userId) {
    return options ?? {};
  }
  return { ...options, userRoles: await ZenDB._getUserRoles(ctx.auth.userId) };
}

/** The Cloud Code writes of the CRUD piece (rest/crud.trait.ts): the pipeline of /classes, for Zen.DB. */
interface CloudCrud {
  // deno-lint-ignore no-explicit-any
  cloudCreate(className: string, body: Record<string, any>, caller: Caller, run: CloudRun): any;
  cloudUpdate(
    className: string,
    objectId: string,
    // deno-lint-ignore no-explicit-any
    body: Record<string, any>,
    caller: Caller,
    run: CloudRun,
    // deno-lint-ignore no-explicit-any
  ): any;
  cloudDelete(className: string, objectId: string, caller: Caller, run: CloudRun): Promise<unknown>;
  cloudMayWrite(
    className: string,
    op: "update" | "delete",
    caller: Caller,
    objectId: string,
  ): Promise<void>;
  cloudReadFilter(
    className: string,
    op: "find" | "count",
    // deno-lint-ignore no-explicit-any
    where: Record<string, any>,
    caller: Caller,
    // deno-lint-ignore no-explicit-any
  ): Promise<Record<string, any>>;
}

/**
 * The CRUD of the app a Zen.DB write goes to. The CRUD piece is required, so every app has one; only an app
 * registered without it (a test double) writes straight to the adapter, as Zen.DB did until 0.3.15.
 */
function crudOf(options?: { targetAppId?: string }): CloudCrud | null {
  const app = ZenAppRegistry.get(options?.targetAppId ?? appToUse("Zen.DB") ?? "");
  return typeof app?.crud?.cloudCreate === "function" ? app.crud : null;
}

/** The `where` of a Zen.DB read with what the class's pointer permissions let the request's user see. */
async function withPointers(
  className: string,
  op: "find" | "count",
  // deno-lint-ignore no-explicit-any
  where: Record<string, any>,
  options?: { targetAppId?: string; useMasterKey?: boolean },
) {
  const crud = crudOf(options);
  if (!crud?.cloudReadFilter || zenServer(options?.useMasterKey)) return where;
  return await crud.cloudReadFilter(
    className,
    op,
    where,
    await zenWriter(options?.useMasterKey),
  );
}

/**
 * Who a Zen.DB write runs as, in CRUD terms (rest/crud.trait.ts, callerOf): the server (zenServer: outside a
 * request, in a job, with the master key or useMasterKey), else the request's user with its roles, its customer and
 * that customer's `tenant:<id>` entries. A request without a user or an API key is anonymous, as on /classes.
 */
export async function zenWriter(useMasterKey?: boolean): Promise<Caller> {
  const store = zenithContext.getStore();
  const master = zenServer(useMasterKey);
  const userId = store?.auth?.userId;
  const caller = zenCaller(userId && !master ? await ZenDB._getUserRoles(userId) : []);
  const tenantId = store?.tenantId;
  const requestTenant = typeof tenantId === "string" && TENANT_ID_PATTERN.test(tenantId)
    ? tenantId
    : undefined;
  const keyed = store?.principal?.kind === "apiKey" || store?.principal?.kind === "device";
  const anonymous = !master && !caller.user && !keyed;
  return {
    ...caller,
    master,
    ...(anonymous ? { anonymous: true, tenantId: undefined } : {}),
    ...(requestTenant ? { requestTenant } : {}),
  };
}

/** How the CRUD runs a Zen.DB write: the request's customer, and whether the triggers run. */
function zenRun(options?: ZenDBWriteOptions): CloudRun {
  const tenantId = zenithContext.getStore()?.tenantId;
  return {
    ...(typeof tenantId === "string" ? { tenantId } : {}),
    ...(options?.triggers === false ? { triggers: false } : {}),
  };
}

/** `triggers: false` skips beforeSave and the rest: the server's choice only (useMasterKey), never a user's. */
function zenNoTriggers(options?: ZenDBWriteOptions): void {
  if (options?.triggers === false && !zenServer(options.useMasterKey)) {
    throw new ZenithError(
      ZenithErrorCode.OPERATION_FORBIDDEN,
      "Zen.DB: triggers: false needs useMasterKey.",
      403,
    );
  }
}

/** The LiveQuery server of the app a Zen.DB call writes to, when the realtime piece is composed. */
function liveQueryOf(
  options?: { targetAppId?: string },
): { publish?: (op: string, cls: string, obj: unknown, orig?: unknown) => Promise<void> } | null {
  const app = ZenAppRegistry.get(options?.targetAppId ?? appToUse("Zen.DB") ?? "");
  return typeof app?.liveQuery?.publish === "function" ? app.liveQuery : null;
}

/** A Zen.DB write to `_Role` changes who holds which role: the cached role sets of this process are stale. */
function rolesChanged(className: string): void {
  if (className === "_Role") invalidateRoleCaches();
}

/** Tells LiveQuery about a Zen.DB write, as the CRUD does; a failure never fails the write. */
function publishLiveQuery(
  options: { targetAppId?: string } | undefined,
  op: "create" | "update" | "delete",
  className: string,
  // deno-lint-ignore no-explicit-any
  object: any,
  // deno-lint-ignore no-explicit-any
  original?: any,
): void {
  const lq = liveQueryOf(options);
  if (!lq || !object) return;
  void lq.publish!(op, className, object, original).catch((e: unknown) =>
    console.error("[Zen.DB] LiveQuery publish failed:", e)
  );
}

/**
 * The whole row after a write, read back: what Zen.DB returns and what LiveQuery gets. An adapter's update answers
 * only the changed fields (no ACL, operations as sent); published as is, a subscriber who cannot read the object
 * would get them, since an object without an ACL is public. Null when the row is gone.
 */
// deno-lint-ignore no-explicit-any
async function afterWrite(adapter: any, className: string, id: string): Promise<any> {
  return (await adapter.findOne(className, { where: { objectId: id } })) ?? null;
}

/** The object before a write, only when LiveQuery needs it for enter/leave/delete events. */
// deno-lint-ignore no-explicit-any
async function beforeWrite(
  adapter: any,
  className: string,
  id: string,
  options?: { targetAppId?: string },
) {
  if (!liveQueryOf(options)) return undefined;
  return (await adapter.findOne(className, { where: { objectId: id } }).catch(() => null)) ??
    undefined;
}

/**
 * What a Zen.DB read takes besides `where`: Parse's query options. Anything else is a filter put at the top level by
 * mistake (`{ tenantId }` instead of `{ where: { tenantId } }`), which would otherwise match every row.
 */
const QUERY_OPTIONS: ReadonlySet<string> = new Set([
  "where",
  "order",
  "limit",
  "skip",
  "include",
  "keys",
  "excludeKeys",
  "count",
  "readPreference",
  "includeReadPreference",
  "subqueryReadPreference",
  "hint",
  "explain",
]);

/** Refuses a read whose query is not a Parse query: a 102 naming the unknown keys. */
function checkQuery(method: string, className: string, query: unknown): void {
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    throw new ZenithError(
      ZenithErrorCode.INVALID_QUERY,
      `Zen.DB.${method}("${className}"): the query must be an object such as { where: { … } }.`,
      400,
    );
  }
  const unknown = Object.keys(query).filter((k) => !QUERY_OPTIONS.has(k));
  if (unknown.length) {
    throw new ZenithError(
      ZenithErrorCode.INVALID_QUERY,
      `Zen.DB.${method}("${className}"): unknown query option(s) ${
        unknown.join(", ")
      }. Filters go under ` +
        `\`where\`: { where: { ${unknown.join(", ")} } }. Query options: ${
          [...QUERY_OPTIONS].join(", ")
        }.`,
      400,
    );
  }
  const where = (query as { where?: unknown }).where;
  if (where !== undefined && (!where || typeof where !== "object" || Array.isArray(where))) {
    throw new ZenithError(
      ZenithErrorCode.INVALID_QUERY,
      `Zen.DB.${method}("${className}"): \`where\` must be an object.`,
      400,
    );
  }
}

/** A plain JSON object (not a Date, an ObjectId, a Uint8Array or another class instance). */
const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * `value` without the keys whose value is `undefined`, at every level of plain objects (also inside arrays), so
 * the database never stores them as `null`. To remove a field, write `{ __op: "Delete" }`.
 */
export function withoutUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => withoutUndefined(v)) as T;
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = withoutUndefined(v);
  }
  return out as T;
}

/**
 * An `ACL` as the CRUD stores it (`{r, w}` flags), from the Parse shape (`{read, write}`) too. Before, an ACL written
 * with `Zen.DB` in the Parse shape was stored as given and then granted nothing: the readers check `r` and `w`.
 * Read as Parse reads it (normalizeCloudAcl): only what Parse refuses is a 123. `{__op: "Delete"}` removes it on an
 * update (the object becomes public, as in Parse) and is left out of an insert.
 */
// deno-lint-ignore no-explicit-any
function withAcl(document: Record<string, any>, create: boolean): Record<string, any> {
  const acl = document.ACL;
  if (acl === undefined || acl === null) return document;
  if (typeof acl === "object" && (acl as { __op?: unknown }).__op === "Delete") {
    if (!create) return document;
    const { ACL: _gone, ...rest } = document;
    return rest;
  }
  return { ...document, ACL: normalizeCloudAcl(acl) };
}

/**
 * A Zen.DB write to a class declared tenant-scoped: its `tenantId` from the request's customer (stampTenant). Code
 * outside a request (jobs, timers) and `useMasterKey` write any customer, as the server.
 */
// deno-lint-ignore no-explicit-any
function zenStampTenant(
  className: string,
  data: Record<string, any>,
  create: boolean,
  useMasterKey?: boolean,
) {
  if (!isTenantScoped(className)) return;
  const store = zenithContext.getStore();
  stampTenant(data, { create, requestTenant: store?.tenantId, master: zenServer(useMasterKey) });
}

/** Whether a Zen.DB call runs as the server: outside a request (jobs, timers), with the master key or useMasterKey. */
export function zenServer(useMasterKey?: boolean): boolean {
  const store = zenithContext.getStore();
  return !store || !!store.job || useMasterKey === true || store.masterKey === true;
}

/**
 * The customer a Zen.DB call on a tenant-scoped class is bound to: the request's, for a call that does not run as
 * the server; undefined when it runs as the server or the class is not tenant-scoped. A call of a request without a
 * customer is bound to none: it reads nothing (`NO_TENANT`) and writes nothing (119).
 */
function zenScope(className: string, useMasterKey?: boolean): string | null | undefined {
  if (!isTenantScoped(className) || zenServer(useMasterKey)) return undefined;
  const tenantId = zenithContext.getStore()?.tenantId;
  return typeof tenantId === "string" && tenantId ? tenantId : null;
}

/** A read filter narrowed to a tenant-scoped class's customer (zenScope); `null` matches nothing. */
// deno-lint-ignore no-explicit-any
function scopedWhere(where: Record<string, any>, scope: string | null | undefined) {
  if (scope === undefined) return where;
  const own = scope === null ? { tenantId: { $in: [] } } : { tenantId: scope };
  return Object.keys(where).length ? { $and: [where, own] } : own;
}

const RELATION_OPS = new Set(["AddRelation", "RemoveRelation", "Batch"]);
// deno-lint-ignore no-explicit-any
const isRelationOp = (v: any): boolean =>
  !!v && typeof v === "object" && typeof v.__op === "string" && RELATION_OPS.has(v.__op);

/**
 * A document to insert: no undefined fields, `createdAt`/`updatedAt` as the CRUD sets them (ISO strings), the ACL
 * normalised, and Parse operations as their values (`Increment` → its amount, `Add` → the array), as Parse applies
 * them on create. Relation operations are left out: `insert` writes them once the object exists.
 */
// deno-lint-ignore no-explicit-any
function toInsert(document: Record<string, any>): Record<string, any> {
  const now = new Date().toISOString();
  const fields = Object.fromEntries(
    Object.entries(withoutUndefined(document)).filter(([, v]) => !isRelationOp(v)),
  );
  return { createdAt: now, updatedAt: now, ...opsOnCreate(withAcl(fields, true)) };
}

/** The fields of an update: no undefined fields, `createdAt` untouched, the ACL normalised and `updatedAt` now. */
// deno-lint-ignore no-explicit-any
function toUpdate(document: Record<string, any>): Record<string, any> {
  const { createdAt: _createdAt, ...rest } = withoutUndefined(document ?? {});
  return { ...withAcl(rest, false), updatedAt: new Date().toISOString() };
}

/** A field `Zen.DB.increment` may add to: a Parse field name, not one the server owns. */
const INCREMENT_FIELD = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
const NOT_INCREMENTED: ReadonlySet<string> = new Set([
  "objectId",
  "createdAt",
  "updatedAt",
  "ACL",
  "tenantId",
]);

export const ZenDB: ZenDBAPI = {
  /**
   * Obtiene el adaptador de base de datos para el appId activo.
   * Resuelve automáticamente según el contexto multi-tenant (AsyncLocalStorage).
   * Fuera de una petición es la única app del proceso; si hay varias, lanza.
   *
   * @returns DatabaseAdapter — adaptador de base de datos (MongoDB, ScyllaDB, etc.)
   * @throws Error si no hay apps registradas en el registry
   */
  // deno-lint-ignore no-explicit-any
  getAdapter: (): any => {
    const appId = appToUse("Zen.DB");
    if (!appId) throw new Error("Zen.DB is not initialized yet. No apps found in Registry.");
    const app = ZenAppRegistry.get(appId);
    if (!app || !app.db) {
      throw new Error(`Zen.DB Error: No DB adapter found for appId '${appId}'`);
    }
    return app.db;
  },

  // ─── Enforce ACL Helper (H-07: con resolución de Roles) ──────────────────
  /**
   * Construye la query MongoDB que filtra objetos por ACL.
   * [H-07] Ahora incluye los IDs de los roles del usuario (ej. "role:Admin")
   * para garantizar que objetos con `_rperm: ["role:Admin"]` sean accesibles.
   */
  _getUserRoles: async (userId: string): Promise<string[]> => {
    // Role strings (["role:Admin", "role:Editor"]): the same resolver as the HTTP pipeline (security/roles.ts),
    // inherited roles included. Before, only the roles listing the user directly counted here.
    try {
      const names = await roleResolverFor(ZenDB.getAdapter()).rolesOf(userId);
      return names.map((n) => `role:${n}`);
    } catch (_e) {
      return []; // Fewer roles only ever means fewer permissions (ACL and CLP are allow-lists).
    }
  },

  /**
   * [H-07] Inyecta filtro ACL en queries de lectura.
   * Construye un `$and` para que solo retorne objetos cuyo `_rperm` incluya
   * al usuario actual, sus roles, o sea público (`*`). Si es master key, bypass.
   *
   * @param query — Query original del desarrollador
   * @param options — Opciones: useMasterKey (bypass ACL), userRoles (rol IDs precargados)
   * @returns Query modificada con filtro ACL
   * @internal
   */
  _enforceAclQuery(
    query: Record<string, any>,
    options?: { useMasterKey?: boolean; userRoles?: string[] },
  ): Record<string, any> {
    const ctx = zenithContext.getStore();
    const isMaster = options?.useMasterKey || ctx?.masterKey;
    if (isMaster) return query; // Bypass ACL con MasterKey
    // The same rule as /classes: objects without an ACL, or whose ACL lets `*`, the user or one of their roles read.
    return withReadAcl(query, zenCaller(options?.userRoles));
  },

  /**
   * [H-07] Verifica que el usuario tenga permiso de escritura sobre un objeto.
   * Revisa el `_wperm` del objeto existente. Si el usuario no está en la lista
   * y no hay wildcard, rechaza la operación.
   *
   * @param className — Clase del objeto
   * @param id — ObjectId del objeto
   * @param options — Opciones: useMasterKey (bypass ACL)
   * @throws Error si el usuario no tiene permisos de escritura
   * @internal
   */
  async _enforceAclWrite(
    className: string,
    id: string,
    options?: { useMasterKey?: boolean; targetAppId?: string },
  ): Promise<void> {
    const ctx = zenithContext.getStore();
    const isMaster = options?.useMasterKey || ctx?.masterKey;
    if (isMaster) return;

    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    const existing = await adapter.findOne(className, { where: { objectId: id } });
    if (!existing) return;

    const roles = ctx?.auth?.userId ? await ZenDB._getUserRoles(ctx.auth.userId) : [];
    if (!aclAllows(existing.ACL, "w", zenCaller(roles))) {
      throw new Error(
        `Zen.DB Error: Access denied. You don't have write permissions for this object.`,
      );
    }
  },

  /**
   * Busca documentos en una clase de Parse.
   * Inyecta automáticamente filtros ACL basados en el usuario autenticado.
   * Soporta cross-tenant queries via `options.targetAppId`.
   *
   * @param className — Nombre de la clase (ej. "TodoItem", "_User")
   * @param query — Query con where, order, limit, skip, include, count
   * @param options — targetAppId (cross-tenant), useMasterKey (bypass ACL)
   * @returns Array de documentos
   */
  find: async (
    className: string,
    query: Record<string, any>,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<any[]> => {
    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    if (!adapter) {
      throw new Error(`Cannot find DB adapter for targetAppId: ${options?.targetAppId}`);
    }

    checkQuery("find", className, query);
    // ACL: always, also without a `where` (before, a query without one skipped the filter).
    query = {
      ...query,
      where: await withPointers(
        className,
        "find",
        scopedWhere(
          ZenDB._enforceAclQuery(query.where ?? {}, await readOptions(options)),
          zenScope(className, options?.useMasterKey),
        ),
        options,
      ),
    };

    return adapter.find(className, query);
  },

  /**
   * Busca un único documento en una clase de Parse.
   * Inyecta filtros ACL. Soporta cross-tenant.
   *
   * @param className — Nombre de la clase
   * @param query — Query con where, include, etc.
   * @param options — targetAppId, useMasterKey
   * @returns Documento encontrado o null
   */
  findOne: async (
    className: string,
    query: Record<string, any>,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<any> => {
    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    if (!adapter) {
      throw new Error(`Cannot find DB adapter for targetAppId: ${options?.targetAppId}`);
    }

    checkQuery("findOne", className, query);
    // ACL: always, also without a `where` (before, a query without one skipped the filter).
    query = {
      ...query,
      where: await withPointers(
        className,
        "find",
        scopedWhere(
          ZenDB._enforceAclQuery(query.where ?? {}, await readOptions(options)),
          zenScope(className, options?.useMasterKey),
        ),
        options,
      ),
    };

    return adapter.findOne(className, query);
  },

  /**
   * Counts the objects of a class that match `query.where` and that the caller may read: the same query checks as
   * `find` (a filter at the top level is a 102) and the same ACL filter. `limit`, `skip`, `order`, `keys` and
   * `include` do not change a count and are ignored. The database counts when its adapter can (MongoDB);
   * otherwise the matches are read and counted.
   *
   * @example
   * const open = await Zen.DB.count("Ticket", { where: { tenantId, status: "open" } });
   */
  count: async (
    className: string,
    query: Record<string, any> = {},
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<number> => {
    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    if (!adapter) {
      throw new Error(`Cannot find DB adapter for targetAppId: ${options?.targetAppId}`);
    }
    checkQuery("count", className, query);
    const where = await withPointers(
      className,
      "count",
      scopedWhere(
        ZenDB._enforceAclQuery(query.where ?? {}, await readOptions(options)),
        zenScope(className, options?.useMasterKey),
      ),
      options,
    );
    if (typeof adapter.count === "function") return await adapter.count(className, where);
    return (await adapter.find(className, { where })).length;
  },

  /**
   * Inserta un nuevo documento en una clase de Parse.
   * Soporta cross-tenant.
   *
   * @param className — Nombre de la clase
   * @param document — Datos del documento a insertar
   * @param options — targetAppId, useMasterKey
   * @returns Documento creado (con objectId)
   */
  insert: async (
    className: string,
    document: Record<string, any>,
    options?: ZenDBWriteOptions,
  ): Promise<any> => {
    zenNoTriggers(options);
    const crud = crudOf(options);
    if (crud) {
      const given = withoutUndefined({ ...(document ?? {}) });
      const created = await crud.cloudCreate(
        className,
        given,
        await zenWriter(options?.useMasterKey),
        zenRun(options),
      );
      // The Relation fields it wrote, as Zen.DB answered them before (the CRUD answers the stored fields).
      for (const [k, v] of Object.entries(given)) {
        if (!isRelationOp(v)) continue;
        const first = (v.__op === "Batch" ? v.ops?.[0] : v)?.objects?.[0];
        created[k] = { __type: "Relation", className: String(first?.className ?? "") };
      }
      return created;
    }
    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    if (!adapter) {
      throw new Error(`Cannot find DB adapter for targetAppId: ${options?.targetAppId}`);
    }
    // On the fields as given, relation operations included: an operation on tenantId is refused, not dropped.
    const given = { ...(document ?? {}) };
    zenStampTenant(className, given, true, options?.useMasterKey);
    const row = toInsert(given);
    const created = await adapter.insert(className, applySchema(className, row));
    // Relations (`_Role.users` with AddRelation, as the Parse SDKs write them) once the object has its id.
    const relations = Object.fromEntries(
      Object.entries(document ?? {}).filter(([, v]) => isRelationOp(v)),
    );
    if (Object.keys(relations).length) {
      await adapter.update(className, created.objectId, relations);
      for (const [k, v] of Object.entries(relations)) {
        const first = (v.__op === "Batch" ? v.ops?.[0] : v)?.objects?.[0];
        created[k] = { __type: "Relation", className: String(first?.className ?? "") };
      }
    }
    rolesChanged(className);
    publishLiveQuery(options, "create", className, created);
    return created;
  },

  /**
   * Actualiza un documento existente en una clase de Parse.
   * Verifica ACL de escritura antes de mutar. Soporta cross-tenant.
   *
   * @param className — Nombre de la clase
   * @param id — ObjectId del documento
   * @param document — Datos a actualizar
   * @param options — targetAppId, useMasterKey
   * @returns Documento actualizado
   */
  update: async (
    className: string,
    id: string,
    document: Record<string, any>,
    options?: ZenDBWriteOptions,
  ): Promise<any> => {
    zenNoTriggers(options);
    const crud = crudOf(options);
    if (crud) {
      const { createdAt: _createdAt, ...fields } = withoutUndefined(document ?? {});
      checkSchemaUpdate(className, fields);
      return await crud.cloudUpdate(
        className,
        id,
        fields,
        await zenWriter(options?.useMasterKey),
        zenRun(options),
      );
    }
    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    if (!adapter) {
      throw new Error(`Cannot find DB adapter for targetAppId: ${options?.targetAppId}`);
    }

    const scope = zenScope(className, options?.useMasterKey);
    if (scope !== undefined) requireRequestTenant(scope ?? undefined, false);
    const fields = toUpdate(document);
    zenStampTenant(className, fields, false, options?.useMasterKey);
    checkSchemaUpdate(className, fields);
    await ZenDB._enforceAclWrite(className, id, options);
    const original = await beforeWrite(adapter, className, id, options);
    let updated;
    if (scope) {
      // Only while the row is still this customer's (101 otherwise, as a missing object).
      if (!await updateInTenant(adapter, className, id, scope, fields)) {
        throw ZenithErrors.notFound(className, id);
      }
    } else {
      updated = await adapter.update(className, id, fields);
    }
    rolesChanged(className);
    // The whole row, as /classes does (db.read): never the partial change, which has no ACL.
    const full = await afterWrite(adapter, className, id);
    if (full) publishLiveQuery(options, "update", className, full, original);
    return full ?? updated ?? { objectId: id, ...fields };
  },

  /**
   * Actualiza solo si el documento cumple las condiciones, de forma atómica en el motor.
   * Evita carreras de leer y luego escribir (reservar stock, reclamar un carrito).
   *
   * @returns Documento actualizado, o null si las condiciones no se cumplieron
   * @throws Error si el adapter activo no puede garantizar la atomicidad
   */
  updateIf: async (
    className: string,
    id: string,
    conditions: Record<string, unknown>,
    document: Record<string, any>,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<any> => {
    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    if (!adapter) {
      throw new Error(`Cannot find DB adapter for targetAppId: ${options?.targetAppId}`);
    }
    // The class and its CLP, as `update` checks them (it runs no triggers: the write is one atomic step).
    const crud = crudOf(options);
    if (crud && !zenServer(options?.useMasterKey)) {
      await crud.cloudMayWrite(
        className,
        "update",
        await zenWriter(options?.useMasterKey),
        id,
      );
    }
    if (!adapter.updateIf) {
      throw new Error(
        `Zen.DB Error: the active database adapter does not support atomic updateIf.`,
      );
    }
    const scope = zenScope(className, options?.useMasterKey);
    if (scope !== undefined) requireRequestTenant(scope ?? undefined, false);
    const fields = toUpdate(document);
    zenStampTenant(className, fields, false, options?.useMasterKey);
    checkSchemaUpdate(className, fields);
    await ZenDB._enforceAclWrite(className, id, options);
    const original = await beforeWrite(adapter, className, id, options);
    // A tenant-scoped row of another customer does not meet the conditions: null, as when they do not hold.
    const updated = await adapter.updateIf(
      className,
      id,
      scope ? { $and: [conditions ?? {}, { tenantId: scope }] } : conditions,
      fields,
    );
    rolesChanged(className);
    if (!updated) return null;
    const full = await afterWrite(adapter, className, id);
    if (full) publishLiveQuery(options, "update", className, full, original);
    return full ?? updated;
  },

  /**
   * Adds `amount` to a numeric field in one atomic step of the database and returns the new value. Concurrent
   * increments never lose an update and never answer the same value (the adapter's `increment`, or `updateIf` with
   * an `Increment`, which ScyllaDB runs as a lightweight transaction). A missing field counts from 0.
   *
   * @example
   * const n = await Zen.DB.increment("Counter", counterId, "value"); // 1, 2, 3…
   * await Zen.DB.increment("Product", id, "stock", -2, { useMasterKey: true });
   */
  increment: async (
    className: string,
    id: string,
    field: string,
    amount: number = 1,
    options?: { targetAppId?: string; useMasterKey?: boolean },
  ): Promise<number> => {
    if (typeof field !== "string" || !INCREMENT_FIELD.test(field) || NOT_INCREMENTED.has(field)) {
      throw new ZenithError(
        ZenithErrorCode.INVALID_KEY_NAME,
        `Zen.DB.increment: "${String(field)}" is not a field that can be incremented.`,
        400,
      );
    }
    if (typeof amount !== "number" || !Number.isFinite(amount)) {
      throw new ZenithError(
        ZenithErrorCode.INVALID_JSON,
        "Zen.DB.increment: amount must be a finite number.",
        400,
      );
    }
    if (typeof id !== "string" || !id) throw ZenithErrors.notFound(className, String(id));
    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    if (!adapter) {
      throw new Error(`Cannot find DB adapter for targetAppId: ${options?.targetAppId}`);
    }
    // The class and its CLP, as `update` checks them (no triggers: the write is one atomic step).
    const crud = crudOf(options);
    if (crud && !zenServer(options?.useMasterKey)) {
      await crud.cloudMayWrite(
        className,
        "update",
        await zenWriter(options?.useMasterKey),
        id,
      );
    }
    if (typeof adapter.increment !== "function" && typeof adapter.updateIf !== "function") {
      throw new Error(`Zen.DB Error: the active database adapter cannot increment atomically.`);
    }
    const scope = zenScope(className, options?.useMasterKey);
    if (scope !== undefined) requireRequestTenant(scope ?? undefined, false);
    const op = { [field]: { __op: "Increment", amount } };
    checkSchemaUpdate(className, op);
    await ZenDB._enforceAclWrite(className, id, options);
    const original = await beforeWrite(adapter, className, id, options);
    // A tenant-scoped row of another customer is not there for this caller: 101, as a missing object.
    const conditions = scope ? { tenantId: scope } : {};
    let value: number | null;
    if (typeof adapter.increment === "function") {
      value = await adapter.increment(className, id, conditions, field, amount);
    } else {
      const updated = await adapter.updateIf(className, id, conditions, op);
      value = !updated
        ? null
        : typeof updated[field] === "number"
        ? updated[field]
        : Number((await afterWrite(adapter, className, id))?.[field]);
    }
    if (value === null) throw ZenithErrors.notFound(className, id);
    rolesChanged(className);
    const full = await afterWrite(adapter, className, id);
    if (full) publishLiveQuery(options, "update", className, full, original);
    return value;
  },

  /**
   * Elimina un documento de una clase de Parse.
   * Verifica ACL de escritura. Soporta cross-tenant.
   *
   * @param className — Nombre de la clase
   * @param id — ObjectId del documento
   * @param options — targetAppId, useMasterKey
   */
  delete: async (
    className: string,
    id: string,
    options?: ZenDBWriteOptions,
  ): Promise<void> => {
    zenNoTriggers(options);
    const crud = crudOf(options);
    if (crud) {
      await crud.cloudDelete(
        className,
        id,
        await zenWriter(options?.useMasterKey),
        zenRun(options),
      );
      return;
    }
    const adapter = options?.targetAppId
      ? ZenAppRegistry.get(options.targetAppId)?.db
      : ZenDB.getAdapter();
    if (!adapter) {
      throw new Error(`Cannot find DB adapter for targetAppId: ${options?.targetAppId}`);
    }

    const scope = zenScope(className, options?.useMasterKey);
    if (scope !== undefined) requireRequestTenant(scope ?? undefined, false);
    await ZenDB._enforceAclWrite(className, id, options);
    const original = await beforeWrite(adapter, className, id, options);
    if (scope) {
      if (!await deleteInTenant(adapter, className, id, scope)) {
        throw ZenithErrors.notFound(className, id);
      }
    } else {
      await adapter.delete(className, id);
    }
    rolesChanged(className);
    if (original) publishLiveQuery(options, "delete", className, original);
  },
};

// A call with `targetAppId` runs as that app's: its triggers, schemas and roles, never the calling app's. `at` is where
// each method takes its options.
for (
  const [method, at] of [
    ...[["find", 2], ["findOne", 2], ["count", 2], ["insert", 2], ["update", 3], ["updateIf", 4]],
    ...[["increment", 4], ["delete", 2]],
  ] as const
) {
  // deno-lint-ignore no-explicit-any
  const calls = ZenDB as any;
  const run = calls[method];
  // deno-lint-ignore no-explicit-any
  calls[method] = async (...args: any[]) => {
    const target = args[at]?.targetAppId;
    const store = zenithContext.getStore();
    if (!target || target === store?.appId) return await run(...args);
    return await zenithContext.run(
      { ...(store ?? { job: "Zen.App" }), appId: target, microApp: undefined },
      () => run(...args),
    );
  };
}

// ─── Customers' keys (Zen.Keys) ─────────────────────────────

/** A customer key as `Zen.Keys` lists it: never the hash nor the secret. */
export interface ZenKeyRecord {
  id: string;
  name?: string;
  tenantId?: string;
  scopes: string[];
  metadata?: Record<string, unknown>;
  createdAt?: string;
  expiresAt?: string;
  revokedAt?: string;
  [k: string]: unknown;
}

interface TenantKeysPiece {
  list(appId: string, tenantId: string): Promise<ZenKeyRecord[]>;
  create(
    appId: string,
    tenantId: string,
    draft: {
      name: string;
      scopes?: string[];
      metadata?: Record<string, unknown>;
      expiresIn?: string;
    },
    by: { principal: { kind: "master" }; scopes: readonly ["*"]; createdBy: string },
  ): Promise<{ key: string; record: ZenKeyRecord }>;
  revoke(
    appId: string,
    tenantId: string,
    keyId: string,
    revokedBy: string,
    reason: string,
  ): Promise<void>;
}

const keysPiece = (): { keys: TenantKeysPiece; appId: string } => {
  const engine = ZENITH_ENGINE.current;
  const keys = (engine?.["tenantManager"] as { keys?: TenantKeysPiece } | undefined)?.keys;
  if (!keys) {
    throw new Error(
      engine
        ? "Zen.Keys: the multiTenant piece is off (features.multiTenant)."
        : "Zen.Keys: the engine has not started yet.",
    );
  }
  const appId = appToUse("Zen.Keys");
  if (!appId) throw new Error("Zen.Keys: no app to work on.");
  return { keys, appId };
};

/** A refusal with its Parse code (`Zen.Error`), as `/t/:tenantId/keys` answers it. */
const asZenError = (e: unknown): never => {
  const err = e as { code?: number; message?: string };
  if (typeof err?.code === "number") throw new ZenCloudError(err.code, err.message ?? "");
  throw e;
};

/**
 * A customer's API keys from Cloud Code, as the server itself (the master key): the rules of `/t/:tenantId/keys`
 * apply (no `*`, the micro-apps' key policies, the licences' cap on active keys, the last `tenant:admin` key stays).
 * Who may ask for what is the calling function's job: check the user's role in the tenant before calling.
 * The secret comes back once, from `create`; never log it.
 *
 * @example
 * const { key, record } = await Zen.Keys.create("acme", { name: "bot", scopes: ["functions:invoke"] });
 * const keys = await Zen.Keys.list("acme");
 * await Zen.Keys.revoke("acme", record.id);
 */
export const ZenKeys = {
  list: async (tenantId: string): Promise<ZenKeyRecord[]> => {
    const { keys, appId } = keysPiece();
    return await keys.list(appId, tenantId).catch(asZenError);
  },
  create: async (
    tenantId: string,
    draft: {
      name: string;
      scopes?: string[];
      metadata?: Record<string, unknown>;
      expiresIn?: string;
    },
  ): Promise<{ key: string; record: ZenKeyRecord }> => {
    const { keys, appId } = keysPiece();
    return await keys.create(appId, tenantId, draft, {
      principal: { kind: "master" },
      scopes: ["*"],
      createdBy: "cloud",
    }).catch(asZenError);
  },
  revoke: async (
    tenantId: string,
    keyId: string,
    reason = "revoked from Cloud Code",
  ): Promise<void> => {
    const { keys, appId } = keysPiece();
    await keys.revoke(appId, tenantId, keyId, "cloud", reason).catch(asZenError);
  },
};

// ─── Customers' members (Zen.Tenants) ───────────────────────

/** A member of a customer, as `Zen.Tenants.members` lists it. */
export interface ZenTenantMember {
  userId: string;
  /** `_TenantMember.role` as stored (`member` by default), never translated by a micro-app. */
  role: string;
  createdAt?: string;
  /** The `_User`'s username and email, when that user still exists. */
  username?: string | null;
  email?: string | null;
  /** True when the `_User` no longer exists. */
  missing?: true;
}

interface TenantMembersPiece {
  memberRole(tenantId: string, userId: string): Promise<string | null>;
  listMembers(tenantId: string): Promise<ZenTenantMember[]>;
}

const tenantsPiece = (): TenantMembersPiece => {
  const engine = ZENITH_ENGINE.current;
  const piece = engine?.["tenantManager"] as Partial<TenantMembersPiece> | undefined;
  if (typeof piece?.memberRole !== "function" || typeof piece?.listMembers !== "function") {
    throw new Error(
      engine
        ? "Zen.Tenants: the multiTenant piece is off (features.multiTenant)."
        : "Zen.Tenants: the engine has not started yet.",
    );
  }
  return piece as TenantMembersPiece;
};

const nonEmpty = (what: string, v: unknown): string => {
  if (typeof v !== "string" || !v) throw new ZenCloudError(142, `${what}: a non-empty string.`);
  return v;
};

/**
 * A customer's members from Cloud Code, as the server itself (master-equivalent): any customer, any user. Who may
 * ask about whom is the calling function's job; check `request.principal` before answering a client with this.
 * Roles are the stored ones (`_TenantMember.role`), not a micro-app's `tenantRoles` names.
 *
 * @example
 * const role = await Zen.Tenants.memberRole("acme", req.user.objectId); // "admin" | "member" | … | null
 * const admins = await Zen.Tenants.members("acme", { role: "admin" });
 */
export const ZenTenants: {
  memberRole(tenantId: string, userId: string): Promise<string | null>;
  members(tenantId: string, opts?: { role?: string }): Promise<ZenTenantMember[]>;
} = {
  memberRole: async (tenantId: string, userId: string): Promise<string | null> => {
    const piece = tenantsPiece();
    return await piece.memberRole(nonEmpty("tenantId", tenantId), nonEmpty("userId", userId));
  },
  members: async (tenantId: string, opts: { role?: string } = {}): Promise<ZenTenantMember[]> => {
    const piece = tenantsPiece();
    const all = await piece.listMembers(nonEmpty("tenantId", tenantId));
    return opts.role === undefined ? all : all.filter((m) => m.role === opts.role);
  },
};

// ─── Events and notifications (Zen.Events, Zen.Notifications) ─

/**
 * The engine's side of `Zen.Events`: the durable queue's worker (`runStored`, registered at boot) and `idle` for
 * tests. Cloud Code uses {@link ZenEvents}.
 */
export const zenEventsEngine: ZenEventsInternals = createZenEvents({
  engine: () => ZENITH_ENGINE.current as never,
  defaultAppId: () => appToUse("Zen.Events"),
});

/**
 * Events between micro-apps of the same customer: `Zen.Events.emit("inventory.item.low", payload)` and
 * `Zen.Events.on("inventory.item.low", (event) => …)`. Handlers run after `emit` returns, in the emitter's customer,
 * each isolated. In process by default (at most once, this replica); `{ durable: true }` goes through the durable
 * queue (at least once, any replica): dedupe by `event.id`. See core/cloud-events.ts.
 *
 * @example
 * Zen.Events.on("inventory.item.low", async (e) => {
 *   await Zen.Notifications.send(e.payload.ownerId, { title: "Low stock", body: e.payload.name });
 * });
 * await Zen.Events.emit("inventory.item.low", { itemId, name, ownerId });
 */
export const ZenEvents: ZenEventsAPI = {
  on: (name, handler, options) => zenEventsEngine.on(name, handler, options),
  emit: (name, payload, options) => zenEventsEngine.emit(name, payload, options),
};

/**
 * `Zen.Notifications.send(userId, { title, body, link })`: stored in `Notification` and delivered at once (SSE
 * stream, engine-push). Inside a customer's request only to its members (notifications piece).
 *
 * @example
 * await Zen.Notifications.send(req.user.objectId, { title: "Export ready", body: "42 rows", link: "/exports/7" });
 */
export const ZenNotifications: ZenNotificationsAPI = createZenNotifications({
  engine: () => ZENITH_ENGINE.current as never,
});

/**
 * `Zen.Cms`: published content and its drafts from Cloud Code (cms piece), as the server and in the request's
 * customer.
 *
 * @example
 * const { results } = await Zen.Cms.list("post", { locale: "es", limit: 5 });
 */
export const ZenCms: ZenCmsAPI = createZenCms({ engine: () => ZENITH_ENGINE.current });

// ─── Licences and usage (Zen.Apps.license, Zen.Metering) ────

/** A piece of the engine for Cloud Code, or a clear error naming the feature that turns it on. */
const enginePiece = <T>(api: string, name: string, feature: string): T => {
  const engine = ZENITH_ENGINE.current;
  const piece = engine?.[name] as T | undefined;
  if (!piece) {
    throw new Error(
      engine
        ? `${api}: the ${feature} piece is off (features.${feature}).`
        : `${api}: the engine has not started yet.`,
    );
  }
  return piece;
};

const zenWorkers = createZenWorkers({
  current: () => registeringEngine(),
  piece: enginePiece,
});

/**
 * `Zen.Queue` (queue piece): work for later, with retries, that survives a restart and is shared by the replicas.
 *
 * @example
 * Zen.Queue.registerWorker("report", async ({ customer }, { jobId }) => await buildReport(customer, jobId));
 * await Zen.Queue.enqueue("report", { customer: "acme" }, { idempotencyKey: "report-acme-2027-01" });
 */
export const ZenQueue: ZenQueueAPI = zenWorkers.queue;

/** `Zen.Email` (emailSync piece): the adapter of a mail provider, and reading a channel from a scheduled job. */
export const ZenEmail: ZenEmailAPI = zenWorkers.email;

/** `Zen.Calendar` (calendarSync piece): the adapter of a calendar provider, and reading a channel from a job. */
export const ZenCalendar: ZenCalendarAPI = zenWorkers.calendar;

/** `Zen.Automation` (automation piece): actions of your own for the rules. */
export const ZenAutomation: ZenAutomationAPI = zenWorkers.automation;

/** `Zen.Workflows` (workflow piece): the workflows of the project, defined in its code. */
export const ZenWorkflows: ZenWorkflowsAPI = zenWorkers.workflows;

export interface ZenCacheAPI {
  /** The stored value, or null. With Redis away it is null too. */
  get<T = any>(key: string): Promise<T | null>;
  /** Stores a value for `ttlMs` (5 minutes by default). */
  set(key: string, value: unknown, options?: { ttlMs?: number; tags?: string[] }): Promise<void>;
  /** Whether it was there. Throws when Redis does not answer. */
  delete(key: string): Promise<boolean>;
  /** Deletes what was stored with `tag`; how many. */
  invalidateByTag(tag: string): Promise<number>;
  /** The stored value, or the one `fn` gives, which it stores. */
  wrap<T>(
    key: string,
    fn: () => Promise<T>,
    options?: { ttlMs?: number; tags?: string[] },
  ): Promise<T>;
}

/**
 * `Zen.Cache` (cache piece): results that cost to work out. It is the server's and checks no permission: put the user
 * or the customer in the key of what is theirs.
 *
 * @example
 * const rate = await Zen.Cache.wrap(`rate:${currency}`, () => askRate(currency), { ttlMs: 3_600_000 });
 */
export const ZenCache: ZenCacheAPI = {
  get: async (key) => await enginePiece<ZenCacheAPI>("Zen.Cache", "cache", "cache").get(key),
  set: async (key, value, options) =>
    await enginePiece<ZenCacheAPI>("Zen.Cache", "cache", "cache").set(key, value, options),
  delete: async (key) => await enginePiece<ZenCacheAPI>("Zen.Cache", "cache", "cache").delete(key),
  invalidateByTag: async (tag) =>
    await enginePiece<ZenCacheAPI>("Zen.Cache", "cache", "cache").invalidateByTag(tag),
  wrap: async (key, fn, options) =>
    await enginePiece<ZenCacheAPI>("Zen.Cache", "cache", "cache").wrap(key, fn, options),
};

export interface ZenResilienceAPI {
  /**
   * Calls `fn` unless its last `threshold` calls (5) failed in a row: then it fails at once for `resetTimeoutMs` (30 s),
   * or gives what `fallback` says.
   */
  execute<T>(
    name: string,
    fn: () => Promise<T>,
    options?: { threshold?: number; resetTimeoutMs?: number; fallback?: (error: Error) => T },
  ): Promise<T>;
}

/** `Zen.Resilience` (resilience piece): stop calling a service that is down. Each process counts its own. */
export const ZenResilience: ZenResilienceAPI = {
  execute: async (name, fn, options) =>
    await enginePiece<ZenResilienceAPI>("Zen.Resilience", "resilience", "resilience")
      .execute(name, fn, options),
};

/** What `Zen.Compliance.recordAudit` stores, besides the moment and the signature. */
export interface ZenAuditEntry {
  /** Who did it. */
  actor: string;
  /** What they did. */
  action: string;
  /** On what kind of thing, and which one. */
  resource: string;
  resourceId: string;
  ipAddress?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
}

/** `Zen.Compliance` (compliance piece): the audit trail. */
export const ZenCompliance: {
  /** Stores a signed entry; throws when it could not be stored. */
  recordAudit(entry: ZenAuditEntry): Promise<{ objectId: string; timestamp: string }>;
} = {
  async recordAudit({ actor, action, resource, resourceId, ipAddress, userAgent, metadata }) {
    const piece = enginePiece<{ recordAudit(e: ZenAuditEntry): Promise<any> }>(
      "Zen.Compliance",
      "compliance",
      "compliance",
    );
    for (const [name, v] of Object.entries({ actor, action, resource, resourceId })) {
      if (typeof v !== "string" || !v) {
        throw new TypeError(`Zen.Compliance.recordAudit: ${name} is required.`);
      }
    }
    // Only these: the moment, the id and the signature are the server's.
    const { objectId, timestamp } = await piece.recordAudit({
      actor,
      action,
      resource,
      resourceId,
      ...(ipAddress ? { ipAddress } : {}),
      ...(userAgent ? { userAgent } : {}),
      ...(metadata ? { metadata } : {}),
    });
    return { objectId, timestamp };
  },
};

/** What a request of the micro-app sees (`request.license`): plan, status and effective limits. */
export interface ZenEffectiveLicense {
  /** The micro-app the license is for. */
  app: string;
  /** The plan of the license. */
  plan: string;
  /** `active`, `suspended` or `revoked`. */
  status: string;
  /** The effective limits: the plan's, overridden by the license's own. */
  limits: Record<string, unknown>;
  /** Present, and true, on an unlimited license: every numeric limit reads `null`. */
  unlimited?: true;
  /** When the license ends (ISO 8601), if it does. */
  expiresAt?: string;
}

/**
 * `Zen.Apps`: declare micro-apps, and read a customer's licence of one (`license`): the licence in force with its
 * effective limits (the plan's, then the licence's own), or null without one. Cached for 30 s, as the gate reads it.
 *
 * @example
 * const lic = await Zen.Apps.license("acme", "memory"); // { app, plan, status, limits, expiresAt? } | null
 */
export const ZenAppsApi = {
  define: ZenApps.define,
  get: ZenApps.get,
  list: ZenApps.list,
  license: async (tenantId: string, app: string): Promise<ZenEffectiveLicense | null> => {
    const lic = enginePiece<{
      current(t: string, a: string): Promise<unknown>;
      effective(l: unknown): ZenEffectiveLicense;
    }>("Zen.Apps.license", "licenses", "licenses");
    const l = await lic.current(tenantId, app);
    return l ? lic.effective(l) : null;
  },
};

interface LicensesPiece {
  current(t: string, a: string): Promise<unknown>;
  effective(l: unknown): ZenEffectiveLicense;
  plans(app: string): Promise<Record<string, Record<string, unknown>>>;
  set(
    tenantId: string,
    app: string,
    patch: ZenLicensePatch,
    opts: ZenLicenseSetOptions,
  ): Promise<Record<string, unknown>>;
  invalidate(tenantId?: string, app?: string): Promise<void>;
}
const licensesPiece = (api: string) => enginePiece<LicensesPiece>(api, "licenses", "licenses");

/** Who asks `Zen.Licenses.set` for a change (audited), and whether it may lift a cap. */
export interface ZenLicenseSetOptions {
  /** Who asks: a user id, a job name… Required. */
  by: string;
  /** The calling function's name, for the audit. */
  fn?: string;
  /**
   * Needed to lift a cap: `unlimited: true`, a limit set to `null`, or a number above every declared plan's. Check
   * who asks first (only a superadmin should).
   */
  allowLift?: boolean;
}

/** What `Zen.Licenses.set` changes: any of these fields; `null` dates remove them. */
export interface ZenLicensePatch {
  plan?: string;
  /** Per limit, a number or `null` (no limit); other fields are the micro-app's own. */
  limits?: Record<string, unknown>;
  unlimited?: boolean;
  status?: "active" | "suspended" | "revoked";
  startsAt?: string | null;
  expiresAt?: string | null;
}

/**
 * `Zen.Licenses` (licenses piece): the one place that resolves a customer's limits, so no app repeats the merge.
 *
 * - `effective(tenantId, app)`: the license in force with its effective limits (declared plan, the operator's
 *   override, the license's own; `null` = no limit), or null. Cached for 30 s, as the gate reads it.
 * - `plans(app)`: the app's plans as they read now, overrides applied.
 * - `set(tenantId, app, patch, { by, fn?, allowLift? })`: changes the customer's license of the app (the one in
 *   force, else the newest), or creates it (then `plan` is required, and a declared one). Runs as the server: whoever
 *   calls it checks who may. Audited with before and after; lifting a cap throws without `allowLift`.
 * - `invalidate(tenantId?, app?)`: drops cached licenses here and, with `REDIS_URI`, in every replica.
 *
 * @example
 * const lic = await Zen.Licenses.effective("acme", "memory");
 * const cap = typeof lic?.limits.maxRecords === "number" ? lic.limits.maxRecords : Infinity;
 */
/**
 * The permissions roles can hold (rbac piece). Cloud code declares the ones its functions check, so the dashboard
 * offers them and `/admin/roles` accepts them; checking them stays in the function.
 *
 * @example
 * ```ts
 * Zen.Permissions.declare([{ name: "orders:refund", description: "Refund an order" }]);
 * ```
 */
export const ZenPermissions = {
  /** Declares `area:action` permissions; a name a piece declared is refused. */
  declare: (list: readonly PermissionInfo[]): void => declarePermissions(list),
  /** Every declared permission (pieces' and code's), sorted by name. */
  list: (): PermissionInfo[] => permissionCatalogue(),
};

export const ZenLicenses = {
  effective: async (tenantId: string, app: string): Promise<ZenEffectiveLicense | null> => {
    const lic = licensesPiece("Zen.Licenses.effective");
    const l = await lic.current(tenantId, app);
    return l ? lic.effective(l) : null;
  },
  plans: (app: string): Promise<Record<string, Record<string, unknown>>> =>
    licensesPiece("Zen.Licenses.plans").plans(app),
  set: (
    tenantId: string,
    app: string,
    patch: ZenLicensePatch,
    opts: ZenLicenseSetOptions,
  ): Promise<Record<string, unknown>> => {
    const store = zenithContext.getStore();
    return licensesPiece("Zen.Licenses.set").set(tenantId, app, patch, {
      ...opts,
      fn: opts?.fn ?? store?.job ?? store?.microApp,
    });
  },
  invalidate: (tenantId?: string, app?: string): Promise<void> =>
    licensesPiece("Zen.Licenses.invalidate").invalidate(tenantId, app),
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * `Zen.Metering.usage(month, { tenantId })`: a month's usage (`YYYY-MM`), as `GET /metering/usage` serves it to the
 * master key: totals (billable = ok + error, without the operator's requests) and breakdowns by customer, micro-app, subject, operation and day.
 * Without `tenantId`, every customer of the app. Who may read whose usage is the calling function's job.
 */
/** One row of a usage breakdown. */
export interface ZenUsageCount {
  ok: number;
  error: number;
  denied: number;
}

/** A month's usage, as `GET /metering/usage` serves it. */
export interface ZenUsage {
  month: string;
  tenantId?: string;
  totals: ZenUsageCount & {
    billable: number; /** Requests of the operator acting in customers: counted, not billed. */
    operator?: number;
  };
  byTenant?: Record<string, ZenUsageCount>;
  byMicroApp: Record<string, ZenUsageCount>;
  bySubject: Record<string, ZenUsageCount>;
  byOperation: Record<string, ZenUsageCount>;
  byDay: Record<string, ZenUsageCount>;
}

export const ZenMetering: {
  usage(month: string, opts?: { tenantId?: string }): Promise<ZenUsage>;
} = {
  usage: async (month: string, opts: { tenantId?: string } = {}): Promise<ZenUsage> => {
    if (!MONTH.test(month)) throw new ZenCloudError(142, "month: YYYY-MM.");
    const m = enginePiece<
      { usage(appId: string, month: string, tenantId?: string): Promise<unknown> }
    >(
      "Zen.Metering",
      "metering",
      "metering",
    );
    const appId = appToUse("Zen.Metering");
    if (!appId) throw new Error("Zen.Metering: no app to work on.");
    return await m.usage(appId, month, opts.tenantId) as ZenUsage;
  },
};

/**
 * `Zen.CDN` (cdn piece): purges the customer's CDN from Cloud Code, as durable jobs with retries.
 *
 * @example
 * await Zen.CDN.purge({ urls: ["https://www.example.com/blog/hello"], tags: ["blog"] });
 */
export const ZenCDN: CdnApi = {
  capabilities: () => enginePiece<CdnApi>("Zen.CDN", "cdn", "cdn").capabilities(),
  purge: async (what) => await enginePiece<CdnApi>("Zen.CDN", "cdn", "cdn").purge(what),
  tagHeaders: (tags) => enginePiece<CdnApi>("Zen.CDN", "cdn", "cdn").tagHeaders(tags),
};

/**
 * `Zen.SMS` (sms piece): text messages, limited per number and per country (`sms.countries`).
 *
 * @example
 * await Zen.SMS.send({ to: "+34600000000", text: "Your order is on its way" });
 */
export const ZenSMS: SmsApi = {
  send: async (draft) => await enginePiece<SmsApi>("Zen.SMS", "sms", "sms").send(draft),
};

/**
 * `Zen.Media` (mediaSfu piece): who is in a call, taking a person out, muting them, closing the room and recording it.
 *
 * @example
 * await Zen.Media.remove({ roomId: "standup", participantId: user.id });
 */
export const ZenMedia: MediaApi = {
  participants: async (room) => await mediaPiece().participants(room),
  remove: async (room) => await mediaPiece().remove(room),
  mute: async (room) => await mediaPiece().mute(room),
  close: async (room) => await mediaPiece().close(room),
  startRecording: async (room) => await mediaPiece().startRecording(room),
  stopRecording: async (room) => await mediaPiece().stopRecording(room),
  recordings: async (room) => await mediaPiece().recordings(room),
};
const mediaPiece = () => enginePiece<MediaApi>("Zen.Media", "media-sfu", "mediaSfu");

/** `Zen.Channels`: messages between connected clients, and presence. */
export interface ZenChannelsAPI {
  /**
   * Who may use a channel, or every channel that starts with a prefix (`room:*`). A channel without a rule is closed.
   *
   * @example
   * Zen.Channels.define("lobby", { join: "user" });
   * Zen.Channels.define("room:*", {
   *   join: async ({ match, user }) =>
   *     !!user && !!(await Zen.DB.findOne("Room", { where: { objectId: match, members: user.objectId } }, { useMasterKey: true })),
   * });
   */
  define(pattern: string, rule: ChannelRule): void;
  /** Sends to everybody in the channel, on every replica. Not stored: who is not connected misses it. */
  broadcast(
    channel: string,
    event: string,
    payload?: unknown,
    options?: { tenantId?: string; targetAppId?: string },
  ): Promise<void>;
  /** Who is in the channel, on every replica. */
  members(
    channel: string,
    options?: { tenantId?: string; targetAppId?: string },
  ): Promise<ChannelMember[]>;
}

const channelHub = (options: { targetAppId?: string }): ChannelHub => {
  const app = ZenAppRegistry.get(options.targetAppId ?? appToUse("Zen.Channels") ?? "");
  if (!app?.channels) {
    throw new Error("Zen.Channels: the realtime piece is off, or the engine has not started yet.");
  }
  return app.channels;
};

export const ZenChannels: ZenChannelsAPI = {
  define: defineChannel,
  broadcast: async (channel, event, payload, options = {}) =>
    await channelHub(options).broadcast(channel, event, payload, options),
  members: async (channel, options = {}) => await channelHub(options).members(channel, options),
};

/** What a point stored from Cloud Code belongs to ({@link ZenVectorDB.upsert}). */
export interface ZenVectorOwnership {
  /** Who may find it. Without it, the request's user; as the server, only the server. */
  acl?: unknown;
  /** The customer; without it, the request's. */
  tenantId?: string | null;
}

/** Options of {@link ZenVectorDB.search}. */
export type ZenVectorQuery = Omit<VectorQueryOptions, "caller"> & {
  /** Searches as the server, over every ACL (and every customer, with `tenantId` or outside a request of one). */
  useMasterKey?: boolean;
};

const vectorPiece = () => enginePiece<VectorDBApi>("Zen.VectorDB", "vectordb", "vectordb");

/**
 * `Zen.VectorDB` (vectordb piece): embeddings and semantic search from Cloud Code. A search runs as the request's
 * user: only the points of its customer whose ACL lets it read. Creating, storing and deleting are the server's.
 *
 * @example
 * await Zen.VectorDB.createCollection("docs", 1024);
 * await Zen.VectorDB.upsert("docs", "faq-1", "Returns take 30 days", { kind: "faq" }, { acl: { "*": { read: true } } });
 * const hits = await Zen.VectorDB.search("docs", "how long do I have to return it?", { topK: 3 });
 */
export const ZenVectorDB: {
  embed(text: string): Promise<number[]>;
  createCollection(
    name: string,
    dimension: number,
    options?: { distance?: VectorDistance },
  ): Promise<VectorCollection>;
  listCollections(): Promise<VectorCollection[]>;
  dropCollection(name: string): Promise<void>;
  upsert(
    collection: string,
    id: string,
    vector: number[] | string,
    metadata?: Record<string, unknown>,
    ownership?: ZenVectorOwnership,
  ): Promise<{ upserted: true; id: string }>;
  search(
    collection: string,
    query: number[] | string,
    options?: ZenVectorQuery,
  ): Promise<VectorHit[]>;
  delete(collection: string, id: string, options?: { tenantId?: string | null }): Promise<void>;
} = {
  embed: async (text) => await vectorPiece().embed(text),
  createCollection: async (name, dimension, options) =>
    await vectorPiece().createCollection(name, dimension, options),
  listCollections: async () => await vectorPiece().listCollections(),
  dropCollection: async (name) => await vectorPiece().dropCollection(name),
  upsert: async (collection, id, vector, metadata, ownership = {}) => {
    const caller = await zenWriter();
    const mine = caller.user && !caller.master
      ? { [caller.user.objectId]: { read: true, write: true } }
      : undefined;
    return await vectorPiece().upsert(collection, id, vector, metadata, {
      acl: ownership.acl ?? mine,
      tenantId: ownership.tenantId === undefined ? caller.requestTenant : ownership.tenantId,
    });
  },
  search: async (collection, query, { useMasterKey, ...options } = {}) =>
    await vectorPiece().search(collection, query, {
      ...options,
      caller: await zenWriter(useMasterKey),
    }),
  delete: async (collection, id, options = {}) => {
    const { requestTenant } = await zenWriter();
    const tenantId = options.tenantId === undefined ? requestTenant : options.tenantId;
    await vectorPiece().delete(collection, id, { tenantId });
  },
};

/** What every {@link ZenAI} call takes besides its own options. */
export interface ZenAIOptions {
  /** A name of `aiConfig.providers`, or `tenant` for the customer's own service; without it, the default one. */
  provider?: string;
  /** Runs as the server: outside the limit per user and, in `rag`, over every ACL. */
  useMasterKey?: boolean;
}

/** `limited` and `caller` are decided here, from `useMasterKey`. */
type ZenAICall<T> = Omit<T, "limited" | "caller"> & ZenAIOptions;

/** `Zen.Files`: where the files of each customer go. */
export const ZenFiles: {
  /**
   * The customers' own buckets (`files.tenantStorage`). It checks nobody's permission: the function that calls it does.
   */
  readonly tenants: FileTenantConnections;
} = {
  get tenants() {
    const found = enginePiece<{ tenants?: FileTenantConnections }>("Zen.Files", "storage", "files")
      .tenants;
    if (found) return found;
    throw new Error("Zen.Files.tenants: it is off (files.tenantStorage).");
  },
};

const aiPiece = () => enginePiece<AiApi>("Zen.AI", "ai", "ai");
const conversation = (messages: string | AiMessage[]): AiMessage[] =>
  typeof messages === "string" ? [{ role: "user", content: messages }] : messages;

/**
 * `Zen.AI` (ai piece): the project's language models from Cloud Code. Each call counts against the limit of the user
 * who made the request (`aiConfig.limits`).
 *
 * @example
 * const { text } = await Zen.AI.chat("Summarise this in one line: …");
 *
 * const { reply } = await Zen.AI.run("What do I have to do today?", {
 *   tools: [{
 *     name: "my_tasks",
 *     description: "The user's pending tasks",
 *     parameters: { type: "object", properties: {} },
 *     run: () => Zen.DB.find("Task", { where: { status: "todo" } }), // as the request's user
 *   }],
 * });
 */
export const ZenAI: {
  /** One reply. A text is a conversation of one user message. */
  chat(messages: string | AiMessage[], options?: ZenAICall<AiChatOptions>): Promise<AiReply>;
  /** The reply as it is written: pieces of text, then the whole of it. */
  stream(
    messages: string | AiMessage[],
    options?: ZenAICall<AiChatOptions>,
  ): AsyncGenerator<AiEvent>;
  /** A reply with tools that run until the model answers. */
  run<C = unknown>(
    messages: string | AiMessage[],
    options?: ZenAICall<AiRunOptions<C>>,
  ): Promise<AiRunResult>;
  /** An answer from a `vectordb` collection, with the passages the request's user may read. */
  rag(
    query: string,
    options?: ZenAICall<AiRagOptions>,
  ): Promise<AiReply & { sources: AiSource[] }>;
  /** One vector per text, with the provider that has `embeddingModel`. */
  embed(
    texts: string[],
    options?: ZenAICall<{ model?: string }>,
  ): Promise<number[][]>;
  /**
   * The customers' own AI services (`aiConfig.tenantConnections`), used with `provider: "tenant"`. It checks nobody's
   * permission: the function that calls it does.
   */
  readonly tenants: AiTenantConnections;
} = {
  get tenants() {
    const found = aiPiece().tenants;
    if (found) return found;
    throw new Error("Zen.AI.tenants: it is off (aiConfig.tenantConnections).");
  },
  chat: async (messages, { provider, useMasterKey, ...options } = {}) =>
    await aiPiece().chat(provider, conversation(messages), { ...options, limited: !useMasterKey }),
  stream: async function* (messages, { provider, useMasterKey, ...options } = {}) {
    yield* aiPiece().stream(provider, conversation(messages), {
      ...options,
      limited: !useMasterKey,
    });
  },
  run: async (messages, { provider, useMasterKey, ...options } = {}) =>
    await aiPiece().run(provider, conversation(messages), { ...options, limited: !useMasterKey }),
  rag: async (query, { provider, useMasterKey, ...options } = {}) =>
    await aiPiece().rag(provider, query, {
      ...options,
      limited: !useMasterKey,
      caller: await zenWriter(useMasterKey),
    }),
  embed: async (texts, { useMasterKey, ...options } = {}) =>
    await aiPiece().embed(texts, { ...options, limited: !useMasterKey }),
};

// ─── Configuración Global (Zen.Config) ──────────────────────

interface ParseConfigPiece {
  get(): Promise<{ params: Record<string, unknown> }>;
  update(body: unknown): Promise<unknown>;
}

const configPiece = (): ParseConfigPiece => {
  const engine = ZENITH_ENGINE.current;
  const piece = engine?.["parse-config"] as ParseConfigPiece | undefined;
  if (!piece) {
    throw new Error(
      engine
        ? "Zen.Config: the parseConfig piece is off (features.parseConfig)."
        : "Zen.Config: the engine has not started yet.",
    );
  }
  return piece;
};

interface AgentsPiece {
  registerAgent(agent: ADKAgentDef): ADKAgentDef;
  registerTool(tool: ADKTool): ADKTool;
  createSession(agentId: string, ctx: unknown): Promise<{ objectId: string }>;
  authorizeSession(agentId: string, sessionId: string, ctx: unknown): Promise<void>;
  run(agentId: string, input: string, ctx: unknown, sessionId?: string): Promise<ZenAgentResult>;
}
const agentsPiece = () => enginePiece<AgentsPiece>("Zen.Agents", "adkAgents", "agents");

/** The answer of an agent. */
export interface ZenAgentResult {
  agentId: string;
  sessionId?: string;
  finalAnswer: string;
  /** What it wrote, the tools it ran and what they answered. */
  iterations: AgentStep[];
  durationMs: number;
}

/**
 * `Zen.Agents` (agents piece): your own agents and tools, registered when Cloud Code loads, and runs of any agent.
 * A run acts as the request's user: its tools get that user in `ctx.user`, and `Zen.DB` applies its permissions.
 * Without a user (a job, a workflow's step) it reads only what is public: the text an agent gets may tell it what to
 * do, so it has full access only with `useMasterKey: true`.
 *
 * @example
 * Zen.Agents.registerAgent({
 *   id: "my_tasks", name: "Tasks", description: "Answers about the user's tasks", isBuiltin: false,
 *   systemPrompt: "Answer briefly.", userAccess: true,
 *   tools: [{ name: "tasks", description: "The user's tasks", parameters: {}, handler: () => Zen.DB.find("Task", {}) }],
 * });
 */
export const ZenAgents: {
  registerAgent(agent: ADKAgentDef): void;
  registerTool(tool: ADKTool): void;
  /** Runs an agent. `sessionId` goes on with a session of the caller's (`/zen/agents/:agentId/sessions`). */
  run(
    agentId: string,
    input: string,
    options?: { sessionId?: string; useMasterKey?: boolean },
  ): Promise<ZenAgentResult>;
} = {
  registerAgent: (agent) =>
    void registerInPiece(
      registeringEngine(),
      `Zen.Agents.registerAgent("${agent?.id}")`,
      "adkAgents",
      "agents",
      (piece: AgentsPiece) => void piece.registerAgent(agent),
    ),
  registerTool: (tool) =>
    void registerInPiece(
      registeringEngine(),
      `Zen.Agents.registerTool("${tool?.name}")`,
      "adkAgents",
      "agents",
      (piece: AgentsPiece) => void piece.registerTool(tool),
    ),
  run: async (agentId, input, { sessionId, useMasterKey } = {}) => {
    const store = zenithContext.getStore();
    const master = useMasterKey === true;
    // The run's own context, so that Zen.DB in a tool has the same access. `job` and `masterKey` would be the server.
    const { job, masterKey: _key, ...request } = store ??
      { appId: appToUse("Zen.Agents") ?? "" };
    return await zenithContext.run(master ? { ...request, masterKey: true } : request, async () => {
      const { user, tenantId } = await zenWriter();
      // A job is the project's own work: nobody can start more of them.
      const limited = !master && !!store && !job;
      const ctx = { master, user: user ?? undefined, tenantId, limited };
      if (sessionId) await agentsPiece().authorizeSession(agentId, sessionId, ctx);
      return await agentsPiece().run(agentId, input, ctx, sessionId);
    });
  },
};

/**
 * The app's parameters, as `Parse.Config`: the same ones `GET /config` serves and `PUT /config` changes (the
 * parseConfig piece). Cloud Code reads every parameter, master-only ones included.
 *
 * @example
 * const welcome = await Zen.Config.get("welcome_message");
 * const all = await Zen.Config.get();
 * await Zen.Config.save({ maxUsers: 1000, featureX: true });
 */
export const ZenConfig: {
  get(key?: string): Promise<any>;
  save(
    params: Record<string, unknown>,
    options?: { masterKeyOnly?: Record<string, boolean> },
  ): Promise<void>;
} = {
  /** One parameter, or all of them. */
  get: async (key?: string) => {
    const { params } = await configPiece().get();
    return key === undefined ? { ...params } : params[key];
  },
  /** Sets the given parameters and keeps the others; `{__op: "Delete"}` removes one. */
  save: async (params, options) => {
    await configPiece().update({
      params,
      ...(options?.masterKeyOnly ? { masterKeyOnly: options.masterKeyOnly } : {}),
    });
  },
};

/** Who `Zen.Flags` answers for; the user of the request by default. */
export interface ZenFlagSubject {
  userId?: string;
  /** For someone without a session. */
  installationId?: string;
}

/**
 * The app's feature flags (`/zen/flags`), those hidden from clients included. Without a subject they answer for the
 * user of the request; in a job, for nobody in particular: only a flag that is on for everybody is on.
 *
 * @example
 * if (await Zen.Flags.isEnabled("new-checkout")) return newCheckout(req);
 * const flags = await Zen.Flags.all({ userId });
 */
export const ZenFlags: {
  /** Whether the flag is on. One that does not exist is off. */
  isEnabled(name: string, who?: ZenFlagSubject): Promise<boolean>;
  /** Every flag, by name. */
  all(who?: ZenFlagSubject): Promise<Record<string, boolean>>;
} = {
  isEnabled: async (name, who) => (await flagsPiece().evaluate(name, flagSubject(who))).enabled,
  all: async (who) => await flagsPiece().evaluateAll(flagSubject(who)),
};
const flagSubject = (who?: ZenFlagSubject): ZenFlagSubject =>
  who ?? { userId: zenithContext.getStore()?.auth?.userId };
const flagsPiece = (): {
  evaluate(name: string, who: ZenFlagSubject): Promise<{ enabled: boolean }>;
  evaluateAll(who: ZenFlagSubject): Promise<Record<string, boolean>>;
} => {
  // deno-lint-ignore no-explicit-any
  const piece = ZENITH_ENGINE.current?.["featureflags"] as any;
  if (!piece) throw new Error("Zen.Flags: the engine has not started yet.");
  return piece;
};

// ─── Logger Global (OpenTelemetry Parity & File System) ────────────────────────

const _getLogDir = () => Deno.env.get("ZENITH_LOGS_PATH");
let _logDirCreated = false;

const _ensureLogDir = (dir: string) => {
  if (_logDirCreated) return;
  try {
    Deno.mkdirSync(dir, { recursive: true });
    _logDirCreated = true;
  } catch (_e) {
    // Ignore if exists
    _logDirCreated = true;
  }
};

const _writeToFile = (level: string, msg: string, metadata?: any) => {
  const logDir = _getLogDir();
  if (!logDir) return; // Si no hay configuración, solo usa stdout

  _ensureLogDir(logDir);

  try {
    const timestamp = new Date().toISOString();
    const metaStr = metadata ? ` ${JSON.stringify(metadata)}` : "";
    const logLine = `[${timestamp}] [${level}] ${msg}${metaStr}\n`;
    Deno.writeTextFileSync(`${logDir}/zenith.log`, logLine, { append: true });
  } catch (_e) {
    // Fail silently for logger
  }
};

/**
 * Logger global ligado a OpenTelemetry para que los desarrolladores
 * puedan escribir logs fuera del contexto de una petición específica.
 * Compatible con stdout (Kubernetes) y FileSystem (On-Premise).
 */
export const ZenLogger = {
  info: (msg: string, metadata?: any): void => {
    console.log(`[Zenith][INFO] ${msg}`, metadata || "");
    _writeToFile("INFO", msg, metadata);
  },
  error: (msg: string, metadata?: any): void => {
    console.error(`[Zenith][ERROR] ${msg}`, metadata || "");
    _writeToFile("ERROR", msg, metadata);
  },
  warn: (msg: string, metadata?: any): void => {
    console.warn(`[Zenith][WARN] ${msg}`, metadata || "");
    _writeToFile("WARN", msg, metadata);
  },
  debug: (msg: string, metadata?: any): void => {
    console.debug(`[Zenith][DEBUG] ${msg}`, metadata || "");
    _writeToFile("DEBUG", msg, metadata);
  },
};

// ─── Utilidad GeoPoint (Paridad Parse.GeoPoint) ───────────────────────────────

export class ZenGeoPoint {
  latitude: number;
  longitude: number;

  constructor(
    latitude: number | { latitude: number; longitude: number } | [number, number],
    longitude?: number,
  ) {
    if (Array.isArray(latitude)) {
      this.latitude = latitude[0];
      this.longitude = latitude[1];
    } else if (typeof latitude === "object") {
      this.latitude = latitude.latitude;
      this.longitude = latitude.longitude;
    } else {
      this.latitude = latitude;
      this.longitude = longitude || 0;
    }

    if (this.latitude > 90.0 || this.latitude < -90.0) {
      throw new Error("Latitude must be within range [-90.0, 90.0]");
    }
    if (this.longitude > 180.0 || this.longitude < -180.0) {
      throw new Error("Longitude must be within range [-180.0, 180.0]");
    }
  }

  toJSON(): { __type: "GeoPoint"; latitude: number; longitude: number } {
    return { __type: "GeoPoint", latitude: this.latitude, longitude: this.longitude };
  }

  radiansTo(point: ZenGeoPoint): number {
    const dLat = (point.latitude - this.latitude) * (Math.PI / 180.0);
    const dLon = (point.longitude - this.longitude) * (Math.PI / 180.0);
    const lat1 = this.latitude * (Math.PI / 180.0);
    const lat2 = point.latitude * (Math.PI / 180.0);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.sin(dLon / 2) * Math.sin(dLon / 2) * Math.cos(lat1) * Math.cos(lat2);
    return 2 * Math.asin(Math.sqrt(a));
  }

  kilometersTo(point: ZenGeoPoint): number {
    return this.radiansTo(point) * 6371.0;
  }

  milesTo(point: ZenGeoPoint): number {
    return this.radiansTo(point) * 3958.8;
  }
}

// ─── Custom API Builder (Fase 29) ───────────────────────────────────────────────

/**
 * A route of the app's own, from Cloud Code (`Zen.API.defineRoute`, or `express.get/post/put/delete` of the cloud
 * trait). The router serves it with the same rules as the engine's routes (core/router.ts): `access` (deny by
 * default: without it the route is `master`), `scope` for API keys on `user` routes, and then `security`.
 */
export interface CustomRouteConfig {
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  path: string; // Ej: "/stripe/webhook"
  /** Who may call it; `master` when absent. */
  access?: RouteAccess;
  /** What an API key needs on a `user` route (without it, `user` routes refuse API keys). */
  scope?: RouteScope;
  /** Extra checks after `access`; the master key passes them. */
  security?: {
    /** The caller has to come with an API key (any value but `false`). */
    requireApiKey?: boolean | string;
    /** The user has to have one of these roles (names, with or without `role:`). */
    requireRoles?: string[];
  };
  /**
   * The handler. `req.rawBody` holds the body exactly as it arrived (for a signature check); `req.json()` and
   * `req.text()` still work. On an inbound route, `ctx.inbound` is `{ app, tenantId, context }`.
   */
  // deno-lint-ignore no-explicit-any
  handler: (req: RequestWithRawBody, ctx: any) => Promise<Response> | Response;
  /** Largest body the route reads, in bytes, if not the server's `maxBodyBytes` (1 MiB by default). */
  maxBodyBytes?: number;
  /**
   * Makes the route an inbound route of this micro-app (core/inbound.ts): a webhook from another service, public,
   * verified by `tenantFrom`, refused (403, code 119) without a license of the customer in force, and metered
   * under that customer. Needs `tenantFrom` and `access: "public"`.
   */
  app?: string;
  /**
   * Verifies an inbound request and answers its customer (`tenantId`, or `{ tenantId, context }`), or null to
   * refuse it (401, code 209). It runs before the handler, with `req.rawBody`. The customer must come from what it
   * verified (the integration whose secret signs the body), never from an unauthenticated header.
   */
  tenantFrom?: InboundSpec["tenantFrom"];
  /**
   * `true` lets read-only master access in (a read-only token or `readOnlyMasterKey`): for a route that writes
   * nothing. Without it that access is refused, whatever the method.
   */
  readOnly?: boolean;
  /** OpenAPI metadata (`summary`, `description`, `tags`…), as trait routes have. */
  _openapi?: Record<string, unknown>;
}

const _customRoutes: CustomRouteConfig[] = [];

/**
 * The routes of `Zen.API.defineRoute` as the router mounts them (capability `custom-routes` of the cloud trait).
 * One table for the process, like `Zen.Cloud.define`: every app of the server serves them, after the engine's own
 * routes, so they cannot shadow one. They are read when the handler is built: a route defined later is not served.
 */
export const customRouteTable: CustomRoute[] = [];

/** The routes one app defined for itself, by method and path: it serves these instead of the shared one. */
const _ownRoutes = new AppMap<string, { route: CustomRoute; config: CustomRouteConfig }>();
const routeKey = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

/** The routes the running code's app serves: its own, and the shared ones it does not replace. */
export const customRoutes = (): CustomRoute[] => [
  ...customRouteTable.filter((r) => !_ownRoutes.has(routeKey(r))),
  ...[..._ownRoutes.values()].map((own) => own.route),
];

interface CustomRoute {
  method: string;
  path: string;
  access: RouteAccess;
  scope?: RouteScope;
  maxBodyBytes?: number;
  inbound?: InboundSpec;
  readOnly?: boolean;
  // deno-lint-ignore no-explicit-any
  handler: (req: Request, ctx: any) => Promise<Response>;
  _openapi: Record<string, unknown>;
}

const ROUTE_METHODS = new Set(["GET", "POST", "PUT", "DELETE", "PATCH"]);
const refused = (status: number, code: number, error: string) =>
  new Response(JSON.stringify({ code, error }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** The `security` checks of a custom route, after the router applied `access`. */
function guardCustomRoute(config: CustomRouteConfig) {
  const roles = (config.security?.requireRoles ?? []).map((r) => String(r).replace(/^role:/, ""));
  const needsKey = config.security?.requireApiKey !== undefined &&
    config.security.requireApiKey !== false;
  // deno-lint-ignore no-explicit-any
  return async (req: Request, ctx: any): Promise<Response> => {
    if (ctx?.master !== true) {
      if (needsKey && !ctx?.apiKey) {
        return refused(403, ZenithErrorCode.OPERATION_FORBIDDEN, "This route requires an API key.");
      }
      const mine: string[] = (ctx?.user?.roles ?? []).map(String);
      if (roles.length && !roles.some((r) => mine.includes(r))) {
        return refused(
          ctx?.user ? 403 : 401,
          ctx?.user ? ZenithErrorCode.OPERATION_FORBIDDEN : ZenithErrorCode.INVALID_SESSION_TOKEN,
          ctx?.user ? "This route requires another role." : "Authentication required.",
        );
      }
    }
    // The micro-app the route belongs to: the one it names (inbound routes, `app`), else the one whose path prefix
    // (Zen.Apps.define routes) holds it. Its handler runs as that app: what it emits is its own.
    const app = config.app ?? appOfPath(config.path)?.id;
    const store = zenithContext.getStore();
    const run = async () => config.handler(await withRawBody(req), ctx);
    if (!store || store.microApp === app) return await run();
    return await zenithContext.run({ ...store, microApp: app }, run);
  };
}

const MICRO_APP_ID = /^[a-z0-9][a-z0-9_-]{0,62}$/;
/** Largest body a route of `Zen.API.defineRoute` may declare: 50 MiB, read into memory. */
const MAX_ROUTE_BODY_BYTES = 50 * 1024 * 1024;

export const ZenAPI = {
  /**
   * Serves a route of the app's own. Deny by default: without `access` it is `master`. Defining the same method and
   * path again replaces it.
   */
  defineRoute: (config: CustomRouteConfig): void => {
    const method = String(config?.method ?? "").toUpperCase();
    if (!ROUTE_METHODS.has(method)) {
      throw new Error(`Zen.API.defineRoute: unknown method ${JSON.stringify(config?.method)}`);
    }
    if (typeof config.path !== "string" || !config.path.startsWith("/")) {
      throw new Error(`Zen.API.defineRoute: the path must start with "/" (${config.path})`);
    }
    if (typeof config.handler !== "function") {
      throw new Error(`Zen.API.defineRoute(${method} ${config.path}): handler must be a function`);
    }
    const access = config.access ?? "master";
    if (!["public", "user", "master"].includes(access)) {
      throw new Error(`Zen.API.defineRoute(${method} ${config.path}): unknown access ${access}`);
    }
    const where = `Zen.API.defineRoute(${method} ${config.path})`;
    if (
      config.maxBodyBytes !== undefined &&
      (!Number.isSafeInteger(config.maxBodyBytes) || config.maxBodyBytes <= 0 ||
        config.maxBodyBytes > MAX_ROUTE_BODY_BYTES)
    ) {
      throw new Error(
        `${where}: maxBodyBytes must be a positive integer of bytes, at most ${MAX_ROUTE_BODY_BYTES}`,
      );
    }
    let inbound: InboundSpec | undefined;
    if (config.app !== undefined || config.tenantFrom !== undefined) {
      if (typeof config.app !== "string" || !MICRO_APP_ID.test(config.app)) {
        throw new Error(`${where}: app must be a micro-app id`);
      }
      if (typeof config.tenantFrom !== "function") {
        throw new Error(`${where}: an inbound route needs tenantFrom to verify its requests`);
      }
      // Explicit, so nobody opens a route by accident: the verification in tenantFrom is its access control.
      if (config.access !== "public") {
        throw new Error(`${where}: an inbound route is declared with access: "public"`);
      }
      if (config.security || config.scope) {
        throw new Error(`${where}: an inbound route does not take security or scope`);
      }
      // The app whose license and quotas it spends: the one owning its path (Zen.Apps.define routes, declared
      // before), or the micro-app whose code defines it. Never one it merely names.
      const owner = appOfPath(config.path)?.id;
      const defining = zenithContext.getStore()?.microApp;
      if (config.app !== owner && config.app !== defining) {
        throw new Error(
          `${where}: app ${config.app} must own the path (Zen.Apps.define({ id: "${config.app}", routes: [...] }) ` +
            `before the route) or define the route from its own code${
              owner ? `; the path belongs to ${owner}` : ""
            }`,
        );
      }
      inbound = { app: config.app, tenantFrom: config.tenantFrom };
    }
    const route = {
      method,
      path: config.path,
      access,
      ...(config.scope ? { scope: config.scope } : {}),
      ...(config.maxBodyBytes !== undefined ? { maxBodyBytes: config.maxBodyBytes } : {}),
      ...(inbound ? { inbound } : {}),
      ...(config.readOnly !== undefined ? { readOnly: config.readOnly === true } : {}),
      handler: guardCustomRoute(config),
      _openapi: { tags: ["Custom"], summary: `${method} ${config.path}`, ...config._openapi },
    };
    const at = customRouteTable.findIndex((r) => r.method === method && r.path === config.path);
    if (registeringApp()) {
      _ownRoutes.set(routeKey(route), {
        route,
        config: { ...config, method: method as CustomRouteConfig["method"] },
      });
    } else if (at >= 0) {
      customRouteTable[at] = route;
      _customRoutes[at] = { ...config, method: method as CustomRouteConfig["method"] };
    } else {
      customRouteTable.push(route);
      _customRoutes.push({ ...config, method: method as CustomRouteConfig["method"] });
    }
    ZenLogger.info(
      `[Zen.API] Registered custom route: ${method} ${config.path} (${access}${
        inbound ? `, inbound of ${inbound.app}` : ""
      })`,
    );
  },
  /** The routes of the running code's app: its own and the shared ones. */
  getRoutes: (): CustomRouteConfig[] => [
    ..._customRoutes.filter((r) => !_ownRoutes.has(routeKey(r))),
    ...[..._ownRoutes.values()].map((own) => own.config),
  ],
};

// ─── Plugins Export Namespace ───────────────────────────────────────────────────

/**
 * Registro de Traits de Terceros / Plugins.
 * Permite a plugins (ej. Zen.Plugins.Stripe) exponer métodos globales sin colisionar
 * con el motor core de Zenith.
 */
export const ZenPlugins: ZenithPluginsRegistry = {};

// ─── Zen.Shell (Wrapper nativo tipo zx) ───────────────────────────────────

/**
 * Interfaz de ejecución de comandos de Shell. Grado Militar y robusto.
 * Permite integraciones de terceros ejecutando binarios en el host de manera segura.
 */
/** `Zen.Shell`: runs allowlisted host binaries. */
export interface ZenShellAPI {
  /** `null` until an app sets it. */
  _allowedCommands: string[] | null;
  setAllowedCommands(commands: string[]): void;
  /** Adds to the list: each app of the process brings its own. */
  allowCommands(commands: readonly string[]): void;
  exec(
    command: string,
    args?: string[],
    options?: { cwd?: string; env?: Record<string, string> },
  ): Promise<{ stdout: string; stderr: string; code: number }>;
}

export const ZenShell: ZenShellAPI = {
  _allowedCommands: null,

  /**
   * Configura la lista blanca de binarios permitidos (Military-Grade SecOps).
   */
  setAllowedCommands(commands: string[]): void {
    this._allowedCommands = commands;
  },

  allowCommands(commands: readonly string[]): void {
    this._allowedCommands = [...new Set([...(this._allowedCommands ?? []), ...commands])];
  },

  /**
   * Ejecuta un comando en el sistema. Retorna { stdout, stderr, code }.
   * @param command Nombre del binario (ej. "git", "vault")
   * @param args Argumentos del comando
   * @param options Opciones adicionales como CWD o Env Vars
   */
  exec: async (
    command: string,
    args: string[] = [],
    options?: { cwd?: string; env?: Record<string, string> },
  ): Promise<{ stdout: string; stderr: string; code: number }> => {
    // 1. Military-Grade Allowlist Check
    if (ZenShell._allowedCommands && !ZenShell._allowedCommands.includes(command)) {
      ZenLogger.error(
        `[Zen.Shell] 🛡️ SecOps Blocked: Attempted to execute unauthorized command '${command}'`,
      );
      throw new ZenithError(
        ZenithErrorCode.SHELL_COMMAND_NOT_ALLOWED,
        `Execution of binary '${command}' is not in the allowedShellCommands allowlist.`,
        403,
      );
    }

    try {
      const cmd = new Deno.Command(command, {
        args,
        cwd: options?.cwd,
        env: options?.env,
        stdout: "piped",
        stderr: "piped",
      });
      const output = await cmd.output();
      const stdout = new TextDecoder().decode(output.stdout);
      const stderr = new TextDecoder().decode(output.stderr);

      if (!output.success) {
        throw new ZenithError(
          ZenithErrorCode.SHELL_EXECUTION_FAILED,
          `Command failed with code ${output.code}: ${stderr}`,
          500,
        );
      }
      return { stdout, stderr, code: output.code };
    } catch (err: any) {
      ZenLogger.error(`[Zen.Shell] Exec Error: ${err.message}`);
      if (err instanceof ZenithError) throw err;
      throw new ZenithError(ZenithErrorCode.SHELL_EXECUTION_FAILED, err.message, 500);
    }
  },
};

// ─── Namespace Principal (Exportación) ──────────────────────────────────────────

/**
 * Namespace principal de Zenith, equivalente al objeto `Parse` global.
 * Usado en archivos cloud/main.ts como:
 * ```
 * import { Zen } from "@zenith/core";
 * Zen.Cloud.define("hello", ...);
 * ```
 */
/**
 * Global engine reference set by createZenithApp after boot.
 * Allows cloud code files to access engine services dynamically.
 */
/** `Zen.App(appId)`: the data of another app on this server (cross-tenant, with ACL). */
export interface ZenAppHandle {
  DB: {
    // deno-lint-ignore no-explicit-any
    find(className: string, query: Record<string, any>): Promise<any[]>;
    // deno-lint-ignore no-explicit-any
    findOne(className: string, query: Record<string, any>): Promise<any>;
    // deno-lint-ignore no-explicit-any
    insert(className: string, document: Record<string, any>): Promise<any>;
    // deno-lint-ignore no-explicit-any
    update(className: string, id: string, document: Record<string, any>): Promise<any>;
    delete(className: string, id: string): Promise<void>;
  };
}

type Engine = Record<string, unknown>;
let lastEngine: Engine | null = null;
const engines = new Map<string, Engine>();

/** `current`: the engine of the running code's app. Assigning it sets the one for code of no booted app. */
export const ZENITH_ENGINE: { current: Engine | null } = {
  get current() {
    if (!engines.size) return lastEngine;
    // Inside an app that is still composing there is none yet, never another app's.
    const app = zenithContext.getStore()?.appId || (engines.size > 1 ? appToUse("Zen") : undefined);
    return app ? engines.get(app) ?? null : lastEngine;
  },
  set current(engine) {
    lastEngine = engine;
  },
};

/** Whose pieces Cloud Code registers in: its app's; for shared code, the ones of the app that is loading it. */
const registeringEngine = (): Engine | null =>
  registeringApp() ? ZENITH_ENGINE.current : lastEngine;

/** Makes `engine` what `Zen` reaches in `appId`'s code (createZenithApp). */
export function setEngine(appId: string, engine: Engine): void {
  engines.set(appId, engine);
  lastEngine = engine;
}

/** Forgets a stopped app: its data, its engine and what it registered for itself. */
export function removeApp(appId: string): void {
  if (lastEngine === engines.get(appId)) lastEngine = null;
  engines.delete(appId);
  forgetAppHandler(appId);
  ZenAppRegistry.delete(appId);
  forgetApp(appId);
}

/**
 * Every copy of this module loaded in the process. Two copies (two engine versions, or two import maps that resolve
 * `@zuccadev-labs/zenith` differently) split `Zen`: Cloud Code bound to the copy that did not boot registers
 * nothing and fails at run time. `createZenithApp` refuses to start when there is more than one.
 */
const ENGINE_COPIES = Symbol.for("@zuccadev-labs/zenith/engine-copies");
const copies = ((globalThis as Record<symbol, unknown>)[ENGINE_COPIES] ??= []) as string[];
if (!copies.includes(import.meta.url)) copies.push(import.meta.url);

/** The URLs of the engine copies loaded so far (one in a healthy process). */
export const loadedEngineCopies = (): readonly string[] => [...copies];

/** `Zen.Error(code, message)`: an error with a Parse code a function throws for its caller (`Parse.Error`). */
export class ZenCloudError extends ZenithError {
  constructor(code: number, message: string) {
    super(code as ZenithErrorCode, message, 400);
  }
}

/**
 * The refusal of `Zen.Auth.requireRecentAuth`: code 210 (`MFA_REQUIRED`, the step-up code) with
 * `reason: "reauth_required"`, as engine-auth's own recent-sign-in check answers. A Cloud Code function answers it
 * as `{code: 210, error, reason}`.
 */
export class ZenReauthRequired extends ZenCloudError {
  readonly reason = "reauth_required";
  constructor(readonly maxAgeSeconds: number, readonly mfa: boolean) {
    super(
      ZenithErrorCode.MFA_REQUIRED,
      mfa
        ? `Sign in again with a second factor to confirm it is you: this needs a sign-in from the last ${maxAgeSeconds} seconds.`
        : `Sign in again to confirm it is you: this needs a sign-in from the last ${maxAgeSeconds} seconds.`,
    );
  }
}

/**
 * The refusal of a customer without a license in force for the micro-app `app`: code 119 with
 * `reason: "license_required"`, which tells it from the other refusals with that code. `Zen.Cloud.run` throws it.
 */
export class ZenLicenseRequired extends ZenCloudError {
  readonly reason = "license_required";
  constructor(readonly app: string) {
    super(ZenithErrorCode.OPERATION_FORBIDDEN, `license required: ${app}`);
  }
}

/** The longest window `Zen.Auth.requireRecentAuth` accepts: a day. */
const RECENT_AUTH_MAX_SECONDS = 86_400;

/** What `Zen.Auth.requireRecentAuth` reads from a Cloud Code request. */
export interface ZenRecentAuthRequest {
  readonly principal?: ZenithPrincipal;
  readonly auth?: { readonly authTime?: number; readonly mfa?: boolean };
}

/** `Zen.Auth`: what Cloud Code can check about how the caller signed in. */
export const ZenAuth: {
  requireRecentAuth(request: ZenRecentAuthRequest, seconds: number, opts?: { mfa?: boolean }): void;
} = {
  /**
   * Throws {@link ZenReauthRequired} unless the caller is a person who proved who they are in the last `seconds`
   * (and, with `mfa`, with a second factor). Anything that is not a signed-in user (the master key, an API key, a
   * webhook, a token whose sign-in time is unknown) is refused too: none of them can sign in again. For sensitive
   * approvals; the client signs in again (passkey or second factor) and retries with the new session.
   */
  requireRecentAuth(
    request: ZenRecentAuthRequest,
    seconds: number,
    opts: { mfa?: boolean } = {},
  ): void {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > RECENT_AUTH_MAX_SECONDS) {
      throw new TypeError(
        `Zen.Auth.requireRecentAuth: seconds must be an integer from 1 to ${RECENT_AUTH_MAX_SECONDS}.`,
      );
    }
    const mfa = opts.mfa === true;
    const p = request?.principal;
    // The principal wins when there is one; `request.auth` covers a context that only carries the session.
    const who = p ? (p.kind === "user" ? p : null) : request?.auth ?? null;
    const at = who?.authTime;
    const fresh = typeof at === "number" && Number.isFinite(at) &&
      Date.now() - at <= seconds * 1000 &&
      at <= Date.now() + 60_000;
    if (!who || !fresh || (mfa && who.mfa !== true)) throw new ZenReauthRequired(seconds, mfa);
  },
};

/** `Zen.Stores`: the external stores of micro-apps (ADR-022), by the name `zen.config.ts` gives them. */
export const ZenStores: { get(name: string): SurrealStore } = {
  /**
   * The store, or, before the engine is composed (Cloud Code imported first, as in a compiled binary) and in code that
   * several apps share, a handle that finds it on its first query. With the engine composed and the piece off, it throws.
   */
  get(name: string): SurrealStore {
    const resolve = (): SurrealStore => {
      const engine = ZENITH_ENGINE.current;
      const stores = engine?.["external-stores"] as { get(n: string): SurrealStore } | undefined;
      if (!stores) {
        throw new Error(
          engine
            ? "Zen.Stores: the externalStores piece is off (features.externalStores)."
            : "Zen.Stores: the engine has not started yet.",
        );
      }
      return stores.get(name);
    };
    // A shared module does not know yet which of several apps will ask.
    if ((engines.size < 2 || zenithContext.getStore()?.appId) && ZENITH_ENGINE.current) {
      return resolve();
    }
    return {
      kind: "surrealdb",
      get namespace() {
        return resolve().namespace;
      },
      connect: () => resolve().connect(),
      query: (sql: string, vars?: Record<string, unknown>, opts?: { db?: string }) =>
        resolve().query(sql, vars, opts),
      one: <T = unknown>(sql: string, vars?: Record<string, unknown>, opts?: { db?: string }) =>
        resolve().one<T>(sql, vars, opts),
    } as unknown as SurrealStore;
  },
};

/**
 * `Zen.Cells` (ADR-019): cell classes (Durable Objects) from Cloud Code.
 *
 * @example
 * ```ts
 * import { Zen } from "@zuccadev-labs/zenith";
 *
 * class Room {
 *   constructor(private ctx: { storage: { put(k: string, v: unknown): Promise<void> } }) {}
 *   async join(user: string) { await this.ctx.storage.put(`member:${user}`, true); }
 * }
 * Zen.Cells.define("Room", Room, { binding: "ROOMS" });
 * Zen.Cloud.define("join", (req) => Zen.Cells.get<Room>("ROOMS", req.params.room).join(req.params.user));
 * ```
 */
export const ZenCells: ZenCellsAPI = createZenCells(() => zenithContext.getStore()?.appId);

/**
 * The namespace cloud code uses: `Cloud` (functions, jobs, triggers), `DB`, `Config`, `Cells` (stateful
 * cells, ADR-019), `GeoPoint`, `Logger`, `API`, `Plugins`, `Shell`, and `App(appId)` for
 * database access to another app of the same server.
 *
 * @example
 * ```ts
 * import { Zen } from "@zuccadev-labs/zenith";
 *
 * Zen.Cloud.define("hello", (req) => `Hello ${req.params.name}`);
 * ```
 */
export const Zen = {
  Cloud: ZenCloud,
  Auth: ZenAuth,
  /** `new Zen.Error(code, message)`, as `Parse.Error`. */
  Error: ZenCloudError,
  /** Micro-apps this server sells (ADR-022); the licenses piece enforces them. */
  Apps: ZenAppsApi,
  /** Customers' licenses of micro-apps and the plans' limits as they read now (licenses piece). */
  Licenses: ZenLicenses,
  /** Permissions roles can hold: `declare` the ones your functions check, `list` them all. */
  Permissions: ZenPermissions,
  Metering: ZenMetering,
  /** External stores of micro-apps (ADR-022, externalStores piece). */
  Stores: ZenStores,
  DB: ZenDB,
  Config: ZenConfig,
  /** The app's feature flags, for the user of the request or another. */
  Flags: ZenFlags,
  Keys: ZenKeys,
  /** Customers' members and roles (multiTenant piece), as the server. */
  Tenants: ZenTenants,
  /** Events between micro-apps of a customer (`<app>.<entity>.<action>`). */
  Events: ZenEvents,
  /** Notifications stored and delivered at once (notifications piece). */
  Notifications: ZenNotifications,
  /** Content types' entries: published reads, drafts, publishing (cms piece). */
  Cms: ZenCms,
  GeoPoint: ZenGeoPoint,
  Logger: ZenLogger,
  API: ZenAPI,
  /** Signature checks for inbound requests (webhooks): `verifyHmac`, `signHmac`, `secretEquals`. */
  Crypto: ZenCrypto,
  Plugins: ZenPlugins,
  Shell: ZenShell,
  Cells: ZenCells,
  /** Purges of the customer's CDN (cdn piece). */
  CDN: ZenCDN,
  /** Text messages, limited per number and per country (sms piece). */
  SMS: ZenSMS,
  /** Work for later, with retries (queue piece). */
  Queue: ZenQueue,
  /** Mailboxes: the adapter of a provider (emailSync piece). */
  Email: ZenEmail,
  /** Calendars: the adapter of a provider (calendarSync piece). */
  Calendar: ZenCalendar,
  /** Actions of your own for the automation rules (automation piece). */
  Automation: ZenAutomation,
  /** Workflows defined in the code (workflow piece). */
  Workflows: ZenWorkflows,
  /** Results that cost to work out (cache piece). */
  Cache: ZenCache,
  /** Stop calling a service that is down (resilience piece). */
  Resilience: ZenResilience,
  /** The audit trail (compliance piece). */
  Compliance: ZenCompliance,
  /** The calls that go through a media server (mediaSfu piece). */
  Media: ZenMedia,
  /** Realtime channels: who may use each one, and messages from the server (realtime piece). */
  Channels: ZenChannels,
  /** Language models: chat, streaming, tools, RAG (ai piece). */
  AI: ZenAI,
  /** The customers' own buckets (`files.tenantStorage`). */
  Files: ZenFiles,
  /** Agents: a prompt with tools, run with the project's model (agents piece). */
  Agents: ZenAgents,
  /** Embeddings and semantic search (vectordb piece). */
  VectorDB: ZenVectorDB,
  App: (appId: string): ZenAppHandle => ({
    DB: {
      find: (c: string, q: any) => ZenDB.find(c, q, { targetAppId: appId }),
      findOne: (c: string, q: any) => ZenDB.findOne(c, q, { targetAppId: appId }),
      insert: (c: string, d: any) => ZenDB.insert(c, d, { targetAppId: appId }),
      update: (c: string, id: string, d: any) => ZenDB.update(c, id, d, { targetAppId: appId }),
      delete: (c: string, id: string) => ZenDB.delete(c, id, { targetAppId: appId }),
    },
  }),
} as const;
