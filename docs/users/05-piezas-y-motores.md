---
description: "El catálogo de piezas del motor, cómo se activan al arrancar y cómo se encienden y apagan en caliente."
tipo: referencia
---

# ¿Qué piezas tiene el motor y cómo se encienden?

Zenith es un motor armado con piezas. Cada funcionalidad es un trait de barrits, o un grupo pequeño de ellos, que
declara qué capacidades provee (`provides`), cuáles necesita (`consumes`) y cuáles usa si existen
(`uses:<capacidad>`). barrits las compone en orden, de modo que cada proveedor existe antes que sus consumidores.
Por eso cada pieza se puede mejorar, sustituir o apagar por separado.

## El catálogo

`zenith-backend/src/traits/catalog.ts` es la única lista de piezas. `selectTraits`, `zen generate openapi` y las
pruebas de composición la leen, así que una pieza nueva es una entrada más ahí.

| Campo      | Para qué                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| `id`       | Nombre estable. Se usa en `features.<id>`, en `/zen/features/<id>` y en los logs                        |
| `group`    | `core`, `data`, `security`, `transport`, `integrations`, `business`, `collaboration`, `ai` o `platform` |
| `traits`   | Los traits que la forman, en orden de arranque                                                          |
| `required` | Núcleo: no se puede apagar                                                                              |
| `default`  | Estado cuando `zen.config.ts` no dice nada                                                              |
| `feature`  | Clave de `features` que la activa, si no es el `id`                                                     |
| `when`     | Condición de despliegue: que el nodo esté en `topology`                                                 |
| `requires` | Otras piezas sin las que esta no puede funcionar                                                        |

Estas son todas, en orden de arranque. «Núcleo» significa que siempre está activa; «nodo» significa que depende de
que `topology` incluya ese nodo (por defecto: `http`, `runner`, `ai`, `graphql` y `zeromq`).

| Pieza                 | Grupo         | Por defecto                                           | Clave en `features` | Qué hace                                                                                                  |
| --------------------- | ------------- | ----------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------- |
| `db`                  | core          | núcleo                                                |                     | Capa de datos común (find, create, update, delete)                                                        |
| `eventBus`            | core          | núcleo                                                |                     | Bus de eventos de dominio en el proceso (on, emit)                                                        |
| `objectStorage`       | core          | núcleo                                                |                     | Almacenamiento de objetos S3 (RustFS)                                                                     |
| `crypto`              | security      | núcleo                                                |                     | Argon2id, HMAC y AES-GCM                                                                                  |
| `schema`              | core          | núcleo                                                |                     | Esquemas de clases (`/schemas` de Parse)                                                                  |
| `users`               | core          | núcleo                                                |                     | Usuarios y sesiones (`/users` de Parse, engine-auth)                                                      |
| `mediaStream`         | platform      | sí                                                    |                     | Sala WebRTC (señalización en `/media/:roomId`) y streams HLS: ver [Medios](./11-medios-en-tiempo-real.md) |
| `acl`                 | security      | núcleo                                                |                     | ACL y CLP por objeto y por clase                                                                          |
| `rateLimit`           | security      | núcleo                                                |                     | Límite de peticiones                                                                                      |
| `rest`                | core          | núcleo                                                |                     | CRUD REST de clases (`/classes` y `/batch` de Parse)                                                      |
| `cloudCode`           | core          | núcleo                                                |                     | Cloud Code: funciones, jobs y triggers                                                                    |
| `files`               | core          | núcleo                                                |                     | Archivos (`/files` de Parse)                                                                              |
| `observability`       | platform      | núcleo                                                |                     | Salud, métricas y trazas                                                                                  |
| `migrations`          | data          | núcleo                                                |                     | Migraciones de esquema                                                                                    |
| `database`            | data          | núcleo                                                |                     | Adaptador de base de datos (MongoDB o ScyllaDB)                                                           |
| `billing`             | business      | no                                                    | `saas`              | Facturación y pagos (Stripe)                                                                              |
| `search.opensearch`   | data          | no                                                    | `ecommerce`         | Búsqueda de catálogo (OpenSearch)                                                                         |
| `segmentation`        | security      | no                                                    | `gdpr`              | Segmentación, derecho al olvido y portabilidad                                                            |
| `edge`                | platform      | no                                                    |                     | Ejecución WebAssembly en el borde                                                                         |
| `eventStreaming`      | integrations  | no                                                    | `events`            | Registro de eventos (`_Event`) y reproducción                                                             |
| `web3`                | integrations  | no                                                    |                     | Login con wallet e IPFS                                                                                   |
| `federation`          | platform      | no                                                    |                     | Replicación multirregión (CRDT)                                                                           |
| `http`                | transport     | núcleo, nodo `http`                                   |                     | Servidor HTTP                                                                                             |
| `realtime`            | transport     | sí, nodo `http`                                       |                     | LiveQuery por WebSocket. Requiere `http`                                                                  |
| `graphql`             | transport     | sí, nodo `graphql`                                    |                     | API GraphQL                                                                                               |
| `ai`                  | ai            | no, nodo `ai`                                         |                     | Capa de IA (LLM y tokens)                                                                                 |
| `runner`              | platform      | sí, nodo `runner`                                     |                     | Runner y API de shell                                                                                     |
| `grpc`                | transport     | sí, nodo `grpc` (no está en la topología por defecto) |                     | Transporte gRPC entre nodos, con mTLS y pines SPKI (ver abajo)                                            |
| `zeromq`              | transport     | sí, nodo `zeromq`                                     |                     | Transporte ZeroMQ entre nodos                                                                             |
| `e2eeMedia`           | security      | no                                                    | `e2ee_media`        | Claves E2EE y señalización SFrame                                                                         |
| `featureFlags`        | platform      | núcleo                                                |                     | Flags por plan y kill switches                                                                            |
| `vectordb`            | ai            | no                                                    |                     | Base vectorial (búsqueda semántica y RAG)                                                                 |
| `iot`                 | integrations  | no                                                    |                     | IoT: MQTT, registro de dispositivos y SenML                                                               |
| `agents.orchestrator` | ai            | no                                                    | `agents`            | Orquestador de agentes (ReAct y herramientas)                                                             |
| `timeseries`          | data          | no                                                    |                     | Series temporales (ScyllaDB y Grafana)                                                                    |
| `workflow`            | integrations  | no                                                    |                     | Motor de flujos (disparador y acción)                                                                     |
| `multiTenant`         | security      | no                                                    |                     | Multi-tenant con aislamiento por fila                                                                     |
| `compliance`          | security      | no                                                    |                     | Cumplimiento y auditoría inmutable                                                                        |
| `cache`               | platform      | sí                                                    |                     | Caché con TTL e invalidación por etiquetas: en memoria, o Redis/LuxDB con `cacheURI`                      |
| `enginePush`          | integrations  | sí                                                    |                     | Avisos por engine-push de zutool (socket local): dispositivos, Telegram, Slack y email                    |
| `push`                | integrations  | no                                                    |                     | Notificaciones push (FCM y APNs)                                                                          |
| `queue`               | platform      | sí                                                    |                     | Cola de trabajos persistente (reintentos, DLQ, prioridad)                                                 |
| `cells`               | platform      | sí                                                    |                     | Celdas (Durable Objects): ver [Celdas](./07-celdas.md)                                                    |
| `resilience`          | platform      | sí                                                    |                     | Circuit breaker                                                                                           |
| `crm`                 | business      | sí                                                    |                     | CRM                                                                                                       |
| `erp`                 | business      | sí                                                    |                     | ERP                                                                                                       |
| `collaboration`       | collaboration | sí                                                    |                     | Notas, tareas, comentarios y adjuntos                                                                     |
| `workspace`           | collaboration | sí                                                    |                     | Miembros e invitaciones                                                                                   |
| `views`               | collaboration | sí                                                    |                     | Vistas guardadas                                                                                          |
| `timeline`            | collaboration | sí                                                    |                     | Línea de tiempo de actividad                                                                              |
| `search`              | data          | sí                                                    |                     | Búsqueda global                                                                                           |
| `metadata`            | data          | sí                                                    |                     | Objetos y campos personalizados                                                                           |
| `blogForum`           | business      | sí                                                    |                     | Blog y foro                                                                                               |
| `agents.adk`          | ai            | sí                                                    | `agents`            | Agentes de negocio (Google ADK)                                                                           |
| `marketplace`         | platform      | sí                                                    |                     | Marketplace de plugins                                                                                    |
| `notifications`       | collaboration | sí                                                    |                     | Notificaciones en la app (SSE)                                                                            |
| `favoritesTags`       | collaboration | sí                                                    |                     | Favoritos y etiquetas                                                                                     |
| `webhooks`            | integrations  | sí                                                    |                     | Webhooks salientes (Standard Webhooks): ver [Webhooks](./06-webhooks-y-hooks.md)                          |
| `cloudHooks`          | integrations  | sí                                                    |                     | Cloud Code Hooks de Parse Server (`/hooks`)                                                               |
| `csv`                 | data          | sí                                                    |                     | Importación y exportación CSV                                                                             |
| `emailSync`           | integrations  | sí                                                    |                     | Sincronización de correo (IMAP y SMTP)                                                                    |
| `calendarSync`        | integrations  | sí                                                    |                     | Sincronización de calendario                                                                              |
| `automation`          | integrations  | sí                                                    |                     | Reglas de automatización                                                                                  |

`selectTraits(config)` aplica estas reglas al catálogo. `feature-catalog.test.ts` fija el orden de arranque y los
valores por defecto que salen de él.

## Activar y desactivar

### Al arrancar

```ts
// zen.config.ts
export default {
  appId: "crm",
  features: {
    saas: true, // activa billing
    blogForum: false, // fuera blog y foro
    webhooks: true,
  },
};
```

- **Desactivar el núcleo** detiene el arranque con un error claro, por ejemplo `features.acl = false`.
- **Una clave desconocida** se avisa en el log: suele ser una errata, como `webhoks`.
- **Una pieza activa con una dependencia apagada** detiene el arranque. No falla a mitad de una petición.

Cada pieza opcional se puede apagar sola y el motor sigue componiendo; la prueba `each optional feature can be
turned off alone and the engine still composes` lo comprueba pieza por pieza. Una dependencia sin la que la pieza
funciona se declara como `uses:<capacidad>`, no en `consumes`.

### En caliente

Las piezas cargadas se pueden apagar sin reiniciar. Solo con la master key:

```bash
curl -H "X-Parse-Application-Id: $ZENITH_APP_ID" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
     http://localhost:1337/zen/features
curl -X PUT -H "X-Parse-Application-Id: $ZENITH_APP_ID" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
     -H "content-type: application/json" -d '{"enabled": false}' http://localhost:1337/zen/features/blogForum
```

- **Rutas:** las de una pieza apagada responden 404, como si no se hubiera cargado. El router sabe de qué pieza es
  cada ruta por la capacidad que la expone.
- **Trabajo en segundo plano:** los traits que trabajan fuera de las peticiones consultan
  `runtime-features.isEnabled(id)`, declarando `uses:runtime-features`. Por ejemplo, los webhooks no entregan
  mientras están apagados. Ese trabajo arranca con `startBackground()` (`core/lifecycle.ts`), que
  `createZenithApp` llama con la base de datos conectada.
- **Persistencia:** con base de datos, el estado se guarda en `_ZenithFeature` y las demás instancias lo recogen
  en 30 s.
- **Protecciones:**
  - el núcleo no se apaga;
  - no se apaga una pieza de la que dependen otras encendidas;
  - no se enciende una pieza cuyas dependencias están apagadas.
- **Límite:** en caliente solo se enciende lo que arrancó. Para cargar una pieza que no arrancó hay que poner
  `features.<id>: true` y reiniciar, porque el código no se carga en caliente.

## ScyllaDB como base de datos

Con `databaseURI` `scylla://host:9042` (o `cassandra://`) la pieza `database` usa `ScyllaAdapter`. Lo que hay que
saber:

- **Tablas:** cada clase es una tabla con clave primaria `id`, que es el `objectId` de Zenith. Los nombres de clase
  y de campo tienen que ser identificadores CQL simples (letras, números y `_`); otro nombre se rechaza en vez de
  acabar dentro de la sentencia. Los valores van siempre como parámetros de una sentencia preparada.
- **Filtros:** igualdad y `$lt`, `$lte`, `$gt`, `$gte` y `$in`. Un filtro por algo que no sea `objectId` lleva
  `ALLOW FILTERING`: funciona, pero recorre la tabla. Para clases grandes hace falta un índice o una tabla pensada
  para esa consulta.
- **`updateIf`** usa transacciones ligeras: `UPDATE … WHERE id = ? IF <condiciones>`, y solo se da por hecho si
  Scylla responde `[applied] = true`. CQL no sabe sumar a una columna normal, así que un `Increment` lee el valor,
  añade `IF columna = <lo leído>` y, si solo falló eso porque otra escritura se adelantó, vuelve a leer y lo
  reintenta (hasta 5 veces). `AddUnique` y `Remove` no están soportados dentro de `updateIf`.
- **Lo que dependía de `updateIf`** ya no se rechaza sobre Scylla: el arrendamiento de las sesiones de engine-auth
  (antes, `engineAuth` sobre Scylla hacía fallar el arranque), la reserva de stock y el checkout del
  [plugin de tienda](./15-tienda.md) y el reparto de trabajo del outbox. Las tablas tienen que existir con columnas
  del tipo de cada campo: el adaptador no las crea.

Lo he probado con un cliente de Cassandra simulado que comprueba cada sentencia CQL
(`tests/unit/scylla-adapter.test.ts`).

### Lo que no he comprobado

- El adaptador contra un nodo o un clúster real de ScyllaDB: en la CI no hay ScyllaDB. Tampoco cómo se comportan
  las transacciones ligeras de `updateIf` con mucha contención entre réplicas.

## Variables de entorno del motor

Las que lee el motor, en cualquier proyecto. Las de un proyecto `zen` (`ZENITH_APP_ID`, `ZENITH_MASTER_KEY`,
`ZENITH_DATABASE_URI`, `ZENITH_PORT`) las lee su `zen.config.ts` ([El comando zen](./12-cli-zen.md)); las de la
imagen del servidor multi-app (`APP1_MASTER_KEY`, `MONGO_URI`, `ENGINE_AUTH_*`…), `apps.config.ts`
(`k8s/helm/zenith/README.md`).

| Variable                                                                                                                                 | Para qué                                                                                                                                                                                                                                                                | Sin ella                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ZENITH_MODE`                                                                                                                            | `production` activa el modo producción, igual que `--mode=production` ([Primeros pasos](./01-primeros-pasos.md#llevarlo-a-producción))                                                                                                                                  | Desarrollo                                                                                                                                                                                                                                                                  |
| `ZENITH_FILES_DIR`                                                                                                                       | Carpeta del contenido de `/files` ([Archivos](./03-archivos.md))                                                                                                                                                                                                        | `./.zenith-storage`                                                                                                                                                                                                                                                         |
| `FILE_SIGNING_KEY`, `AUDIT_SIGNING_KEY`                                                                                                  | Firman las URLs de archivos y las entradas de auditoría de `compliance`. Igual en todas las réplicas                                                                                                                                                                    | Una clave aleatoria por proceso, con un aviso                                                                                                                                                                                                                               |
| `WEBHOOK_SECRETS_KEY`, `ZENITH_WEBHOOKS_ALLOW_PRIVATE`, `ZENITH_WEBHOOKS_VERIFY`                                                         | Webhooks ([Webhooks](./06-webhooks-y-hooks.md#producción))                                                                                                                                                                                                              | Secretos en claro, con un aviso; solo `https` público; verificación obligatoria                                                                                                                                                                                             |
| `ZENITH_WEBHOOK_KEY` (o `PARSE_SERVER_WEBHOOK_KEY`), `ZENITH_HOOKS_SECRET`                                                               | Cloud Code Hooks ([Webhooks](./06-webhooks-y-hooks.md#cloud-code-hooks-parse-server))                                                                                                                                                                                   | Sin cabecera ni firma                                                                                                                                                                                                                                                       |
| `ZENITH_RATE_LIMIT_STORE`                                                                                                                | `memory` o `mongo` ([Acceso](./04-acceso-y-api-keys.md#dónde-se-cuenta-ratelimitstore))                                                                                                                                                                                 | `rateLimit.store`                                                                                                                                                                                                                                                           |
| `ZENITH_LIVEQUERY_FANOUT`                                                                                                                | `local` o `mongo` ([LiveQuery](./13-livequery.md#varias-réplicas))                                                                                                                                                                                                      | `liveQuery.fanout`                                                                                                                                                                                                                                                          |
| `ZENITH_INTERNAL_TOKEN_KEYSTORE`                                                                                                         | `mongo` enciende `Zen-Internal-Token` en producción sin Vault ([Acceso](./04-acceso-y-api-keys.md#dónde-vive-la-clave))                                                                                                                                                 | Apagado en producción sin Vault                                                                                                                                                                                                                                             |
| `VAULT_ADDR`, `VAULT_TOKEN`, `VAULT_NAMESPACE`                                                                                           | Vault para los secretos y la clave de `Zen-Internal-Token`                                                                                                                                                                                                              | Sin Vault                                                                                                                                                                                                                                                                   |
| `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`                                                                                                 | Credenciales del almacenamiento de objetos (`objectStorage`)                                                                                                                                                                                                            | `admin`/`admin` en desarrollo; ninguna en producción                                                                                                                                                                                                                        |
| `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_METER_EVENTS`                                                                         | Pieza `billing` ([Facturación](./14-facturacion.md#configuración))                                                                                                                                                                                                      | Facturación apagada en desarrollo; en producción no arranca                                                                                                                                                                                                                 |
| `ZENITH_IOT_MQTT_SECRET`                                                                                                                 | Secreto compartido con EMQX en `/iot/mqtt/*` (cabecera `Zen-MQTT-Secret`)                                                                                                                                                                                               | En producción esas rutas responden 503; en desarrollo funcionan y lo avisan                                                                                                                                                                                                 |
| `ZENITH_METRICS_PORT`, `ZENITH_METRICS_HOST`                                                                                             | Listener aparte de `/metrics` ([Métricas](../development/04-metricas.md#cómo-se-raspa))                                                                                                                                                                                 | Sin listener                                                                                                                                                                                                                                                                |
| `PROMETHEUS_REMOTE_WRITE_URL`, `PROMETHEUS_BEARER_TOKEN`, `PROMETHEUS_BASIC_AUTH`, `PROMETHEUS_TENANT_ID`, `PROMETHEUS_PUSH_INTERVAL_MS` | Empuja las métricas de cada app a un receptor de remote_write ([Métricas](../development/04-metricas.md#cómo-se-envían-las-métricas-y-los-logs)). En producción, solo `https`                                                                                           | No se empujan                                                                                                                                                                                                                                                               |
| `LOKI_URL`, `LOKI_BEARER_TOKEN`, `LOKI_BASIC_AUTH`, `LOKI_TENANT_ID`                                                                     | Manda el log estructurado a Loki. En producción, solo `https`                                                                                                                                                                                                           | Solo la salida estándar y el búfer de `zen logs`                                                                                                                                                                                                                            |
| `ZENITH_CELLS_DIR`, `ZENITH_CELLS_TOKEN`                                                                                                 | Carpeta de las celdas locales y token de celld ([Celdas](./07-celdas.md#configuración))                                                                                                                                                                                 | `.zenith/cells`; sin token                                                                                                                                                                                                                                                  |
| `ENGINE_PUSH_SOCKET`                                                                                                                     | Socket de engine-push (pieza `enginePush`)                                                                                                                                                                                                                              | `$XDG_RUNTIME_DIR/zutool/engine-push.sock`, o `<tmp>/zutool-<uid>/engine-push.sock`                                                                                                                                                                                         |
| `ZENITH_ALLOW_UNVERIFIED_PLUGINS`                                                                                                        | `true` salta, con un aviso, un plugin que no pasa sus comprobaciones; solo en desarrollo. `ZENITH_STRICT_PLUGINS` ya no hace nada                                                                                                                                       | El arranque se detiene                                                                                                                                                                                                                                                      |
| `ZENITH_LOGS_PATH`                                                                                                                       | Además de la salida estándar, `Zen.Logger` escribe en `<carpeta>/zenith.log`                                                                                                                                                                                            | Solo la salida estándar                                                                                                                                                                                                                                                     |
| `cacheURI` (`REDIS_URI` en el servidor multi-app)                                                                                        | Redis o LuxDB para la pieza `cache`, por RESP: `redis://[usuario:contraseña@]host:puerto[/db]`, o `rediss://` con TLS (una CA privada, con `DENO_CERT`). Las claves van bajo `zenith:<appId>:`, así que varias apps comparten servidor y `clear()` solo borra las suyas | Caché en memoria, por proceso. Si no responde al arrancar: en producción el arranque se detiene; en desarrollo se avisa y se queda en memoria. Una vez arrancado, un fallo de lectura es un fallo de caché y uno de escritura se salta, con un aviso; `/ready` lo comprueba |
| `LUX_DB_URL`                                                                                                                             | Caché de LuxDB por HTTP para `Zen.Config`                                                                                                                                                                                                                               | Deno KV                                                                                                                                                                                                                                                                     |
| `ZENITH_REGION`                                                                                                                          | Origen de los cambios que replica `federation`                                                                                                                                                                                                                          | `default`                                                                                                                                                                                                                                                                   |
| `ZENITH_TLS_CA_PATH`, `ZENITH_TLS_CERT_PATH`, `ZENITH_TLS_KEY_PATH`                                                                      | CA, certificado y clave del nodo para el mTLS de `grpc` ([ADR-002](../investigations/adr/02-mtls.md)). El mismo certificado sirve de servidor y de cliente                                                                                                              | `/etc/zenith/tls/ca.pem`, `node.pem` y `node.key`. Si no existen: en producción con `grpc` el arranque se detiene; en desarrollo, gRPC sin TLS con `--mode=development`, con un aviso                                                                                       |
| `ZENITH_PEER_SPKI_PINS`                                                                                                                  | Pines SPKI (`sha256-<base64>`, separados por comas) de los nodos de confianza. El cliente comprueba el del servidor en el handshake; el servidor, el del cliente antes de cada llamada                                                                                  | Obligatorio en producción con `grpc`; en desarrollo vale cualquier certificado firmado por la CA, con un aviso                                                                                                                                                              |
| `ZENITH_TLS_REQUIRE_CLIENT`, `ZENITH_TLS_MIN_VERSION`                                                                                    | `false` deja de pedir certificado al cliente (y con ello los pines del servidor); versión mínima `TLSv1.2` o `TLSv1.3`                                                                                                                                                  | Certificado de cliente obligatorio; `TLSv1.3`                                                                                                                                                                                                                               |

Zenith no tiene integración con Neo4j: `features.graph` no es una pieza y el arranque lo avisa como clave desconocida.
Antes el arranque conectaba con ella un adaptador simulado, con `unsafe_default` como contraseña si faltaba
`NEO4J_PASSWORD`; lo quité, así que `NEO4J_URI`, `NEO4J_USER` y `NEO4J_PASSWORD` ya no se leen.

Las variables de mTLS solo se leen si la topología incluye `grpc`: la pieza compone el trait `ZenithMTls`
(`traits/cluster/mtls.trait.ts`) con el de gRPC y el arranque carga los ficheros antes de servir. Un certificado
cuya clave no le corresponde, un pin mal escrito o una versión de TLS que no existe detienen el arranque también en
desarrollo. `zen mtls-gen-dev` genera una CA y certificados de prueba e imprime el pin.

## Ver también

- [Cómo se añade una pieza o se acopla un motor](../development/01-piezas-por-dentro.md).
- [ADR-013](../investigations/adr/13-composition-and-access.md): composición y acceso.
