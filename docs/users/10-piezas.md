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

| Pieza                 | Grupo         | Por defecto                                           | Clave en `features` | Qué hace                                                                                                                       |
| --------------------- | ------------- | ----------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `db`                  | core          | núcleo                                                |                     | Capa de datos común (find, create, update, delete)                                                                             |
| `eventBus`            | core          | núcleo                                                |                     | Bus de eventos de dominio en el proceso (on, emit)                                                                             |
| `objectStorage`       | core          | núcleo                                                |                     | Almacenamiento de objetos S3 (RustFS)                                                                                          |
| `crypto`              | security      | núcleo                                                |                     | Argon2id, HMAC y AES-GCM                                                                                                       |
| `schema`              | core          | núcleo                                                |                     | Esquemas de clases (`/schemas` de Parse)                                                                                       |
| `users`               | core          | núcleo                                                |                     | Usuarios y sesiones (`/users` de Parse, engine-auth)                                                                           |
| `mediaStream`         | platform      | sí                                                    |                     | Sala WebRTC (señalización en `/media/:roomId`): ver [Medios](./12-medios-en-tiempo-real.md)                                    |
| `mediaSfu`            | integrations  | no                                                    |                     | Llamadas de más de 16 personas por un LiveKit: ver [Medios](./12-medios-en-tiempo-real.md)                                     |
| `acl`                 | security      | núcleo                                                |                     | ACL y CLP por objeto y por clase                                                                                               |
| `rbac`                | security      | sí                                                    |                     | Roles con permisos: seis base y personalizados ([Seguridad](./05-seguridad.md#roles-y-permisos))                               |
| `rateLimit`           | security      | núcleo                                                |                     | Límite de peticiones                                                                                                           |
| `rest`                | core          | núcleo                                                |                     | CRUD REST de clases (`/classes`, `/batch` y `/purge` de Parse)                                                                 |
| `parseConfig`         | core          | sí                                                    |                     | Parámetros de la app (`/config` de Parse, `Zen.Config`) y `/serverInfo`                                                        |
| `cloudCode`           | core          | núcleo                                                |                     | Cloud Code: funciones, jobs y triggers                                                                                         |
| `files`               | core          | núcleo                                                |                     | Archivos (`/files` de Parse)                                                                                                   |
| `observability`       | platform      | núcleo                                                |                     | Salud, métricas y trazas                                                                                                       |
| `migrations`          | data          | núcleo                                                |                     | Migraciones de esquema                                                                                                         |
| `database`            | data          | núcleo                                                |                     | Adaptador de base de datos (MongoDB)                                                                                           |
| `billing`             | business      | no                                                    | `saas`              | Facturación y pagos (Stripe)                                                                                                   |
| `search.opensearch`   | data          | no                                                    | `ecommerce`         | [OpenSearch](./44-busqueda.md#buscar-con-opensearch) para la búsqueda                                                          |
| `segmentation`        | security      | no                                                    | `gdpr`              | Segmentación, derecho al olvido y portabilidad                                                                                 |
| `eventStreaming`      | integrations  | no                                                    | `events`            | [Registro de eventos](./39-eventos-y-kafka.md) (`_Event`), su lectura en orden y Kafka                                         |
| `http`                | transport     | núcleo, nodo `http`                                   |                     | Servidor HTTP                                                                                                                  |
| `realtime`            | transport     | sí, nodo `http`                                       |                     | LiveQuery por WebSocket, y [canales y presencia](./36-canales-y-presencia.md). Requiere `http`                                 |
| `graphql`             | transport     | sí, nodo `graphql`                                    |                     | [API GraphQL](./63-graphql.md): el esquema de Parse Server con tus clases, y operaciones genéricas                             |
| `ai`                  | ai            | no, nodo `ai`                                         |                     | [Modelos de IA](./41-modelos-de-ia.md): Claude, OpenAI, Gemini o uno en tu máquina                                             |
| `runner`              | platform      | sí, nodo `runner`                                     |                     | Runner y API de shell ([Scripts y comandos](./35-scripts-y-comandos.md))                                                       |
| `grpc`                | transport     | sí, nodo `grpc` (no está en la topología por defecto) |                     | Las rutas de la app [por gRPC](./40-grpc.md), con mTLS y pines SPKI (ver abajo)                                                |
| `e2eeMedia`           | security      | no                                                    | `e2ee_media`        | Claves E2EE y señalización SFrame                                                                                              |
| `featureFlags`        | platform      | núcleo                                                |                     | [Interruptores de función](./31-interruptores-de-funcion.md): por porcentaje, rol, segmento o canal beta                       |
| `vectordb`            | ai            | no                                                    |                     | [Vectores](./29-vectores.md) para buscar por significado y RAG: en MongoDB, Qdrant o SurrealDB, por cliente y ACL              |
| `iot`                 | integrations  | no                                                    |                     | IoT: [dispositivos, telemetría por HTTP o MQTT y reglas de alerta](./38-dispositivos-y-alertas.md)                             |
| `agents.orchestrator` | ai            | no                                                    | `agents`            | [Agentes](./45-agentes.md) guardados por la API, con herramientas                                                              |
| `timeseries`          | data          | no                                                    |                     | [Series temporales](./37-series-temporales.md) en MongoDB o ScyllaDB, con consulta para Grafana                                |
| `workflow`            | integrations  | no                                                    |                     | [Workflows](./30-workflows.md): pasos en orden con un evento, un cron o una llamada HTTP                                       |
| `multiTenant`         | security      | no                                                    |                     | Clientes: a quién pertenece cada petición y sus propias keys: ver [Micro-apps](./20-micro-apps.md)                             |
| `metering`            | business      | no                                                    |                     | Consumo de todo el tráfico, cuotas y CSV para facturar: ver [Micro-apps](./20-micro-apps.md)                                   |
| `licenses`            | business      | no                                                    |                     | Licencias de micro-apps por cliente: ver [Micro-apps](./20-micro-apps.md)                                                      |
| `authFunctions`       | security      | no                                                    |                     | Login como funciones de Cloud Code (`loginUser`…), para clientes que solo usan `/functions`                                    |
| `captcha`             | platform      | no                                                    |                     | [CAPTCHA](./51-captcha.md) (Turnstile, hCaptcha, reCAPTCHA) en el registro, el inicio de sesión y las funciones que elijas     |
| `apps`                | business      | no                                                    |                     | Catálogo de apps y releases por plataforma y canal: el market de syncbin                                                       |
| `devices`             | business      | no                                                    |                     | Equipos y órdenes de actualización remota, con las releases de `apps` (requiere `apps`)                                        |
| `admin`               | security      | no                                                    |                     | Panel de clientes y licencias para el rol de administrador: ver [Micro-apps](./20-micro-apps.md)                               |
| `mcp`                 | ai            | no                                                    |                     | Servidor MCP: funciones de Cloud Code como herramientas: ver [Micro-apps](./20-micro-apps.md)                                  |
| `externalStores`      | data          | no                                                    |                     | Almacenes externos de micro-apps (SurrealDB): ver [Micro-apps](./20-micro-apps.md)                                             |
| `classDatabases`      | data          | no                                                    |                     | Clases en otras bases MongoDB: ver [Varias bases de datos](./25-varias-bases-de-datos.md)                                      |
| `compliance`          | security      | no                                                    |                     | Registro de auditoría firmado y registro de datos personales: ver [Cola y caché](./70-cola-y-cache.md)                         |
| `fieldEncryption`     | security      | no                                                    |                     | Campos sensibles cifrados en reposo: ver [Cifrado de campos](./22-cifrado-de-campos.md)                                        |
| `cache`               | platform      | sí                                                    |                     | Caché con TTL e invalidación por etiquetas: en memoria, o Redis/LuxDB con `cacheURI`: ver [Cola y caché](./70-cola-y-cache.md) |
| `enginePush`          | integrations  | sí                                                    |                     | Avisos por engine-push de zutool (socket local): dispositivos, Telegram, Slack y email                                         |
| `push`                | integrations  | no                                                    |                     | [Notificaciones push](./32-push.md) como en Parse (FCM y APNs, por `enginePush`)                                               |
| `sms`                 | integrations  | no                                                    |                     | [SMS](./52-sms.md) desde Cloud Code (Twilio o HTTP), con límites por número y por país                                         |
| `queue`               | platform      | sí                                                    |                     | Cola de trabajos persistente (reintentos, DLQ, prioridad): ver [Cola y caché](./70-cola-y-cache.md)                            |
| `cdn`                 | integrations  | no                                                    |                     | Archivos públicos detrás de tu CDN, con purga duradera: ver [CDN](./27-cdn.md) (requiere `queue`)                              |
| `cells`               | platform      | sí                                                    |                     | Celdas (Durable Objects): ver [Celdas](./11-celdas.md)                                                                         |
| `resilience`          | platform      | sí                                                    |                     | Circuit breaker: ver [Cola y caché](./70-cola-y-cache.md)                                                                      |
| `crm`                 | business      | sí                                                    |                     | CRM: ver [CRM y ERP](./65-crm-y-erp.md)                                                                                        |
| `erp`                 | business      | sí                                                    |                     | ERP: ver [CRM y ERP](./65-crm-y-erp.md)                                                                                        |
| `collaboration`       | collaboration | sí                                                    |                     | Notas, tareas, comentarios y adjuntos: ver [Trabajo en equipo](./66-trabajo-en-equipo.md)                                      |
| `workspace`           | collaboration | sí                                                    |                     | Miembros e invitaciones: ver [Trabajo en equipo](./66-trabajo-en-equipo.md)                                                    |
| `views`               | collaboration | sí                                                    |                     | Vistas guardadas: ver [Trabajo en equipo](./66-trabajo-en-equipo.md)                                                           |
| `timeline`            | collaboration | sí                                                    |                     | Línea de tiempo de actividad: ver [Trabajo en equipo](./66-trabajo-en-equipo.md)                                               |
| `search`              | data          | sí                                                    |                     | [Búsqueda](./44-busqueda.md) en varias clases, por palabras o por significado                                                  |
| `metadata`            | data          | sí                                                    |                     | Objetos y campos personalizados: ver [Objetos propios y CSV](./67-objetos-y-csv.md)                                            |
| `blogForum`           | business      | sí                                                    |                     | Blog y foro: ver [Blog y foro](./69-blog-y-foro.md)                                                                            |
| `cms`                 | business      | no                                                    |                     | Contenido: tipos, borradores, versiones, programación, idiomas y API pública: ver [CMS](./26-cms.md)                           |
| `agents.adk`          | ai            | sí                                                    | `agents`            | [Agentes](./45-agentes.md) de negocio y los tuyos, con sesiones                                                                |
| `notifications`       | collaboration | sí                                                    |                     | Notificaciones en la app (SSE): ver [Trabajo en equipo](./66-trabajo-en-equipo.md)                                             |
| `favoritesTags`       | collaboration | sí                                                    |                     | Favoritos y etiquetas: ver [Trabajo en equipo](./66-trabajo-en-equipo.md)                                                      |
| `webhooks`            | integrations  | sí                                                    |                     | Webhooks salientes (Standard Webhooks): ver [Webhooks](./09-webhooks-y-hooks.md)                                               |
| `cloudHooks`          | integrations  | sí                                                    |                     | Cloud Code Hooks de Parse Server (`/hooks`)                                                                                    |
| `csv`                 | data          | sí                                                    |                     | Importación y exportación CSV: ver [Objetos propios y CSV](./67-objetos-y-csv.md)                                              |
| `backup`              | data          | sí                                                    |                     | Copiar y restaurar una app entera: ver [Copias y restauración](./48-copias-y-restauracion.md)                                  |
| `emailSync`           | integrations  | sí                                                    |                     | Buzones e hilos de correo, con un adaptador tuyo: ver [Correo y calendario](./68-correo-y-calendario.md)                       |
| `calendarSync`        | integrations  | sí                                                    |                     | Calendario, citas y feed iCal: ver [Correo y calendario](./68-correo-y-calendario.md)                                          |
| `automation`          | integrations  | sí                                                    |                     | Reglas de automatización                                                                                                       |
| `images`              | integrations  | no                                                    |                     | Imágenes a otro tamaño o formato al leerlas: ver [Imágenes](./47-imagenes.md)                                                  |

Zenith no trae integración con Neo4j: `features.graph` no es una pieza y el arranque la avisa como clave
desconocida.

## gRPC entre nodos

La pieza `grpc` sirve las rutas de la app [por gRPC](./40-grpc.md) a otros nodos y servicios, con mTLS (TLS con certificado en los dos extremos) y con pines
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
