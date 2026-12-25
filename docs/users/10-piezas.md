---
description: "El catálogo de piezas del motor, cómo se activan al arrancar y cómo se encienden y apagan en caliente."
tipo: referencia
---

# Piezas

Zenith está hecho de piezas: el CRM, la facturación, LiveQuery o los webhooks son cada uno una pieza que puedes
encender o apagar en `zen.config.ts`. Las del núcleo están siempre; las demás traen un valor por defecto que tú
cambias.

## Encender y apagar piezas

Usa `features` en la configuración del proyecto. La clave es el `id` de la pieza, o la de la columna «Clave en
`features`» cuando la tiene:

```ts title="zen.config.ts"
export default {
  appId: "miapp",
  features: {
    saas: true, // enciende billing
    blogForum: false, // fuera el blog y el foro
    webhooks: true,
  },
};
```

Al arrancar, Zenith comprueba la combinación:

- **Apagar una pieza del núcleo** (por ejemplo `features.acl = false`) detiene el arranque con un error claro.
- **Una clave que no existe** se avisa en el log; suele ser una errata, como `webhoks`.
- **Una pieza encendida con una dependencia apagada** detiene el arranque, en lugar de fallar en mitad de una
  petición.

Cualquier pieza opcional se puede apagar sola: el resto del motor sigue funcionando.

## Apagar una pieza sin reiniciar

Con la master key puedes ver el estado de cada pieza y apagar una que está cargada:

```bash title="curl"
curl http://localhost:1409/zen/features \
  -H "X-Parse-Application-Id: $ZENITH_APP_ID" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"

curl -X PUT http://localhost:1409/zen/features/blogForum \
  -H "X-Parse-Application-Id: $ZENITH_APP_ID" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" -d '{"enabled": false}'
```

Mientras está apagada:

- sus rutas responden 404, como si no se hubiera cargado;
- su trabajo en segundo plano se detiene (por ejemplo, los webhooks dejan de entregar);
- con base de datos, el estado se guarda y las demás instancias lo recogen en 30 s.

Zenith no apaga una pieza del núcleo ni una de la que dependen otras encendidas, ni enciende una cuyas dependencias
están apagadas.

:::info

En caliente solo se enciende lo que arrancó. Para cargar una pieza que no arrancó, pon `features.<id>: true` y
reinicia: el código de una pieza no se carga en caliente.

:::

## El catálogo

Estas son todas, en orden de arranque. «Núcleo» quiere decir que siempre está activa. «Nodo» quiere decir que
depende de que `topology` (los procesos que forman el despliegue) incluya ese nodo; por defecto son `http`,
`runner`, `ai` y `graphql`.

| Pieza                 | Grupo         | Por defecto                                           | Clave en `features` | Qué hace                                                                                                          |
| --------------------- | ------------- | ----------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `db`                  | core          | núcleo                                                |                     | Capa de datos común (find, create, update, delete)                                                                |
| `eventBus`            | core          | núcleo                                                |                     | Bus de eventos de dominio en el proceso (on, emit)                                                                |
| `objectStorage`       | core          | núcleo                                                |                     | Almacenamiento de objetos S3 (RustFS)                                                                             |
| `crypto`              | security      | núcleo                                                |                     | Argon2id, HMAC y AES-GCM                                                                                          |
| `schema`              | core          | núcleo                                                |                     | Esquemas de clases (`/schemas` de Parse)                                                                          |
| `users`               | core          | núcleo                                                |                     | Usuarios y sesiones (`/users` de Parse, engine-auth)                                                              |
| `mediaStream`         | platform      | sí                                                    |                     | Sala WebRTC (señalización en `/media/:roomId`): ver [Medios](./12-medios-en-tiempo-real.md)                       |
| `acl`                 | security      | núcleo                                                |                     | ACL y CLP por objeto y por clase                                                                                  |
| `rbac`                | security      | sí                                                    |                     | Roles con permisos: seis base y personalizados ([Seguridad](./05-seguridad.md#roles-y-permisos))                  |
| `rateLimit`           | security      | núcleo                                                |                     | Límite de peticiones                                                                                              |
| `rest`                | core          | núcleo                                                |                     | CRUD REST de clases (`/classes`, `/batch` y `/purge` de Parse)                                                    |
| `parseConfig`         | core          | sí                                                    |                     | Parámetros de la app (`/config` de Parse, `Zen.Config`) y `/serverInfo`                                           |
| `cloudCode`           | core          | núcleo                                                |                     | Cloud Code: funciones, jobs y triggers                                                                            |
| `files`               | core          | núcleo                                                |                     | Archivos (`/files` de Parse)                                                                                      |
| `observability`       | platform      | núcleo                                                |                     | Salud, métricas y trazas                                                                                          |
| `migrations`          | data          | núcleo                                                |                     | Migraciones de esquema                                                                                            |
| `database`            | data          | núcleo                                                |                     | Adaptador de base de datos (MongoDB)                                                                              |
| `billing`             | business      | no                                                    | `saas`              | Facturación y pagos (Stripe)                                                                                      |
| `search.opensearch`   | data          | no                                                    | `ecommerce`         | Búsqueda de catálogo (OpenSearch)                                                                                 |
| `segmentation`        | security      | no                                                    | `gdpr`              | Segmentación, derecho al olvido y portabilidad                                                                    |
| `eventStreaming`      | integrations  | no                                                    | `events`            | Registro de eventos (`_Event`) y reproducción                                                                     |
| `http`                | transport     | núcleo, nodo `http`                                   |                     | Servidor HTTP                                                                                                     |
| `realtime`            | transport     | sí, nodo `http`                                       |                     | LiveQuery por WebSocket, y [canales y presencia](./36-canales-y-presencia.md). Requiere `http`                    |
| `graphql`             | transport     | sí, nodo `graphql`                                    |                     | API GraphQL                                                                                                       |
| `ai`                  | ai            | no, nodo `ai`                                         |                     | Capa de IA (LLM y tokens)                                                                                         |
| `runner`              | platform      | sí, nodo `runner`                                     |                     | Runner y API de shell ([Scripts y comandos](./35-scripts-y-comandos.md))                                          |
| `grpc`                | transport     | sí, nodo `grpc` (no está en la topología por defecto) |                     | Transporte gRPC entre nodos, con mTLS y pines SPKI (ver abajo)                                                    |
| `e2eeMedia`           | security      | no                                                    | `e2ee_media`        | Claves E2EE y señalización SFrame                                                                                 |
| `featureFlags`        | platform      | núcleo                                                |                     | Flags por plan y kill switches                                                                                    |
| `vectordb`            | ai            | no                                                    |                     | Base vectorial (búsqueda semántica y RAG), con embeddings de cualquier servidor compatible con OpenAI             |
| `iot`                 | integrations  | no                                                    |                     | IoT: MQTT, registro de dispositivos y SenML                                                                       |
| `agents.orchestrator` | ai            | no                                                    | `agents`            | Orquestador de agentes (ReAct y herramientas)                                                                     |
| `timeseries`          | data          | no                                                    |                     | Series temporales (ScyllaDB y Grafana)                                                                            |
| `workflow`            | integrations  | no                                                    |                     | Motor de flujos (disparador y acción)                                                                             |
| `multiTenant`         | security      | no                                                    |                     | Clientes: a quién pertenece cada petición y sus propias keys: ver [Micro-apps](./20-micro-apps.md)                |
| `metering`            | business      | no                                                    |                     | Consumo de todo el tráfico, cuotas y CSV para facturar: ver [Micro-apps](./20-micro-apps.md)                      |
| `licenses`            | business      | no                                                    |                     | Licencias de micro-apps por cliente: ver [Micro-apps](./20-micro-apps.md)                                         |
| `authFunctions`       | security      | no                                                    |                     | Login como funciones de Cloud Code (`loginUser`…), para clientes que solo usan `/functions`                       |
| `apps`                | business      | no                                                    |                     | Catálogo de apps y releases por plataforma y canal: el market de syncbin                                          |
| `devices`             | business      | no                                                    |                     | Equipos y órdenes de actualización remota, con las releases de `apps` (requiere `apps`)                           |
| `admin`               | security      | no                                                    |                     | Panel de clientes y licencias para el rol de administrador: ver [Micro-apps](./20-micro-apps.md)                  |
| `mcp`                 | ai            | no                                                    |                     | Servidor MCP: funciones de Cloud Code como herramientas: ver [Micro-apps](./20-micro-apps.md)                     |
| `externalStores`      | data          | no                                                    |                     | Almacenes externos de micro-apps (SurrealDB): ver [Micro-apps](./20-micro-apps.md)                                |
| `classDatabases`      | data          | no                                                    |                     | Clases en otras bases MongoDB: ver [Varias bases de datos](./25-varias-bases-de-datos.md)                         |
| `compliance`          | security      | no                                                    |                     | Registro de auditoría firmado y registro de datos personales                                                      |
| `fieldEncryption`     | security      | no                                                    |                     | Campos sensibles cifrados en reposo: ver [Cifrado de campos](./22-cifrado-de-campos.md)                           |
| `cache`               | platform      | sí                                                    |                     | Caché con TTL e invalidación por etiquetas: en memoria, o Redis/LuxDB con `cacheURI`                              |
| `enginePush`          | integrations  | sí                                                    |                     | Avisos por engine-push de zutool (socket local): dispositivos, Telegram, Slack y email                            |
| `push`                | integrations  | no                                                    |                     | Notificaciones push (FCM y APNs)                                                                                  |
| `queue`               | platform      | sí                                                    |                     | Cola de trabajos persistente (reintentos, DLQ, prioridad)                                                         |
| `cdn`                 | integrations  | no                                                    |                     | Archivos públicos detrás de tu CDN, con purga duradera: ver [CDN](./27-cdn.md) (requiere `queue`)                 |
| `cells`               | platform      | sí                                                    |                     | Celdas (Durable Objects): ver [Celdas](./11-celdas.md)                                                            |
| `resilience`          | platform      | sí                                                    |                     | Circuit breaker                                                                                                   |
| `crm`                 | business      | sí                                                    |                     | CRM                                                                                                               |
| `erp`                 | business      | sí                                                    |                     | ERP                                                                                                               |
| `collaboration`       | collaboration | sí                                                    |                     | Notas, tareas, comentarios y adjuntos                                                                             |
| `workspace`           | collaboration | sí                                                    |                     | Miembros e invitaciones                                                                                           |
| `views`               | collaboration | sí                                                    |                     | Vistas guardadas                                                                                                  |
| `timeline`            | collaboration | sí                                                    |                     | Línea de tiempo de actividad                                                                                      |
| `search`              | data          | sí                                                    |                     | Búsqueda global                                                                                                   |
| `metadata`            | data          | sí                                                    |                     | Objetos y campos personalizados                                                                                   |
| `blogForum`           | business      | sí                                                    |                     | Blog y foro                                                                                                       |
| `cms`                 | business      | no                                                    |                     | Contenido: tipos, borradores, versiones, programación, idiomas y API pública: ver [CMS](./26-cms.md)              |
| `agents.adk`          | ai            | sí                                                    | `agents`            | Agentes de negocio (Google ADK)                                                                                   |
| `notifications`       | collaboration | sí                                                    |                     | Notificaciones en la app (SSE)                                                                                    |
| `favoritesTags`       | collaboration | sí                                                    |                     | Favoritos y etiquetas                                                                                             |
| `webhooks`            | integrations  | sí                                                    |                     | Webhooks salientes (Standard Webhooks): ver [Webhooks](./09-webhooks-y-hooks.md)                                  |
| `cloudHooks`          | integrations  | sí                                                    |                     | Cloud Code Hooks de Parse Server (`/hooks`)                                                                       |
| `csv`                 | data          | sí                                                    |                     | Importación y exportación CSV                                                                                     |
| `emailSync`           | integrations  | sí                                                    |                     | Sincronización de correo (IMAP y SMTP)                                                                            |
| `calendarSync`        | integrations  | sí                                                    |                     | Sincronización de calendario                                                                                      |
| `automation`          | integrations  | sí                                                    |                     | Reglas de automatización                                                                                          |
| Pieza                 | Grupo         | Por defecto                                           | Clave en `features` | Qué hace                                                                                                          |
| ---                   | ---           | ---                                                   | ---                 | ---                                                                                                               |
| `db`                  | core          | núcleo                                                |                     | Capa de datos común (find, create, update, delete)                                                                |
| `eventBus`            | core          | núcleo                                                |                     | Bus de eventos de dominio en el proceso (on, emit)                                                                |
| `objectStorage`       | core          | núcleo                                                |                     | Almacenamiento de objetos S3 (RustFS)                                                                             |
| `crypto`              | security      | núcleo                                                |                     | Argon2id, HMAC y AES-GCM                                                                                          |
| `schema`              | core          | núcleo                                                |                     | Esquemas de clases (`/schemas` de Parse)                                                                          |
| `users`               | core          | núcleo                                                |                     | Usuarios y sesiones (`/users` de Parse, engine-auth)                                                              |
| `mediaStream`         | platform      | sí                                                    |                     | Sala WebRTC (señalización en `/media/:roomId`): ver [Medios](./12-medios-en-tiempo-real.md)                       |
| `acl`                 | security      | núcleo                                                |                     | ACL y CLP por objeto y por clase                                                                                  |
| `rbac`                | security      | sí                                                    |                     | Roles con permisos: seis base y personalizados ([Seguridad](./05-seguridad.md#roles-y-permisos))                  |
| `rateLimit`           | security      | núcleo                                                |                     | Límite de peticiones                                                                                              |
| `rest`                | core          | núcleo                                                |                     | CRUD REST de clases (`/classes`, `/batch` y `/purge` de Parse)                                                    |
| `parseConfig`         | core          | sí                                                    |                     | Parámetros de la app (`/config` de Parse, `Zen.Config`) y `/serverInfo`                                           |
| `cloudCode`           | core          | núcleo                                                |                     | Cloud Code: funciones, jobs y triggers                                                                            |
| `files`               | core          | núcleo                                                |                     | Archivos (`/files` de Parse)                                                                                      |
| `observability`       | platform      | núcleo                                                |                     | Salud, métricas y trazas                                                                                          |
| `migrations`          | data          | núcleo                                                |                     | Migraciones de esquema                                                                                            |
| `database`            | data          | núcleo                                                |                     | Adaptador de base de datos (MongoDB)                                                                              |
| `billing`             | business      | no                                                    | `saas`              | Facturación y pagos (Stripe)                                                                                      |
| `search.opensearch`   | data          | no                                                    | `ecommerce`         | Búsqueda de catálogo (OpenSearch)                                                                                 |
| `segmentation`        | security      | no                                                    | `gdpr`              | Segmentación, derecho al olvido y portabilidad                                                                    |
| `eventStreaming`      | integrations  | no                                                    | `events`            | Registro de eventos (`_Event`) y reproducción                                                                     |
| `http`                | transport     | núcleo, nodo `http`                                   |                     | Servidor HTTP                                                                                                     |
| `realtime`            | transport     | sí, nodo `http`                                       |                     | LiveQuery por WebSocket. Requiere `http`                                                                          |
| `graphql`             | transport     | sí, nodo `graphql`                                    |                     | API GraphQL                                                                                                       |
| `ai`                  | ai            | no, nodo `ai`                                         |                     | Capa de IA (LLM y tokens)                                                                                         |
| `runner`              | platform      | sí, nodo `runner`                                     |                     | Runner y API de shell                                                                                             |
| `grpc`                | transport     | sí, nodo `grpc` (no está en la topología por defecto) |                     | Transporte gRPC entre nodos, con mTLS y pines SPKI (ver abajo)                                                    |
| `e2eeMedia`           | security      | no                                                    | `e2ee_media`        | Claves E2EE y señalización SFrame                                                                                 |
| `featureFlags`        | platform      | núcleo                                                |                     | Flags por plan y kill switches                                                                                    |
| `vectordb`            | ai            | no                                                    |                     | [Vectores](./29-vectores.md) para buscar por significado y RAG: en MongoDB, Qdrant o SurrealDB, por cliente y ACL |
| `iot`                 | integrations  | no                                                    |                     | IoT: MQTT, registro de dispositivos y SenML                                                                       |
| `agents.orchestrator` | ai            | no                                                    | `agents`            | Orquestador de agentes (ReAct y herramientas)                                                                     |
| `timeseries`          | data          | no                                                    |                     | Series temporales (ScyllaDB y Grafana)                                                                            |
| `workflow`            | integrations  | no                                                    |                     | Motor de flujos (disparador y acción)                                                                             |
| `multiTenant`         | security      | no                                                    |                     | Clientes: a quién pertenece cada petición y sus propias keys: ver [Micro-apps](./20-micro-apps.md)                |
| `metering`            | business      | no                                                    |                     | Consumo de todo el tráfico, cuotas y CSV para facturar: ver [Micro-apps](./20-micro-apps.md)                      |
| `licenses`            | business      | no                                                    |                     | Licencias de micro-apps por cliente: ver [Micro-apps](./20-micro-apps.md)                                         |
| `authFunctions`       | security      | no                                                    |                     | Login como funciones de Cloud Code (`loginUser`…), para clientes que solo usan `/functions`                       |
| `apps`                | business      | no                                                    |                     | Catálogo de apps y releases por plataforma y canal: el market de syncbin                                          |
| `devices`             | business      | no                                                    |                     | Equipos y órdenes de actualización remota, con las releases de `apps` (requiere `apps`)                           |
| `admin`               | security      | no                                                    |                     | Panel de clientes y licencias para el rol de administrador: ver [Micro-apps](./20-micro-apps.md)                  |
| `mcp`                 | ai            | no                                                    |                     | Servidor MCP: funciones de Cloud Code como herramientas: ver [Micro-apps](./20-micro-apps.md)                     |
| `externalStores`      | data          | no                                                    |                     | Almacenes externos de micro-apps (SurrealDB): ver [Micro-apps](./20-micro-apps.md)                                |
| `classDatabases`      | data          | no                                                    |                     | Clases en otras bases MongoDB: ver [Varias bases de datos](./25-varias-bases-de-datos.md)                         |
| `compliance`          | security      | no                                                    |                     | Registro de auditoría firmado y registro de datos personales                                                      |
| `fieldEncryption`     | security      | no                                                    |                     | Campos sensibles cifrados en reposo: ver [Cifrado de campos](./22-cifrado-de-campos.md)                           |
| `cache`               | platform      | sí                                                    |                     | Caché con TTL e invalidación por etiquetas: en memoria, o Redis/LuxDB con `cacheURI`                              |
| `enginePush`          | integrations  | sí                                                    |                     | Avisos por engine-push de zutool (socket local): dispositivos, Telegram, Slack y email                            |
| `push`                | integrations  | no                                                    |                     | Notificaciones push (FCM y APNs)                                                                                  |
| `queue`               | platform      | sí                                                    |                     | Cola de trabajos persistente (reintentos, DLQ, prioridad)                                                         |
| `cdn`                 | integrations  | no                                                    |                     | Archivos públicos detrás de tu CDN, con purga duradera: ver [CDN](./27-cdn.md) (requiere `queue`)                 |
| `cells`               | platform      | sí                                                    |                     | Celdas (Durable Objects): ver [Celdas](./11-celdas.md)                                                            |
| `resilience`          | platform      | sí                                                    |                     | Circuit breaker                                                                                                   |
| `crm`                 | business      | sí                                                    |                     | CRM                                                                                                               |
| `erp`                 | business      | sí                                                    |                     | ERP                                                                                                               |
| `collaboration`       | collaboration | sí                                                    |                     | Notas, tareas, comentarios y adjuntos                                                                             |
| `workspace`           | collaboration | sí                                                    |                     | Miembros e invitaciones                                                                                           |
| `views`               | collaboration | sí                                                    |                     | Vistas guardadas                                                                                                  |
| `timeline`            | collaboration | sí                                                    |                     | Línea de tiempo de actividad                                                                                      |
| `search`              | data          | sí                                                    |                     | Búsqueda global                                                                                                   |
| `metadata`            | data          | sí                                                    |                     | Objetos y campos personalizados                                                                                   |
| `blogForum`           | business      | sí                                                    |                     | Blog y foro                                                                                                       |
| `cms`                 | business      | no                                                    |                     | Contenido: tipos, borradores, versiones, programación, idiomas y API pública: ver [CMS](./26-cms.md)              |
| `agents.adk`          | ai            | sí                                                    | `agents`            | Agentes de negocio (Google ADK)                                                                                   |
| `notifications`       | collaboration | sí                                                    |                     | Notificaciones en la app (SSE)                                                                                    |
| `favoritesTags`       | collaboration | sí                                                    |                     | Favoritos y etiquetas                                                                                             |
| `webhooks`            | integrations  | sí                                                    |                     | Webhooks salientes (Standard Webhooks): ver [Webhooks](./09-webhooks-y-hooks.md)                                  |
| `cloudHooks`          | integrations  | sí                                                    |                     | Cloud Code Hooks de Parse Server (`/hooks`)                                                                       |
| `csv`                 | data          | sí                                                    |                     | Importación y exportación CSV                                                                                     |
| `emailSync`           | integrations  | sí                                                    |                     | Sincronización de correo (IMAP y SMTP)                                                                            |
| `calendarSync`        | integrations  | sí                                                    |                     | Sincronización de calendario                                                                                      |
| `automation`          | integrations  | sí                                                    |                     | Reglas de automatización                                                                                          |
| Pieza                 | Grupo         | Por defecto                                           | Clave en `features` | Qué hace                                                                                                          |
| --------------------- | ------------- | ----------------------------------------------------- | ------------------- | -----------------------------------------------------------------------------------------------------             |
| `db`                  | core          | núcleo                                                |                     | Capa de datos común (find, create, update, delete)                                                                |
| `eventBus`            | core          | núcleo                                                |                     | Bus de eventos de dominio en el proceso (on, emit)                                                                |
| `objectStorage`       | core          | núcleo                                                |                     | Almacenamiento de objetos S3 (RustFS)                                                                             |
| `crypto`              | security      | núcleo                                                |                     | Argon2id, HMAC y AES-GCM                                                                                          |
| `schema`              | core          | núcleo                                                |                     | Esquemas de clases (`/schemas` de Parse)                                                                          |
| `users`               | core          | núcleo                                                |                     | Usuarios y sesiones (`/users` de Parse, engine-auth)                                                              |
| `mediaStream`         | platform      | sí                                                    |                     | Sala WebRTC (señalización en `/media/:roomId`): ver [Medios](./12-medios-en-tiempo-real.md)                       |
| `acl`                 | security      | núcleo                                                |                     | ACL y CLP por objeto y por clase                                                                                  |
| `rbac`                | security      | sí                                                    |                     | Roles con permisos: seis base y personalizados ([Seguridad](./05-seguridad.md#roles-y-permisos))                  |
| `rateLimit`           | security      | núcleo                                                |                     | Límite de peticiones                                                                                              |
| `rest`                | core          | núcleo                                                |                     | CRUD REST de clases (`/classes`, `/batch` y `/purge` de Parse)                                                    |
| `parseConfig`         | core          | sí                                                    |                     | Parámetros de la app (`/config` de Parse, `Zen.Config`) y `/serverInfo`                                           |
| `cloudCode`           | core          | núcleo                                                |                     | Cloud Code: funciones, jobs y triggers                                                                            |
| `files`               | core          | núcleo                                                |                     | Archivos (`/files` de Parse)                                                                                      |
| `observability`       | platform      | núcleo                                                |                     | Salud, métricas y trazas                                                                                          |
| `migrations`          | data          | núcleo                                                |                     | Migraciones de esquema                                                                                            |
| `database`            | data          | núcleo                                                |                     | Adaptador de base de datos (MongoDB)                                                                              |
| `billing`             | business      | no                                                    | `saas`              | Facturación y pagos (Stripe)                                                                                      |
| `search.opensearch`   | data          | no                                                    | `ecommerce`         | Búsqueda de catálogo (OpenSearch)                                                                                 |
| `segmentation`        | security      | no                                                    | `gdpr`              | Segmentación, derecho al olvido y portabilidad                                                                    |
| `eventStreaming`      | integrations  | no                                                    | `events`            | Registro de eventos (`_Event`) y reproducción                                                                     |
| `http`                | transport     | núcleo, nodo `http`                                   |                     | Servidor HTTP                                                                                                     |
| `realtime`            | transport     | sí, nodo `http`                                       |                     | LiveQuery por WebSocket. Requiere `http`                                                                          |
| `graphql`             | transport     | sí, nodo `graphql`                                    |                     | API GraphQL                                                                                                       |
| `ai`                  | ai            | no, nodo `ai`                                         |                     | Capa de IA (LLM y tokens)                                                                                         |
| `runner`              | platform      | sí, nodo `runner`                                     |                     | Runner y API de shell                                                                                             |
| `grpc`                | transport     | sí, nodo `grpc` (no está en la topología por defecto) |                     | Transporte gRPC entre nodos, con mTLS y pines SPKI (ver abajo)                                                    |
| `e2eeMedia`           | security      | no                                                    | `e2ee_media`        | Claves E2EE y señalización SFrame                                                                                 |
| `featureFlags`        | platform      | núcleo                                                |                     | Flags por plan y kill switches                                                                                    |
| `vectordb`            | ai            | no                                                    |                     | Base vectorial (búsqueda semántica y RAG), con embeddings de cualquier servidor compatible con OpenAI             |
| `iot`                 | integrations  | no                                                    |                     | IoT: MQTT, registro de dispositivos y SenML                                                                       |
| `agents.orchestrator` | ai            | no                                                    | `agents`            | Orquestador de agentes (ReAct y herramientas)                                                                     |
| `timeseries`          | data          | no                                                    |                     | Series temporales (ScyllaDB y Grafana)                                                                            |
| `workflow`            | integrations  | no                                                    |                     | [Workflows](./30-workflows.md): pasos en orden con un evento, un cron o una llamada HTTP                          |
| `multiTenant`         | security      | no                                                    |                     | Clientes: a quién pertenece cada petición y sus propias keys: ver [Micro-apps](./20-micro-apps.md)                |
| `metering`            | business      | no                                                    |                     | Consumo de todo el tráfico, cuotas y CSV para facturar: ver [Micro-apps](./20-micro-apps.md)                      |
| `licenses`            | business      | no                                                    |                     | Licencias de micro-apps por cliente: ver [Micro-apps](./20-micro-apps.md)                                         |
| `authFunctions`       | security      | no                                                    |                     | Login como funciones de Cloud Code (`loginUser`…), para clientes que solo usan `/functions`                       |
| `apps`                | business      | no                                                    |                     | Catálogo de apps y releases por plataforma y canal: el market de syncbin                                          |
| `devices`             | business      | no                                                    |                     | Equipos y órdenes de actualización remota, con las releases de `apps` (requiere `apps`)                           |
| `admin`               | security      | no                                                    |                     | Panel de clientes y licencias para el rol de administrador: ver [Micro-apps](./20-micro-apps.md)                  |
| `mcp`                 | ai            | no                                                    |                     | Servidor MCP: funciones de Cloud Code como herramientas: ver [Micro-apps](./20-micro-apps.md)                     |
| `externalStores`      | data          | no                                                    |                     | Almacenes externos de micro-apps (SurrealDB): ver [Micro-apps](./20-micro-apps.md)                                |
| `classDatabases`      | data          | no                                                    |                     | Clases en otras bases MongoDB: ver [Varias bases de datos](./25-varias-bases-de-datos.md)                         |
| `compliance`          | security      | no                                                    |                     | Registro de auditoría firmado y registro de datos personales                                                      |
| `fieldEncryption`     | security      | no                                                    |                     | Campos sensibles cifrados en reposo: ver [Cifrado de campos](./22-cifrado-de-campos.md)                           |
| `cache`               | platform      | sí                                                    |                     | Caché con TTL e invalidación por etiquetas: en memoria, o Redis/LuxDB con `cacheURI`                              |
| `enginePush`          | integrations  | sí                                                    |                     | Avisos por engine-push de zutool (socket local): dispositivos, Telegram, Slack y email                            |
| `push`                | integrations  | no                                                    |                     | Notificaciones push (FCM y APNs)                                                                                  |
| `queue`               | platform      | sí                                                    |                     | Cola de trabajos persistente (reintentos, DLQ, prioridad)                                                         |
| `cdn`                 | integrations  | no                                                    |                     | Archivos públicos detrás de tu CDN, con purga duradera: ver [CDN](./27-cdn.md) (requiere `queue`)                 |
| `cells`               | platform      | sí                                                    |                     | Celdas (Durable Objects): ver [Celdas](./11-celdas.md)                                                            |
| `resilience`          | platform      | sí                                                    |                     | Circuit breaker                                                                                                   |
| `crm`                 | business      | sí                                                    |                     | CRM                                                                                                               |
| `erp`                 | business      | sí                                                    |                     | ERP                                                                                                               |
| `collaboration`       | collaboration | sí                                                    |                     | Notas, tareas, comentarios y adjuntos                                                                             |
| `workspace`           | collaboration | sí                                                    |                     | Miembros e invitaciones                                                                                           |
| `views`               | collaboration | sí                                                    |                     | Vistas guardadas                                                                                                  |
| `timeline`            | collaboration | sí                                                    |                     | Línea de tiempo de actividad                                                                                      |
| `search`              | data          | sí                                                    |                     | Búsqueda global                                                                                                   |
| `metadata`            | data          | sí                                                    |                     | Objetos y campos personalizados                                                                                   |
| `blogForum`           | business      | sí                                                    |                     | Blog y foro                                                                                                       |
| `cms`                 | business      | no                                                    |                     | Contenido: tipos, borradores, versiones, programación, idiomas y API pública: ver [CMS](./26-cms.md)              |
| `agents.adk`          | ai            | sí                                                    | `agents`            | Agentes de negocio (Google ADK)                                                                                   |
| `notifications`       | collaboration | sí                                                    |                     | Notificaciones en la app (SSE)                                                                                    |
| `favoritesTags`       | collaboration | sí                                                    |                     | Favoritos y etiquetas                                                                                             |
| `webhooks`            | integrations  | sí                                                    |                     | Webhooks salientes (Standard Webhooks): ver [Webhooks](./09-webhooks-y-hooks.md)                                  |
| `cloudHooks`          | integrations  | sí                                                    |                     | Cloud Code Hooks de Parse Server (`/hooks`)                                                                       |
| `csv`                 | data          | sí                                                    |                     | Importación y exportación CSV                                                                                     |
| `emailSync`           | integrations  | sí                                                    |                     | Sincronización de correo (IMAP y SMTP)                                                                            |
| `calendarSync`        | integrations  | sí                                                    |                     | Sincronización de calendario                                                                                      |
| `automation`          | integrations  | sí                                                    |                     | Reglas de automatización                                                                                          |
| Pieza                 | Grupo         | Por defecto                                           | Clave en `features` | Qué hace                                                                                                          |
| --------------------- | ------------- | ----------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------          |
| `db`                  | core          | núcleo                                                |                     | Capa de datos común (find, create, update, delete)                                                                |
| `eventBus`            | core          | núcleo                                                |                     | Bus de eventos de dominio en el proceso (on, emit)                                                                |
| `objectStorage`       | core          | núcleo                                                |                     | Almacenamiento de objetos S3 (RustFS)                                                                             |
| `crypto`              | security      | núcleo                                                |                     | Argon2id, HMAC y AES-GCM                                                                                          |
| `schema`              | core          | núcleo                                                |                     | Esquemas de clases (`/schemas` de Parse)                                                                          |
| `users`               | core          | núcleo                                                |                     | Usuarios y sesiones (`/users` de Parse, engine-auth)                                                              |
| `mediaStream`         | platform      | sí                                                    |                     | Sala WebRTC (señalización en `/media/:roomId`): ver [Medios](./12-medios-en-tiempo-real.md)                       |
| `acl`                 | security      | núcleo                                                |                     | ACL y CLP por objeto y por clase                                                                                  |
| `rbac`                | security      | sí                                                    |                     | Roles con permisos: seis base y personalizados ([Seguridad](./05-seguridad.md#roles-y-permisos))                  |
| `rateLimit`           | security      | núcleo                                                |                     | Límite de peticiones                                                                                              |
| `rest`                | core          | núcleo                                                |                     | CRUD REST de clases (`/classes`, `/batch` y `/purge` de Parse)                                                    |
| `parseConfig`         | core          | sí                                                    |                     | Parámetros de la app (`/config` de Parse, `Zen.Config`) y `/serverInfo`                                           |
| `cloudCode`           | core          | núcleo                                                |                     | Cloud Code: funciones, jobs y triggers                                                                            |
| `files`               | core          | núcleo                                                |                     | Archivos (`/files` de Parse)                                                                                      |
| `observability`       | platform      | núcleo                                                |                     | Salud, métricas y trazas                                                                                          |
| `migrations`          | data          | núcleo                                                |                     | Migraciones de esquema                                                                                            |
| `database`            | data          | núcleo                                                |                     | Adaptador de base de datos (MongoDB)                                                                              |
| `billing`             | business      | no                                                    | `saas`              | Facturación y pagos (Stripe)                                                                                      |
| `search.opensearch`   | data          | no                                                    | `ecommerce`         | Búsqueda de catálogo (OpenSearch)                                                                                 |
| `segmentation`        | security      | no                                                    | `gdpr`              | Segmentación, derecho al olvido y portabilidad                                                                    |
| `eventStreaming`      | integrations  | no                                                    | `events`            | Registro de eventos (`_Event`) y reproducción                                                                     |
| `http`                | transport     | núcleo, nodo `http`                                   |                     | Servidor HTTP                                                                                                     |
| `realtime`            | transport     | sí, nodo `http`                                       |                     | LiveQuery por WebSocket. Requiere `http`                                                                          |
| `graphql`             | transport     | sí, nodo `graphql`                                    |                     | API GraphQL                                                                                                       |
| `ai`                  | ai            | no, nodo `ai`                                         |                     | Capa de IA (LLM y tokens)                                                                                         |
| `runner`              | platform      | sí, nodo `runner`                                     |                     | Runner y API de shell                                                                                             |
| `grpc`                | transport     | sí, nodo `grpc` (no está en la topología por defecto) |                     | Transporte gRPC entre nodos, con mTLS y pines SPKI (ver abajo)                                                    |
| `e2eeMedia`           | security      | no                                                    | `e2ee_media`        | Claves E2EE y señalización SFrame                                                                                 |
| `featureFlags`        | platform      | núcleo                                                |                     | [Interruptores de función](./31-interruptores-de-funcion.md): por porcentaje, rol, segmento o canal beta          |
| `vectordb`            | ai            | no                                                    |                     | Base vectorial (búsqueda semántica y RAG), con embeddings de cualquier servidor compatible con OpenAI             |
| `iot`                 | integrations  | no                                                    |                     | IoT: MQTT, registro de dispositivos y SenML                                                                       |
| `agents.orchestrator` | ai            | no                                                    | `agents`            | Orquestador de agentes (ReAct y herramientas)                                                                     |
| `timeseries`          | data          | no                                                    |                     | Series temporales (ScyllaDB y Grafana)                                                                            |
| `workflow`            | integrations  | no                                                    |                     | Motor de flujos (disparador y acción)                                                                             |
| `multiTenant`         | security      | no                                                    |                     | Clientes: a quién pertenece cada petición y sus propias keys: ver [Micro-apps](./20-micro-apps.md)                |
| `metering`            | business      | no                                                    |                     | Consumo de todo el tráfico, cuotas y CSV para facturar: ver [Micro-apps](./20-micro-apps.md)                      |
| `licenses`            | business      | no                                                    |                     | Licencias de micro-apps por cliente: ver [Micro-apps](./20-micro-apps.md)                                         |
| `authFunctions`       | security      | no                                                    |                     | Login como funciones de Cloud Code (`loginUser`…), para clientes que solo usan `/functions`                       |
| `apps`                | business      | no                                                    |                     | Catálogo de apps y releases por plataforma y canal: el market de syncbin                                          |
| `devices`             | business      | no                                                    |                     | Equipos y órdenes de actualización remota, con las releases de `apps` (requiere `apps`)                           |
| `admin`               | security      | no                                                    |                     | Panel de clientes y licencias para el rol de administrador: ver [Micro-apps](./20-micro-apps.md)                  |
| `mcp`                 | ai            | no                                                    |                     | Servidor MCP: funciones de Cloud Code como herramientas: ver [Micro-apps](./20-micro-apps.md)                     |
| `externalStores`      | data          | no                                                    |                     | Almacenes externos de micro-apps (SurrealDB): ver [Micro-apps](./20-micro-apps.md)                                |
| `classDatabases`      | data          | no                                                    |                     | Clases en otras bases MongoDB: ver [Varias bases de datos](./25-varias-bases-de-datos.md)                         |
| `compliance`          | security      | no                                                    |                     | Registro de auditoría firmado y registro de datos personales                                                      |
| `fieldEncryption`     | security      | no                                                    |                     | Campos sensibles cifrados en reposo: ver [Cifrado de campos](./22-cifrado-de-campos.md)                           |
| `cache`               | platform      | sí                                                    |                     | Caché con TTL e invalidación por etiquetas: en memoria, o Redis/LuxDB con `cacheURI`                              |
| `enginePush`          | integrations  | sí                                                    |                     | Avisos por engine-push de zutool (socket local): dispositivos, Telegram, Slack y email                            |
| `push`                | integrations  | no                                                    |                     | Notificaciones push (FCM y APNs)                                                                                  |
| `queue`               | platform      | sí                                                    |                     | Cola de trabajos persistente (reintentos, DLQ, prioridad)                                                         |
| `cdn`                 | integrations  | no                                                    |                     | Archivos públicos detrás de tu CDN, con purga duradera: ver [CDN](./27-cdn.md) (requiere `queue`)                 |
| `cells`               | platform      | sí                                                    |                     | Celdas (Durable Objects): ver [Celdas](./11-celdas.md)                                                            |
| `resilience`          | platform      | sí                                                    |                     | Circuit breaker                                                                                                   |
| `crm`                 | business      | sí                                                    |                     | CRM                                                                                                               |
| `erp`                 | business      | sí                                                    |                     | ERP                                                                                                               |
| `collaboration`       | collaboration | sí                                                    |                     | Notas, tareas, comentarios y adjuntos                                                                             |
| `workspace`           | collaboration | sí                                                    |                     | Miembros e invitaciones                                                                                           |
| `views`               | collaboration | sí                                                    |                     | Vistas guardadas                                                                                                  |
| `timeline`            | collaboration | sí                                                    |                     | Línea de tiempo de actividad                                                                                      |
| `search`              | data          | sí                                                    |                     | Búsqueda global                                                                                                   |
| `metadata`            | data          | sí                                                    |                     | Objetos y campos personalizados                                                                                   |
| `blogForum`           | business      | sí                                                    |                     | Blog y foro                                                                                                       |
| `cms`                 | business      | no                                                    |                     | Contenido: tipos, borradores, versiones, programación, idiomas y API pública: ver [CMS](./26-cms.md)              |
| `agents.adk`          | ai            | sí                                                    | `agents`            | Agentes de negocio (Google ADK)                                                                                   |
| `notifications`       | collaboration | sí                                                    |                     | Notificaciones en la app (SSE)                                                                                    |
| `favoritesTags`       | collaboration | sí                                                    |                     | Favoritos y etiquetas                                                                                             |
| `webhooks`            | integrations  | sí                                                    |                     | Webhooks salientes (Standard Webhooks): ver [Webhooks](./09-webhooks-y-hooks.md)                                  |
| `cloudHooks`          | integrations  | sí                                                    |                     | Cloud Code Hooks de Parse Server (`/hooks`)                                                                       |
| `csv`                 | data          | sí                                                    |                     | Importación y exportación CSV                                                                                     |
| `emailSync`           | integrations  | sí                                                    |                     | Sincronización de correo (IMAP y SMTP)                                                                            |
| `calendarSync`        | integrations  | sí                                                    |                     | Sincronización de calendario                                                                                      |
| `automation`          | integrations  | sí                                                    |                     | Reglas de automatización                                                                                          |
| Pieza                 | Grupo         | Por defecto                                           | Clave en `features` | Qué hace                                                                                                          |
| --------------------- | ------------- | ----------------------------------------------------- | ------------------- | -----------------------------------------------------------------------------------------------------             |
| `db`                  | core          | núcleo                                                |                     | Capa de datos común (find, create, update, delete)                                                                |
| `eventBus`            | core          | núcleo                                                |                     | Bus de eventos de dominio en el proceso (on, emit)                                                                |
| `objectStorage`       | core          | núcleo                                                |                     | Almacenamiento de objetos S3 (RustFS)                                                                             |
| `crypto`              | security      | núcleo                                                |                     | Argon2id, HMAC y AES-GCM                                                                                          |
| `schema`              | core          | núcleo                                                |                     | Esquemas de clases (`/schemas` de Parse)                                                                          |
| `users`               | core          | núcleo                                                |                     | Usuarios y sesiones (`/users` de Parse, engine-auth)                                                              |
| `mediaStream`         | platform      | sí                                                    |                     | Sala WebRTC (señalización en `/media/:roomId`): ver [Medios](./12-medios-en-tiempo-real.md)                       |
| `acl`                 | security      | núcleo                                                |                     | ACL y CLP por objeto y por clase                                                                                  |
| `rbac`                | security      | sí                                                    |                     | Roles con permisos: seis base y personalizados ([Seguridad](./05-seguridad.md#roles-y-permisos))                  |
| `rateLimit`           | security      | núcleo                                                |                     | Límite de peticiones                                                                                              |
| `rest`                | core          | núcleo                                                |                     | CRUD REST de clases (`/classes`, `/batch` y `/purge` de Parse)                                                    |
| `parseConfig`         | core          | sí                                                    |                     | Parámetros de la app (`/config` de Parse, `Zen.Config`) y `/serverInfo`                                           |
| `cloudCode`           | core          | núcleo                                                |                     | Cloud Code: funciones, jobs y triggers                                                                            |
| `files`               | core          | núcleo                                                |                     | Archivos (`/files` de Parse)                                                                                      |
| `observability`       | platform      | núcleo                                                |                     | Salud, métricas y trazas                                                                                          |
| `migrations`          | data          | núcleo                                                |                     | Migraciones de esquema                                                                                            |
| `database`            | data          | núcleo                                                |                     | Adaptador de base de datos (MongoDB)                                                                              |
| `billing`             | business      | no                                                    | `saas`              | Facturación y pagos (Stripe)                                                                                      |
| `search.opensearch`   | data          | no                                                    | `ecommerce`         | Búsqueda de catálogo (OpenSearch)                                                                                 |
| `segmentation`        | security      | no                                                    | `gdpr`              | Segmentación, derecho al olvido y portabilidad                                                                    |
| `eventStreaming`      | integrations  | no                                                    | `events`            | Registro de eventos (`_Event`) y reproducción                                                                     |
| `http`                | transport     | núcleo, nodo `http`                                   |                     | Servidor HTTP                                                                                                     |
| `realtime`            | transport     | sí, nodo `http`                                       |                     | LiveQuery por WebSocket. Requiere `http`                                                                          |
| `graphql`             | transport     | sí, nodo `graphql`                                    |                     | API GraphQL                                                                                                       |
| `ai`                  | ai            | no, nodo `ai`                                         |                     | Capa de IA (LLM y tokens)                                                                                         |
| `runner`              | platform      | sí, nodo `runner`                                     |                     | Runner y API de shell                                                                                             |
| `grpc`                | transport     | sí, nodo `grpc` (no está en la topología por defecto) |                     | Transporte gRPC entre nodos, con mTLS y pines SPKI (ver abajo)                                                    |
| `e2eeMedia`           | security      | no                                                    | `e2ee_media`        | Claves E2EE y señalización SFrame                                                                                 |
| `featureFlags`        | platform      | núcleo                                                |                     | Flags por plan y kill switches                                                                                    |
| `vectordb`            | ai            | no                                                    |                     | Base vectorial (búsqueda semántica y RAG), con embeddings de cualquier servidor compatible con OpenAI             |
| `iot`                 | integrations  | no                                                    |                     | IoT: [dispositivos, telemetría por HTTP o MQTT y reglas de alerta](./38-dispositivos-y-alertas.md)                |
| `agents.orchestrator` | ai            | no                                                    | `agents`            | Orquestador de agentes (ReAct y herramientas)                                                                     |
| `timeseries`          | data          | no                                                    |                     | Series temporales (ScyllaDB y Grafana)                                                                            |
| `workflow`            | integrations  | no                                                    |                     | Motor de flujos (disparador y acción)                                                                             |
| `multiTenant`         | security      | no                                                    |                     | Clientes: a quién pertenece cada petición y sus propias keys: ver [Micro-apps](./20-micro-apps.md)                |
| `metering`            | business      | no                                                    |                     | Consumo de todo el tráfico, cuotas y CSV para facturar: ver [Micro-apps](./20-micro-apps.md)                      |
| `licenses`            | business      | no                                                    |                     | Licencias de micro-apps por cliente: ver [Micro-apps](./20-micro-apps.md)                                         |
| `authFunctions`       | security      | no                                                    |                     | Login como funciones de Cloud Code (`loginUser`…), para clientes que solo usan `/functions`                       |
| `apps`                | business      | no                                                    |                     | Catálogo de apps y releases por plataforma y canal: el market de syncbin                                          |
| `devices`             | business      | no                                                    |                     | Equipos y órdenes de actualización remota, con las releases de `apps` (requiere `apps`)                           |
| `admin`               | security      | no                                                    |                     | Panel de clientes y licencias para el rol de administrador: ver [Micro-apps](./20-micro-apps.md)                  |
| `mcp`                 | ai            | no                                                    |                     | Servidor MCP: funciones de Cloud Code como herramientas: ver [Micro-apps](./20-micro-apps.md)                     |
| `externalStores`      | data          | no                                                    |                     | Almacenes externos de micro-apps (SurrealDB): ver [Micro-apps](./20-micro-apps.md)                                |
| `classDatabases`      | data          | no                                                    |                     | Clases en otras bases MongoDB: ver [Varias bases de datos](./25-varias-bases-de-datos.md)                         |
| `compliance`          | security      | no                                                    |                     | Registro de auditoría firmado y registro de datos personales                                                      |
| `fieldEncryption`     | security      | no                                                    |                     | Campos sensibles cifrados en reposo: ver [Cifrado de campos](./22-cifrado-de-campos.md)                           |
| `cache`               | platform      | sí                                                    |                     | Caché con TTL e invalidación por etiquetas: en memoria, o Redis/LuxDB con `cacheURI`                              |
| `enginePush`          | integrations  | sí                                                    |                     | Avisos por engine-push de zutool (socket local): dispositivos, Telegram, Slack y email                            |
| `push`                | integrations  | no                                                    |                     | Notificaciones push (FCM y APNs)                                                                                  |
| `queue`               | platform      | sí                                                    |                     | Cola de trabajos persistente (reintentos, DLQ, prioridad)                                                         |
| `cdn`                 | integrations  | no                                                    |                     | Archivos públicos detrás de tu CDN, con purga duradera: ver [CDN](./27-cdn.md) (requiere `queue`)                 |
| `cells`               | platform      | sí                                                    |                     | Celdas (Durable Objects): ver [Celdas](./11-celdas.md)                                                            |
| `resilience`          | platform      | sí                                                    |                     | Circuit breaker                                                                                                   |
| `crm`                 | business      | sí                                                    |                     | CRM                                                                                                               |
| `erp`                 | business      | sí                                                    |                     | ERP                                                                                                               |
| `collaboration`       | collaboration | sí                                                    |                     | Notas, tareas, comentarios y adjuntos                                                                             |
| `workspace`           | collaboration | sí                                                    |                     | Miembros e invitaciones                                                                                           |
| `views`               | collaboration | sí                                                    |                     | Vistas guardadas                                                                                                  |
| `timeline`            | collaboration | sí                                                    |                     | Línea de tiempo de actividad                                                                                      |
| `search`              | data          | sí                                                    |                     | Búsqueda global                                                                                                   |
| `metadata`            | data          | sí                                                    |                     | Objetos y campos personalizados                                                                                   |
| `blogForum`           | business      | sí                                                    |                     | Blog y foro                                                                                                       |
| `cms`                 | business      | no                                                    |                     | Contenido: tipos, borradores, versiones, programación, idiomas y API pública: ver [CMS](./26-cms.md)              |
| `agents.adk`          | ai            | sí                                                    | `agents`            | Agentes de negocio (Google ADK)                                                                                   |
| `notifications`       | collaboration | sí                                                    |                     | Notificaciones en la app (SSE)                                                                                    |
| `favoritesTags`       | collaboration | sí                                                    |                     | Favoritos y etiquetas                                                                                             |
| `webhooks`            | integrations  | sí                                                    |                     | Webhooks salientes (Standard Webhooks): ver [Webhooks](./09-webhooks-y-hooks.md)                                  |
| `cloudHooks`          | integrations  | sí                                                    |                     | Cloud Code Hooks de Parse Server (`/hooks`)                                                                       |
| `csv`                 | data          | sí                                                    |                     | Importación y exportación CSV                                                                                     |
| `emailSync`           | integrations  | sí                                                    |                     | Sincronización de correo (IMAP y SMTP)                                                                            |
| `calendarSync`        | integrations  | sí                                                    |                     | Sincronización de calendario                                                                                      |
| `automation`          | integrations  | sí                                                    |                     | Reglas de automatización                                                                                          |

Zenith no trae integración con Neo4j: `features.graph` no es una pieza y el arranque la avisa como clave
desconocida.

## gRPC entre nodos

La pieza `grpc` comunica los nodos de un despliegue con mTLS (TLS con certificado en los dos extremos) y con pines
SPKI (la huella de la clave pública de cada nodo de confianza). Solo se activa si `topology` incluye `grpc`, y lee
sus certificados al arrancar; las variables están en [Producción](./13-produccion.md#variables-de-entorno).

Para probar en local, `zen mtls-gen-dev` genera una CA y certificados de desarrollo e imprime el pin. Un
certificado cuya clave no le corresponde, un pin mal escrito o una versión de TLS que no existe detienen el
arranque, también en desarrollo.

## Relacionado

- [Qué abre cada pieza a los usuarios](../development/11-acceso-por-pieza.md).
- [Cómo se añade una pieza o se acopla un motor](../development/01-piezas-por-dentro.md).
- [ADR-013](../investigations/adr/13-composition-and-access.md): composición y acceso.
- Código: `zenith-backend/src/traits/catalog.ts`.
