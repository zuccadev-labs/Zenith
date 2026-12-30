---
title: "Configuración"
description: "Cada clave de zen.config.ts: su tipo, qué hace y cuáles no lee nadie todavía."
tipo: referencia
sidebar_position: 0
generado: tools/docs-coverage.ts
---

# Configuración

Las 71 claves de `ZenithConfig`, lo que recibe `createZenithApp` y exporta `zen.config.ts`. Sale del código (`zenith-backend/src/core/types.ts`) y no se edita a mano; las explicaciones son sus comentarios, en inglés casi todos.
Un tipo con nombre, como `SmsConfig`, lo explica la guía de su pieza. Las variables de entorno están en [Producción](../users/13-produccion.md#variables-de-entorno).

**14 claves no hacen nada:** el motor las admite y no las lee. `javascriptKey`, `restApiKey`, `clientKey`, `enableAnonymousUsers`, `zeroTrustMode`, `jwtExpirationSeconds`, `rsaKeySize`, `sessionMaxAge`, `logsFolder`, `openTelemetry`, `mediaLiveQuery`, `clusterSecret`, `webhookKey`, `zmqPort`.

## appId

`string`, obligatoria.

Application id; clients send it as `Zen-Application-Id` (or `X-Parse-Application-Id`).

## masterKey

`string`, obligatoria.

Static master key: grants full access, bypassing ACLs. Keep it server-side only.

## readOnlyMasterKey

`string`, opcional.

Parse's read-only master key: sent as the master key and accepted under the same rules (from the server's own machine, `masterKeyOverHttp`), it reads everything except secrets and writes nothing. It must differ from `masterKey`; the boot stops otherwise.

## javascriptKey

`string`, opcional. **Nadie la lee.**

Parse-compatible client SDK key (`Zen-JavaScript-Key`). Accepted in the config for parity.

## restApiKey

`string`, opcional. **Nadie la lee.**

Parse-compatible REST key (`Zen-Api-Key` / `X-Parse-REST-API-Key`). Accepted for parity.

## clientKey

`string`, opcional. **Nadie la lee.**

Parse-compatible client key (`Zen-Client-Key`). Accepted in the config for parity.

## serverURL

`string`, obligatoria.

Public URL of the server; used as the `servers` entry of the OpenAPI spec.

## publicServerURL

`string`, opcional.

The absolute URL clients reach this app at, mount path included (`https://api.example.com/parse`), as in Parse Server. File URLs start with it; without it they start with the origin each request arrived at. Set it in production behind a proxy that terminates TLS.

## port

`number`, obligatoria.

HTTP port the server listens on (Zenith's default is 1409).

## hostname

`string`, opcional.

Interface the `zen dev` / `zen compile` entry listens on (e.g. `127.0.0.1`). `ZENITH_HOSTNAME` wins over it; with neither, every interface (`0.0.0.0`).

## cloudCodePath

`string | string[]`, opcional.

Cloud Code loaded at boot (`Zen.Cloud.define`, triggers, jobs): a module path, or several in load order when one Zenith serves several micro-apps (see "Varias micro-apps en un Zenith" in the micro-apps guide).

## cloudCodeSource

`boolean`, opcional.

Whether master access may read the source under `cloudCodePath` (`GET /zen/cloud-code/files`), as a dashboard shows it. Off by default. A compiled binary carries no source.

## pluginsPath

`string`, opcional.

Directory of signed plugins verified and loaded at boot.

## linkedPlugins

`{ name: string; sha256: string; load: () => Promise<unknown> }[]`, opcional.

Plugins linked into a `zen compile` binary (`.zenith/manifest.ts`). When present they are the only plugins that run and `pluginsPath` is not read: `zen compile` checked them against `plugins.lock.json` and the trust store before linking.

## allowedShellCommands

`string[]`, opcional.

Binaries `Zen.Shell.exec` may run from Cloud Code (default `git`, `vault`, `kubectl`, `lux-db`; `[]` for none). `Zen.Shell` is one per process: with several apps, it accepts what any of them lists.

## runner

`RunnerConfig`, opcional.

POST /runner/execute (`runner` piece): the Deno that runs the scripts.

## shell

`ShellConfig`, opcional.

POST /shell/exec (`runner` piece): the directories its file commands may read. Without them they are refused.

## allowClientClassCreation

`boolean`, opcional.

Whether clients may create classes by writing to them; false unless explicitly `true`.

## idempotency

`false | { ttlSeconds?: number }`, opcional.

Writes with a request id (`Zen-Request-Id`, `X-Parse-Request-Id`) run once: how long an id is remembered (default 30 days). `false` ignores the header, and a repeated request writes again.

## files

`FileUploadConfig`, opcional.

Uploads to `POST /files/:filename`: largest size (`maxBytes`, default 10 MiB), accepted types (`allowedTypes`, default images, PDF, plain text and common audio and video) and whether a request without a user may upload (`allowAnonymous`, default `false`).

## cdn

`CdnConfig`, opcional.

The customer's CDN in front of public files (features.cdn): its URL, how long it keeps them, how to purge it.

## images

`ImagesConfig`, opcional.

Sizes, qualities and limits of image variants (features.images).

## enableAnonymousUsers

`boolean`, opcional. **Nadie la lee.**

Parse-compatible switch for anonymous users. Reserved; the engine does not read it yet.

## zeroTrustMode

`boolean`, opcional. **Nadie la lee.**

Zero-trust mode switch. Reserved; the engine does not read it yet.

## jwtExpirationSeconds

`number`, opcional. **Nadie la lee.**

Lifetime of issued JWTs in seconds. Reserved; the engine does not read it yet.

## rsaKeySize

`number`, opcional. **Nadie la lee.**

RSA modulus size for generated JWT keys. Reserved; the engine does not read it yet.

## sessionMaxAge

`number`, opcional. **Nadie la lee.**

Maximum session age in seconds. Reserved; the engine does not read it yet.

## trustedProxies

`string[]`, opcional.

IPs of trusted reverse proxies (Nginx, Cloudflare, AWS ALB). X-Forwarded-For is only trusted to find the real client IP when the request comes from one of them; when empty, the TCP socket address is used. The client is the rightmost X-Forwarded-For hop that is not one of these proxies, and a forwarded address never counts as localhost. Prevents bypassing IP restrictions with forged headers. Behind a proxy that is not listed, every client shares the proxy's address in the per-IP limits; production warns at boot when the list is empty.

## masterKeyOverHttp

`boolean`, opcional.

Whether the static master key is accepted by the HTTP API (default `true`, and then only from the server's own machine, without proxy headers). `false` leaves Zen-Internal-Token and API keys with scope `*` as the only master access. `ZENITH_MASTER_KEY_HTTP=on|off` overrides it.

## maxBodyBytes

`number`, opcional.

Largest request body a route reads, in bytes (default 1 MiB, core/body-limit.ts): past it the request is a 413 (code 116) before the handler runs. File uploads keep their own `files.maxBytes`. `ZENITH_MAX_BODY_BYTES` overrides it.

## hsts

`boolean`, opcional.

`Strict-Transport-Security` on responses to HTTPS requests (default `true`: one year, subdomains included). `false` leaves it to the proxy in front. `ZENITH_HSTS=on|off` overrides it.

## engineAuth

`EngineAuthConfig`, opcional.

engine-auth: users, sessions and token verification (Parse `/users`, `/login`, `/logout`, `/users/me`, and `Authorization: Bearer` from any service of the ecosystem). Without it the user routes answer 503 and every request is anonymous.

## email

objeto, opcional.

Outgoing e-mail: account e-mails (reset, verification, notices) and `Zen.Cloud.sendEmail`. `ses` reads its credentials from the AWS SDK's chain (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`), never from here.

- `email.adapter` (`"ses" | EmailAdapter`, obligatoria)
- `email.from` (`string`, obligatoria): e.g. `Zucca <no-reply@zucca.dev>`.
- `email.replyTo` (`string`)
- `email.appName` (`string`): The name in the account e-mails (default: appId).
- `email.ses` (`{ region: string; configurationSet?: string }`)

## sms

`SmsConfig`, opcional.

Text messages from Cloud Code (features.sms): who delivers them, the countries that are open with their messages per day, and the limit per number. The provider's credential is only read from the environment.

## accountLinks

`AccountLinks`, opcional.

Where the account e-mails' links point (the app's own pages), with `{token}` and `{email}` filled in. The page calls `POST /account/resetPassword` or `POST /account/verifyEmail` with them.

## captcha

`CaptchaConfig`, opcional.

CAPTCHA (features.captcha): provider, sites, and the account routes and Cloud Code functions that ask for it. The provider's secret is only read from the environment (`ZENITH_CAPTCHA_SECRET`).

## graphql

`GraphQLConfig`, opcional.

GraphQL (features.graphql): Parse Server's typed schema (on by default) and who may introspect it.

## enginePush

`EnginePushConfig`, opcional.

engine-push (zutool): socket and timeout of the daemon that delivers notices to people. Without it, the zutool convention (`ENGINE_PUSH_SOCKET`, `$XDG_RUNTIME_DIR/zutool/engine-push.sock`). When the socket does not answer, `/push` answers an error and notifications stay in-app.

## cells

`CellsConfig`, opcional.

Cells (ADR-019): provider (`local` by default, `workerd` experimental), directory, limits, KV and Queue bindings. Without it, the local provider in `ZENITH_CELLS_DIR` (or `.zenith/cells`).

## logsFolder

`string`, opcional. **Nadie la lee.**

Log folder (Parse parity). Reserved; the engine does not read it yet.

## openTelemetry

objeto, opcional. **Nadie la lee.**

OpenTelemetry exporter: collector `endpoint` and optional `serviceName`.

- `openTelemetry.endpoint` (`string`, obligatoria)
- `openTelemetry.serviceName` (`string`)

## fieldEncryption

`FieldEncryptionConfig`, opcional.

Sensitive fields (features.fieldEncryption): where syncbin's engine-vault features are loaded from and how long an unwrapped data key stays in memory. See traits/fieldencryption/.

## security

objeto, opcional.

Parse Server's security checks: `GET /security`.

- `security.enableCheck` (`boolean`): Whether `GET /security` answers its report, to master access. Off by default.
- `security.enableCheckLog` (`boolean`): Whether the checks that fail are also written to the log when the server starts.

## logs

objeto, opcional.

The server's log, as `/scriptlog` and `/zen/logs` show it.

- `logs.store` (`boolean`): Keeps it in the app's database: it survives a restart and covers every replica. Off by default. MongoDB.
- `logs.ttlDays` (`number`): Days a stored entry lasts: 7 by default, 365 at most.
- `logs.level` (`"debug" | "info" | "warn" | "error"`): The least severe level that is stored: `info` by default.
- `logs.captureConsole` (`boolean`): Whether what Cloud Code writes with `console.*` and `Zen.Logger` is part of it: `true` by default.

## liveQuery

objeto, opcional.

LiveQuery (Parse parity): the classes whose changes are pushed to subscribers.

- `liveQuery.classNames` (`string[]`)
- `liveQuery.fanout` (`"local" | "mongo"`): How writes reach the sockets of the other replicas: `local` keeps them in the process; `mongo` carries them through a capped collection of the app's database. By default `mongo` in production mode (`--mode=production` or `ZENITH_MODE=production`) and `local` otherwise; `ZENITH_LIVEQUERY_FANOUT` overrides both.
- `liveQuery.eventTtlSeconds` (`number`): How long the `mongo` fan-out keeps each event in `_LiveQueryEvent`, in seconds: 600 (10 minutes) by default, at least 30. Events carry whole objects, personal data included; older ones are deleted.
- `liveQuery.channels` (`Partial<ChannelLimits>`): Limits of the channels (`Zen.Channels`), when the defaults do not fit.

## rateLimit

objeto, opcional.

Request limits (per IP and per API key).

- `rateLimit.store` (`"memory" | "mongo"`): Where they count: `memory` in this process, so with N replicas the real limit is N times; `mongo` in a `_RateLimit` collection of the app's database shared by every replica, counting in memory while MongoDB fails. By default `mongo` in production mode and `memory` otherwise; `ZENITH_RATE_LIMIT_STORE` overrides both.
- `rateLimit.requestsPerMinute` (`number`): Requests a minute from one address, without an API key: 100 by default. Raise it when many people share an address (an office, a mobile network). Sign-in and sign-up keep their own limit of 10, which no setting lifts. `ZENITH_RATE_LIMIT_PER_MINUTE` overrides it.

## media

`MediaConfig`, opcional.

STUN and TURN servers of the media rooms.

## sfu

`SfuConfig`, opcional.

The media server (SFU) of the calls (features.mediaSfu): LiveKit's address and key, people per room. Its secret is only read from the environment (`ZENITH_SFU_SECRET`).

## mediaLiveQuery

objeto, opcional. **Nadie la lee.**

Media LiveQuery (Zenith only): classes streamed as media rooms, optionally recorded.

- `mediaLiveQuery.classNames` (`string[]`, obligatoria)
- `mediaLiveQuery.enableRecording` (`boolean`)

## clusterSecret

`string`, opcional. **Nadie la lee.**

It has no effect. Deprecated. It belonged to the ZeroMQ transport, removed in 0.4.1.

## webhookKey

`string`, opcional. **Nadie la lee.**

API key dedicated to managing remote webhooks, so that the master key alone is not enough to register webhook targets (limits SSRF through webhooks).

## zmqPort

`number`, opcional. **Nadie la lee.**

It has no effect. Deprecated. It belonged to the ZeroMQ transport, removed in 0.4.1.

## topology

`Array<"http" | "grpc" | "zeromq" | "runner" | "ai" | "graphql">`, opcional.

Node topology: the transports and roles this node serves, from a specialized server to a monolith. `"zeromq"` was removed in 0.4.1: it is accepted, with a warning, and does nothing.

## grpc

`GrpcConfig`, opcional.

The gRPC server's port and address, when `topology` has `"grpc"`.

## databaseURI

`string`, opcional.

Database connection URI of the main database: `mongodb://` or `mongodb+srv://`.

## databases

`Record<string, { uri?: string; classes: string[] }>`, opcional.

Extra MongoDB databases, by name, with the classes that live in each (features.classDatabases); every other class stays in `databaseURI`. Without `uri`, `ZENITH_DATABASE_<NAME>_URI`.

## cacheURI

`string`, opcional.

Redis or LuxDB for the cache piece (`redis://[user:pass@]host:port[/db]`, `rediss://` for TLS). Without it the cache is in memory, per process. Unreachable at boot: production stops, development warns.

## admin

objeto, opcional.

`/admin/…` for the operator's people (features.admin, ADR-023): the `_Role` that opens it (default `superadmin`) and, optionally, the addresses it may be called from.

- `admin.role` (`string`)
- `admin.allowedIps` (`string[]`)

## apps

`{ publishers?: string[]; betaRole?: string }`, opcional.

App catalogue (features.apps): `_Role` names that may create apps and publish releases, and the `_Role` that sees the `beta` channel (default `beta-tester`; anyone else gets `stable`).

## devices

`{ managers?: string[] }`, opcional.

Computers and update orders (features.devices): `_Role` names that act on every user's computers.

## cms

`CmsConfig`, opcional.

Content (features.cms): what a member's role in a customer may do there, and the versions kept per entry.

## mcp

objeto, opcional.

MCP server (features.mcp, ADR-022): origins a browser may call from, and what `initialize` says.

- `mcp.allowedOrigins` (`string[]`)
- `mcp.name` (`string`)
- `mcp.instructions` (`string`)

## stores

`Record<string, { kind: "surrealdb"; url: string; namespace: string }>`, opcional.

External stores of micro-apps (features.externalStores, ADR-022), by name. Credentials come from the environment (`ZENITH_STORE_<NAME>_USER` / `_PASS`), never from here.

## timeseries

`TimeSeriesConfig`, opcional.

The timeseries piece: where its points live (the app's MongoDB, or ScyllaDB) and for how long.

## events

`EventsConfig`, opcional.

The event log (features.events): how long it keeps the events, and the Kafka they go to.

## vectordb

`VectorDBConfig`, opcional.

The vectordb piece: where the vectors live and its embedder, any server with the OpenAI embeddings API (OpenAI, TEI, vLLM), which ZENITH_EMBEDDINGS_URL, ZENITH_EMBEDDINGS_MODEL and ZENITH_EMBEDDINGS_API_KEY also set.

## search

`SearchConfig`, opcional.

The search piece: the classes searched by meaning (`vectordb`) or in OpenSearch.

## aiConfig

`AiConfig`, opcional.

The ai piece: model providers, by name, and the limit per user. Their keys come from the environment.

## channelOAuth

`ChannelOAuthConfig`, opcional.

"Connect with Google / Microsoft" for the mail and calendar channels: your applications, registered with each.

## channelEngines

`ChannelEnginesConfig`, opcional.

The mail and calendar channels through syncbin's engines instead of Zenith's own adapters.

## features

objeto, opcional.

Feature flags (attack surface reduction): turn business layers on or off so pure infrastructure instances expose only what they need. Each flag maps to the traits it enables.

- `features.saas` (`boolean`): Activa BillingTrait (Facturación y Pagos)
- `features.ai` (`boolean`): Activa AITrait (Agentes LLM y Tokens)
- `features.ecommerce` (`boolean`): Activa OpenSearchTrait (Búsqueda B2C y Productos)
- `features.gdpr` (`boolean`): Activa SegmentationTrait (Derecho al olvido, Data Portability)
- `features.events` (`boolean`): Activa EventStreamingTrait (registro de eventos y Kafka)
- `features.e2ee_media` (`boolean`): Activa E2EEKeysTrait y SFrameSignalingTrait
- `features.e2ee_mode` (`"strict_sframe" | "hop_by_hop"`): "strict_sframe" (Zero-Knowledge) o "hop_by_hop" (estándar SFU)
- `features.vectordb` (`boolean`): Activa VectorDBTrait (Qdrant, Milvus, Weaviate)
- `features.iot` (`boolean`): Activa IoTTrait (MQTT, CoAP, device shadow)
- `features.agents` (`boolean`): Activa AgentOrchestratorTrait (multi-agent workflows)
- `features.timeseries` (`boolean`): Activa TimeSeriesTrait (MongoDB o ScyllaDB)
- `features.workflow` (`boolean`): Activa WorkflowTrait (event, cron or HTTP trigger, and steps)
- `features.multiTenant` (`boolean`): Activa TenantTrait (row-level isolation, tenant routing)
- `features.compliance` (`boolean`): Activa ComplianceTrait (SOC2, HIPAA, GDPR reporting)
- `features.cache` (`boolean`): CacheTrait
- `features.queue` (`boolean`): JobQueueTrait
- `features.images` (`boolean`): ImagesTrait (off by default): image files resized and converted on read
- `features.cdn` (`boolean`): CdnTrait (off by default): public files behind the customer's CDN
- `features.resilience` (`boolean`): CircuitBreakerTrait
- `features.push` (`boolean`): PushTrait (desactivado por defecto)
- `features.cells` (`boolean`): CellsTrait (ADR-019): celdas/Durable Objects, sesiones de agentes
- `features.<feature>` (`boolean | string | undefined`): Any other piece of the catalogue (`src/traits/catalog.ts`) by its id: `crm: false`, `webhooks: false`, `graphql: false`… The core cannot be switched off.
