/**
 * **Zenith** is a backend as a service for Deno, compatible with the Parse Server SDKs and REST API. Classes, users,
 * roles, permissions, files, live queries, cloud code, jobs and webhooks come with the engine; everything else (CMS,
 * CRM, ERP, billing, video calls, vectors, multi-tenancy…) is a piece you switch on per project.
 *
 * ### Quick start
 *
 * You need [Deno](https://deno.com) and a MongoDB on `localhost:27017`. The `zen` command creates the project, with a
 * random master key in `.env`, and runs it on port **1409**:
 *
 * ```bash
 * deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
 * zen init my_app && cd my_app && zen dev
 * ```
 *
 * Full guides: https://zuccadev-labs.github.io/Zenith/
 *
 * ### Which package do I need?
 *
 * | Package | Use it to |
 * |---|---|
 * | `@zuccadev-labs/zenith` (this one, JSR) | write cloud code, or embed the engine in your own Deno server |
 * | `@zuccadev-labs/zenith-cli` (JSR) | create, run, compile and operate a project with `zen` |
 * | `@zuccadev-labs/zenith-client` (npm) | call a running Zenith from the browser, Node, Deno or React |
 *
 * @example Cloud code: `cloud/main.ts`
 * ```ts
 * import { Zen } from "@zuccadev-labs/zenith";
 *
 * // Callable by signed-in users. Without a validator, a function is for the master key only.
 * Zen.Cloud.define(
 *   "hello",
 *   (request) => ({ message: `Hello, ${request.params.name ?? "world"}!` }),
 *   { requireUser: true },
 * );
 *
 * // Runs before every save of a Todo, whichever client sends it.
 * Zen.Cloud.beforeSave("Todo", (request) => {
 *   if (!request.object.title) throw new Error("title is required");
 * });
 * ```
 *
 * @example Project configuration: `zen.config.ts`
 * ```ts
 * import type { ZenithConfig } from "@zuccadev-labs/zenith";
 *
 * const config: ZenithConfig = {
 *   appId: Deno.env.get("ZENITH_APP_ID")!,
 *   masterKey: Deno.env.get("ZENITH_MASTER_KEY")!,
 *   databaseURI: Deno.env.get("ZENITH_DATABASE_URI")!,
 *   serverURL: "http://localhost:1409",
 *   port: 1409,
 *   cloudCodePath: "./cloud/main.ts",
 *   features: { cms: true, crm: true },
 * };
 * export default config;
 * ```
 *
 * @example Embed the engine in your own server, without the CLI
 * ```ts
 * import { createZenithApp } from "@zuccadev-labs/zenith";
 *
 * const port = 1409;
 * const { handler } = await createZenithApp({
 *   appId: "my_app",
 *   masterKey: Deno.env.get("ZENITH_MASTER_KEY")!,
 *   databaseURI: "mongodb://localhost:27017/my_app",
 *   serverURL: `http://localhost:${port}`,
 *   port,
 * });
 * if (!handler) throw new Error("Zenith started without HTTP routes");
 * Deno.serve({ port }, handler);
 * ```
 *
 * @example Call it (the master key is accepted from localhost only)
 * ```bash
 * curl http://localhost:1409/classes/Todo \
 *   -H "X-Parse-Application-Id: my_app" \
 *   -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
 *   -H "Content-Type: application/json" \
 *   -d '{"title": "Buy milk", "done": false}'
 * ```
 *
 * @module
 *
 * @barrits-runtime deno
 */
import { resolve, toFileUrl } from "@std/path";
import { composeZenith } from "./core/compose.ts";
import { DEFAULT_DATABASE_URI, DEFAULT_PORT } from "./core/defaults.ts";
import { serveMetrics } from "./observability/metrics-server.ts";
import type { SmsProviderDeps } from "./traits/sms/providers.ts";
import type { EnginePushApi } from "./traits/push/engine-push.trait.ts";
import { webhookOutboundPolicy } from "./security/outbound-http.ts";
import type { CdnProviderDeps } from "./traits/cdn/providers.ts";
import { selectFeatures, traitsOf } from "./core/feature-catalog.ts";
import { FEATURE_CATALOG } from "./traits/catalog.ts";
import { runtimeFeaturesTrait } from "./core/runtime-features.ts";
import { type ServerSettings, serverSettings } from "./traits/parse-config/server-info.ts";
import {
  type Drainable,
  drainAndStop,
  shutdownOnSignal,
  startBackground,
} from "./core/lifecycle.ts";
import { checkMounts, createMountHandler, type MountedApp, mountPath } from "./core/mount.ts";
import {
  createOpenSearchAdapter,
  createOpenSearchClient,
} from "./adapters/database/opensearch.adapter.ts";
export { shutdownOnSignal } from "./core/lifecycle.ts";
export type { Drainable } from "./core/lifecycle.ts";
import type { DatabaseLayer } from "./core/database-layer.ts";
import { assertDatabasesPiece } from "./traits/databases/databases.trait.ts";
import { generateOpenApiSchema } from "./core/openapi.ts";
import { loadPlugins } from "./security/plugin-signing/loader.ts";
import { createMongoAdapter } from "./adapters/database/mongo.adapter.ts";
import {
  assertMongoUri,
  connectAtBoot,
  mongoClientOptions,
  mongoDatabaseName,
  mongoTarget,
} from "./core/mongo-uri.ts";
import { ensureRetention } from "./core/retention.ts";
import { parseScyllaUri } from "./traits/timeseries/scylla-store.ts";
import { createScyllaAdapter } from "./adapters/database/scylla.adapter.ts";
import { createRustFSAdapter } from "./adapters/storage/rustfs.adapter.ts";
import { MongoClient } from "mongodb";
import cassandra from "cassandra-driver";
import { S3Client } from "@aws-sdk/client-s3";
import { appKeysOf, loadOrCreateAppKeys } from "./security/app-keys.ts";
import { internalTokenPolicy } from "./security/internal-token.ts";
import { parseOptionWarnings } from "./core/parse-server-options.ts";
import { proxyBootWarnings, setCredentialedOrigins } from "./core/pipeline.ts";
import { type MTlsService, prepareMTls } from "./traits/cluster/mtls.trait.ts";
import { type ChannelHub, PRESENCE_LEASE_MS } from "./traits/realtime/channels.ts";
import { mongoPresence } from "./traits/realtime/channel-presence.ts";
import { connectCache } from "./traits/cache/cache.trait.ts";
import type { TimeSeriesConfig } from "./traits/timeseries/timeseries.trait.ts";
import type { NotificationsConfig } from "./traits/notifications/notifications.trait.ts";
import type { ComplianceConfig } from "./traits/compliance/compliance.trait.ts";
import type { EventsConfig } from "./traits/events/events.trait.ts";
import { createStripeAdapter, resolveStripeConfig } from "./adapters/billing/stripe.adapter.ts";
import { parseMeterEvents } from "./traits/billing/metering.ts";
import { parseValuesAsBsonMigration } from "./migrations/002_parse_values_as_bson.ts";
import { noStoredPasswordsMigration } from "./migrations/003_no_stored_passwords.ts";
import { polygonsAsGeoJsonMigration } from "./migrations/004_polygons_as_geojson.ts";
import "./adapters/git.adapter.ts";
import "./adapters/vault.adapter.ts";
import type { ZenithConfig } from "./core/types.ts";
import {
  AccountSocketClient,
  EngineCapabilities,
  reportEngineAuthStatus,
} from "./traits/auth/account-client.ts";
import { createSesAdapter } from "./adapters/email/ses.adapter.ts";
import type { EmailAdapter } from "./adapters/email/types.ts";
import type { GrpcConfig } from "./traits/cluster/grpc.trait.ts";
import type { GrpcService } from "./core/engine-api.ts";
import type { CloudFunctionService, EngineAPI } from "./core/engine-api.ts";
import {
  _cloudCodeRegistry,
  loadedEngineCopies,
  removeApp,
  setEngine,
  ZenAppRegistry,
  zenEventsEngine,
  ZenShell,
} from "./core/cloud.ts";
import { forgetApp } from "./core/app-scope.ts";
import { zenithContext } from "./core/context.ts";
import { loadCloud, type ZenithCloud } from "./core/cloud-loader.ts";
import { setAppHandler } from "./core/in-process.ts";
export type { ZenithCloud, ZenithCloudFunction } from "./core/cloud-loader.ts";
import { EVENT_JOB_TYPE } from "./core/cloud-events.ts";
import {
  codecFanout,
  liveQueryEventTtlMs,
  type LiveQueryFanout,
  localFanout,
  mongoFanout,
} from "./traits/realtime/fanout.ts";
import type { MediaRoomServer } from "./traits/media/media-room.ts";
import { mongoRoomRegistry } from "./traits/media/room-registry.ts";
import { iceServersFrom } from "./traits/media/ice-servers.ts";
import {
  type FieldEncryptionBoot,
  fieldEncryptionBootChecks,
} from "./traits/fieldencryption/boot.ts";
import {
  memoryRateLimitStore,
  mongoRateLimitStore,
  type RateLimitStore,
  rateLimitStoreKind,
  withMemoryFallback,
} from "./security/rate-limit-store.ts";

export { createSurrealAdapter, SurrealClient } from "./adapters/database/surreal.adapter.ts";
export type { SurrealConfig } from "./adapters/database/surreal.adapter.ts";
export {
  createOpenSearchAdapter,
  createOpenSearchClient,
} from "./adapters/database/opensearch.adapter.ts";
export type {
  OpenSearchClient,
  OpenSearchConnection,
} from "./adapters/database/opensearch.adapter.ts";
export type { SearchConfig } from "./traits/search/search.trait.ts";
export { createQdrantAdapter } from "./adapters/vectordb/qdrant.adapter.ts";
export type {
  QdrantConfig,
  VectorDBAdapter,
  VectorPoint,
  VectorSearchOptions,
  VectorSearchResult,
} from "./adapters/vectordb/qdrant.adapter.ts";
export {
  createOllamaEmbedProvider,
  createOpenAICompatibleEmbedProvider,
  createOpenAIEmbedProvider,
  embedderFromConfig,
} from "./traits/vectordb/vectordb.trait.ts";
export type {
  EmbedFn,
  OpenAICompatibleEmbedConfig,
  VectorCollection,
  VectorDBApi,
  VectorDBConfig,
  VectorDistance,
  VectorHit,
  VectorOwnership,
  VectorQueryOptions,
} from "./traits/vectordb/vectordb.trait.ts";
export { createMongoVectorAdapter } from "./adapters/vectordb/mongo.adapter.ts";
export { createSurrealVectorAdapter } from "./adapters/vectordb/surreal.adapter.ts";
export type { SurrealVectorConfig } from "./adapters/vectordb/surreal.adapter.ts";
export type {
  AiApi,
  AiChatOptions,
  AiRagOptions,
  AiRunOptions,
  AiSource,
} from "./traits/ai/ai.trait.ts";
export type {
  AiConfig,
  AiLimits,
  AiProviderConfig,
  AiProviderKind,
} from "./traits/ai/providers.ts";
export type { AiRunResult, AiToolRun, RunnableTool } from "./traits/ai/tool-loop.ts";
export type {
  AiEvent,
  AiMessage,
  AiReply,
  AiStopReason,
  AiTool,
  AiToolCall,
} from "./adapters/ai/types.ts";
export type { LicenseLimits, MicroApp } from "./core/micro-apps.ts";
export type { EffectiveLicense, License } from "./traits/licenses/licenses.trait.ts";
// The rule that decides whether a license change lifts a cap (plans:manage), for engines that write licenses
// themselves and must apply the same one (20-micro-apps.md, "Quitar topes desde otro motor").
export {
  FEATURE_KEY,
  grantsUnlimited,
  isCapKey,
  UNDECLARED_LIMIT_CEILING,
} from "./traits/licenses/licenses.trait.ts";
export type { ParseConfig } from "./traits/parse-config/parse-config.trait.ts";
import { applyRegistrations, settleRegistrations } from "./core/cloud-registrations.ts";
export type {
  ZenActionRun,
  ZenAutomationAPI,
  ZenCalendarAPI,
  ZenEmailAPI,
  ZenQueueAPI,
  ZenQueueJob,
  ZenWorkflowsAPI,
} from "./core/cloud-registrations.ts";
export type {
  CloudMcpTool,
  ZenAuditEntry,
  ZenCacheAPI,
  ZenChannelsAPI,
  ZenResilienceAPI,
} from "./core/cloud.ts";
export type { ChannelAccess, ChannelRequest, ChannelRule } from "./core/channel-rules.ts";
export type { ChannelMember } from "./traits/realtime/channel-presence.ts";
export type { ZenithPrincipal } from "./core/types.ts";
export { MCP_PROTOCOL_VERSIONS } from "./traits/mcp/mcp.trait.ts";
export { SurrealStore } from "./traits/stores/surrealdb.ts";
// Zen-Internal-Token: mint and check outside the engine (a service holding the key from Vault).
export {
  INTERNAL_TOKEN_MAX_LIFETIME_SEC,
  signInternalToken,
  verifyInternalToken,
} from "./security/internal-token.ts";
export type { InternalTokenClaims, InternalTokenResult } from "./security/internal-token.ts";
// engine-auth's local account API (a Unix socket): `zen parse import` creates the accounts of the users it copies.
export { AccountApiError, AccountSocketClient } from "./traits/auth/account-client.ts";
export type {
  AccountImportResult,
  AccountImportWarning,
  AccountLookupApi,
  AccountView,
  EngineSession,
  ImportedAccount,
  PurgedAccount,
  PurgedApi,
  PurgedCursor,
  SessionsApi,
  UsernameCheck,
} from "./traits/auth/account-client.ts";
export type { AccountHint } from "./traits/auth/account-lookup.ts";
// The purge sync (engine-auth's account/purged-since): to run it or a cleanup outside the boot.
export { forgetAccount, PURGE_SYNC_CLASS, PurgeSync } from "./traits/auth/purge-sync.ts";
export type { ForgetDeps, PurgeCleanup, PurgeSyncOptions } from "./traits/auth/purge-sync.ts";
// Vault's HTTP client (`Zen.Plugins.Vault.client()`), to type it or build one outside the engine.
export { VaultClient } from "./security/secrets/vault-client.ts";
export type {
  TransitKeyInfo,
  TransitKeyType,
  TransitOptions,
  VaultConfig,
} from "./security/secrets/vault-client.ts";
export type { ZenVaultAdapter, ZenVaultTenantTransit } from "./core/types.ts";
// Inbound routes of micro-apps (Zen.API.defineRoute with app and tenantFrom).
export type { InboundIdentity, RequestWithRawBody } from "./core/inbound.ts";
// The namespace cloud code uses: `import { Zen } from "@zuccadev-labs/zenith"` (cloud/main.ts).
export { Zen } from "./core/cloud.ts";
// A file of a multipart call to a Cloud Function, in its `params`.
export type { CloudFunctionFile } from "./traits/cloud/function-body.ts";
// What `Zen.Cloud.httpRequest` throws: branch on `code`, not on the message.
export { CLOUD_HTTP_ERROR_CODES, CloudHttpError } from "./core/cloud.ts";
export type {
  CloudFieldRule,
  CloudFunctionHandler,
  CloudFunctionRequest,
  CloudFunctionResponse,
  CloudHttpErrorCode,
  CloudHttpRequestOptions,
  CloudHttpResponse,
  CloudLiveQueryEventRequest,
  CloudMediaPublishRequest,
  CloudMediaWatchHandler,
  CloudMediaWatchRequest,
  CloudRateLimit,
  CloudStreamEventRequest,
  CloudValidator,
  CloudValidatorFunction,
  ZenCloudRequest,
  ZenEffectiveLicense,
} from "./core/cloud.ts";
export type { PermissionInfo } from "./security/permissions.ts";
// What Cloud Code throws to answer with a Parse error code: `throw new ZenithError(ZenithErrorCode.X, "…")`.
export { ZenithError, ZenithErrorCode } from "./core/errors.ts";
export { installERPPlugin } from "./plugins/erp.plugin.ts";
export { installCRMPlugin } from "./plugins/crm.plugin.ts";
export { installEcommercePlugin } from "./plugins/ecommerce.plugin.ts";
export { ecommerceOwnerIdMigration } from "./plugins/ecommerce-migrations.ts";
export { erpOrderClassMigration } from "./traits/erp/erp-migrations.ts";
export { CRMTrait } from "./traits/crm/crm.trait.ts";
export { ERPTrait } from "./traits/erp/erp.trait.ts";
export { CollaborationTrait } from "./traits/collaboration/collaboration.trait.ts";
export { WorkspaceTrait } from "./traits/workspace/workspace.trait.ts";
export { ViewsTrait } from "./traits/views/views.trait.ts";
export { SearchTrait } from "./traits/search/search.trait.ts";
export { TimelineTrait } from "./traits/timeline/timeline.trait.ts";
export { MetadataTrait } from "./traits/metadata/metadata.trait.ts";
export { BlogForumTrait } from "./traits/blogforum/blogforum.trait.ts";
export { ADKAgentsTrait, AGENT_SESSION_CELL } from "./traits/agents/adk.agents.trait.ts";
export {
  type AgentCellTurnResult,
  type AgentMessage,
  type AgentRuntime,
  AgentSessionCell,
  type AgentSessionInfo,
  type AgentTurnOptions,
  type AgentTurnOutput,
  type AlarmInvocationInfo,
  type CellClass,
  type CellClassOptions,
  type CellEnv,
  CellError,
  type CellErrorCode,
  type CellHandlers,
  type CellsApi,
  type CellScheduledEvent,
  type CellsConfig,
  type CellsDeps,
  type CellsHandle,
  type CellsStats,
  CellsTrait,
  type CellValue,
  createCellsApi,
  type D1Database,
  type D1ExecResult,
  type D1Meta,
  type D1PreparedStatement,
  type D1Result,
  DurableObject,
  type DurableObjectId,
  type DurableObjectListOptions,
  type DurableObjectNamespace,
  type DurableObjectState,
  type DurableObjectStorage,
  type DurableObjectStub,
  type DurableObjectTransaction,
  generateWorkerdProject,
  type InstanceStatus,
  type JobQueueLike,
  type KVGetType,
  type KVListOptions,
  type KVListResult,
  type KVNamespace,
  type KVPutOptions,
  type LocalCellsOptions,
  LocalCellsProvider,
  type MessageBatch,
  NonRetryableError,
  type Queue,
  type QueueConsumer,
  type QueueMessage,
  type QueueSendOptions,
  type R2Bucket,
  type R2Checksums,
  type R2Conditional,
  type R2GetOptions,
  type R2HTTPMetadata,
  type R2ListOptions,
  type R2MultipartOptions,
  type R2MultipartUpload,
  type R2Object,
  type R2ObjectBody,
  type R2Objects,
  type R2PutOptions,
  type R2Range,
  type R2UploadedPart,
  type R2Value,
  type RpcMethods,
  type SqlRow,
  type SqlStorage,
  type SqlStorageCursor,
  type SqlStorageValue,
  startWorkerd,
  type SyncKvStorage,
  WORKERD_VERSION,
  type WorkerdCellClass,
  WorkerdCellsClient,
  type WorkerdCellsNamespace,
  type WorkerdClientOptions,
  type WorkerdNode,
  type WorkerdNodeOptions,
  type WorkerdProject,
  type WorkerdProjectOptions,
  type WorkerdWranglerConfig,
  workerdWranglerConfig,
  type Workflow,
  type WorkflowBatchCreateResult,
  type WorkflowClass,
  type WorkflowDuration,
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowInstance,
  type WorkflowInstanceCreateOptions,
  type WorkflowStep,
  type WorkflowStepConfig,
  type WorkflowStepContext,
  type WorkflowStepEvent,
  type ZenCellsAPI,
} from "./traits/cells/mod.ts";
export { CmsTrait } from "./traits/cms/cms.trait.ts";
export type { CmsConfig, CmsEntryEvent } from "./traits/cms/cms.trait.ts";
export type {
  ZenCmsAPI,
  ZenCmsContent,
  ZenCmsDraft,
  ZenCmsEntry,
  ZenCmsOptions,
  ZenCmsQuery,
} from "./core/cloud-cms.ts";
export { FIELD_TYPES } from "./traits/metadata/metadata.trait.ts";
export type { FieldType, MetaField, MetaObject } from "./traits/metadata/metadata.trait.ts";
export type { ADKAgentDef, ADKSession, ADKTool } from "./traits/agents/adk.agents.trait.ts";
export { NotificationsTrait } from "./traits/notifications/notifications.trait.ts";
export { FavoritesTagsTrait } from "./traits/favtags/favtags.trait.ts";
export { WebhookManagerTrait } from "./traits/webhooks/webhook.manager.trait.ts";
export { CSVTrait } from "./traits/csv/csv.trait.ts";
export { EmailSyncTrait } from "./traits/email/email.sync.trait.ts";
export type {
  EmailAdapterDef,
  EmailChannel,
  EmailMessage,
  EmailReply,
  EmailSyncPage,
  EmailSyncPosition,
  EmailSyncResult,
  MessageThread,
} from "./traits/email/email.sync.trait.ts";
export { CalendarSyncTrait } from "./traits/calendar/calendar.sync.trait.ts";
export type {
  CalendarAdapterDef,
  CalendarChannel,
  CalendarEvent,
  CalendarSlot,
  CalendarSyncPage,
  CalendarSyncPosition,
  CalendarSyncResult,
} from "./traits/calendar/calendar.sync.trait.ts";
export { AutomationTrait } from "./traits/automation/automation.trait.ts";
export type {
  ActionType,
  AutoAction,
  AutoCondition,
  AutoConditionGroup,
  AutomationRule,
  ConditionOp,
} from "./traits/automation/automation.trait.ts";
export { ImagesTrait } from "./traits/images/images.trait.ts";
export type { ImagesConfig } from "./traits/images/image-params.ts";
export { CdnTrait } from "./traits/cdn/cdn.trait.ts";
export type { CdnApi, CdnConfig, CdnPurge } from "./traits/cdn/cdn.trait.ts";
export type {
  CdnCredentialsRef,
  CdnPurgeConfig,
  CdnPurgeProvider,
  CdnPurgeRequest,
} from "./traits/cdn/providers.ts";
export { CaptchaTrait } from "./traits/captcha/captcha.trait.ts";
export type { CaptchaConfig, CaptchaRoute } from "./traits/captcha/captcha.trait.ts";
export type {
  CaptchaAnswer,
  CaptchaCheck,
  CaptchaProvider,
  CaptchaProviderName,
} from "./traits/captcha/providers.ts";
export { SmsTrait } from "./traits/sms/sms.trait.ts";
export type { SmsApi, SmsConfig, SmsDraft } from "./traits/sms/sms.trait.ts";
export { SmsProviderError } from "./traits/sms/providers.ts";
export type {
  EnginePushSmsConfig,
  HttpSmsConfig,
  SmsMessage,
  SmsProvider,
  TwilioConfig,
} from "./traits/sms/providers.ts";
export { MediaSfuTrait } from "./traits/media/sfu.trait.ts";
export type {
  MediaApi,
  MediaParticipant,
  MediaRoomRef,
  SfuConfig,
} from "./traits/media/sfu.trait.ts";
export { SfuError } from "./traits/media/sfu-providers.ts";
export type {
  LiveKitEndpoint,
  SfuEvent,
  SfuGrant,
  SfuKind,
  SfuProvider,
  SfuRecorder,
  SfuRecording,
} from "./traits/media/sfu-providers.ts";
export type { MediaRecording } from "./traits/media/recordings.ts";
export type { S3Upload } from "./adapters/storage/s3-content.ts";
export { CacheTrait } from "./traits/cache/cache.trait.ts";
export { PushTrait } from "./traits/push/push.trait.ts";
export { JobQueueTrait } from "./traits/queue/job.queue.trait.ts";
export { CircuitBreakerTrait } from "./traits/resilience/circuit.breaker.trait.ts";
export { createScyllaTimeSeriesAdapter } from "./adapters/timeseries/scylla.timeseries.adapter.ts";
export type {
  TimeSeriesAdapter,
  TimeSeriesPoint,
  TimeSeriesQuery,
} from "./adapters/timeseries/scylla.timeseries.adapter.ts";
export type { GrpcConfig };
export type { ComplianceConfig } from "./traits/compliance/compliance.trait.ts";
export type { EventsConfig } from "./traits/events/events.trait.ts";
export type { TimeSeriesConfig } from "./traits/timeseries/timeseries.trait.ts";
export type { NotificationsConfig } from "./traits/notifications/notifications.trait.ts";
export type {
  IoTAlert,
  IoTAlertRule,
  IoTComparison,
  IoTDevice,
  SenMLRecord,
  TelemetryPayload,
} from "./traits/iot/iot.trait.ts";
export type {
  AgentDefinition,
  AgentRunResult,
  AgentTool,
} from "./traits/agents/agent.orchestrator.trait.ts";
export { FEATURE_FLAGS, PLAN_LIMITS } from "./traits/featureflags/featureflags.trait.ts";
export type { Plan, PlanLimits } from "./traits/featureflags/featureflags.trait.ts";
export type { KeyPolicy, KeyRequest, Tenant, TenantOAuth } from "./traits/tenant/tenant.trait.ts";
export type {
  AuditEntry,
  DataClassification,
  PII_Field,
} from "./traits/compliance/compliance.trait.ts";
export type { DatabaseAdapter, ZenithConfig, ZenithObject, ZenithQuery } from "./core/types.ts";
export type { EngineAuthConfig } from "./traits/auth/engine-auth.ts";
export type { EnginePushConfig } from "./traits/push/engine-push.trait.ts";
// Types referenced by the public API above, exported so the JSR docs can link them.
export type {
  AccountApi,
  EngineAuthStatus,
  IdentitiesApi,
  PasskeyCeremony,
  PasskeyView,
  SocialIdentity,
  SocialProof,
} from "./traits/auth/account-client.ts";
export type { MintedTokens, SessionMinter } from "./traits/auth/handoff.ts";
export type { FieldEncryptionConfig, ZenithAuthContext } from "./core/types.ts";
export type { ZenithMigration } from "./traits/migration/migration.trait.ts";
export type { DeviceAuthorizationConfig } from "./traits/auth/device-authorization.ts";
export type { InternalTokenRejection } from "./security/internal-token.ts";
export { InternalTokenReplayCache } from "./security/internal-token.ts";
export type { LimitSpec } from "./core/micro-apps.ts";
export type { ParseConfigParams } from "./traits/parse-config/parse-config.trait.ts";
export type { AuthCrud } from "./traits/auth/engine-auth.ts";
export type {
  SurrealQueryOptions,
  SurrealStatementResult,
  SurrealStoreConfig,
} from "./traits/stores/surrealdb.ts";
export type {
  KvV2Response,
  PkiIssueResponse,
  TokenInfo,
  VaultLogger,
} from "./security/secrets/vault-client.ts";
export type { AccountLinks } from "./traits/auth/account-flows.ts";
export type { EmailAdapter, EmailOptions } from "./adapters/email/types.ts";
export type { FileUploadConfig } from "./traits/storage/upload-policy.ts";
export type {
  AclService,
  AiService,
  BillingMeteringService,
  CloudFunctionService,
  CryptoService,
  EngineAPI,
  GrpcService,
  MediaService,
  ObservabilityService,
  RateLimitService,
  RealtimePubSubService,
  SchemaService,
  TriggerService,
} from "./core/engine-api.ts";

function optionalCall<T>(obj: unknown, key: string, ...args: unknown[]): unknown {
  const fn = (obj as Record<string, unknown>)[key];
  if (typeof fn === "function") return fn(...args);
  return undefined;
}

/**
 * The traits a configuration activates, in boot order. Pure: `createZenithApp` composes exactly
 * this list, and the composition tests check it for every topology/feature combination.
 */
export function selectTraits(config: ZenithConfig): unknown[] {
  const features = selectFeatures(FEATURE_CATALOG, config);
  console.log(`[ZenithBoot] Features: ${features.map((f) => f.id).join(", ")}.`);
  // The runtime registry goes first: it is core and the router gates every route with it.
  return [
    runtimeFeaturesTrait(features, config, { catalog: FEATURE_CATALOG }),
    ...traitsOf(features, config),
  ];
}

/**
 * Production mode: `--mode=production` (what `zen compile`, `zen deploy` and the image bake in) or
 * ZENITH_MODE=production. One rule everywhere: before, the plugin loader and Cloud Code looked only at the
 * flag, while the bootstrap key and RustFS also honoured the variable.
 */
function isProductionMode(): boolean {
  return Deno.args.includes("--mode=production") || Deno.env.get("ZENITH_MODE") === "production";
}

/** `ZENITH_LIVEQUERY_FANOUT`, else `liveQuery.fanout`, else `mongo` in production mode and `local` otherwise. */
function liveQueryFanoutKind(config: ZenithConfig): "local" | "mongo" {
  const fromEnv = Deno.env.get("ZENITH_LIVEQUERY_FANOUT");
  const kind = fromEnv ?? config.liveQuery?.fanout ?? (isProductionMode() ? "mongo" : "local");
  if (kind !== "local" && kind !== "mongo") {
    throw new Error(`LiveQuery fan-out must be "local" or "mongo", not "${kind}".`);
  }
  return kind;
}

/**
 * Composes and bootstraps a complete Zenith Engine instance for the given application configuration.
 *
 * Orchestrates the full startup sequence:
 *   1. Selects active traits based on topology and feature flags (database, billing, AI, etc.)
 *   2. Composes traits with `composeZenith` (barrits, ordered by consumed capabilities)
 *   3. Generates OpenAPI v3.1 spec with live cloud code function discovery
 *   4. Initializes database adapters (MongoDB, ScyllaDB) and storage (RustFS/S3)
 *   5. Conditionally connects optional adapters (Kafka, Stripe)
 *   6. Loads JWT signing keys from Vault or MongoDB (with auto-generation)
 *   7. Verifies and loads plugins from the plugins directory with integrity checking
 *   8. Loads cloud code from the cloudCodePath
 *   9. Returns the composed engine and HTTP handler
 *
 * @param config - ZenithConfig with appId, masterKey, databaseURI, features, topology, etc.
 * @returns Object with `engine` (composed EngineAPI) and `handler` (HTTP request handler or null)
 */
/** The mail adapter of `config.email`: SES, or the adapter given. A bad one stops the boot. */
async function mailAdapterFrom(e: NonNullable<ZenithConfig["email"]>): Promise<EmailAdapter> {
  if (typeof e.adapter !== "string") return e.adapter;
  if (e.adapter === "ses") {
    if (!e.ses?.region) throw new Error("email.ses.region is required for the ses adapter.");
    return createSesAdapter({
      region: e.ses.region,
      from: e.from,
      ...(e.replyTo ? { replyTo: e.replyTo } : {}),
      ...(e.ses.configurationSet ? { configurationSet: e.ses.configurationSet } : {}),
    });
  }
  throw new Error(
    `email.adapter: unknown adapter ${JSON.stringify(e.adapter)} (ses, or an EmailAdapter).`,
  );
}

/** Two engine copies split `Zen` (see loadedEngineCopies): refuse to start instead of failing at run time. */
function assertSingleEngineCopy(): void {
  const copies = loadedEngineCopies();
  if (copies.length <= 1) return;
  throw new Error(
    `[ZenithBoot] ${copies.length} copies of the Zenith engine are loaded: ${copies.join(", ")}. ` +
      `Every micro-app must resolve @zuccadev-labs/zenith to the same version: align their version ranges ` +
      `(one Deno workspace, one lockfile) so Deno picks one copy.`,
  );
}

/**
 * The HTTP handler of an app. Give it to `Deno.serve` as it is: the second argument carries the client's address, and
 * without it nobody counts as localhost, so the master key is refused.
 */
export type ZenithHandler = (
  req: Request,
  info?: Pick<Deno.ServeHandlerInfo, "remoteAddr">,
) => Promise<Response>;

/**
 * Composes and boots one Zenith app: selects the traits `config` turns on, connects the adapters,
 * runs the engine migrations and builds the schema.
 *
 * @param config The app's configuration (app id, keys, database, features…).
 * @param options `cloud`: Cloud Code of this app alone, when the process has several ({@link serveZenith}).
 * @returns The composed engine and its HTTP handler (`null` when no trait provides one); serve it
 *   with `Deno.serve`.
 * @throws {Error} When the configuration is invalid or a required service cannot be reached.
 */
export async function createZenithApp(
  config: ZenithConfig,
  options: { cloud?: ZenithCloud } = {},
): Promise<{ engine: EngineAPI; handler: ZenithHandler | null }> {
  forgetApp(config.appId);
  // Every timer and listener that starts here keeps this context: that is how the work of an app outside its requests
  // finds the app's data and its Cloud Code.
  return await zenithContext.run(
    { appId: config.appId, job: "boot", everyApp: true },
    () => bootZenithApp(config, options.cloud),
  );
}

async function bootZenithApp(
  config: ZenithConfig,
  cloud?: ZenithCloud,
): Promise<{ engine: EngineAPI; handler: ZenithHandler | null }> {
  console.log(`🚀 Bootstrapping Zenith Engine for App: ${config.appId}...`);
  assertSingleEngineCopy();
  let databaseLayer: DatabaseLayer | undefined;

  try {
    const activeTraits = selectTraits(config);
    const composition = composeZenith(activeTraits);
    const engine = composition.traits as unknown as EngineAPI;
    console.log("[ZenithBoot] Final Composed Capabilities:", Object.keys(engine));

    const openApiOptions = {
      title: `${config.appId} — Zenith API`,
      description: "Auto-generated from Barrits Trait AST. Parse Server-compatible BaaS.",
      version: "1.0.0",
      serverURL: config.serverURL || `http://localhost:${config.port || DEFAULT_PORT}`,
      appId: config.appId,
    };

    const buildLiveOpenApiSpec = () => {
      const dynamicFnRoutes = _cloudCodeRegistry.listFunctions().map((fnName) => ({
        method: "POST",
        path: `/functions/${fnName}`,
      }));
      const dynamicJobRoutes = _cloudCodeRegistry.listJobs().map((jobName) => ({
        method: "POST",
        path: `/jobs/${jobName}`,
      }));

      const augmentedEngine = {
        ...engine,
        __dynamic_fn_routes: dynamicFnRoutes,
        __dynamic_job_routes: dynamicJobRoutes,
      };

      return generateOpenApiSchema(augmentedEngine, openApiOptions);
    };

    // Anything that is not the default closes them: a mistyped value must not leave them open.
    const publicDocs = (config.apiDocs ?? "public") === "public";
    const metaRoutes = [
      {
        access: publicDocs ? "public" : "master",
        method: "GET",
        path: "/openapi.json",
        readOnly: "as-is",
        // Browsers and doc tools fetch these without the app header; only these exact paths skip it.
        appIdOptional: publicDocs,
        handler: (_req: Request, _ctx: unknown) =>
          new Response(JSON.stringify(buildLiveOpenApiSpec(), null, 2), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              ...(publicDocs ? { "Access-Control-Allow-Origin": "*" } : {}),
              "Cache-Control": "no-cache, no-store, must-revalidate",
            },
          }),
      },
      {
        access: "public",
        method: "GET",
        path: "/swagger",
        readOnly: "as-is",
        // Browsers and doc tools fetch these without the app header; only these exact paths skip it.
        appIdOptional: true,
        handler: (_req: Request, _ctx: unknown) =>
          new Response(
            `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${config.appId} — Zenith API Docs</title><link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.36.0/swagger-ui.css" integrity="sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc" crossorigin="anonymous"/></head><body><div id="swagger-ui"></div><script src="https://unpkg.com/swagger-ui-dist@5.36.0/swagger-ui-bundle.js" integrity="sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+" crossorigin="anonymous"></script><script>SwaggerUIBundle({url:"./openapi.json",dom_id:"#swagger-ui",presets:[SwaggerUIBundle.presets.apis,SwaggerUIBundle.SwaggerUIStandalonePreset],layout:"BaseLayout",deepLinking:true,persistAuthorization:false})</script></body></html>`,
            {
              status: 200,
              headers: {
                "Content-Type": "text/html",
                // Its own policy instead of the API's sandbox: Swagger UI loads from unpkg (pinned by SRI) and runs
                // one inline script.
                "Content-Security-Policy":
                  "default-src 'none'; script-src https://unpkg.com 'unsafe-inline'; style-src https://unpkg.com 'unsafe-inline'; img-src 'self' data: https://unpkg.com; connect-src 'self'; frame-ancestors 'none'",
              },
            },
          ),
      },
    ].filter((r) => publicDocs || r.path !== "/swagger");

    if (Array.isArray(engine.routes)) {
      (engine.routes as unknown[]).push(...metaRoutes);
    } else {
      engine.routes = metaRoutes;
    }

    console.log(
      `✅ Zenith Engine Composed for ${config.appId}. OpenAPI spec ready at /openapi.json`,
    );

    const allowedCommands = config.allowedShellCommands || ["git", "vault", "kubectl", "lux-db"];
    ZenShell.allowCommands(allowedCommands);
    console.log(`[ZenithBoot] 🛡️ Zen.Shell allowlist configured: [${allowedCommands.join(", ")}]`);
    (engine as unknown as Record<string, { configure?: (c: unknown) => void }>)["runner"]
      ?.configure?.(config.runner ?? {});
    // POST /shell/exec: a root that is not a directory stops the boot.
    await (engine as unknown as Record<string, { configure?: (c: unknown) => Promise<void> }>)[
      "shell"
    ]?.configure?.(config.shell ?? {});

    // Sensitive fields (fieldEncryption): engine-vault's features open now, so a missing library stops the boot
    // before anything is stored; the database adapter is decorated before it is injected.
    const fieldEncryption = (engine as unknown as Record<string, unknown>)["field-encryption"] as
      | FieldEncryptionBoot
      | undefined;
    if (fieldEncryption) {
      fieldEncryption.configure({
        appId: config.appId,
        production: isProductionMode(),
        config: config.fieldEncryption,
      });
      await fieldEncryption.load();
      console.log("[ZenithBoot] 🔐 fieldEncryption: sensitive fields are encrypted at rest");
    }
    const injectDatabase = (inject: string, adapter: unknown) => {
      if (typeof (engine as unknown as Record<string, unknown>)[inject] !== "function") return;
      optionalCall(
        engine,
        inject,
        fieldEncryption ? fieldEncryption.wrapAdapter(adapter as never) : adapter,
      );
    };

    // A piece between the main database and everything above it (core/database-layer.ts): classDatabases.
    databaseLayer = (engine as unknown as Record<string, unknown>)["database-layer"] as
      | DatabaseLayer
      | undefined;
    assertDatabasesPiece(config, !!databaseLayer);

    const mongoUri = config.databaseURI || DEFAULT_DATABASE_URI;
    assertMongoUri(mongoUri);
    const mongoClient = new MongoClient(mongoUri, mongoClientOptions(mongoUri));
    await connectAtBoot(mongoClient);
    // The database named in the URI path wins; without one, the appId names it.
    const appDb = mongoClient.db(mongoDatabaseName(mongoUri, config.appId));
    const mongoPlugin = createMongoAdapter(appDb);
    // Under field encryption, so the fields of a class in another database are sealed too.
    const database = databaseLayer
      ? await databaseLayer.wrapDatabase(mongoPlugin, config.databases, {
        target: mongoTarget(mongoClient, appDb.databaseName),
      })
      : mongoPlugin;
    // One _Installation per device id: two first registrations racing would otherwise create twins.
    await appDb.collection("_Installation").createIndex(
      { installationId: 1 },
      { unique: true, partialFilterExpression: { installationId: { $type: "string" } } },
    ).catch((e: unknown) =>
      console.warn(
        "[ZenithBoot] _Installation.installationId is not unique yet (duplicate rows?); devices may register twice:",
        (e as Error).message,
      )
    );

    // Every read of an object with files looks them up by name, and erasing a customer looks them up by customer.
    const fileRecords = appDb.collection("_File");
    await Promise.all([
      fileRecords.createIndex({ name: 1 }),
      fileRecords.createIndex({ tenantId: 1 }, { sparse: true }),
    ]).catch((e: unknown) =>
      console.warn(
        "[ZenithBoot] _File has no indexes; reading files will be slow:",
        (e as Error).message,
      )
    );
    // Every request with a session finds it by the hash of its token; signing out everywhere, by its user.
    const sessions = appDb.collection("_Session");
    await Promise.all([
      sessions.createIndex({ tokenHash: 1 }),
      sessions.createIndex({ sub: 1 }),
      ...["cookieHash", "cookiePrevHash", "parentSession"].map((field) =>
        sessions.createIndex({ [field]: 1 }, { sparse: true })
      ),
    ]).catch((e: unknown) =>
      console.warn(
        "[ZenithBoot] _Session has no indexes; every request with a session will be slow:",
        (e as Error).message,
      )
    );
    // A session nobody comes back with stays after it expires. engine-auth's are 90 days at most; this is a day later.
    await ensureRetention(
      mongoPlugin,
      "auth",
      "_Session",
      undefined,
      Math.ceil(Math.max(90, (config.engineAuth?.sessionLength ?? 0) / 86_400)) + 1,
    );

    // ScyllaDB only when this app uses it: an unconfigured Scylla used to block every boot.
    const scyllaUri = (config as unknown as Record<string, unknown>).authDatabaseURI as
      | string
      | undefined;
    if (scyllaUri) {
      // The address of `timeseries.uri` (credentials, data centre, TLS), or host[:port][/keyspace]. The database
      // adapter's statements name tables without a keyspace.
      const [scyllaAddress, scyllaKeyspace] = scyllaUri.split("/");
      const scyllaHost = scyllaAddress.split(":")[0];
      const scyllaPort = parseInt(scyllaAddress.split(":")[1] || "9042", 10);
      const { tls, ...address } = scyllaUri.includes("://") ? parseScyllaUri(scyllaUri) : {
        tls: false,
        contactPoints: [scyllaHost],
        protocolOptions: { port: scyllaPort },
        localDataCenter: "datacenter1",
        ...(scyllaKeyspace ? { keyspace: scyllaKeyspace } : {}),
      };
      const scyllaClient = new cassandra.Client({
        ...address,
        ...(tls ? { sslOptions: { rejectUnauthorized: true } } : {}),
      });
      await scyllaClient.connect();
      injectDatabase("injectScyllaPlugin", createScyllaAdapter(scyllaClient));
    }

    injectDatabase("injectMongoPlugin", database);

    // Zen.DB (Cloud Code) resolves this app's adapter, CRUD (its writes run through /classes's pipeline) and
    // LiveQuery here.
    const engineCaps = engine as unknown as Record<string, unknown>;
    ZenAppRegistry.set(config.appId, {
      db: engineCaps["database-crud"],
      crud: engineCaps["crud"],
      liveQuery: engineCaps["liveQuery"],
      channels: engineCaps["realtimeChannels"],
    });

    // LiveQuery across replicas: through a capped collection of this app's database, or only in this process.
    const liveQueryServer = engineCaps["liveQuery"] as
      | { useFanout?: (f: LiveQueryFanout) => Promise<void> }
      | undefined;
    if (liveQueryServer?.useFanout) {
      const fanoutKind = liveQueryFanoutKind(config);
      const fanout = fanoutKind === "mongo"
        ? mongoFanout(appDb, { ttlMs: liveQueryEventTtlMs(config.liveQuery?.eventTtlSeconds) })
        : localFanout();
      // The events stored on their way to other replicas carry whole objects: their sensitive fields stay sealed.
      await liveQueryServer.useFanout(
        fieldEncryption && fanout.kind !== "local"
          ? codecFanout(fanout, {
            encode: (e) => fieldEncryption.sealEvent(e),
            decode: (e) => fieldEncryption.openEvent(e),
          })
          : fanout,
      );
      console.log(`[ZenithBoot] LiveQuery fan-out: ${fanoutKind}`);
    }

    // Channels and presence across replicas, with the same choice.
    const channels = engineCaps["realtimeChannels"] as ChannelHub | undefined;
    if (channels) {
      channels.setLimits(config.liveQuery?.channels ?? {});
      if (liveQueryFanoutKind(config) === "mongo") {
        channels.share({
          fanout: mongoFanout(appDb, {
            collection: "_ChannelEvent",
            sizeBytes: 16 * 1024 * 1024,
            ttlMs: 60_000,
          }),
          presence: mongoPresence(appDb, { leaseMs: PRESENCE_LEASE_MS }),
        });
      }
    }

    // Notifications to a user connected to another replica, with the same choice.
    const notifications = engineCaps["notifications"] as
      | { useFanout?: (f: LiveQueryFanout) => Promise<void> }
      | undefined;
    if (notifications?.useFanout && liveQueryFanoutKind(config) === "mongo") {
      await notifications.useFanout(
        mongoFanout(appDb, {
          collection: "_NotificationEvent",
          sizeBytes: 1024 * 1024,
          ttlMs: 60_000,
        }),
      );
    }

    // Media rooms across replicas: the same choice as LiveQuery, since both answer "is there more than one replica?".
    const mediaRooms = engineCaps["mediaRooms"] as MediaRoomServer | undefined;
    if (mediaRooms?.useRegistry && liveQueryFanoutKind(config) === "mongo") {
      await mediaRooms.useRegistry(mongoRoomRegistry(appDb));
      console.log("[ZenithBoot] Media rooms: shared between replicas");
    }
    const iceServers = iceServersFrom(config.media);
    if (iceServers) mediaRooms?.useIceServers(iceServers);

    // Automation rules across replicas: a change in one is read by the others at once, not when their copy expires.
    const automation = engineCaps["automation"] as
      | {
        useRuleBus?: (bus: LiveQueryFanout) => void;
        configure?: (o: { appId: string }) => void;
      }
      | undefined;
    automation?.configure?.({ appId: config.appId });
    if (automation?.useRuleBus && liveQueryFanoutKind(config) === "mongo") {
      automation.useRuleBus(
        mongoFanout(appDb, { collection: "_AutomationSignal", sizeBytes: 1024 * 1024 }),
      );
    }

    // Request limits (per IP and per API key): in this process, or in this app's database for every replica. A
    // MongoDB that fails or is slow never refuses requests: they count in memory meanwhile (fail open, logged).
    const rateLimiter = engineCaps["ratelimit"] as
      | { useStore?: (s: RateLimitStore) => void }
      | undefined;
    if (rateLimiter?.useStore) {
      const kind = rateLimitStoreKind(config.rateLimit?.store, isProductionMode());
      rateLimiter.useStore(
        kind === "mongo" ? withMemoryFallback(mongoRateLimitStore(appDb)) : memoryRateLimitStore(),
      );
      console.log(`[ZenithBoot] Rate limit store: ${kind}`);
    }
    for (const line of parseOptionWarnings(config)) console.warn(line);
    for (const line of proxyBootWarnings(config, isProductionMode())) console.warn(line);

    // engine-auth: users, sessions and token verification. A bad configuration stops the boot
    // (fail closed); without one the user routes answer 503 and every request is anonymous.
    const userManager =
      (engine as unknown as Record<string, { configure?: (c: unknown) => void }>)["user-manager"];
    if (config.engineAuth && userManager?.configure) {
      userManager.configure(config.engineAuth);
      console.log(
        `[ZenithBoot] 🔐 engine-auth: issuer ${config.engineAuth.issuer}, audience ${config.engineAuth.audience}`,
      );
      // Account e-mails: needs engine-auth's account socket, a mail adapter and the app's pages for the links.
      const mail = config.email ? await mailAdapterFrom(config.email) : null;
      const um = userManager as unknown as { configureAccount?: (o: unknown) => void };
      if (config.engineAuth.accountSocket && mail && config.accountLinks && um.configureAccount) {
        um.configureAccount({
          api: new AccountSocketClient(config.engineAuth.accountSocket),
          mail,
          links: config.accountLinks,
          appName: config.email?.appName ?? config.appId,
          passwordMinLength: config.engineAuth.passwordMinLength,
        });
        console.log(
          "[ZenithBoot] ✉️ account e-mails on (password reset, verification, sign-in changes)",
        );
      } else {
        console.log(
          "[ZenithBoot] account e-mails off: password reset and verification answer 501 (engineAuth.accountSocket, email, accountLinks).",
        );
      }
      // The user's sessions (list, end one, end the others): engine-auth 0.1.13's account/sessions*.
      // Username checks and the username prompt of imported accounts: engine-auth 0.1.14's account/username-check
      // and account/user.
      const sm = userManager as unknown as {
        configureSessions?: (o: unknown) => void;
        configureAccountLookup?: (o: unknown) => void;
      };
      if (config.engineAuth.accountSocket && sm.configureSessions) {
        const api = new AccountSocketClient(config.engineAuth.accountSocket);
        sm.configureSessions({ api });
        sm.configureAccountLookup?.({ api });
        console.log(
          "[ZenithBoot] session management and username checks on (/account/sessions, /account/username/check)",
        );
      }
      // Social sign-in with Parse's authData and passkeys (engine-auth 0.2.3's account/login-social, link-social,
      // passkey-*): off unless engineAuth.social or engineAuth.passkeys; both need the account socket.
      const socialProviders = config.engineAuth.social?.providers ?? [];
      const passkeys = config.engineAuth.passkeys === true;
      if (socialProviders.length || passkeys) {
        const im = userManager as unknown as { configureIdentities?: (o: unknown) => void };
        if (config.engineAuth.accountSocket && im.configureIdentities) {
          im.configureIdentities({
            api: new AccountSocketClient(config.engineAuth.accountSocket),
            capabilities: new EngineCapabilities(
              new AccountSocketClient(config.engineAuth.accountSocket, 2_000),
            ),
            social: socialProviders,
            passkeys,
          });
          console.log(
            `[ZenithBoot] ${
              [
                socialProviders.length ? `social sign-in on (${socialProviders.join(", ")})` : "",
                passkeys ? "passkeys on" : "",
              ].filter(Boolean).join(", ")
            }`,
          );
        } else {
          console.warn(
            "[ZenithBoot] ⚠️ engineAuth.social and engineAuth.passkeys need engineAuth.accountSocket: authData answers 252 and the passkey routes 501.",
          );
        }
      }
      // Cookie sessions bound to a browser key (cookie-session.ts): engine-auth 0.4.0's sign/verify and sign/thumbprint
      // (syncbin `sign`). A bad origin list stops the boot; without the account socket they stay off.
      if (config.engineAuth.cookieSessions) {
        const cm = userManager as unknown as {
          configureCookieSessions?: (o: unknown) => ReadonlySet<string>;
        };
        if (!config.engineAuth.accountSocket || !cm.configureCookieSessions) {
          throw new Error("engineAuth.cookieSessions needs engineAuth.accountSocket");
        }
        const api = new AccountSocketClient(config.engineAuth.accountSocket);
        const origins = cm.configureCookieSessions({
          config: config.engineAuth.cookieSessions,
          signer: {
            verify: (p: Parameters<AccountSocketClient["signVerify"]>[0]) => api.signVerify(p),
            thumbprint: (p: Parameters<AccountSocketClient["signThumbprint"]>[0]) =>
              api.signThumbprint(p),
          },
        });
        setCredentialedOrigins(origins);
        console.log(`[ZenithBoot] cookie sessions on (${[...origins].join(", ")})`);
      }
      // Accounts engine-auth deleted (emailVerification.mode: grace, an e-mail not confirmed in time): their
      // _User, sessions, installations and memberships go too. engine-auth 0.1.15's account/purged-since.
      const ps = userManager as unknown as {
        configurePurgeSync?: (o: unknown) => { start(): void };
      };
      const purgeCfg = config.engineAuth.purgeSync;
      if (config.engineAuth.accountSocket && purgeCfg !== false && ps.configurePurgeSync) {
        const every = typeof purgeCfg === "object" ? purgeCfg.intervalSeconds : undefined;
        if (every !== undefined && !(Number.isInteger(every) && every >= 30 && every <= 3600)) {
          throw new Error(
            "engineAuth.purgeSync.intervalSeconds must be an integer from 30 to 3600",
          );
        }
        ps.configurePurgeSync({
          api: new AccountSocketClient(config.engineAuth.accountSocket),
          crud: engineCaps["crud"],
          tenant: engineCaps["tenant"],
          ...(every ? { intervalMs: every * 1000 } : {}),
        }).start();
        console.log(`[ZenithBoot] engine-auth purge sync on (every ${every ?? 180} s)`);
      }
      // Accounts made, blocked and deleted for somebody else (/account/users, and /admin/users with accounts:manage).
      const am = userManager as unknown as { configureAccountAdmin?: (o: unknown) => void };
      if (config.engineAuth.accountSocket && am.configureAccountAdmin) {
        const tenant = engineCaps["tenant"] as any;
        am.configureAccountAdmin({
          api: new AccountSocketClient(config.engineAuth.accountSocket),
          crud: engineCaps["crud"],
          tenant,
          revokeKeys: async (userId: string, reason: string) => {
            const keys = tenant?.deviceKeys;
            if (!keys) return 0;
            const live = (await keys.listOwned(config.appId, userId))
              .filter((k: { revokedAt?: unknown }) => !k.revokedAt);
            for (const k of live) await keys.revokeOwned(config.appId, userId, k.id, reason);
            return live.length;
          },
        });
      }
      // Session handoff between webs: needs an engine-auth that mints sessions (account/session-issue).
      const hm = userManager as unknown as {
        configureHandoff?: (o: unknown) => void;
        loadVerifier?: () => void;
      };
      if (config.engineAuth.handoff && config.engineAuth.accountSocket && hm.configureHandoff) {
        hm.configureHandoff({
          minter: new AccountSocketClient(config.engineAuth.accountSocket),
          requireApp: config.engineAuth.handoffRequireApp === true,
        });
        console.log("[ZenithBoot] session handoff on (/account/handoff)");
      } else if (config.engineAuth.handoff) {
        console.warn(
          "[ZenithBoot] ⚠️ engineAuth.handoff needs engineAuth.accountSocket: /account/handoff answers 501.",
        );
      }
      // The device authorization flow (RFC 8628): device keys a member approves on the panel. Needs the tenant
      // piece, which mints and checks them; a bad setting stops the boot.
      if (config.engineAuth.deviceAuthorization) {
        const dm = userManager as unknown as {
          configureDeviceAuthorization?: (o: unknown) => void;
        };
        const tenant = engineCaps["tenant"] as { deviceKeys?: unknown } | undefined;
        if (!tenant?.deviceKeys || !dm.configureDeviceAuthorization) {
          throw new Error(
            "engineAuth.deviceAuthorization needs the tenant piece (features.multiTenant).",
          );
        }
        dm.configureDeviceAuthorization({
          config: config.engineAuth.deviceAuthorization,
          keys: () => tenant.deviceKeys,
        });
        console.log("[ZenithBoot] device authorization on (/device/code)");
      }
      // Functions every session limited to a micro-app may call besides its app's own (a bad list stops the boot).
      const scope = userManager as unknown as {
        configureSessionScope?: (o: { sharedFunctions?: unknown }) => void;
      };
      scope.configureSessionScope?.({ sharedFunctions: config.engineAuth.scopedSessionFunctions });
      if (config.engineAuth.scopedSessionFunctions?.length) {
        console.log(
          `[ZenithBoot] functions shared with app-scoped sessions: ${
            config.engineAuth.scopedSessionFunctions.join(", ")
          }`,
        );
      }
      // Two-factor sign-in required for some users (engineAuth.mfa); configure() already checked the value.
      if (config.engineAuth.mfa?.enabled === true) {
        console.log("[ZenithBoot] MFA policy on (engineAuth.mfa)");
      }
      // What engine-auth runs (engine/status; 0.2.0+ adds features and capabilities), and what this app asks of it
      // that it lacks (MFA without totp, an LDAP provider without ldap). Warnings only; at most 2 s.
      if (config.engineAuth.accountSocket) {
        await reportEngineAuthStatus(
          new AccountSocketClient(config.engineAuth.accountSocket, 2_000),
          config.engineAuth,
        );
      }
      // The token verifier (auth_core, else the auth facade) loads on first use; production opens it now so a
      // missing library stops the boot.
      if (isProductionMode()) hm.loadVerifier?.();
      if (mail) {
        const app = ZenAppRegistry.get(config.appId) as { mailAdapter?: unknown } | undefined;
        if (app && !app.mailAdapter) app.mailAdapter = mail;
      }
    } else {
      console.warn(
        "[ZenithBoot] ⚠️ engineAuth not configured: user routes answer 503, all requests are anonymous.",
      );
    }

    // mTLS for the gRPC piece (ADR-002): production stops here without valid certificates and pins;
    // development without any falls back to an insecure gRPC, with a warning.
    const mtls = engineCaps["mtls"] as MTlsService | undefined;
    if (mtls) {
      const secure = await prepareMTls(mtls, { production: isProductionMode() });
      if (secure) console.log("[ZenithBoot] 🔐 mTLS material loaded for gRPC.");
    }

    // engine-push: notices to people by its socket; the owners carry this app's id.
    const enginePush =
      (engine as unknown as Record<string, { configure?: (c: unknown) => void }>)["enginePush"];
    enginePush?.configure?.({ appId: config.appId, ...(config.enginePush ?? {}) });

    // cells (ADR-019): this app's provider and directory; the local one arms its pending alarms now.
    const cells = (engine as unknown as Record<
      string,
      { configure?: (c: unknown) => void; start?: () => void }
    >)["cells"];
    cells?.configure?.({
      ...(config.cells ?? {}),
      appId: config.appId,
      masterKey: config.masterKey,
    });
    cells?.start?.();

    // The cache piece on Redis/LuxDB when the app names one (cacheURI, REDIS_URI in apps.config.ts):
    // unreachable, production stops here and development stays in memory with a warning.
    const cache = engineCaps["cache"] as Parameters<typeof connectCache>[0] | undefined;
    if (cache?.useAdapter) {
      const kind = await connectCache(cache, config.cacheURI, {
        appId: config.appId,
        production: isProductionMode(),
      });
      console.log(`[ZenithBoot] Cache: ${kind === "external" ? "Redis/LuxDB" : "in memory"}`);
    }

    // /classes for users: only schema-defined classes unless the app opts into client class creation.
    const crud =
      (engine as unknown as Record<string, { configure?: (c: unknown) => void }>)["crud"];
    crud?.configure?.({
      allowClientClassCreation: config.allowClientClassCreation === true,
      allowCustomObjectId: config.allowCustomObjectId === true,
      idempotency: config.idempotency,
      maxLimit: config.maxLimit,
    });

    // What GET /serverInfo says of this server: the values in force, environment overrides applied.
    const parseConfig = (engine as unknown as Record<
      string,
      { configure?: (o: ServerSettings, config: ZenithConfig) => void }
    >)["parse-config"];
    parseConfig?.configure?.(serverSettings(config, isProductionMode()), config);

    // Upload limits of POST /files/:filename and the public URL file links start with. An invalid value stops the
    // boot here.
    const storage = (engine as unknown as Record<
      string,
      { configure?: (c: unknown, o?: { publicServerURL?: string; appId?: string }) => void }
    >)["storage"];
    storage?.configure?.(config.files ?? {}, {
      publicServerURL: config.publicServerURL,
      appId: config.appId,
    });
    if (storage && !config.publicServerURL && isProductionMode()) {
      console.warn(
        "[ZenithBoot] ⚠️ publicServerURL is not set: file URLs start with the origin each request arrived at (behind a TLS proxy that may be http://).",
      );
    }

    // Image variants (features.images): an invalid configuration stops the boot here.
    (engine as unknown as Record<string, { configure?: (c: unknown) => void }>)["images"]
      ?.configure?.(config.images);

    // The customer's CDN (features.cdn): an invalid configuration or a missing credential stops the boot here.
    const cdn = (engine as unknown as Record<
      string,
      { configure?: (c: unknown, d: CdnProviderDeps & { production: boolean }) => void }
    >)["cdn"];
    if (cdn?.configure) {
      const { ZenPlugins } = await import("./core/cloud.ts");
      const vault = ZenPlugins.Vault;
      cdn.configure(config.cdn, {
        production: isProductionMode(),
        ...(vault?.isActive()
          ? {
            vault: async (path: string) =>
              ((await vault.kvGet(path)) as { data?: Record<string, unknown> } | null)?.data ??
                null,
          }
          : {}),
      });
    }

    // CAPTCHA (features.captcha): an invalid configuration or a missing secret stops the boot here.
    const captcha = (engine as unknown as Record<
      string,
      { configure?: (c: unknown, o: { production: boolean }) => void }
    >)["captcha"];
    captcha?.configure?.(config.captcha, { production: isProductionMode() });

    // GraphQL: which schemas it serves (`graphql.parseSchema`, `graphql.publicIntrospection`).
    (engine as unknown as Record<string, { configure?: (c: unknown) => void }>)["graphql"]
      ?.configure?.(config.graphql);

    // SMS (features.sms): without open countries, or without the provider's credential, the boot stops here.
    const sms = (engine as unknown as Record<
      string,
      { configure?: (c: unknown, d: SmsProviderDeps & { appId: string }) => void }
    >)["sms"];
    const push = (engine as unknown as Record<string, EnginePushApi | undefined>)["enginePush"];
    sms?.configure?.(config.sms, {
      ...(push?.enabled ? { push: { client: push.client, scope: config.appId } } : {}),
      appId: config.appId,
      policy: webhookOutboundPolicy(isProductionMode()),
    });

    // The media server (features.mediaSfu): a bad address or a missing secret stops the boot here.
    await (engine as unknown as Record<
      string,
      { configure?: (c: unknown, d: unknown) => Promise<void> }
    >)["media-sfu"]?.configure?.(config.sfu, {
      appId: config.appId,
      production: isProductionMode(),
      policy: webhookOutboundPolicy(isProductionMode()),
    });

    const s3Uri = (config as unknown as Record<string, unknown>).mediaStorageURI as string ||
      "http://localhost:8614";
    // RustFS credentials. Without them, development keeps the local lab's admin/admin; production never
    // falls back to a known pair: the client gets no fixed credentials (the AWS SDK's default chain), so
    // object storage fails when used instead of answering with admin/admin. Boot is not blocked, because
    // objectStorage is a core piece and an app that never stores objects must still start.
    const rustfsAccessKey = Deno.env.get("RUSTFS_ACCESS_KEY");
    const rustfsSecretKey = Deno.env.get("RUSTFS_SECRET_KEY");
    const productionMode = isProductionMode();
    let s3Credentials: { accessKeyId: string; secretAccessKey: string } | undefined;
    if (rustfsAccessKey && rustfsSecretKey) {
      s3Credentials = { accessKeyId: rustfsAccessKey, secretAccessKey: rustfsSecretKey };
    } else if (productionMode) {
      console.warn(
        "[Zenith] RUSTFS_ACCESS_KEY and RUSTFS_SECRET_KEY are not set: object storage has no credentials in production.",
      );
    } else {
      console.warn(
        "[Zenith] RUSTFS_ACCESS_KEY and RUSTFS_SECRET_KEY are not set: using admin/admin (development only).",
      );
      s3Credentials = { accessKeyId: "admin", secretAccessKey: "admin" };
    }
    const s3Client = new S3Client({
      region: "us-east-1",
      endpoint: s3Uri,
      forcePathStyle: true,
      ...(s3Credentials ? { credentials: s3Credentials } : {}),
    });
    const rustfsPlugin = createRustFSAdapter(s3Client, `${config.appId}-storage`);
    optionalCall(engine, "injectRustFSPlugin", rustfsPlugin);

    if (config.features?.compliance) {
      (engine["compliance"] as { configure?: (c: ComplianceConfig) => void } | undefined)
        ?.configure?.(config.compliance ?? {});
    }

    if (config.features?.events) {
      const events = engine["eventStore"] as
        | { configure?: (c: EventsConfig, o: { appId: string }) => void }
        | undefined;
      events?.configure?.(config.events ?? {}, { appId: config.appId });
    }

    if (config.features?.saas) {
      // Production refuses to boot without the key and the webhook secret; development leaves billing off.
      const stripe = resolveStripeConfig({
        apiKey: Deno.env.get("STRIPE_API_KEY"),
        webhookSecret: Deno.env.get("STRIPE_WEBHOOK_SECRET"),
      }, productionMode);
      const billing = engine["billing"] as
        | {
          useAdapter?: (a: unknown) => void;
          configureMetering?: (o: { meterEvents: Record<string, string> }) => void;
        }
        | undefined;
      if (stripe && billing?.useAdapter) {
        billing.useAdapter(
          createStripeAdapter(stripe.apiKey, { webhookSecrets: stripe.webhookSecrets }),
        );
      }
      // Usage metrics with a Stripe meter (traits/billing/metering.ts): "api_requests=<event>,…".
      billing?.configureMetering?.({
        meterEvents: parseMeterEvents(Deno.env.get("STRIPE_METER_EVENTS")),
      });
    }

    if (config.features?.e2ee_media) {
      console.log(
        "[Zenith] e2eeMedia: device public keys at /e2ee/keys. The /sframe/rooms routes were removed: they never " +
          "gave out keys, and calls (/media/:roomId) do not depend on this piece.",
      );
      if (engine.setE2EEMode) engine.setE2EEMode(config.features.e2ee_mode || "strict_sframe");
    }

    // Metrics to remote_write and logs to Loki when the environment names them (ADR-006). A bad URL
    // stops the boot; they start with the rest of the background work.
    const observability = engineCaps["observability"] as
      | {
        configureShipping?: (o: { appId: string; production: boolean }) => Promise<string[]>;
        configureLogs?: (
          c: ZenithConfig["logs"],
          app: { appId: string; secrets: readonly (string | undefined)[] },
        ) => void;
      }
      | undefined;
    observability?.configureLogs?.(config.logs, {
      appId: config.appId,
      secrets: [config.masterKey, config.readOnlyMasterKey],
    });
    if (observability?.configureShipping) {
      const targets = await observability.configureShipping({
        appId: config.appId,
        production: productionMode,
      });
      if (targets.length) console.log(`[ZenithBoot] Telemetry shipping: ${targets.join(", ")}`);
    }

    // Micro-apps on one Zenith (ADR-022): each piece takes its configuration only when it is on.
    const tenantCap = engineCaps["tenant"] as {
      configure?: (o: { publicServerURL?: string }) => void;
    } | undefined;
    tenantCap?.configure?.({ publicServerURL: config.publicServerURL });
    // Scheduled Cloud Code jobs run in this app's context (Zen.Cloud.schedule).
    const { limits } = serverSettings(config, isProductionMode());
    (engineCaps["cloud"] as { configure?: (o: unknown) => void } | undefined)?.configure?.({
      appId: config.appId,
      source: {
        enabled: config.cloudCodeSource === true,
        paths: [config.cloudCodePath ?? []].flat(),
      },
      bodyLimits: { json: limits.maxBodyBytes, upload: limits.maxUploadBytes },
    });
    (engineCaps["workflow"] as { configure?: (o: unknown) => void } | undefined)?.configure?.({
      appId: config.appId,
    });
    (engineCaps["mcp"] as { configure?: (o: unknown) => void } | undefined)?.configure?.(
      config.mcp ?? {},
    );
    (engineCaps["admin"] as { configure?: (o: unknown) => void } | undefined)?.configure?.(
      config.admin ?? {},
    );
    (engineCaps["apps-catalog"] as { configure?: (o: unknown) => void } | undefined)?.configure?.(
      config.apps ?? {},
    );
    (engineCaps["devices"] as { configure?: (o: unknown) => void } | undefined)?.configure?.(
      config.devices ?? {},
    );
    (engineCaps["cms"] as { configure?: (o: unknown, auth: unknown) => void } | undefined)
      ?.configure?.(config.cms ?? {}, { passkeys: config.engineAuth?.passkeys });
    const stores = engineCaps["external-stores"] as
      | { configure?: (s: unknown) => Promise<string[]> }
      | undefined;
    if (stores?.configure) {
      // A missing or refused credential stops the boot (external-stores.trait.ts).
      const names = await stores.configure(config.stores ?? {});
      if (names.length) console.log(`[ZenithBoot] External stores: ${names.join(", ")}`);
    }
    const timeseries = engineCaps["timeseries"] as
      | { configure?: (c: TimeSeriesConfig, d: { mongo: typeof appDb }) => Promise<void> }
      | undefined;
    await timeseries?.configure?.(config.timeseries ?? {}, { mongo: appDb });
    (engineCaps["notifications"] as
      | { configure?: (c: NotificationsConfig) => void }
      | undefined)?.configure?.(config.notifications ?? {});
    (engineCaps["vectordb"] as
      | { configure?: (o: unknown, app: { appId: string }) => void }
      | undefined)?.configure?.(config.vectordb, { appId: config.appId });

    if (config.search?.opensearch && engineCaps["injectOpenSearchPlugin"]) {
      const env = (n: string) => Deno.env.get(`ZENITH_OPENSEARCH_${n}`) || undefined;
      (engineCaps["injectOpenSearchPlugin"] as (a: unknown) => void)(
        createOpenSearchAdapter(createOpenSearchClient({
          url: config.search.opensearch.url,
          username: env("USERNAME"),
          password: env("PASSWORD"),
          timeoutMs: config.search.opensearch.timeoutMs,
        })),
      );
    }
    (engineCaps["search"] as
      | { configure?: (o: unknown, app: { appId: string }) => void }
      | undefined)?.configure?.(config.search, { appId: config.appId });

    // Durable events (Zen.Events.emit with durable: true) are jobs of the durable queue; this replica runs them.
    (engineCaps["queue"] as
      | { registerWorker?: (t: string, fn: (d: unknown) => unknown) => void }
      | undefined)?.registerWorker?.(EVENT_JOB_TYPE, (data) => zenEventsEngine.runStored(data));

    // What Cloud Code linked in a binary registered before there was an engine: before the first job or rule runs.
    await applyRegistrations(engine as unknown as Record<string, unknown>, config.appId);

    // Background work (webhook deliveries…) starts once, with the data adapters connected.
    startBackground(engine as unknown as Record<string, unknown>);

    const globalConfigCol = appDb.collection<
      { _id: string; [k: string]: unknown }
    >("_GlobalConfig");
    let privateKeyStr: string;
    let publicKeyStr: string;
    // A key pair being rotated: the old public key stays accepted (by its kid) next to the new pair, in the same
    // secret or document, as `previousPublicKey`, while tokens it signed can still be alive (5 minutes).
    let previousPublicKey: string | undefined;

    const vaultAddr = Deno.env.get("VAULT_ADDR");
    if (vaultAddr) {
      console.log(`[ZenithBoot] 🔑 Cargando llaves JWT desde Vault (${vaultAddr})...`);
      const { ZenPlugins } = await import("./core/cloud.ts");
      if (!ZenPlugins.Vault?.isActive()) {
        throw new Error(
          "[ZenithBoot] VAULT_ADDR is set but Vault plugin is not active. " +
            "Check VAULT_TOKEN or VAULT_TOKEN_FILE in environment.",
        );
      }
      const vaultClient = ZenPlugins.Vault.client();
      // Keeps the token renewed. A policy that forbids the lookup still lets the server work until it expires.
      await vaultClient.lookupSelf().catch((e: Error) =>
        console.warn(`[ZenithBoot] Vault: the token will not be renewed: ${e.message}`)
      );
      const path = `zenith/${config.appId}/jwt-keys`;
      const { keys, created } = await loadOrCreateAppKeys({
        read: async () => appKeysOf((await vaultClient.kvGet(path))?.data),
        create: async (k) => {
          const value = { ...k, createdAt: new Date().toISOString() };
          if (await vaultClient.kvCreate(path, value)) return true;
          // Refused: another replica was first, or the secret was deleted and its versions remain.
          if (appKeysOf((await vaultClient.kvGet(path))?.data)) return false;
          await vaultClient.kvPut(path, value);
          return true;
        },
      });
      ({ privateKey: privateKeyStr, publicKey: publicKeyStr, previousPublicKey } = keys);
      console.log(
        `[ZenithBoot] 🔑 Llaves RSA ${
          created ? "generadas y guardadas en" : "cargadas desde"
        } Vault.`,
      );
    } else {
      const { keys, created } = await loadOrCreateAppKeys({
        read: async () => appKeysOf(await globalConfigCol.findOne({ _id: "jwt_keys" })),
        create: async (k) => {
          try {
            await globalConfigCol.insertOne({ _id: "jwt_keys", ...k, createdAt: new Date() });
            return true;
          } catch (e) {
            if ((e as { code?: number }).code === 11000) return false;
            throw e;
          }
        },
      });
      ({ privateKey: privateKeyStr, publicKey: publicKeyStr, previousPublicKey } = keys);
      console.log(
        `[ZenithBoot] 🔑 Llaves RSA ${
          created ? "generadas para" : "cargadas desde base de datos para"
        } ${config.appId}.`,
      );
    }

    // Zen-Internal-Token signs with this pair. In production without Vault it stays off unless the operator
    // accepts the key living in MongoDB (internalTokenPolicy): whoever reads the database could mint master
    // tokens.
    const internalTokens = internalTokenPolicy({
      vault: !!vaultAddr,
      production: isProductionMode(),
      keystore: Deno.env.get("ZENITH_INTERNAL_TOKEN_KEYSTORE"),
    });
    if (internalTokens.enabled) {
      console.log(`[ZenithBoot] 🔑 Zen-Internal-Token on (${internalTokens.reason}).`);
    } else {
      console.warn(
        `[ZenithBoot] Zen-Internal-Token off: ${internalTokens.reason}. The signing key would sit in MongoDB, ` +
          "so anyone who can read the database could mint master tokens. Configure VAULT_ADDR, or set " +
          "ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo to accept that.",
      );
    }
    if (engine.initKeys) {
      engine.initKeys(
        internalTokens.enabled ? privateKeyStr : "",
        internalTokens.enabled ? publicKeyStr : "",
        internalTokens.enabled && previousPublicKey ? [previousPublicKey] : [],
      );
    }

    if (engine.schema_init) await engine.schema_init(config);
    if (engine.observability_init) engine.observability_init();
    if (engine.acl_init) engine.acl_init(config);
    if (engine.ratelimit_init) await engine.ratelimit_init();
    if (engine.ai_init) await engine.ai_init(config);
    for (const piece of [engine.emailSync, engine.calendarSync] as any[]) {
      piece?.useOAuth(config.channelOAuth);
    }
    (engine.emailSync as any)?.useEngine(config.channelEngines?.mail);
    (engine.calendarSync as any)?.useEngine(config.channelEngines?.calendar);

    if (config.pluginsPath || config.linkedPlugins) {
      console.log(
        `[ZenithBoot] 🔌 Loading plugins from ${
          config.linkedPlugins ? "the binary" : config.pluginsPath
        }...`,
      );
      try {
        await loadPlugins({
          dir: config.pluginsPath,
          linked: config.linkedPlugins,
          production: isProductionMode(),
          lockfilePath: `${Deno.cwd()}/plugins.lock.json`,
        });
      } catch (err) {
        console.error(`[ZenithBoot] ❌ Error loading plugins:`, err);
        throw err;
      }
    }

    // Before Cloud Code loads: a module that reaches the engine at import time (Zen.Stores…) finds it.
    setEngine(config.appId, engine);

    // Cloud Code loads (and its defineSchema options, such as tenantScoped, take effect) before this function returns
    // the handler, and the server listens only once every app is composed: no request ever reaches a class whose
    // isolation is not declared yet (tests/integration/cloud-code-compose.test.ts).
    const cloudCodePaths = typeof config.cloudCodePath === "string"
      ? [config.cloudCodePath]
      : [...(config.cloudCodePath ?? [])];
    if (cloudCodePaths.length > 0) {
      const isProduction = isProductionMode();
      if (!isProduction) {
        const cloudFunctions = engine["cloud-functions"] as CloudFunctionService | undefined;
        if (cloudFunctions?.loadCloudCode) {
          // In order: a micro-app that uses another's classes or functions at import time comes after it.
          for (const path of cloudCodePaths) {
            console.log(`[ZenithBoot] 📦 Loading cloud code from: ${path}`);
            await cloudFunctions.loadCloudCode(path);
          }
          await settleRegistrations();
        }
        // Cloud Code may import its own copy of the engine (an import map of its own): it would register nothing.
        assertSingleEngineCopy();
      } else {
        console.log(
          `[ZenithBoot] 🔒 Production Mode: Dynamic import skipped. Relying on statically linked manifest by CLI.`,
        );
      }
    }

    if (cloud) {
      await loadCloud(cloud, config.appId);
      await settleRegistrations();
      assertSingleEngineCopy();
    }

    // With the Cloud Code loaded: the names of `captcha.functions` that are no function's, those of `/hooks` included.
    const gate = engineCaps["captcha"] as
      | { warnUnknownFunctions(known: readonly string[]): void }
      | undefined;
    if (gate) {
      const cloud = engineCaps["cloud"] as { listFunctions(): string[] } | undefined;
      const hooks = engineCaps["cloudHooks"] as
        | { listFunctions(): Promise<Array<{ functionName?: string }>> }
        | undefined;
      const hooked = await hooks?.listFunctions().catch(() => []) ?? [];
      gate.warnUnknownFunctions([
        ...cloud?.listFunctions() ?? [],
        ...hooked.map((h) => h.functionName ?? ""),
      ]);
    }

    // The indexes Cloud Code classes declare (Zen.Cloud.defineSchema): a unique one that cannot be created stops
    // the boot; any other failure is logged.
    const schemaCap = engine["schema"] as
      | { ensureCodeIndexes?: () => Promise<string[]> }
      | undefined;
    if (schemaCap?.ensureCodeIndexes) await schemaCap.ensureCodeIndexes();
    await databaseLayer?.checkClasses?.();
    // Sensitive fields declared without the piece, or malformed, stop the boot; populated ones declared in code
    // start their migration (traits/fieldencryption/boot.ts).
    await fieldEncryptionBootChecks(engine as unknown as Record<string, unknown>);

    if (engine.buildSchema) await engine.buildSchema();

    const route = engine.getHandler ? engine.getHandler(config) : null;
    // The pipeline needs the socket's address: master key only from localhost, limits per client.
    const handler: ZenithHandler | null = route && ((req, info) => {
      const peer = req as Request & { __socketAddr?: Deno.Addr };
      if (info?.remoteAddr) peer.__socketAddr ??= info.remoteAddr;
      return route(req);
    });

    if (route) setAppHandler(config.appId, route);

    // Last: a call can arrive as soon as it listens.
    const grpc = engineCaps["grpc"] as GrpcService | undefined;
    await grpc?.listen({ ...config.grpc, appId: config.appId, handler });

    // The engine's own migrations, through the migration trait like a project's migrations/: each is
    // recorded in _Migration and runs once. Without the trait (a piece list without it) nothing runs.
    const migrations =
      (engine as { migrations?: { register(m: unknown): void; migrate(): Promise<unknown> } })
        .migrations;
    if (migrations) {
      migrations.register(parseValuesAsBsonMigration);
      migrations.register(noStoredPasswordsMigration);
      migrations.register(polygonsAsGeoJsonMigration);
      await migrations.migrate();
    }

    return { engine, handler };
  } catch (error) {
    console.error(`❌ Failed to compose Zenith Engine for ${config.appId}:`, error);
    await databaseLayer?.closeConnections();
    removeApp(config.appId);
    throw error;
  }
}

/** One app of {@link serveZenith}: its configuration, the path it answers under and its own Cloud Code. */
export interface ZenithMount {
  /** Where it answers: `/prod`, or `/` for the root. Several apps may share one: the application id chooses. */
  path: string;
  /** As for `createZenithApp`. `port`: only to listen on another one than the first app. */
  config: Omit<ZenithConfig, "port"> & { port?: number };
  /** Cloud Code of this app alone. What `config.cloudCodePath` loads is every app's. */
  cloud?: ZenithCloud;
}

/** Apps running behind one handler. */
export interface MountedZenith {
  /**
   * Answers for every app, `/health` and `/ready`. It expects the path as the client sent it, with the mount. Give it
   * the client's address as `Deno.serve` does: without it nobody counts as localhost and the master key is refused.
   */
  handler: ZenithHandler;
  /** The engines, in the order given. */
  engines: readonly EngineAPI[];
  /** Ends the background work of every app. */
  stop(): Promise<void>;
}

/**
 * Boots several apps to put them inside a server of yours (`Deno.serve`, Hono, Express), each under its path, like
 * `app.use("/prod", server.app)` in Parse Server. To let Zenith listen, use {@link serveZenith}.
 *
 * @example
 * ```ts
 * const zenith = await mountZenith([{ path: "/prod", config: prod }, { path: "/dev", config: dev }]);
 * Deno.serve((req, info) =>
 *   new URL(req.url).pathname === "/" ? new Response("home") : zenith.handler(req, info)
 * );
 * ```
 */
export async function mountZenith(mounts: readonly ZenithMount[]): Promise<MountedZenith> {
  const running = await bootMounts(mounts);
  return { handler: running.handler, engines: running.engines, stop: () => running.stop() };
}

/** Composes every app, or none: one that fails stops the ones already up. */
async function bootMounts(mounts: readonly ZenithMount[]) {
  const paths = mounts.map((m) => mountPath(m.path));
  checkMounts(mounts);
  const engines: EngineAPI[] = [];
  const apps: MountedApp[] = [];
  const stop = async (server?: Drainable) => {
    await drainAndStop(server, engines as unknown as Record<string, unknown>[]);
    for (const { appId } of apps) removeApp(appId);
  };
  try {
    for (const [i, { config, cloud }] of mounts.entries()) {
      const { engine, handler } = await createZenithApp({
        ...config,
        port: config.port ?? DEFAULT_PORT,
        serverURL: config.serverURL ||
          `http://localhost:${config.port ?? DEFAULT_PORT}${paths[i]}`,
      }, { cloud });
      engines.push(engine);
      const observability = engine["observability"] as { ready?: MountedApp["ready"] } | undefined;
      apps.push({ path: paths[i], appId: config.appId, handler, ready: observability?.ready });
      console.log(
        handler
          ? `🔗 Mounted App ID '${config.appId}' at ${paths[i] || "/"}`
          : `⚙️  Node ${config.appId} started without HTTP routing (Topology: ${
            config.topology?.join(",")
          })`,
      );
    }
  } catch (e) {
    await stop();
    throw e;
  }
  return { engines, apps, handler: createMountHandler(apps) as ZenithHandler, stop };
}

/** Options of {@link serveZenith}. */
export interface ServeZenithOptions {
  /** One port for every app. Without it each app listens on its `config.port`, by default the first app's, or 1409. */
  port?: number;
  /** The interface; by default, every one. */
  hostname?: string;
  /** `false`: SIGTERM and SIGINT are the program's to handle, with `stop()`. */
  signals?: boolean;
}

/**
 * Serves several apps from one process, each with its database, keys and Cloud Code: on one port, or on one port per
 * app when their `config.port` differ. SIGTERM and SIGINT finish the requests in progress and stop every app.
 * `ZENITH_METRICS_PORT` opens the metrics listener.
 *
 * @param mounts The apps. Two with one application id stop the boot; two on one database are warned of.
 * @returns The apps running, and `servers`, one per port (none when no app has HTTP routes). `stop()` closes them too.
 *
 * @example
 * ```ts
 * await serveZenith([
 *   { path: "/prod", config: prod, cloud: "./cloud/main.ts" },
 *   { path: "/dev", config: dev, cloud: "./cloud/main.ts" },
 * ], { port: 1337 });
 * ```
 */
export async function serveZenith(
  mounts: readonly ZenithMount[],
  options: ServeZenithOptions = {},
): Promise<MountedZenith & { servers: readonly Deno.HttpServer[] }> {
  const firstPort = mounts[0]?.config.port ?? DEFAULT_PORT;
  const ports = mounts.map((m) => options.port ?? m.config.port ?? firstPort);
  const running = await bootMounts(
    mounts.map((m, i) => ({ ...m, config: { ...m.config, port: ports[i] } })),
  );
  const { engines, apps, handler } = running;

  const servers: Deno.HttpServer[] = [];
  const all: Drainable = {
    shutdown: async () => void await Promise.all(servers.map((s) => s.shutdown())),
  };
  const unlisten = options.signals === false
    ? () => {}
    : shutdownOnSignal(() => all, engines as unknown as Record<string, unknown>[]);

  // Prometheus scrape listener (observability/metrics-server.ts): its own port, metrics only, every app.
  const metricsPort = Number(Deno.env.get("ZENITH_METRICS_PORT") ?? 0);
  const sources = engines.flatMap((engine, i) => {
    const registry = engine["metric-registry"] as { toPrometheus?: () => string } | undefined;
    return registry?.toPrometheus
      ? [{ labels: { app: apps[i].appId }, text: () => registry.toPrometheus!() }]
      : [];
  });
  const metrics = metricsPort > 0 && sources.length > 0
    ? serveMetrics({
      port: metricsPort,
      hostname: Deno.env.get("ZENITH_METRICS_HOST") ?? undefined,
      sources: () => sources,
    })
    : undefined;

  const stop = async () => {
    unlisten();
    await metrics?.shutdown();
    await running.stop(all);
  };
  try {
    for (const port of new Set(ports)) {
      const here = apps.filter((_, i) => ports[i] === port);
      if (!here.some((a) => a.handler)) continue;
      const server = Deno.serve(
        { port, ...(options.hostname ? { hostname: options.hostname } : {}) },
        createMountHandler(here),
      );
      servers.push(server);
      const at = (server.addr as Deno.NetAddr).port;
      console.log(
        `🌐 Zenith listening on http://${options.hostname ?? "localhost"}:${at} (${
          here.map((a) => `${a.appId}: ${a.path || "/"}`).join(", ")
        })`,
      );
    }
  } catch (e) {
    await stop();
    throw e;
  }
  if (!servers.length) {
    console.log(`🚀 Zenith Cluster Node running in purely specialized topology (No HTTP Server).`);
  }
  return { handler, engines, stop, servers };
}

if (import.meta.main) {
  // The monorepo's multi-app boot (Docker image, `deno task start`). These files are not part of the
  // published package; projects boot through `zen dev` / `zen compile` instead.
  // ZENITH_APPS_CONFIG: your own file, mounted in the image, in place of the demo one it carries.
  const own = Deno.env.get("ZENITH_APPS_CONFIG");
  const { apps } = await import(
    own ? toFileUrl(resolve(own)).href : new URL("../apps.config.ts", import.meta.url).href
  );
  if (
    !Array.isArray(apps) || !apps.length ||
    !apps.every((a) => typeof a?.mountPath === "string" && a.config)
  ) {
    throw new Error(
      `[Zenith] ${
        own ?? "apps.config.ts"
      } must export \`apps\`: a list of { mountPath, config, cloud? }.`,
    );
  }
  const { RuntimeMode } = await import(new URL("../config-loader.ts", import.meta.url).href);

  if (RuntimeMode.isProduction) {
    console.log("[Zenith] 🔒 Production mode — fail-closed security enforced.");
  }
  await serveZenith(
    apps.map((a: { mountPath: string; config: ZenithConfig; cloud?: ZenithCloud }) => ({
      path: a.mountPath,
      config: a.config,
      cloud: a.cloud,
    })),
  );
}
