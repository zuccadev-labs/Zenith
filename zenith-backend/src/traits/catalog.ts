/**
 * @module @zenith/traits/catalog
 *
 * El catálogo de funcionalidades de Zenith: cada pieza, sus traits, su grupo y cómo se activa
 * (`core/feature-catalog.ts`). Es la única lista. `selectTraits` (mod.ts), `zen generate openapi` y las
 * pruebas de composición la leen, así que añadir una funcionalidad es añadir una entrada aquí.
 *
 * Convenciones:
 * - **El orden es el orden de arranque:** proveedores antes que consumidores. `composeZenith` reordena
 *   por `consumes` y `uses:`, pero el catálogo ya los respeta.
 * - **Ids en camelCase:** `features.<id>` en `zen.config.ts`. Algunas piezas conservan su clave
 *   histórica en `feature` (`saas`, `ecommerce`, `gdpr`, `e2ee_media`…).
 * - **`requires`:** solo cuando una pieza no puede componerse sin otra (lo comprueban las pruebas,
 *   desactivando cada pieza por separado).
 */
import type { FeatureEntry } from "../core/feature-catalog.ts";
import type { ZenithConfig } from "../core/types.ts";
import { ServerTrait } from "../core/server.trait.ts";
import { DbTrait } from "./db/db.trait.ts";
import { EventBusTrait } from "./events/event-bus.trait.ts";
import { DatabaseMongoTrait } from "../adapters/database/mongo.adapter.ts";
import { DatabaseScyllaTrait } from "../adapters/database/scylla.adapter.ts";
import { StorageRustfsTrait } from "../adapters/storage/rustfs.adapter.ts";
import { OpenSearchTrait } from "../adapters/database/opensearch.adapter.ts";
import { CryptoTrait } from "./auth/crypto.trait.ts";
import { UserManagementTrait } from "./auth/user.trait.ts";
import { MediaStreamTrait } from "./media/mediastream.trait.ts";
import { MediaSfuTrait } from "./media/sfu.trait.ts";
import { RealtimeTrait } from "./realtime/realtime.trait.ts";
import { SchemaManagementTrait } from "./schema/schema.trait.ts";
import { ObservabilityTrait } from "./observability/observability.trait.ts";
import { ACLTrait } from "./security/acl.trait.ts";
import { RateLimitTrait } from "./security/ratelimit.trait.ts";
import { RestCrudTrait } from "./rest/crud.trait.ts";
import { CloudCodeTrait } from "./cloud/cloudcode.trait.ts";
import { FileStorageTrait } from "./storage/storage.trait.ts";
import { GraphQLTrait } from "./graphql/graphql.trait.ts";
import { MigrationTrait } from "./migration/migration.trait.ts";
import { AITrait } from "./ai/ai.trait.ts";
import { RunnerTrait } from "./runner/runner.trait.ts";
import { ShellApiTrait } from "./runner/shell.trait.ts";
import { gRPCTrait } from "./cluster/grpc.trait.ts";
import { MTlsTrait } from "./cluster/mtls.trait.ts";
import { BillingTrait } from "./billing/billing.trait.ts";
import { SegmentationTrait } from "./users/segmentation.trait.ts";
import { EventStreamingTrait } from "./events/events.trait.ts";
import { E2EEKeysTrait } from "./media/e2ee-keys.trait.ts";
import { SFrameSignalingTrait } from "./media/sframe-signaling.trait.ts";
import { VectorDBTrait } from "./vectordb/vectordb.trait.ts";
import { IoTTrait } from "./iot/iot.trait.ts";
import { AgentOrchestratorTrait } from "./agents/agent.orchestrator.trait.ts";
import { FeatureFlagsTrait } from "./featureflags/featureflags.trait.ts";
import { TimeSeriesTrait } from "./timeseries/timeseries.trait.ts";
import { WorkflowTrait } from "./workflow/workflow.trait.ts";
import { TenantTrait } from "./tenant/tenant.trait.ts";
import { MeteringTrait } from "./metering/metering.trait.ts";
import { LicensesTrait } from "./licenses/licenses.trait.ts";
import { McpTrait } from "./mcp/mcp.trait.ts";
import { ExternalStoresTrait } from "./stores/external-stores.trait.ts";
import { ClassDatabasesTrait } from "./databases/databases.trait.ts";
import { CaptchaTrait } from "./captcha/captcha.trait.ts";
import { ComplianceTrait } from "./compliance/compliance.trait.ts";
import { FieldEncryptionTrait } from "./fieldencryption/field-encryption.trait.ts";
import { CacheTrait } from "./cache/cache.trait.ts";
import { EnginePushTrait } from "./push/engine-push.trait.ts";
import { PushTrait } from "./push/push.trait.ts";
import { JobQueueTrait } from "./queue/job.queue.trait.ts";
import { CellsTrait } from "./cells/cells.trait.ts";
import { CircuitBreakerTrait } from "./resilience/circuit.breaker.trait.ts";
import { CRMTrait } from "./crm/crm.trait.ts";
import { ERPTrait } from "./erp/erp.trait.ts";
import { CollaborationTrait } from "./collaboration/collaboration.trait.ts";
import { WorkspaceTrait } from "./workspace/workspace.trait.ts";
import { ViewsTrait } from "./views/views.trait.ts";
import { SmsTrait } from "./sms/sms.trait.ts";
import { SearchTrait } from "./search/search.trait.ts";
import { TimelineTrait } from "./timeline/timeline.trait.ts";
import { MetadataTrait } from "./metadata/metadata.trait.ts";
import { BlogForumTrait } from "./blogforum/blogforum.trait.ts";
import { CmsTrait } from "./cms/cms.trait.ts";
import { ADKAgentsTrait } from "./agents/adk.agents.trait.ts";
import { NotificationsTrait } from "./notifications/notifications.trait.ts";
import { FavoritesTagsTrait } from "./favtags/favtags.trait.ts";
import { WebhookManagerTrait } from "./webhooks/webhook.manager.trait.ts";
import { createCloudHooksTrait } from "./cloud/hooks.trait.ts";
import { CSVTrait } from "./csv/csv.trait.ts";
import { BackupTrait } from "./backup/backup.trait.ts";
import { EmailSyncTrait } from "./email/email.sync.trait.ts";
import { CalendarSyncTrait } from "./calendar/calendar.sync.trait.ts";
import { AutomationTrait } from "./automation/automation.trait.ts";
import { ParseConfigTrait } from "./parse-config/parse-config.trait.ts";
import { AdminTrait } from "./admin/admin.trait.ts";
import { AuthFunctionsTrait } from "./auth/auth-functions.trait.ts";
import { AppsTrait } from "./apps/apps.trait.ts";
import { RbacTrait } from "./rbac/rbac.trait.ts";
import { CdnTrait } from "./cdn/cdn.trait.ts";
import { ImagesTrait } from "./images/images.trait.ts";
import { DevicesTrait } from "./apps/devices.trait.ts";

const on = (t: string) => (_c: ZenithConfig, topology: readonly string[]) => topology.includes(t);

/** Adaptador de base de datos según `databaseURI` (MongoDB por defecto). */
const databaseAdapter = (config: ZenithConfig) => {
  const uri = config.databaseURI ?? "";
  return uri.startsWith("cassandra") || uri.startsWith("scylla")
    ? [DatabaseScyllaTrait]
    : [DatabaseMongoTrait];
};

export const FEATURE_CATALOG: readonly FeatureEntry[] = [
  // ── Núcleo ──────────────────────────────────────────────────────────────────
  {
    id: "db",
    group: "core",
    required: true,
    summary: "Capa de datos común (find/create/update/delete)",
    traits: [DbTrait],
  },
  {
    id: "eventBus",
    group: "core",
    required: true,
    summary: "Bus de eventos de dominio en proceso (on/emit)",
    traits: [EventBusTrait],
  },
  {
    id: "objectStorage",
    group: "core",
    required: true,
    summary: "Almacenamiento de objetos S3 (RustFS)",
    traits: [StorageRustfsTrait],
  },
  {
    id: "crypto",
    group: "security",
    required: true,
    summary: "Argon2id, HMAC y AES-GCM",
    traits: [CryptoTrait],
  },
  {
    id: "schema",
    group: "core",
    required: true,
    summary: "Esquemas de clases (Parse /schemas)",
    traits: [SchemaManagementTrait],
  },
  {
    id: "users",
    group: "core",
    required: true,
    summary: "Usuarios y sesiones (Parse /users, engine-auth)",
    traits: [UserManagementTrait],
  },
  {
    id: "mediaStream",
    group: "platform",
    default: true,
    summary: "Salas de medios (señalización WebRTC por WebSocket en /media/:roomId)",
    traits: [MediaStreamTrait],
  },
  {
    id: "acl",
    group: "security",
    required: true,
    summary: "ACL y CLP por objeto y clase",
    traits: [ACLTrait],
  },
  {
    id: "rbac",
    group: "security",
    default: true,
    summary: "Roles con permisos (RBAC): seis roles base y roles personalizados",
    traits: [RbacTrait],
  },
  {
    id: "rateLimit",
    group: "security",
    required: true,
    summary: "Límite de peticiones",
    traits: [RateLimitTrait],
  },
  {
    id: "rest",
    group: "core",
    required: true,
    summary: "CRUD REST de clases (Parse /classes, /batch)",
    traits: [RestCrudTrait],
  },
  {
    id: "parseConfig",
    group: "core",
    default: true,
    summary: "Parse Config (/config) y /serverInfo",
    traits: [ParseConfigTrait],
  },
  {
    id: "cloudCode",
    group: "core",
    required: true,
    summary: "Cloud Code: funciones, jobs y triggers",
    traits: [CloudCodeTrait],
  },
  {
    id: "files",
    group: "core",
    required: true,
    summary: "Archivos (Parse /files)",
    traits: [FileStorageTrait],
  },
  {
    id: "observability",
    group: "platform",
    required: true,
    summary: "Salud, métricas y trazas",
    traits: [ObservabilityTrait],
  },
  {
    id: "migrations",
    group: "data",
    required: true,
    summary: "Migraciones de esquema",
    traits: [MigrationTrait],
  },
  {
    id: "database",
    group: "data",
    required: true,
    summary: "Adaptador de base de datos (MongoDB o ScyllaDB)",
    traits: databaseAdapter,
  },

  // ── Datos e integraciones opcionales ─────────────────────────────────────────
  {
    id: "billing",
    feature: "saas",
    group: "business",
    default: false,
    summary: "Facturación y pagos (Stripe)",
    traits: [BillingTrait],
  },
  {
    id: "search.opensearch",
    feature: "ecommerce",
    group: "data",
    default: false,
    summary: "OpenSearch para la búsqueda",
    traits: [OpenSearchTrait],
  },
  {
    id: "segmentation",
    feature: "gdpr",
    group: "security",
    default: false,
    summary: "Segmentación, derecho al olvido y portabilidad",
    traits: [SegmentationTrait],
  },
  {
    id: "eventStreaming",
    feature: "events",
    group: "integrations",
    default: false,
    summary: "Registro de eventos (_Event), su lectura en orden y Kafka",
    traits: [EventStreamingTrait],
  },

  // ── Transporte (según topology) ─────────────────────────────────────────────
  {
    id: "http",
    group: "transport",
    required: true,
    when: on("http"),
    summary: "Servidor HTTP",
    traits: [ServerTrait],
  },
  {
    id: "realtime",
    group: "transport",
    default: true,
    when: on("http"),
    requires: ["http"],
    summary: "LiveQuery por WebSocket",
    traits: [RealtimeTrait],
  },
  {
    id: "graphql",
    group: "transport",
    default: true,
    when: on("graphql"),
    summary: "API GraphQL",
    traits: [GraphQLTrait],
  },
  {
    id: "ai",
    group: "ai",
    default: false,
    when: on("ai"),
    summary: "Capa de IA (LLM y tokens)",
    traits: [AITrait],
  },
  {
    id: "runner",
    group: "platform",
    default: true,
    when: on("runner"),
    summary: "Runner y API de shell",
    traits: [RunnerTrait, ShellApiTrait],
  },
  {
    id: "grpc",
    group: "transport",
    default: true,
    when: on("grpc"),
    summary: "Las rutas de la app por gRPC, con mTLS y pines SPKI (ADR-002)",
    traits: [MTlsTrait, gRPCTrait],
  },
  {
    id: "e2eeMedia",
    feature: "e2ee_media",
    group: "security",
    default: false,
    summary: "Claves E2EE y señalización SFrame",
    traits: [E2EEKeysTrait, SFrameSignalingTrait],
  },

  // ── Plataforma ──────────────────────────────────────────────────────────────
  {
    id: "featureFlags",
    group: "platform",
    required: true,
    summary: "Interruptores de función: por porcentaje, rol, segmento o canal beta",
    traits: [FeatureFlagsTrait],
  },
  {
    id: "vectordb",
    group: "ai",
    default: false,
    summary: "Base vectorial (búsqueda semántica y RAG)",
    traits: [VectorDBTrait],
  },
  {
    id: "iot",
    group: "integrations",
    default: false,
    summary: "IoT: dispositivos, telemetría por HTTP o MQTT y reglas de alerta",
    traits: [IoTTrait],
  },
  {
    id: "agents.orchestrator",
    feature: "agents",
    group: "ai",
    default: false,
    summary: "Agentes guardados por la API, con herramientas",
    traits: [AgentOrchestratorTrait],
  },
  {
    id: "timeseries",
    group: "data",
    default: false,
    summary: "Series temporales en MongoDB o ScyllaDB, con consulta para Grafana",
    traits: [TimeSeriesTrait],
  },
  {
    id: "workflow",
    group: "integrations",
    default: false,
    summary: "Workflows: pasos en orden con un evento, un cron o una llamada HTTP",
    traits: [WorkflowTrait],
  },
  {
    id: "multiTenant",
    group: "security",
    default: false,
    summary:
      "Clientes: a quién pertenece cada petición (key, miembro u OAuth del cliente) y sus propias keys",
    traits: [TenantTrait],
  },
  {
    id: "metering",
    group: "business",
    default: false,
    summary:
      "Medición de todo el tráfico (sesiones, API keys y OAuth) con cuotas y CSV para facturar",
    traits: [MeteringTrait],
  },
  {
    id: "licenses",
    group: "business",
    default: false,
    summary: "Licencias de micro-apps por cliente: planes, límites, vigencia y suspensión",
    traits: [LicensesTrait],
  },
  {
    id: "authFunctions",
    group: "security",
    default: false,
    summary:
      "Identidad como funciones de Cloud Code (loginUser, getCurrentUser, logoutUser) para clientes que solo usan /functions",
    traits: [AuthFunctionsTrait],
  },
  {
    id: "captcha",
    group: "platform",
    default: false,
    summary:
      "CAPTCHA (Turnstile, hCaptcha, reCAPTCHA) en el registro, el inicio de sesión y las funciones que elijas",
    traits: [CaptchaTrait],
  },
  {
    id: "apps",
    group: "business",
    default: false,
    summary: "Catálogo de apps y releases por plataforma y canal (market de syncbin)",
    traits: [AppsTrait],
  },
  {
    id: "devices",
    group: "business",
    default: false,
    summary:
      "Equipos de cada usuario y órdenes de actualización remota, con las releases del catálogo",
    requires: ["apps"],
    traits: [DevicesTrait],
  },
  {
    id: "admin",
    group: "security",
    default: false,
    summary:
      "Administración de clientes, licencias y consumo desde una sesión con el rol de administrador (ADR-023)",
    traits: [AdminTrait],
  },
  {
    id: "mcp",
    group: "ai",
    default: false,
    summary: "Servidor MCP: funciones de Cloud Code como herramientas para agentes",
    requires: ["http"],
    traits: [McpTrait],
  },
  {
    id: "externalStores",
    group: "data",
    default: false,
    summary:
      "Almacenes externos de las micro-apps (SurrealDB) con credenciales de mínimo privilegio",
    traits: [ExternalStoresTrait],
  },
  {
    id: "classDatabases",
    group: "data",
    default: false,
    summary: "Bases de datos MongoDB adicionales, con las clases que viven en cada una",
    traits: [ClassDatabasesTrait],
  },
  {
    id: "compliance",
    group: "security",
    default: false,
    summary: "Registro de auditoría firmado y registro de datos personales",
    traits: [ComplianceTrait],
  },
  {
    id: "fieldEncryption",
    group: "security",
    default: false,
    summary:
      "Cifrado en reposo de los campos sensibles: claves por tenant e índices ciegos con el engine-vault de syncbin",
    traits: [FieldEncryptionTrait],
  },
  {
    id: "cache",
    group: "platform",
    default: true,
    summary: "Caché LRU y Redis con invalidación por etiquetas",
    traits: [CacheTrait],
  },
  {
    id: "enginePush",
    group: "integrations",
    default: true,
    summary:
      "Avisos por engine-push de zutool (socket local): dispositivos, Telegram, Slack y email",
    traits: [EnginePushTrait],
  },
  {
    id: "push",
    group: "integrations",
    default: false,
    summary: "Notificaciones push como en Parse (FCM y APNs, por enginePush)",
    traits: [PushTrait],
  },
  {
    id: "mediaSfu",
    group: "integrations",
    default: false,
    summary:
      "Llamadas de más de 16 personas con un servidor de medios (LiveKit) del proyecto o de cada cliente",
    requires: ["mediaStream"],
    traits: [MediaSfuTrait],
  },
  {
    id: "sms",
    group: "integrations",
    default: false,
    summary: "SMS desde Cloud Code (Twilio o HTTP), con límites por número y por país",
    traits: [SmsTrait],
  },
  {
    id: "queue",
    group: "platform",
    default: true,
    summary: "Cola de trabajos persistente (reintentos, DLQ, prioridad)",
    traits: [JobQueueTrait],
  },
  {
    id: "cdn",
    group: "integrations",
    default: false,
    summary:
      "Archivos públicos detrás de la CDN del cliente: URL propia, cabeceras de caché y purga duradera",
    requires: ["queue"],
    traits: [CdnTrait],
  },
  {
    id: "images",
    group: "integrations",
    default: false,
    summary:
      "Imágenes redimensionadas, recortadas y convertidas a WebP, AVIF, JPEG o PNG al leerlas, guardadas y con límites",
    traits: [ImagesTrait],
  },
  {
    id: "cells",
    group: "platform",
    default: true,
    summary:
      "Celdas (Durable Objects): actores con SQLite propio, alarmas e hibernación; proveedor local y workerd (experimental)",
    traits: [CellsTrait],
  },
  {
    id: "resilience",
    group: "platform",
    default: true,
    summary: "Circuit breaker",
    traits: [CircuitBreakerTrait],
  },

  // ── Negocio ─────────────────────────────────────────────────────────────────
  { id: "crm", group: "business", default: true, summary: "CRM", traits: [CRMTrait] },
  { id: "erp", group: "business", default: true, summary: "ERP", traits: [ERPTrait] },

  // ── Colaboración ────────────────────────────────────────────────────────────
  {
    id: "collaboration",
    group: "collaboration",
    default: true,
    summary: "Notas, tareas, comentarios y adjuntos",
    traits: [CollaborationTrait],
  },
  {
    id: "workspace",
    group: "collaboration",
    default: true,
    summary: "Miembros e invitaciones",
    traits: [WorkspaceTrait],
  },
  {
    id: "views",
    group: "collaboration",
    default: true,
    summary: "Vistas guardadas",
    traits: [ViewsTrait],
  },
  {
    id: "timeline",
    group: "collaboration",
    default: true,
    summary: "Línea de tiempo de actividad",
    traits: [TimelineTrait],
  },
  {
    id: "search",
    group: "data",
    default: true,
    summary: "Búsqueda en varias clases, por palabras o por significado",
    traits: [SearchTrait],
  },
  {
    id: "metadata",
    group: "data",
    default: true,
    summary: "Objetos y campos personalizados",
    traits: [MetadataTrait],
  },
  {
    id: "blogForum",
    group: "business",
    default: true,
    summary: "Blog y foro",
    traits: [BlogForumTrait],
  },
  {
    id: "cms",
    group: "business",
    default: false,
    summary: "CMS: tipos de contenido, borradores, versiones, programación, idiomas y API pública",
    traits: [CmsTrait],
  },
  {
    id: "agents.adk",
    feature: "agents",
    group: "ai",
    default: true,
    summary: "Agentes de negocio y los tuyos, con sesiones",
    traits: [ADKAgentsTrait],
  },
  {
    id: "notifications",
    group: "collaboration",
    default: true,
    summary: "Notificaciones in-app (SSE)",
    traits: [NotificationsTrait],
  },
  {
    id: "favoritesTags",
    group: "collaboration",
    default: true,
    summary: "Favoritos y etiquetas",
    traits: [FavoritesTagsTrait],
  },
  {
    id: "webhooks",
    group: "integrations",
    default: true,
    summary: "Webhooks salientes (Standard Webhooks) con outbox, reintentos y rotación",
    traits: [WebhookManagerTrait],
  },
  {
    id: "cloudHooks",
    group: "integrations",
    default: true,
    summary:
      "Cloud Code Hooks de Parse Server (/hooks): funciones y triggers servidos por URLs externas",
    traits: (config) => [createCloudHooksTrait({ webhookKey: config.webhookKey })],
  },
  {
    id: "csv",
    group: "data",
    default: true,
    summary: "Importación y exportación CSV",
    traits: [CSVTrait],
  },
  {
    id: "backup",
    group: "data",
    default: true,
    summary: "Copia de una app entera y su restauración en otra (zen backup, zen restore)",
    traits: [BackupTrait],
  },
  {
    id: "emailSync",
    group: "integrations",
    default: true,
    summary: "Sincronización de correo (IMAP/SMTP)",
    traits: [EmailSyncTrait],
  },
  {
    id: "calendarSync",
    group: "integrations",
    default: true,
    summary: "Sincronización de calendario",
    traits: [CalendarSyncTrait],
  },
  {
    id: "automation",
    group: "integrations",
    default: true,
    summary: "Reglas de automatización",
    traits: [AutomationTrait],
  },
];
