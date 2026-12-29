/**
 * @module @zenith/core/types
 * Tipos compartidos del núcleo de Zenith.
 *
 * Todos los tipos son inmutables (readonly) por diseño.
 * Ningún Trait debe importar tipos de otros Traits directamente —
 * deben usar estos tipos compartidos del core para mantener el desacoplamiento.
 */

import type { MediaConfig } from "../traits/media/ice-servers.ts";
import type {
  TransitKeyInfo,
  TransitKeyType,
  TransitOptions,
  VaultClient,
} from "../security/secrets/vault-client.ts";

// ─── Configuración del Servidor ───────────────────────────────────────────────

/** `fieldEncryption` in the configuration: where syncbin's engine-vault features come from (traits/fieldencryption/). */
export interface FieldEncryptionConfig {
  /** Directory holding `libzutool_vault_keywrap` and `libzutool_vault` (default `$SYNCBIN_LIB_DIR`). */
  readonly libDir?: string;
  /**
   * Load them from the engines syncbin installed, each library checked against the sha256 its manifest pins. `true`
   * takes the first engine that ships each feature.
   */
  readonly installed?: boolean | { readonly engine?: string; readonly enginesDir?: string };
  /** How long an unwrapped data key stays in memory, in seconds (default 300, at most 3600). */
  readonly cacheTtlSeconds?: number;
  /**
   * What a LiveQuery `where` may ask of a sensitive field until `PUT /field-encryption/settings` stores a value (then
   * the stored one wins): `equality` (default) or `any`.
   */
  readonly liveQueryOnSensitive?: "equality" | "any";
  /**
   * Required when the piece is on: where syncbin's keyring keeps each tenant's key-encryption key, named in every key
   * operation. `{provider: "local", ref: "<dir>"}` keeps them in a directory (created 0700, `master.key` 0600 on first
   * use, or the master from `$SYNCBIN_KEYRING_MASTER`). A reference, never a secret: Zenith never holds a master key,
   * and a keyring carrying `key` or `keyPath` is refused.
   */
  readonly keyring?: {
    readonly provider: string;
    readonly ref: string;
    readonly [option: string]: unknown;
  };
}

/**
 * Configuration of one Zenith application (one entry of `apps.config.ts`). It decides which traits
 * are composed (`features`, `topology`), how clients authenticate and which external services the
 * engine connects to. Passed to `createZenithApp()`.
 */
export interface ZenithConfig {
  /** Application id; clients send it as `Zen-Application-Id` (or `X-Parse-Application-Id`). */
  readonly appId: string;
  /** Static master key: grants full access, bypassing ACLs. Keep it server-side only. */
  readonly masterKey: string;
  /**
   * Parse's read-only master key: sent as the master key and accepted under the same rules (from the server's own
   * machine, `masterKeyOverHttp`), it reads everything except secrets and writes nothing. It must differ from
   * `masterKey`; the boot stops otherwise.
   */
  readonly readOnlyMasterKey?: string;
  /** Parse-compatible client SDK key (`Zen-JavaScript-Key`). Accepted in the config for parity. */
  readonly javascriptKey?: string;
  /** Parse-compatible REST key (`Zen-Api-Key` / `X-Parse-REST-API-Key`). Accepted for parity. */
  readonly restApiKey?: string;
  /** Parse-compatible client key (`Zen-Client-Key`). Accepted in the config for parity. */
  readonly clientKey?: string;
  /** Public URL of the server; used as the `servers` entry of the OpenAPI spec. */
  readonly serverURL: string;
  /**
   * The absolute URL clients reach this app at, mount path included (`https://api.example.com/parse`), as in Parse
   * Server. File URLs start with it; without it they start with the origin each request arrived at. Set it in
   * production behind a proxy that terminates TLS.
   */
  readonly publicServerURL?: string;
  /** HTTP port the server listens on (Zenith's default is 1409). */
  readonly port: number;
  /**
   * Interface the `zen dev` / `zen compile` entry listens on (e.g. `127.0.0.1`). `ZENITH_HOSTNAME` wins over it;
   * with neither, every interface (`0.0.0.0`).
   */
  readonly hostname?: string;
  /**
   * Cloud Code loaded at boot (`Zen.Cloud.define`, triggers, jobs): a module path, or several in load order when one
   * Zenith serves several micro-apps (see "Varias micro-apps en un Zenith" in the micro-apps guide).
   */
  readonly cloudCodePath?: string | readonly string[];
  /**
   * Whether master access may read the source under `cloudCodePath` (`GET /zen/cloud-code/files`), as a dashboard
   * shows it. Off by default. A compiled binary carries no source.
   */
  readonly cloudCodeSource?: boolean;
  /** Directory of signed plugins verified and loaded at boot. */
  readonly pluginsPath?: string;
  /**
   * Plugins linked into a `zen compile` binary (`.zenith/manifest.ts`). When present they are the only plugins
   * that run and `pluginsPath` is not read: `zen compile` checked them against `plugins.lock.json` and the
   * trust store before linking.
   */
  readonly linkedPlugins?: readonly {
    readonly name: string;
    readonly sha256: string;
    readonly load: () => Promise<unknown>;
  }[];
  /**
   * Binaries `Zen.Shell.exec` may run from Cloud Code (default `git`, `vault`, `kubectl`, `lux-db`; `[]` for none).
   * `Zen.Shell` is one per process: with several apps, it accepts what any of them lists.
   */
  readonly allowedShellCommands?: string[];
  /** POST /runner/execute (`runner` piece): the Deno that runs the scripts. */
  readonly runner?: import("../traits/runner/runner.trait.ts").RunnerConfig;
  /** POST /shell/exec (`runner` piece): the directories its file commands may read. Without them they are refused. */
  readonly shell?: import("../traits/runner/shell.trait.ts").ShellConfig;
  /** Whether clients may create classes by writing to them; false unless explicitly `true`. */
  readonly allowClientClassCreation?: boolean;
  /**
   * Writes with a request id (`Zen-Request-Id`, `X-Parse-Request-Id`) run once: how long an id is remembered (default
   * 30 days). `false` ignores the header, and a repeated request writes again.
   */
  readonly idempotency?: false | { readonly ttlSeconds?: number };
  /**
   * Uploads to `POST /files/:filename`: largest size (`maxBytes`, default 10 MiB), accepted types
   * (`allowedTypes`, default images, PDF, plain text and common audio and video) and whether a request without
   * a user may upload (`allowAnonymous`, default `false`).
   */
  readonly files?: import("../traits/storage/upload-policy.ts").FileUploadConfig;
  /** The customer's CDN in front of public files (features.cdn): its URL, how long it keeps them, how to purge it. */
  readonly cdn?: import("../traits/cdn/cdn.trait.ts").CdnConfig;
  /** Sizes, qualities and limits of image variants (features.images). */
  readonly images?: import("../traits/images/image-params.ts").ImagesConfig;
  /** Parse-compatible switch for anonymous users. Reserved; the engine does not read it yet. */
  readonly enableAnonymousUsers?: boolean;
  /** Zero-trust mode switch. Reserved; the engine does not read it yet. */
  readonly zeroTrustMode?: boolean;
  /** Lifetime of issued JWTs in seconds. Reserved; the engine does not read it yet. */
  readonly jwtExpirationSeconds?: number;
  /** RSA modulus size for generated JWT keys. Reserved; the engine does not read it yet. */
  readonly rsaKeySize?: number;
  /** Maximum session age in seconds. Reserved; the engine does not read it yet. */
  readonly sessionMaxAge?: number;

  /**
   * IPs of trusted reverse proxies (Nginx, Cloudflare, AWS ALB). X-Forwarded-For is only trusted
   * to find the real client IP when the request comes from one of them; when empty, the TCP socket
   * address is used. The client is the rightmost X-Forwarded-For hop that is not one of these proxies,
   * and a forwarded address never counts as localhost. Prevents bypassing IP restrictions with forged
   * headers. Behind a proxy that is not listed, every client shares the proxy's address in the per-IP limits;
   * production warns at boot when the list is empty.
   */
  readonly trustedProxies?: string[];

  /**
   * Whether the static master key is accepted by the HTTP API (default `true`, and then only from the server's
   * own machine, without proxy headers). `false` leaves Zen-Internal-Token and API keys with scope `*` as the only
   * master access. `ZENITH_MASTER_KEY_HTTP=on|off` overrides it.
   */
  readonly masterKeyOverHttp?: boolean;

  /**
   * Largest request body a route reads, in bytes (default 1 MiB, core/body-limit.ts): past it the request is a 413
   * (code 116) before the handler runs. File uploads keep their own `files.maxBytes`. `ZENITH_MAX_BODY_BYTES`
   * overrides it.
   */
  readonly maxBodyBytes?: number;

  /**
   * `Strict-Transport-Security` on responses to HTTPS requests (default `true`: one year, subdomains included).
   * `false` leaves it to the proxy in front. `ZENITH_HSTS=on|off` overrides it.
   */
  readonly hsts?: boolean;

  /**
   * engine-auth: users, sessions and token verification (Parse `/users`, `/login`, `/logout`,
   * `/users/me`, and `Authorization: Bearer` from any service of the ecosystem).
   * Without it the user routes answer 503 and every request is anonymous.
   */
  readonly engineAuth?: import("../traits/auth/engine-auth.ts").EngineAuthConfig;

  /**
   * Outgoing e-mail: account e-mails (reset, verification, notices) and `Zen.Cloud.sendEmail`. `ses` reads its
   * credentials from the AWS SDK's chain (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`), never from here.
   */
  readonly email?: {
    readonly adapter: "ses" | import("../adapters/email/types.ts").EmailAdapter;
    /** e.g. `Zucca <no-reply@zucca.dev>`. */
    readonly from: string;
    readonly replyTo?: string;
    /** The name in the account e-mails (default: appId). */
    readonly appName?: string;
    readonly ses?: { readonly region: string; readonly configurationSet?: string };
  };

  /** The notifications piece: the language of the ones the engine writes by itself (`es` by default). */
  readonly notifications?:
    import("../traits/notifications/notifications.trait.ts").NotificationsConfig;

  /**
   * Text messages from Cloud Code (features.sms): who delivers them, the countries that are open with their messages
   * per day, and the limit per number. The provider's credential is only read from the environment.
   */
  readonly sms?: import("../traits/sms/sms.trait.ts").SmsConfig;

  /**
   * Where the account e-mails' links point (the app's own pages), with `{token}` and `{email}` filled in. The page
   * calls `POST /account/resetPassword` or `POST /account/verifyEmail` with them.
   */
  readonly accountLinks?: import("../traits/auth/account-flows.ts").AccountLinks;

  /**
   * CAPTCHA (features.captcha): provider, sites, and the account routes and Cloud Code functions that ask for it. The
   * provider's secret is only read from the environment (`ZENITH_CAPTCHA_SECRET`).
   */
  readonly captcha?: import("../traits/captcha/captcha.trait.ts").CaptchaConfig;

  /** GraphQL (features.graphql): Parse Server's typed schema (on by default) and who may introspect it. */
  readonly graphql?: import("../traits/graphql/parse-request.ts").GraphQLConfig;

  /**
   * engine-push (zutool): socket and timeout of the daemon that delivers notices to people. Without it,
   * the zutool convention (`ENGINE_PUSH_SOCKET`, `$XDG_RUNTIME_DIR/zutool/engine-push.sock`). When the
   * socket does not answer, `/push` answers an error and notifications stay in-app.
   */
  readonly enginePush?: import("../traits/push/engine-push.trait.ts").EnginePushConfig;

  /**
   * Cells (ADR-019): provider (`local` by default, `workerd` experimental), directory, limits, KV and
   * Queue bindings. Without it, the local provider in `ZENITH_CELLS_DIR` (or `.zenith/cells`).
   */
  readonly cells?: import("../traits/cells/api.ts").CellsConfig;

  /** Log folder (Parse parity). Reserved; the engine does not read it yet. */
  readonly logsFolder?: string;
  /** OpenTelemetry exporter: collector `endpoint` and optional `serviceName`. */
  readonly openTelemetry?: {
    readonly endpoint: string;
    readonly serviceName?: string;
  };

  /**
   * Sensitive fields (features.fieldEncryption): where syncbin's engine-vault features are loaded from and how long
   * an unwrapped data key stays in memory. See traits/fieldencryption/.
   */
  readonly fieldEncryption?: FieldEncryptionConfig;

  /** Parse Server's security checks: `GET /security` (traits/parse-config/security-check.ts). */
  readonly security?: {
    /** Whether `GET /security` answers its report, to master access. Off by default. */
    readonly enableCheck?: boolean;
    /** Whether the checks that fail are also written to the log when the server starts. */
    readonly enableCheckLog?: boolean;
  };

  /** The server's log, as `/scriptlog` and `/zen/logs` show it (traits/observability/log-store.ts). */
  readonly logs?: {
    /** Keeps it in the app's database: it survives a restart and covers every replica. Off by default. MongoDB. */
    readonly store?: boolean;
    /** Days a stored entry lasts: 7 by default, 365 at most. */
    readonly ttlDays?: number;
    /** The least severe level that is stored: `info` by default. */
    readonly level?: "debug" | "info" | "warn" | "error";
    /** Whether what Cloud Code writes with `console.*` and `Zen.Logger` is part of it: `true` by default. */
    readonly captureConsole?: boolean;
  };

  /** LiveQuery (Parse parity): the classes whose changes are pushed to subscribers. */
  readonly liveQuery?: {
    readonly classNames?: string[];
    /**
     * How writes reach the sockets of the other replicas (traits/realtime/fanout.ts): `local` keeps them in the
     * process; `mongo` carries them through a capped collection of the app's database. By default `mongo` in
     * production mode (`--mode=production` or `ZENITH_MODE=production`) and `local` otherwise; `ZENITH_LIVEQUERY_FANOUT` overrides both.
     */
    readonly fanout?: "local" | "mongo";
    /**
     * How long the `mongo` fan-out keeps each event in `_LiveQueryEvent`, in seconds: 600 (10 minutes) by default,
     * at least 30. Events carry whole objects, personal data included; older ones are deleted.
     */
    readonly eventTtlSeconds?: number;
    /** Limits of the channels (`Zen.Channels`), when the defaults do not fit. */
    readonly channels?: Partial<import("../traits/realtime/channels.ts").ChannelLimits>;
  };

  /** Request limits (per IP and per API key). */
  readonly rateLimit?: {
    /**
     * Where they count (security/rate-limit-store.ts): `memory` in this process, so with N replicas the real limit
     * is N times; `mongo` in a `_RateLimit` collection of the app's database shared by every replica, counting in
     * memory while MongoDB fails. By default `mongo` in production mode and `memory` otherwise;
     * `ZENITH_RATE_LIMIT_STORE` overrides both.
     */
    readonly store?: "memory" | "mongo";
    /**
     * Requests a minute from one address, without an API key: 100 by default. Raise it when many people share an
     * address (an office, a mobile network). Sign-in and sign-up keep their own limit of 10, which no setting lifts.
     * `ZENITH_RATE_LIMIT_PER_MINUTE` overrides it.
     */
    readonly requestsPerMinute?: number;
  };

  /** STUN and TURN servers of the media rooms (traits/media/ice-servers.ts). */
  readonly media?: MediaConfig;

  /**
   * The media server (SFU) of the calls (features.mediaSfu): LiveKit's address and key, people per room. Its secret is
   * only read from the environment (`ZENITH_SFU_SECRET`).
   */
  readonly sfu?: import("../traits/media/sfu.trait.ts").SfuConfig;

  /** Media LiveQuery (Zenith only): classes streamed as media rooms, optionally recorded. */
  readonly mediaLiveQuery?: {
    readonly classNames: string[];
    readonly enableRecording?: boolean;
  };

  /**
   * It has no effect.
   * @deprecated It belonged to the ZeroMQ transport, removed in 0.4.1.
   */
  readonly clusterSecret?: string;

  /**
   * API key dedicated to managing remote webhooks, so that the master key alone is not enough to
   * register webhook targets (limits SSRF through webhooks).
   */
  readonly webhookKey?: string;

  /**
   * It has no effect.
   * @deprecated It belonged to the ZeroMQ transport, removed in 0.4.1.
   */
  readonly zmqPort?: number;

  /**
   * Node topology: the transports and roles this node serves, from a specialized server to a
   * monolith. `"zeromq"` was removed in 0.4.1: it is accepted, with a warning, and does nothing.
   */
  readonly topology?: Array<"http" | "grpc" | "zeromq" | "runner" | "ai" | "graphql">;
  /** The gRPC server's port and address, when `topology` has `"grpc"`. */
  readonly grpc?: import("../traits/cluster/grpc.trait.ts").GrpcConfig;
  /** Database connection URI of the main database: `mongodb://` or `mongodb+srv://`. */
  readonly databaseURI?: string;
  /**
   * Extra MongoDB databases, by name, with the classes that live in each (features.classDatabases); every other class
   * stays in `databaseURI`. Without `uri`, `ZENITH_DATABASE_<NAME>_URI`.
   */
  readonly databases?: Record<string, { readonly uri?: string; readonly classes: string[] }>;
  /**
   * Redis or LuxDB for the cache piece (`redis://[user:pass@]host:port[/db]`, `rediss://` for TLS). Without
   * it the cache is in memory, per process. Unreachable at boot: production stops, development warns.
   */
  readonly cacheURI?: string;

  /**
   * `/admin/…` for the operator's people (features.admin, ADR-023): the `_Role` that opens it (default `superadmin`)
   * and, optionally, the addresses it may be called from.
   */
  readonly admin?: {
    readonly role?: string;
    readonly allowedIps?: string[];
  };

  /**
   * App catalogue (features.apps): `_Role` names that may create apps and publish releases, and the `_Role` that sees
   * the `beta` channel (default `beta-tester`; anyone else gets `stable`).
   */
  readonly apps?: { readonly publishers?: string[]; readonly betaRole?: string };
  /** Computers and update orders (features.devices): `_Role` names that act on every user's computers. */
  readonly devices?: { readonly managers?: string[] };

  /** Content (features.cms): what a member's role in a customer may do there, and the versions kept per entry. */
  readonly cms?: import("../traits/cms/cms.trait.ts").CmsConfig;

  /** MCP server (features.mcp, ADR-022): origins a browser may call from, and what `initialize` says. */
  readonly mcp?: {
    readonly allowedOrigins?: string[];
    readonly name?: string;
    readonly instructions?: string;
  };

  /**
   * External stores of micro-apps (features.externalStores, ADR-022), by name. Credentials come from the
   * environment (`ZENITH_STORE_<NAME>_USER` / `_PASS`), never from here.
   */
  readonly stores?: Record<
    string,
    { readonly kind: "surrealdb"; readonly url: string; readonly namespace: string }
  >;

  /** The timeseries piece: where its points live (the app's MongoDB, or ScyllaDB) and for how long. */
  readonly timeseries?: import("../traits/timeseries/timeseries.trait.ts").TimeSeriesConfig;

  /** The event log (features.events): how long it keeps the events, and the Kafka they go to. */
  readonly events?: import("../traits/events/events.trait.ts").EventsConfig;

  /**
   * The vectordb piece: where the vectors live and its embedder, any server with the OpenAI embeddings API (OpenAI,
   * TEI, vLLM), which ZENITH_EMBEDDINGS_URL, ZENITH_EMBEDDINGS_MODEL and ZENITH_EMBEDDINGS_API_KEY also set.
   */
  readonly vectordb?: import("../traits/vectordb/vectordb.trait.ts").VectorDBConfig;

  /** The search piece: the classes searched by meaning (`vectordb`) or in OpenSearch. */
  readonly search?: import("../traits/search/search.trait.ts").SearchConfig;

  /** The ai piece: model providers, by name, and the limit per user. Their keys come from the environment. */
  readonly aiConfig?: import("../traits/ai/providers.ts").AiConfig;

  /** "Connect with Google / Microsoft" for the mail and calendar channels: your applications, registered with each. */
  readonly channelOAuth?: import("../traits/rest/channel-oauth.ts").ChannelOAuthConfig;

  /** The mail and calendar channels through syncbin's engines instead of Zenith's own adapters. */
  readonly channelEngines?: import("../traits/rest/channel-engines.ts").ChannelEnginesConfig;

  /**
   * Feature flags (attack surface reduction): turn business layers on or off so pure
   * infrastructure instances expose only what they need. Each flag maps to the traits it enables.
   */
  readonly features?: {
    readonly saas?: boolean; // Activa BillingTrait (Facturación y Pagos)
    readonly ai?: boolean; // Activa AITrait (Agentes LLM y Tokens)
    readonly ecommerce?: boolean; // Activa OpenSearchTrait (Búsqueda B2C y Productos)
    readonly gdpr?: boolean; // Activa SegmentationTrait (Derecho al olvido, Data Portability)

    // Fase 20: El Titán Distribuido
    readonly events?: boolean; // Activa EventStreamingTrait (registro de eventos y Kafka)

    // Fase 21: Military-Grade E2EE Media & Signaling
    readonly e2ee_media?: boolean; // Activa E2EEKeysTrait y SFrameSignalingTrait
    readonly e2ee_mode?: "strict_sframe" | "hop_by_hop"; // "strict_sframe" (Zero-Knowledge) o "hop_by_hop" (estándar SFU)

    // Phase 3.A: features adicionales detectados en mod.ts
    readonly vectordb?: boolean; // Activa VectorDBTrait (Qdrant, Milvus, Weaviate)
    readonly iot?: boolean; // Activa IoTTrait (MQTT, CoAP, device shadow)
    readonly agents?: boolean; // Activa AgentOrchestratorTrait (multi-agent workflows)
    readonly timeseries?: boolean; // Activa TimeSeriesTrait (MongoDB o ScyllaDB)
    readonly workflow?: boolean; // Activa WorkflowTrait (event, cron or HTTP trigger, and steps)
    readonly multiTenant?: boolean; // Activa TenantTrait (row-level isolation, tenant routing)
    readonly compliance?: boolean; // Activa ComplianceTrait (SOC2, HIPAA, GDPR reporting)

    // Activos salvo que se pongan a false
    readonly cache?: boolean; // CacheTrait
    readonly queue?: boolean; // JobQueueTrait
    readonly images?: boolean; // ImagesTrait (off by default): image files resized and converted on read
    readonly cdn?: boolean; // CdnTrait (off by default): public files behind the customer's CDN
    readonly resilience?: boolean; // CircuitBreakerTrait
    readonly push?: boolean; // PushTrait (desactivado por defecto)
    readonly cells?: boolean; // CellsTrait (ADR-019): celdas/Durable Objects, sesiones de agentes

    /**
     * Any other piece of the catalogue (`src/traits/catalog.ts`) by its id: `crm: false`,
     * `webhooks: false`, `graphql: false`… The core cannot be switched off.
     */
    readonly [feature: string]: boolean | string | undefined;
  };
}

// ─── Request / Response Lifecycle ─────────────────────────────────────────────

export interface ZenithRequestContext {
  readonly appId: string;
  /** Client address from the socket, or from X-Forwarded-For only behind `trustedProxies` (H-02). */
  readonly clientIp?: string;
  /**
   * Where `clientIp` comes from: the socket, X-Forwarded-For from a trusted proxy (`forwarded`), the socket of a
   * request that a proxy not in `trustedProxies` relayed (`relayed`: the proxy's address, shared by its clients), or
   * nowhere (`unknown`).
   */
  readonly clientIpSource?: "socket" | "forwarded" | "relayed" | "unknown";
  /**
   * [H-02] Flag booleano: `true` si la request se autenticó con la master key
   * estática (o el JWT Zen-Internal-Token). NUNCA contiene el valor real de
   * la key — solo el hecho de que fue validada. Esto previene que la key
   * aparezca en logs serializados del contexto.
   */
  readonly masterKey?: boolean;
  /** Master access that only reads, and never secrets (security/read-only.ts). Only ever set next to `masterKey`. */
  readonly readOnly?: true;
  readonly javascriptKey?: string;
  readonly restApiKey?: string;
  readonly clientKey?: string;
  /**
   * The customer of the request (ADR-022): the one its API key belongs to, or, with master access, the
   * `Zen-Tenant-Id` header. A signed-in user's comes from the multiTenant piece, which checks membership.
   */
  readonly tenantId?: string;
  /** The `Zen-Tenant-Id` header as sent, before anyone checked it. */
  readonly requestedTenantId?: string;
  /** Who calls, whatever the credential (router.ts, principalOf); absent for an anonymous request. */
  readonly principal?: ZenithPrincipal;
  /**
   * Who calls, as an audit log writes it (router.ts, actorOf): `master`, `user:<id>`, `key:<public id>`,
   * `device:<public id>`, `inbound:<app>` or `oauth:<sub>`. Never a secret. Audit records read this field, not `apiKey`.
   */
  readonly actor?: string;
  readonly workspaceId?: string;
  readonly sessionToken?: string;
  readonly clientVersion?: string;
  readonly installationId?: string;
  readonly auth?: ZenithAuthContext;
  readonly params?: Record<string, string>;
  /**
   * [H-2/H-3 mitigation] Contexto de la API key verificada (si la request
   * se autenticó vía API key estilo Stripe en lugar de master key estática).
   * Ver src/security/api-keys/middleware.ts.
   */
  readonly apiKey?: {
    readonly id: string;
    readonly prefix: "sk" | "pk" | "rk" | "dk";
    readonly env: "live" | "test";
    readonly appId: string;
    readonly name: string;
    readonly scopes: readonly string[];
    readonly rateLimit: { readonly requestsPerMinute: number };
    /** The customer the key belongs to (ADR-022). */
    readonly tenantId?: string;
    /** The key's free metadata (a micro-app keeps its own fields here, such as an agent's fixed identity). */
    readonly metadata?: Readonly<Record<string, unknown>>;
    /** `device`: a person's device key (prefix `dk`, the device authorization flow). */
    readonly kind?: "device";
    /** A device key's owner (`_User` id). Never makes the request the person's: `auth` stays unset. */
    readonly ownerId?: string;
    /** A device key's micro-app. */
    readonly app?: string;
    /** A device key's device, as it named itself. */
    readonly device?: { readonly name: string; readonly platform: string };
    /** ISO 8601; a device key always has one. */
    readonly expiresAt?: string;
  };
  /** Motivo por el cual NO se autenticó vía API key (si vino master key) */
  readonly apiKeyRejected?: string;
}

/**
 * Who calls (ADR-022): a signed-in user, an API key, a person's device key, or a customer's OAuth token (multiTenant).
 */
export type ZenithPrincipal =
  | { readonly kind: "master"; readonly readOnly?: true }
  | {
    readonly kind: "user";
    readonly userId: string;
    readonly roles: readonly string[];
    readonly tenantId?: string;
    /**
     * The user's role in `tenantId` (`_TenantMember.role`, `member` by default), when a customer was chosen. In a
     * request of a micro-app that declares `tenantRoles`, the app's name for it (`Zen.Apps.define`).
     */
    readonly tenantRole?: string;
    /** `_TenantMember.role` as stored, before a micro-app's `tenantRoles` translated it. */
    readonly tenantRoleRaw?: string;
    /**
     * A `superadmin` acting in a customer it is not a member of, because it asked to (`Zen-Act-As-Operator: 1`).
     * It has no `tenantRole`; every such request is audited.
     */
    readonly operator?: true;
    /** The sign-in passed a second factor (as `request.auth.mfa`). */
    readonly mfa?: true;
    /** When the user last proved who they are, in ms since the epoch (as `request.auth.authTime`). */
    readonly authTime?: number;
  }
  | {
    readonly kind: "apiKey";
    readonly keyId: string;
    readonly tenantId?: string;
    readonly scopes: readonly string[];
    readonly metadata: Readonly<Record<string, unknown>>;
  }
  | {
    /**
     * A device key (prefix `dk`): a person's key for one device, bound to one customer and one micro-app, from the
     * device authorization flow. It acts as an API key with its scopes, never as the person: `userId` says whose
     * device it is, for the app to attribute work, not to grant the user's powers.
     */
    readonly kind: "device";
    readonly keyId: string;
    /** The owner (`_User` id) who approved the device. */
    readonly userId: string;
    readonly tenantId: string;
    /** The micro-app the key is for. */
    readonly app: string;
    readonly name: string;
    readonly platform: string;
    readonly scopes: readonly string[];
    /** The key's metadata; `metadata.device.projects` and `.environments` are the approver's choices. */
    readonly metadata: Readonly<Record<string, unknown>>;
    readonly expiresAt: string;
  }
  | {
    /**
     * A request another service sent to an inbound route of a micro-app (a webhook), attributed to `tenantId` by
     * the route's own verification (core/inbound.ts).
     */
    readonly kind: "inbound";
    readonly app: string;
    readonly tenantId: string;
  }
  | {
    readonly kind: "oauth";
    readonly tenantId: string;
    readonly sub: string;
    readonly groups: readonly string[];
    readonly roles: readonly string[];
    readonly scopes: readonly string[];
    readonly claims: Readonly<Record<string, unknown>>;
  };

/**
 * Who a request authenticated as (`request.auth`): the user, their roles and what the token says
 * about the session.
 */
export interface ZenithAuthContext {
  /** The `_User` objectId (engine-auth's `sub`). */
  readonly userId: string;
  /** Role names the user holds (`_Role`), including inherited ones. */
  readonly roles: string[];
  /** Directory groups from engine-auth (LDAP/FreeIPA), when the token carries them. */
  readonly groups?: string[];
  /** The OAuth scope of the token, space-separated, when it carries one. */
  readonly scope?: string;
  /** engine-auth client that obtained the token. */
  readonly clientId?: string;
  /** engine-auth session id (`sid`). */
  readonly sessionId?: string;
  /** RFC 8693 actor (`act.sub`): the agent acting on the user's behalf. */
  readonly actor?: string;
  /** `session` (Parse session token) or `bearer` (access token presented directly). */
  readonly via?: "session" | "bearer";
  /** The micro-app a handed-off session is limited to (traits/auth/session-scope.ts); absent for a full session. */
  readonly app?: string;
  /**
   * The sign-in passed a second factor (engine-auth `amr` with `otp` or `mfa`, or a handoff from such a session):
   * the MFA policy gate (traits/auth/mfa-policy.ts) reads it. Absent means no second factor.
   */
  readonly mfa?: boolean;
  /**
   * When the user last proved who they are, in ms since the epoch: the session's sign-in (a handoff keeps its
   * parent's), or a bearer token's `auth_time`. Absent when unknown. `Zen.Auth.requireRecentAuth` reads it.
   */
  readonly authTime?: number;
}

// ─── Operaciones CRUD ─────────────────────────────────────────────────────────

/** A Parse-style query on a class. */
export interface ZenithQuery {
  /** Filter: field equality or operators such as `$gt`, `$in`, `$regex`. */
  readonly where?: Record<string, unknown>;
  /** Comma-separated sort keys; a leading `-` sorts descending. */
  readonly order?: string;
  /** Whether each object brings `score`, how well it matches the `$text` of `where` (`keys=$score`; MongoDB). */
  readonly textScore?: boolean;
  /** Maximum number of objects returned. */
  readonly limit?: number;
  /** Number of matching objects skipped before the first one returned. */
  readonly skip?: number;
  /** Pointer fields to resolve into full objects. */
  readonly include?: string[];
  /** Fields to return (projection); all fields when omitted. */
  readonly keys?: string[];
  /** Whether to also return the total number of matches. */
  readonly count?: boolean;
}

/** A stored object: system fields plus the class's own fields. */
export interface ZenithObject {
  /** Unique id within its class, assigned on insert. */
  readonly objectId?: string;
  /** Creation time, set by the database adapter. */
  readonly createdAt?: Date;
  /** Last update time, set by the database adapter. */
  readonly updatedAt?: Date;
  /** Class (collection) the object belongs to. */
  readonly className?: string;
  /** The class's own fields. */
  readonly [key: string]: unknown;
}

export type ZenithWriteOperation = "create" | "update" | "delete";

// ─── Hooks del Ciclo de Vida ───────────────────────────────────────────────────

export interface HookRequest<T = ZenithObject> {
  readonly object: T;
  readonly original?: T;
  readonly context?: Record<string, unknown>;
  readonly auth?: ZenithAuthContext;
}

export interface HookResponse<T = ZenithObject> {
  readonly object: T;
  readonly message?: string;
}

// ─── Streaming y Media ─────────────────────────────────────────────────────────

export type StreamProtocol = "webrtc" | "rtmp" | "hls" | "dash";

export interface MediaStreamConfig {
  readonly streamId: string;
  readonly protocol: StreamProtocol;
  readonly record?: boolean;
  readonly storagePath?: string;
}

// ─── Adapters (interfaces mínimas) ────────────────────────────────────────────

/** Minimal contract every database adapter (MongoDB, ScyllaDB, SurrealDB…) implements. */
export interface DatabaseAdapter {
  /** Opens the connection to the database at `uri`. */
  connect(uri: string): Promise<void>;
  /** Returns the objects of `collection` that match `query`. */
  find(collection: string, query: ZenithQuery): Promise<ZenithObject[]>;
  /** Returns the first object of `collection` that matches `query`, or null. */
  findOne(collection: string, query: ZenithQuery): Promise<ZenithObject | null>;
  /** Inserts `data` into `collection` and returns the stored object (with its id). */
  insert(collection: string, data: ZenithObject): Promise<ZenithObject>;
  /** Applies `data` to the object `objectId` and returns the updated object. */
  update(collection: string, objectId: string, data: Partial<ZenithObject>): Promise<ZenithObject>;
  /**
   * `update` that answers the whole object as stored, in one round trip; `null` when there is none (MongoDB). An
   * adapter that wraps another one wraps this too, or leaves it out.
   */
  updateAndRead?(
    collection: string,
    objectId: string,
    data: Partial<ZenithObject>,
  ): Promise<ZenithObject | null>;
  /**
   * Atomically updates only if the document meets the conditions (equality or `$gte`).
   * Returns null when it was not applied. Optional: not every engine can guarantee it.
   */
  updateIf?(
    collection: string,
    objectId: string,
    conditions: Record<string, unknown>,
    data: Partial<ZenithObject>,
  ): Promise<ZenithObject | null>;
  /**
   * Atomically adds `amount` to the numeric `field` while the object meets `conditions`, and returns the value it
   * stored (`null` when nothing matched). Optional: without it, `Zen.DB.increment` uses `updateIf` with an `Increment`.
   */
  increment?(
    collection: string,
    objectId: string,
    conditions: Record<string, unknown>,
    field: string,
    amount: number,
  ): Promise<number | null>;
  /** Atomically deletes the object only if it meets the conditions; whether it did. Optional. */
  deleteIf?(
    collection: string,
    objectId: string,
    conditions: Record<string, unknown>,
  ): Promise<boolean>;
  /** A cheap round trip to the database, for readiness probes. Throws if it does not answer. */
  ping?(): Promise<void>;
  /** Lists the names of the existing classes (collections), when the engine supports it. */
  listClasses?(): Promise<string[]>;
  /** Deletes the object `objectId` from `collection`. */
  delete(collection: string, objectId: string): Promise<void>;
  /** Closes the connection. */
  disconnect(): Promise<void>;
}

export interface StorageAdapter {
  upload(path: string, data: Uint8Array, contentType: string): Promise<string>;
  download(path: string): Promise<Uint8Array>;
  delete: (path: string) => Promise<void>;
  getSignedUrl: (path: string, expiresIn?: number) => Promise<string>;

  startResumableUpload?: (path: string, contentType: string) => Promise<string>;
  uploadChunk?: (
    path: string,
    uploadId: string,
    partNumber: number,
    data: Uint8Array,
  ) => Promise<string>;
  completeResumableUpload?: (
    path: string,
    uploadId: string,
    parts: { PartNumber: number; ETag: string }[],
  ) => Promise<void>;
}

export interface AuthAdapter {
  authenticate(credentials: Record<string, unknown>): Promise<ZenithAuthContext | null>;
  validateToken(token: string): Promise<ZenithAuthContext | null>;
  createSession(userId: string): Promise<string>;
  revokeSession(token: string): Promise<void>;
}

export interface MailAdapter {
  sendMail(options: {
    to: string;
    subject: string;
    text?: string;
    html?: string;
    from?: string;
  }): Promise<void>;
}

/** Who searches, as the CRUD sees it (crud.guard.ts `Caller`). */
export interface SearchCaller {
  master: boolean;
  user: { objectId: string; roles: string[] } | null;
}

export interface SearchAdapter {
  connect(uri: string): Promise<void>;
  /** Indexes a document; an ACL-aware adapter also stores who may read it (from `document.ACL`). */
  indexDocument(index: string, id: string, document: any): Promise<void>;
  /** With `options.caller` (not the master key), only the documents the caller may read. */
  search(
    index: string,
    query: Record<string, any>,
    options?: { limit?: number; skip?: number; caller?: SearchCaller },
  ): Promise<any[]>;
  vectorSearch(
    index: string,
    vectorField: string,
    vector: number[],
    limit?: number,
    caller?: SearchCaller,
  ): Promise<any[]>;
  /** Stores several documents at once; answers the ones refused. */
  bulkIndex?(
    index: string,
    documents: Array<{ id: string; document: Record<string, unknown> }>,
  ): Promise<Array<{ id: string; error: string }>>;
  /** Creates the index if it is missing, with those text fields; adds them if it exists. */
  prepareIndex?(index: string, textFields: string[]): Promise<void>;
  deleteIndex?(index: string): Promise<void>;
  /** Declares the field the read-ACL filter uses (OpenSearch: `_readers` as `keyword`). */
  ensureAclMapping?(index: string): Promise<void>;
  deleteDocument(index: string, id: string): Promise<void>;
  disconnect(): Promise<void>;
}

// ─── Plugins Interfaces ────────────────────────────────────────────────────────

export interface ZenCacheAdapter {
  get(key: string): Promise<any>;
  set(key: string, value: any): Promise<void>;
}

/**
 * `Zen.Plugins.Vault`: HashiCorp Vault (or OpenBao) over its HTTP API, for logins, KV v2, PKI and
 * Transit.
 */
export interface ZenVaultAdapter {
  /** Whether Vault is on (`VAULT_ADDR` set and the client initialised). */
  isActive(): boolean;
  /** The underlying HTTP {@link VaultClient}; throws when Vault is off. */
  client(): VaultClient;

  // Auth
  /** Logs in with AppRole and keeps the token (renewed while renewable). */
  loginAppRole(roleId: string, secretId: string, mountPath?: string): Promise<unknown>;
  /** Logs in with the Kubernetes auth method, reading the service account JWT from `jwtPath`. */
  loginKubernetes(role: string, jwtPath?: string, mountPath?: string): Promise<unknown>;
  /** Logs in with the userpass auth method. */
  loginUserpass(username: string, password: string, mountPath?: string): Promise<unknown>;

  // KV v2
  /** Reads a KV v2 secret (the latest version, or `version`). */
  kvGet(path: string, version?: number): Promise<unknown>;
  /** Writes a new version of a KV v2 secret. */
  kvPut(path: string, data: Record<string, unknown>): Promise<unknown>;
  /** Lists the keys under a KV v2 path. */
  kvList(path: string): Promise<string[]>;
  /** Soft-deletes the latest version of a KV v2 secret, or the listed `versions`. */
  kvDelete(path: string, versions?: number[]): Promise<void>;

  // PKI
  /** Issues a certificate from the PKI engine for `role` and `commonName`. */
  pkiIssue(
    role: string,
    commonName: string,
    opts?: { altNames?: string[]; ipSans?: string[]; ttl?: string },
  ): Promise<unknown>;

  // Transit. `context` selects the derived key of a key created with `derived: true`.
  /** Encrypts with the Transit key `keyName`; returns the `vault:v<n>:…` ciphertext. */
  transitEncrypt(
    keyName: string,
    plaintext: string | Uint8Array,
    opts?: TransitOptions & { keyVersion?: number },
  ): Promise<string>;
  /** Decrypts a Transit ciphertext to UTF-8 text. */
  transitDecrypt(keyName: string, ciphertext: string, opts?: TransitOptions): Promise<string>;
  /** Decrypts a Transit ciphertext to bytes. */
  transitDecryptBytes(
    keyName: string,
    ciphertext: string,
    opts?: TransitOptions,
  ): Promise<Uint8Array>;
  /**
   * Re-encrypts a ciphertext with the latest version of the key, without exposing the plaintext.
   */
  transitRewrap(keyName: string, ciphertext: string, opts?: TransitOptions): Promise<string>;
  /** Creates a Transit key (`type`, `derived`, `autoRotatePeriod`). */
  transitCreateKey(
    keyName: string,
    opts?: { type?: TransitKeyType; derived?: boolean; autoRotatePeriod?: string },
  ): Promise<void>;
  /** Rotates a Transit key to a new version. */
  transitRotateKey(keyName: string): Promise<void>;
  /** Reads a Transit key's metadata (type, versions, flags). */
  transitKeyInfo(keyName: string): Promise<TransitKeyInfo>;
  /** Generates a data key: its ciphertext and, unless `wrappedOnly`, its plaintext. */
  transitDataKey(
    keyName: string,
    opts?: TransitOptions & { bits?: 128 | 256 | 512; wrappedOnly?: boolean },
  ): Promise<{ ciphertext: string; plaintext?: Uint8Array; keyVersion?: number }>;
  /**
   * Transit bound to one customer: every operation on the derived key `keyName` with the context `tenant:<id>`.
   * In a request, the request's customer (naming another throws); in a job, the one named; in an inbound route's
   * tenantFrom, the one named with `{ grant: ctx.tenantGrant }`; with no context, only with `{ system: true }`. A key that is not derived is refused on
   * first use (checked again every minute).
   */
  forTenant(
    keyName: string,
    tenantId?: string,
    opts?: { system?: boolean; grant?: { readonly kind: "tenant-grant" } },
  ): ZenVaultTenantTransit;

  // Legacy CLI
  /**
   * Legacy: logs in through the `vault` CLI (userpass). Prefer {@link
   * ZenVaultAdapter.loginUserpass}.
   */
  authenticate(username: string, password: string): Promise<string>;
  /** Legacy: reads a secret through the `vault` CLI. Prefer {@link ZenVaultAdapter.kvGet}. */
  readSecret(path: string): Promise<Record<string, any>>;
}

/** Transit operations bound to one customer's derived key (`Zen.Plugins.Vault.forTenant`). */
export interface ZenVaultTenantTransit {
  /** The customer every operation is bound to. */
  readonly tenantId: string;
  /** Encrypts under the customer's derived key. */
  encrypt(plaintext: string | Uint8Array): Promise<string>;
  /** Decrypts a ciphertext of the customer's derived key to UTF-8 text. */
  decrypt(ciphertext: string): Promise<string>;
  /** Decrypts a ciphertext of the customer's derived key to bytes. */
  decryptBytes(ciphertext: string): Promise<Uint8Array>;
  /** Re-encrypts with the latest key version. */
  rewrap(ciphertext: string): Promise<string>;
  /** Generates a data key under the customer's derived key. */
  dataKey(
    opts?: { bits?: 128 | 256 | 512; wrappedOnly?: boolean },
  ): Promise<{ ciphertext: string; plaintext?: Uint8Array; keyVersion?: number }>;
}

export interface ZenGitAdapter {
  clonePrivateRepo(repoUrl: string, token: string, destinationDir: string): Promise<string>;
  configureKubeconfig(clusterName: string, token: string, serverUrl: string): Promise<void>;
}

export interface ZenithPluginsRegistry {
  CacheAdapter?: ZenCacheAdapter;
  Vault?: ZenVaultAdapter;
  Git?: ZenGitAdapter;
  [key: string]: any; // Permite extensión para plugins genéricos, pero tipa los core
}
