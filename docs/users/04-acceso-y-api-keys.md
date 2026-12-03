---
description: "El modelo de acceso por ruta (public, user, master), las API keys con scopes y lista de IP, y los límites de peticiones."
tipo: referencia
---

# ¿Quién puede llamar a cada ruta y con qué credencial?

Cada ruta declara un acceso: `public`, `user` o `master`. Una ruta que no declara nada es `master`. La OpenAPI de
cada servidor lo documenta en la `security` de cada operación.

## Resumen

| Acceso   | Quién entra                                                                    | Ejemplos                                                                                                                                                                                                                                           |
| -------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public` | Cualquiera, sin credenciales                                                   | `/health`, `/openapi.json`, `/login`, `POST /users`, una URL firmada de `/files`, registrar la instalación del dispositivo, `POST /billing/webhook` (lo autentica la firma de Stripe), `/iot/mqtt/*` (lo autentica el secreto compartido con EMQX) |
| `user`   | Una sesión de usuario, o una API key cuyos scopes cubran el de la ruta         | `/classes`, `/batch`, funciones con `requireUser`, subir a `/files`, notificaciones, favoritos, workspace                                                                                                                                          |
| `master` | La master key desde localhost, o un `Zen-Internal-Token` desde cualquier sitio | `/schemas`, descargar y borrar en `/files`, la automatización, el catálogo y la contabilidad del ERP                                                                                                                                               |

Lo decidí así en [ADR-013](../investigations/adr/13-composition-and-access.md): denegar por defecto y abrir ruta por
ruta. Qué está abierto hoy, y por qué lo demás sigue cerrado, está [abajo](#qué-rutas-están-abiertas-a-usuarios).

## Qué rutas están abiertas a usuarios

Revisé las rutas `master` del motor compuesto con todas las piezas, trait por trait. Abrí las que guardan datos con
dueño y cuyo handler puede comprobarlo; lo de otro usuario responde 404, no 403, para no confirmar que existe. Las
rutas `user` de esta tabla no aceptan API keys sin sesión (no declaran scope): una key es un servicio, no el
usuario dueño de los datos. Las excepciones son `search`, la exportación de `csv` y `graphql`: leen y escriben a
través del CRUD, así que una API key entra con los mismos scopes por clase que en `/classes` (`data:read`,
`data:write`).

| Pieza           | Abierto                                                                                                              | Regla                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rest`          | `/classes`, `/batch`                                                                                                 | ACL y CLP de cada objeto ([ADR-014](../investigations/adr/14-classes-for-users.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `rest`          | `POST /installations`, `GET` y `PUT /installations/:id` (`public`)                                                   | Cada dispositivo la suya ([Migrar desde Parse Server](./10-migrar-desde-parse-server.md#instalaciones-desde-el-dispositivo))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `storage`       | Subir a `/files`, `/zen/files/:filename/url` y `/acl`                                                                | ACL del archivo ([Archivos](./03-archivos.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `cloudCode`     | `/functions/:name`                                                                                                   | Lo que declara cada función (`requireUser`, roles, `public`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `realtime`      | `/livequery`                                                                                                         | Sesión para suscribirse; cada evento se filtra por ACL ([LiveQuery](./13-livequery.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `notifications` | Listar, marcar leídas, borrar y el stream SSE                                                                        | Las del propio usuario. `?userId=` en el stream solo lo acepta la master key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `favtags`       | `/zen/favorites`, `toggle` y `reorder`                                                                               | Los del propio usuario; `reorder` ignora los ids ajenos                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `favtags`       | Las ocho rutas de `/zen/tags`                                                                                        | Una etiqueta es personal (su dueño la lee, la cambia y la asigna), de workspace (sus miembros activos la leen y la asignan; sus `admin` la crean, la cambian y la borran) o global (de la master key, como todas las de antes de la migración `favtags_001_tag_scope`). Asignar, quitar y listar solo tocan registros que el usuario puede leer por `/classes` (abajo); los registros de una etiqueta se filtran igual                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `search`        | `/zen/search` y `/zen/search/suggest`                                                                                | Lo que el usuario leería con `GET /classes/:className`: clase del esquema, CLP `find` y ACL de lectura en la consulta; las clases `_` y las colecciones de las piezas se saltan. El modo `semantic` es de la master key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `csv`           | `GET /zen/csv/export/:className` y `/zen/csv/schema`                                                                 | La exportación lee por el CRUD como `/classes`, con columnas de una lista permitida (nunca `ACL`), celdas que una hoja de cálculo no ejecuta y un máximo de 10.000 filas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `graphql`       | `GET` y `POST /graphql`                                                                                              | Cada operación (`get`, `find`, `create`, `update`, `delete`) llama al CRUD como el usuario: CLP, ACL, `where` validado, ACL por defecto y triggers. Introspección abierta; `GET` solo consultas; límites de tamaño, operaciones y profundidad                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `workspace`     | Las seis rutas                                                                                                       | Leer: miembro activo del workspace. Cambiar a otros e invitar: `admin`. Salir: cualquiera. Aceptar una invitación: el usuario de la sesión, para sí mismo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `agents`        | Las sesiones de `/zen/agents/:agentId/sessions`                                                                      | Solo agentes con `userAccess: true` y solo sesiones propias ([Celdas](./07-celdas.md#sesiones-de-usuarios))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `views`         | Las cinco rutas de `/zen/views`                                                                                      | El dueño es el usuario de la sesión, nunca el cuerpo. Leer: el dueño, los miembros activos del workspace al que está compartida (`isShared` y `workspaceId`) y, si la compartió la master key sin workspace, todos. Cambiar y borrar: el dueño. Un usuario comparte solo con un workspace del que es miembro activo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `collaboration` | Notas, tareas, comentarios y adjuntos                                                                                | Lo que cuelga de un registro se ve como el registro (abajo). El autor lo pone el servidor; cambia y borra solo el autor. Quien tiene asignada una tarea la mueve (`status`, `position`). Una tarea sin registro es de su autor y de quien la tiene asignada; un usuario se asigna tareas solo a sí mismo. Los adjuntos pasan los límites de `POST /files`, el archivo queda legible solo por quien lo subió y la lista da a los demás lectores una URL firmada de una hora                                                                                                                                                                                                                                                                                                                                                                          |
| `timeline`      | `/zen/timeline/:className/:objectId`                                                                                 | La misma regla que `collaboration`. Una `Activity` se ve solo si lleva un ACL que deja leerla a ese usuario; sin ACL es de la master key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `blogForum`     | Posts, hilos, respuestas, aceptar una respuesta, votar y los miembros de una categoría                               | Un post publicado lo lee cualquier usuario; un borrador o un archivado, solo su autor. Un post premium sale sin el cuerpo (`locked: true`) salvo para su autor y para quien tiene derecho: una suscripción activa en `billing` ([Facturación](./14-facturacion.md#tiene-este-usuario-una-suscripción-activa)) o un permiso que da el operador. Un hilo premium del foro igual: sin cuerpo ni respuestas, y sin poder responder (403), para quien no tiene derecho. Cada autor edita y borra lo suyo; el autor de un hilo acepta una respuesta. Una categoría privada la leen y escriben sus miembros (su lista, y los miembros activos de su workspace si tiene `workspaceId`); los demás reciben 404. La lista la llevan la master key y los `admin` de ese workspace. Votar: solo a posts, hilos y respuestas que se pueden leer, uno por usuario |
| `crm`           | Las cinco rutas de contactos, de leads y de deals, `qualify`, `convert` y `/zen/crm/pipeline/summary`                | Cada registro lleva un ACL que escribe el servidor ([abajo](#registros-de-negocio-con-acl)). El dueño es el usuario de la sesión. Leer: quien tiene `r` en el ACL y los miembros activos del workspace al que está compartido. Cambiar y borrar: quien tiene `w` y los `admin` y `member` de ese workspace. Un lead apunta solo a un contacto que el usuario puede leer. `qualify` y `convert` piden poder cambiar el lead; el deal convertido hereda su dueño, ACL y workspace. El resumen del pipeline suma solo los deals legibles                                                                                                                                                                                                                                                                                                               |
| `erp`           | `GET /zen/erp/orders`, `/orders/:objectId`, `/invoices` y `/invoices/:objectId`                                      | El cliente lee sus órdenes y facturas, y el proveedor sus órdenes de compra: el servidor escribe el ACL desde `customer` y `supplier`, y lo rehace si la master key los cambia. Nada más del ERP                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `calendarSync`  | Canales (listar, crear, borrar, sincronizar), eventos, `conflicts`, crear y listar slots y los dos feeds iCal        | Cada usuario conecta su calendario: el canal es suyo (`createdBy`) y puede compartirlo como un registro del CRM. Eventos y slots heredan el ACL y el workspace del canal, también los que escribe una sincronización, que enlaza un evento solo con contactos y leads que el dueño del canal puede leer. `credentials` (los tokens del proveedor) se escriben y no se devuelven nunca, ni a la master key. Solo el dueño borra un canal. Un evento se enlaza solo a un `Contact`, `Lead`, `Deal` o `Account` legible. El feed de un registro trae solo los eventos legibles                                                                                                                                                                                                                                                                         |
| `emailSync`     | Canales (las cinco rutas, con `sync`), hilos (listar, ver, cerrar, asignar), mensajes de un hilo y `/zen/email/send` | Lo mismo que `calendarSync`: cada usuario conecta su buzón, los hilos y mensajes heredan el ACL y el workspace del canal, y `credentials` no sale nunca. `imapHost` y `smtpHost` tienen que resolver a direcciones públicas. Solo el dueño cambia o borra un canal. Enviar pide poder cambiar el canal (y el hilo, si se da). Un hilo se asigna al propio usuario o a alguien que ya puede leerlo                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `e2ee-keys`     | `/e2ee/keys`                                                                                                         | Cada usuario publica y revoca sus claves públicas, una activa por dispositivo; cualquiera con sesión lee las activas de otro. El servidor no genera ni guarda claves privadas ([Medios](./11-medios-en-tiempo-real.md#claves-públicas-e2ee))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

En `views`, `collaboration`, `timeline`, `blogForum`, `crm`, `calendarSync` y `emailSync` cada escritura tiene su
lista de campos: un campo que no está en ella es un error 142, no se guarda en silencio. Así un cliente no fija el
autor, el dueño ni los contadores mandándolos en el cuerpo. En el CRM eso incluye `score` (lo calcula `qualify`),
`wonAt` y `lostAt`; en el calendario, `externalId` y `conflicts`; en los canales, `status`, `lastSyncAt` y `errorMsg`.

**Search, csv y graphql pasan por el CRUD.** Antes leían colecciones enteras con el acceso del servidor. Ahora cada
lectura y escritura es una llamada a la API del CRUD (`listClass`, `getObject`, `createObject`…) con el contexto
de la petición, así que no hay una segunda implementación de las reglas que pueda quedarse atrás: lo que un usuario
no ve en `/classes` tampoco aparece en una búsqueda, una exportación o una consulta GraphQL. El código está en
`zenith-backend/src/traits/search/`, `csv/` y `graphql/`. El esquema GraphQL es genérico (`find(className: …)`,
objetos como el escalar `JSON`), no el de un tipo por clase que genera Parse Server: no lo he hecho compatible con
los clientes GraphQL de Parse.

Para un índice de OpenSearch, el adaptador guarda con cada documento quién puede leerlo (`_readers`, sacado de su
ACL) y una búsqueda que pasa `caller` filtra por los principales de ese usuario antes de paginar. El CLP de la clase
no está en el índice: quien busque en nombre de un usuario comprueba antes el CLP `find`. `/zen/search` no usa
OpenSearch todavía; busca en la base de datos.

**Lo que cuelga de un registro.** Una nota, un comentario, una tarea o un adjunto apuntan a un registro de cualquier
clase (`targetClassName` y `targetId`). Decidí que se vean exactamente como el registro: un usuario los lee y los
añade solo si puede leer ese registro por `/classes`, con las mismas reglas que `GET /classes/:className/:objectId`
(clase definida en el esquema, CLP `get` y ACL de lectura del objeto). Un registro que no puede leer, exista o no,
es un 404, y también lo son sus notas. Las clases que empiezan por `_` y las colecciones internas de las piezas (su
CLP solo deja a la master key) no sirven de destino, salvo los registros de negocio de `crm`, `erp`, `calendarSync`
y `emailSync` (`Contact`, `Deal`, `Invoice`, `CalendarEvent`, `MessageThread`…): esos siguen su propia regla, el ACL
del registro o su workspace ([abajo](#registros-de-negocio-con-acl)), así que una nota en un contacto la ve quien
ve el contacto. La comprobación no ejecuta los triggers `beforeFind` y `afterFind`: es un permiso, no una lectura.
El código está en `zenith-backend/src/traits/rest/record-access.ts`.

Siguen siendo `master`, y por qué:

| Pieza                                                                                                                                                                             | Por qué                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shell`, `runner`, `secrets`, `edge` (`/edge/deploy`), `ratelimit`, `schema`, `migration`                                                                                         | Administración e infraestructura. No se abren nunca                                                                                                                                                                                                                                                                                                                                        |
| `observability` (`/metrics`, `/zen/logs`), `features`, `cells`, `hooks`, `marketplace`, `cache`, `queue`, `federation`, `tenant`, `webhooks`, `compliance`, `segmentation` y GDPR | Lo mismo: operan el servidor o leen datos de todos                                                                                                                                                                                                                                                                                                                                         |
| `notifications` (`POST /zen/notifications`)                                                                                                                                       | Un usuario podría mandar a cualquiera un aviso que parece del sistema                                                                                                                                                                                                                                                                                                                      |
| `agents` (`/run`, `GET /zen/agents`), `agentOrchestrator`, `ai`                                                                                                                   | Las herramientas de los agentes leen con el acceso del servidor, y cada llamada al modelo cuesta; no hay cuota por usuario                                                                                                                                                                                                                                                                 |
| `erp` (todo salvo leer órdenes y facturas)                                                                                                                                        | Productos, inventario, crear y cambiar órdenes y facturas, cumplir una orden (descuenta stock) y empleados (salarios) actúan con la autoridad de la empresa, no de un usuario. El catálogo lleva el precio de coste; el público es el de la tienda ([Tienda](./15-tienda.md))                                                                                                              |
| `crm` (las funciones `crm_qualifyLead`, `crm_convertLeadToDeal` y `crm_pipelineSummary` por `/functions`)                                                                         | No declaran validador, así que son de la master key; para un usuario están las rutas de `/zen/crm`                                                                                                                                                                                                                                                                                         |
| `calendarSync` (`POST /zen/calendar/slots/:objectId/book`)                                                                                                                        | Reservar crea un evento en el calendario de otro con un email que nadie verifica. Una reserva pública pide antes límites y verificación                                                                                                                                                                                                                                                    |
| `automation`                                                                                                                                                                      | Una regla ejecuta acciones con el acceso del servidor: cambia registros de cualquier clase, avisa a cualquier usuario, llama a webhooks y lanza agentes. Abrirla a usuarios exigiría ejecutar cada acción con los permisos de quien escribió la regla                                                                                                                                      |
| `blogForum` (`POST` y `PUT /zen/forum/categories`, `/zen/blog/premium/grants`) y la moderación                                                                                    | Crear y editar categorías, marcar un post como premium, dar o quitar el acceso premium, fijar o cerrar un hilo y tocar lo de otros es moderación                                                                                                                                                                                                                                           |
| `csv` (`POST /zen/csv/import/:className`)                                                                                                                                         | Escribe filas en bloque con `db.create`, sin los controles por objeto del CRUD (CLP `create`, ACL por defecto, validación de tipos, `beforeSave`). Decidí no abrirla fila a fila por el CRUD: un CSV trae texto sin tipos que habría que convertir por campo del esquema, y no dice el ACL de cada fila. Quien necesite cargar registros como usuario tiene `/batch`, que pasa por el CRUD |
| `push` (`/push`), `billing`, `events`, `crypto`, `vectordb`, `timeseries`, `iot`, `web3`, `sframe` (salas SFrame), `mediastream` (salvo `/media/:roomId`)                         | Mandan, cobran o firman en nombre del servidor, o no tienen un dueño por dato. No los he revisado uno a uno más allá de eso                                                                                                                                                                                                                                                                |

### Registros de negocio con ACL

Los registros del CRM, del ERP, del calendario y del correo no pasan por `/classes`, pero usan el mismo ACL de Parse.
Lo escribe el servidor al crear; el código común está en `zenith-backend/src/traits/rest/owned-records.ts`.

- **Por defecto, solo el dueño.** Un usuario crea con `{ "<su id>": { "read": true, "write": true } }`. Puede mandar
  un `ACL` con más usuarios y roles (`role:ventas`); el servidor le añade siempre su propia entrada. `*` es un error
  123: un registro de negocio no se publica para todos.
- **Compartido con un workspace** (`workspaceId`): lo leen sus miembros activos y lo cambian los `admin` y `member`;
  un `guest` solo lee. Un usuario comparte solo con un workspace donde es `admin` o `member`; otro es un 404.
- **Solo el dueño** cambia el `ACL`, el `workspaceId` y el dueño. Los demás que pueden escribir cambian el resto.
- **Sin ACL, solo la master key.** En `/classes` un objeto sin ACL es público, como en Parse. Aquí no, porque estas
  piezas guardaban sus registros sin ACL antes de abrirse y ninguno debe quedar a la vista de todos.
- **Las listas filtran en la consulta**, así que `limit`, `skip` y `count` cuentan solo lo legible. `where` y `order`
  siguen las reglas de `/classes`; `$inQuery` y `$notInQuery` no se aceptan.
- **La master key** fija el dueño con `ownerId` (en vez de un puntero `owner`) y un lead con `contactId` (en vez de
  un puntero `contact`); sin `ACL`, el registro es de ese dueño. Sus escrituras también pasan la lista de campos.

Para que los registros de antes no desaparezcan para sus dueños, cada pieza registra una migración que les da el ACL
de su dueño. Solo toca registros sin `ACL`, con una escritura condicional, así que se puede repetir; lo que escribe
lleva `_aclMigrated: true` y `zen migrate rollback` quita solo eso. Un registro sin dueño reconocible se queda como
estaba, solo para la master key.

| Migración                | Clases                                                             | Dueño                                               |
| ------------------------ | ------------------------------------------------------------------ | --------------------------------------------------- |
| `crm_001_owner_acl`      | `Contact`, `Lead`, `Deal`, `Account`, `Activity`                   | `owner` (lectura y escritura)                       |
| `erp_002_customer_acl`   | `ErpOrder`, `Invoice`                                              | `customer` y, en órdenes, `supplier` (solo lectura) |
| `calendar_001_owner_acl` | `CalendarChannel`; `CalendarEvent` y `CalendarSlot` desde su canal | `createdBy` del canal                               |
| `email_001_owner_acl`    | `EmailChannel`; `MessageThread` y `EmailMessage` desde su canal    | `createdBy` del canal                               |

El dueño se lee de un puntero, de un id o del `_p_<campo>: "_User$<id>"` de Parse Server. Las migraciones están
probadas en memoria (`tests/unit/owned-records-migration.test.ts`) y la del CRM contra MongoDB
(`tests/integration/business-owned-records.test.ts`).

Lo que no comprobé: los adaptadores de calendario y correo son de terceros y se conectan con lo que hay en el canal.
Al escribir se comprueba que `imapHost` y `smtpHost` resuelven a direcciones públicas, pero el DNS puede cambiar antes
de que el adaptador conecte; un adaptador que lee una URL del canal (un feed iCal) tiene que usar `safeFetch`.

## Credenciales

| Cabecera                                            | Qué lleva                                                                                                                        |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `X-Parse-Application-Id` (o `Zen-Application-Id`)   | El `appId`. Siempre                                                                                                              |
| `X-Parse-Session-Token` (o `Zen-Session-Token`)     | Token de sesión `r:…`                                                                                                            |
| `Authorization: Bearer <valor>`                     | Un token de sesión, un token de acceso de engine-auth o una API key                                                              |
| `X-API-Key`, `Zen-API-Key` o `X-Parse-REST-API-Key` | Una API key                                                                                                                      |
| `X-Parse-Master-Key` (o `Zen-Master-Key`)           | La master key. Fuera de localhost se rechaza y se avisa en el log                                                                |
| `Zen-Internal-Token`                                | Un JWT firmado con la clave de la app: acceso master por red, de vida corta ([abajo](#acceso-master-por-red-zen-internal-token)) |

Si una petición se autentica con una API key, la master key que traiga no se tiene en cuenta.

Una API key que viene y no vale (desconocida, con el secreto mal, revocada, caducada, fuera de su lista de IP o de
otra app) es un 401 con el código 212, aunque la petición traiga además una sesión válida o la master key: quien la
manda quería usarla, y tiene que enterarse de que falla. Antes se descartaba en silencio y la petición seguía como
el usuario de la sesión. El rechazo queda en la auditoría (`key.rejected`, con el motivo). Solo cuenta como API key
lo que tiene su forma (`sk_…`, `pk_…`, `rk_…`): la REST API key que mandan los SDK de Parse en
`X-Parse-REST-API-Key` no es una key de Zenith y se ignora, como siempre.

## API keys

Se gestionan con `zen api-keys` o con `/zen/api-keys`, solo con la master key: ninguna API key puede crear, rotar
ni revocar otra, tampoco una `*` ([ADR-015](../investigations/adr/15-api-key-access-policy.md)).

```bash
zen api-keys create --name ci --env test --allowed-ips 203.0.113.10
zen api-keys create --name lectura --prefix pk --scopes "data:read"
zen api-keys create --name deploy --scopes "*" --allowed-ips 203.0.113.10 --expires 30d
zen api-keys list
zen api-keys rotate --id <keyId> --grace 24h
zen api-keys revoke --id <keyId> --reason "filtrada"
```

La key completa solo se muestra al crearla.

Con `databaseURI` de MongoDB (`mongodb://` o `mongodb+srv://`), las keys se guardan en la base de datos y las
comparten todas las instancias. Con cualquier otra base de datos viven en la memoria del proceso y se pierden al
reiniciar; el servidor lo avisa en el log.

### La key de arranque

Fuera del modo producción, si la app no tiene ninguna key activa, el servidor crea una al arrancar y la imprime en
la salida estándar, una sola vez: `sk_live_…`, scope `*`, caduca en 24 horas y solo vale desde `127.0.0.1` y `::1`.
Sirve para empezar sin la master key; después se crea una key propia y se revoca esta. En modo producción
(`--mode=production` o `ZENITH_MODE=production`) no se crea: el servidor avisa en el log y las keys se crean con
`zen api-keys create`.

### Tipos

| Prefijo | Para                  | Scopes por defecto                                                                                                                                                                                       | Peticiones por minuto |
| ------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `sk_`   | Backends de confianza | `data:read`, `data:write`, `data:create`, `data:delete`, `users:read`, `users:write`, `files:read`, `files:write`, `files:delete`, `functions:invoke`, `functions:deploy`, `push:send`, `analytics:read` | 1000                  |
| `pk_`   | Clientes públicos     | `data:read`, `users:read`, `files:read`, `analytics:read`                                                                                                                                                | 6000                  |
| `rk_`   | Un uso concreto       | `analytics:read`                                                                                                                                                                                         | 60                    |

`--rpm` cambia el límite de una key. `--env live|test` marca el entorno en el propio prefijo (`sk_live_…`).

### Scopes

- `recurso:acción` concede una operación; `recurso:*`, todas las de ese recurso; `*`, todo.
- Una ruta `user` solo acepta API keys si declara un scope. Si no lo declara, las rechaza.
- `--scopes` sustituye los scopes por defecto del tipo. Lo que dice la tabla de arriba (una `pk_` solo lee) vale
  para una key creada sin `--scopes`.
- En el CRUD: leer pide `data:read`; crear, `data:create`; modificar o incrementar, `data:write`; borrar,
  `data:delete`. `/batch` comprueba cada suboperación.
- `users:read` y `users:write` no abren nada hoy: el CRUD los pide para `_User`, pero las clases que empiezan por
  `_` solo admiten la master key, así que una key sin `*` recibe 403 de todos modos. Tampoco hay una ruta para que
  un usuario edite su propio perfil: `PUT /users/:id` se reescribe a `/classes/_User/:id`, que es `master`.
- Una función de Cloud Code con `requireUser: true` acepta una API key con `functions:invoke`. Una función que pide
  roles (`requireAnyUserRoles`, `requireAllUserRoles`) no acepta nunca una API key sin sesión: la key representa a
  un servicio, no a un usuario con roles.

### Lista de IP (`allowedIps`)

- Cualquier key puede llevarla: hasta 100 direcciones IPv4 o IPv6, o rangos CIDR.
- Fuera de la lista, la key se rechaza con 401 y el intento queda en la auditoría
  (`key.rejected`, `reason: ip_not_allowed`).
- La IP es la del socket. `X-Forwarded-For` solo cuenta si el socket es un proxy declarado en `trustedProxies`, y
  entonces la IP del cliente es la última de la lista que no sea uno de esos proxies. Una IP reenviada nunca cuenta
  como local, así que una cabecera no abre la master key.

### Keys `*`

Una key con scope `*` equivale a la master key, así que le exijo lo mismo que a ella:

- solo puede ser `sk_`;
- `--allowed-ips` es obligatoria y no admite `0.0.0.0/0` ni `::/0`;
- caduca en 90 días como máximo; se renueva rotándola.

Un despliegue sin IP fija (autoescalado, serverless) no puede usar keys `*`: usa keys con scopes concretos o sale
por una IP fija.

### Rotación

La key nueva conserva los scopes, la lista de IP y la duración de la anterior. La anterior sigue valiendo durante
el periodo de gracia: 24 h por defecto y 30 días como máximo.

## Acceso master por red: `Zen-Internal-Token`

La master key estática solo vale desde localhost. Un servicio propio que llama desde otra máquina (otro nodo, un
job, un hook de despliegue) entra con `Zen-Internal-Token`: un JWT firmado con la clave RSA de la app. Se acepta solo
si cumple todo esto:

- cabecera `alg: "RS256"`; cualquier otro algoritmo (`none`, `HS256`…) se rechaza sin mirar la firma;
- firma válida con la clave pública de la app;
- `sub` (quién llama: el nombre del nodo o del servicio), `iat` y `exp`;
- `exp - iat` de 5 minutos como máximo, con 30 s de margen de reloj;
- `aud`, si viene, igual al `appId`.

Un token que viene y no cumple es un 401, nunca una petición anónima. Cada token, aceptado o no, deja una línea de
auditoría (`event.dataset: zenith.internal_token`, con `sub` o el motivo del rechazo) y cuenta en la métrica
`zenith_internal_token_total{outcome="accepted"|"rejected"}`.

### Dónde vive la clave

El arranque genera el par RSA la primera vez y lo guarda:

| Entorno               | Dónde                                          | `Zen-Internal-Token`                                  |
| --------------------- | ---------------------------------------------- | ----------------------------------------------------- |
| Con `VAULT_ADDR`      | Vault, `zenith/<appId>/jwt-keys`               | Activo                                                |
| Desarrollo, sin Vault | MongoDB, `_GlobalConfig`, documento `jwt_keys` | Activo                                                |
| Producción, sin Vault | MongoDB                                        | Apagado, salvo `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo` |

En producción sin Vault lo apago porque la clave privada estaría en la base de datos, junto a los datos: quien
pueda leerla (una copia de seguridad, una réplica de lectura, un usuario de informes) podría firmar tokens master.
Leer la base se convertiría en acceso master. Si lo aceptas, `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo` lo enciende; el
arranque deja escrito en el log cuál de los tres casos aplica.

### Cómo se firma uno

Desde el propio servidor, con el engine que devuelve `createZenithApp`:

```ts
const token = engine.mintInternalToken!({ sub: "billing-job", ttlSec: 60 });
```

Desde otro servicio que lee la clave privada de Vault:

```ts
import { signInternalToken } from "@zuccadev-labs/zenith";

const token = signInternalToken(privateKeyPem, { sub: "billing-job", appId: "miapp", ttlSec: 60 });
await fetch("https://api.example.com/schemas", {
  headers: { "X-Parse-Application-Id": "miapp", "Zen-Internal-Token": token },
});
```

`ttlSec` vale 60 por defecto y no puede pasar de 300. Firma un token por llamada o por lote corto; no lo guardes.

## Límites de peticiones

| Límite                                    | Cuánto                                     | Respuesta al pasarlo |
| ----------------------------------------- | ------------------------------------------ | -------------------- |
| Por IP, en `/login` y `POST /users`       | 10 por minuto                              | 429, código 155      |
| Por IP, en el resto de rutas, sin API key | 100 por minuto                             | 429, código 155      |
| Por API key                               | El de su tipo, o `--rpm` (0 es sin límite) | 429, código 155      |

La master key y `Zen-Internal-Token` no tienen límite.

Una petición con una API key válida se cuenta en el límite de su key, no en el de su IP: una key de 1000 por minuto
llega a 1000 desde una sola máquina. La excepción son `/login` y `POST /users`, que siguen contando por IP también
con key, porque una `pk_` va dentro de cada cliente y no debe levantar la protección contra fuerza bruta.

Los contadores van por ventanas fijas de un minuto. Una ventana fija deja pasar hasta el doble justo en el cambio de
minuto; lo acepto, porque estos límites están contra el abuso, no para facturar.

### Dónde se cuenta: `rateLimit.store`

| `rateLimit.store` | Dónde                                                      | Cuándo                                                                                                                  |
| ----------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `memory`          | En la memoria del proceso                                  | Por defecto fuera del modo producción. Con N réplicas, el límite real es N veces el configurado                         |
| `mongo`           | En la colección `_RateLimit` de la base de datos de la app | Por defecto en modo producción (`--mode=production` o `ZENITH_MODE=production`). Todas las réplicas comparten la cuenta |

```ts
rateLimit: { store: "mongo" },
```

`ZENITH_RATE_LIMIT_STORE=memory|mongo` manda sobre la configuración. Con `mongo`, cada ventana es un documento que
se incrementa con `$inc` atómico y que un índice TTL borra al acabar el minuto; no hace falta Redis.

Si MongoDB falla o tarda más de un segundo en contestar, la petición se cuenta en la memoria del proceso y el log
avisa, como mucho una vez por minuto. Lo decidí así (abrir, no cerrar) porque un limitador no debe tumbar la API:
mientras la base no contesta, el límite vuelve a ser por réplica, que es lo mismo que `memory`.

No hay cabeceras `X-RateLimit-*` en las respuestas normales, ni planes con límites distintos. `GET` y
`DELETE /ratelimit/:key` (master) leen y reinician la cuenta del minuto de una clave: `api:<ip>`, `auth:<ip>` o
`key:<id>`.

## Errores

| Respuesta | Cuándo                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401       | Credencial ausente, inválida, caducada, revocada o fuera de su lista de IP (una API key rechazada da 401 aunque venga con una sesión válida); un `Zen-Internal-Token` que no cumple o con el acceso por red apagado |
| 403       | Credencial válida sin el scope de la ruta; una `pk_` que intenta escribir; una API key en `/zen/api-keys`                                                                                                           |
| 429       | Límite por IP o límite de la API key                                                                                                                                                                                |

## Ver también

- [Usuarios y sesiones](./02-usuarios-y-sesiones.md).
- [ADR-015](../investigations/adr/15-api-key-access-policy.md) y
  [ADR-016](../investigations/adr/16-shared-crypto-and-single-api-keys.md): las decisiones y sus fuentes.
- Código: `zenith-backend/src/security/api-keys/`.
