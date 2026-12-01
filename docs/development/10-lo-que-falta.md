---
description: "Lo que falta o falla en Zenith, ordenado por prioridad, y el archivo de lo que ya se resolvió."
tipo: referencia
---

# ¿Qué falta o falla, y con qué prioridad?

Lo de arriba es lo que más me importa arreglar: fallos de seguridad y cosas que se anuncian y no funcionan. Debajo
va lo pendiente por área y, al final, el archivo de lo resuelto, con su fecha. La última revisión completa la hice
el 2026-12-01.

## Prioridad alta

Nada abierto. Lo último que hubo aquí (LiveQuery entre réplicas y desde `Zen.DB`, los oyentes de los canales y
compartir archivos) está en el archivo, con fecha 2026-12-01.

## Acceso de usuarios

### Abrir las rutas de negocio a usuarios

Desde que se deniega por defecto, solo son públicas la salud, la documentación y las rutas Parse de usuarios.
**El CRUD `/classes` y `/batch` ya están abiertos a usuarios** ([ADR-014](../investigations/adr/14-classes-for-users.md)). Todo lo demás sigue exigiendo la master
key hasta revisarlo trait por trait:
- **Ya resuelto en el router:** `ctx.user` y `ctx.master` llegan a todos los handlers (antes nadie los rellenaba).
- **Pendiente en cada handler:**
  - que compruebe los permisos de cada objeto;
  - que no lea datos internos sin ACL.

Siguientes, por prioridad para los clientes Parse: las funciones Cloud (`/functions/*`) y LiveQuery. LiveQuery
debe filtrar cada evento por ACL, como ya hace el CRUD.

No deben abrirse nunca a usuarios: `/shell/*`, `/runner/*`, `/secrets/*`, `/edge/deploy`, `/ratelimit/*`,
`/schemas` y `/migrations`.

### Las rutas `/roles` del trait `acl` no se alcanzan

El router reescribe `/roles` a `/classes/_Role` (`src/core/router.ts`) antes de buscar la ruta, así que
`GET/POST /roles` y `/roles/:roleName/users/:userId` de `src/traits/security/acl.trait.ts` nunca se ejecutan. Hay
que quitarlas o cambiar su prefijo.

### El límite por IP también limita a las API keys

El límite global por IP (100 peticiones por minuto, `src/core/pipeline.ts`) se aplica también a las peticiones con
API key, así que un límite por key mayor que 100 no se alcanza desde una sola IP. Además, los dos limitadores
cuentan en memoria de cada proceso: con varias réplicas, el límite real se multiplica por el número de réplicas.

### Una API key inválida junto a una sesión válida se ignora

Si la key se rechaza pero la sesión es buena, la petición sigue como ese usuario: la key rechazada no deja rastro
en el contexto ni es un error. Debería responder 401, o al menos quedar en la auditoría.

### Los clientes no pueden registrar su instalación

`/installations` es un alias de `/classes/_Installation`, y toda clase que empieza por `_` es solo master en el
CRUD. Un SDK de Parse crea su propia instalación desde el dispositivo, y `/push` toma ahora sus destinos de
`_Installation`, así que hoy solo el servidor (master) puede dar de alta dispositivos. Abrirlo necesita decidir qué
campos puede escribir un cliente (`deviceToken`, `channels`) y que cada instalación solo la cambie quien la creó.

### Sesiones de agentes para usuarios

Las rutas de sesiones son solo para la master key. Antes de abrirlas a usuarios hay que comprobar que la sesión
(`ADKSession.userId`) es del usuario.

## Autenticación

### `linkWith` y `verifyEmail` del SDK no pueden funcionar

`ZenithUser.verifyEmail` llama a una ruta que el servidor no tiene, y `linkWith` registra con `authData`, que el
registro de engine-auth no acepta (400, código 201). O se implementan en el servidor, o se retiran del SDK.

### Lo que espera a engine-auth

- recuperación de contraseña y verificación de correo: hoy responden 501;
- MFA (TOTP y passkeys).

### Errores de engine-auth que salen con el código equivocado

- En `/users/me`, si `auth.verify` de zutool lanza un `ZutoolError`, `#check` no lo captura y la respuesta es 500.
- El cliente de celld (`src/traits/cells/celld.ts`) tiene un timeout fijo de 30 s, acepta mandar su token por
  `http` sin TLS y convierte los errores de red en 400 `bad_request` en lugar de 502/503.

### ScyllaDB y las sesiones

Las sesiones necesitan `updateIf` para el lease del refresh. Sobre Scylla, configurar `engineAuth` hace fallar el
arranque con un error claro.

## Cloud Code

### Triggers que se registran y no se ejecutan

`onLiveQueryEvent`, los de media `beforePublish` y `onStreamEvent`, y `beforePasswordResetRequest`
(el reseteo de contraseña aún responde 501). Se registran, pero ningún trait los lee. Ahora registrarlos avisa una
vez en el log en vez de fallar en silencio.

### `response.error()` en las funciones Cloud lanza `TypeError`

Una función Cloud recibe como segundo argumento una función suelta `(code, message)` que lanza el error
(`src/traits/cloud/cloudcode.trait.ts`). El código escrito para Parse llama a `response.error(...)`, y eso lanza
`TypeError` porque la función no tiene `error`. Hay que pasar un objeto con `error` (y `success`), o documentar la
forma actual.

### El tipo de las funciones Cloud no declara el segundo argumento

En ejecución, un handler recibe `(req, fail)`, donde `fail(code, message)` lanza. `CloudFunctionHandler` en
`src/core/cloud.ts` solo declara `req`, así que un handler de dos parámetros no pasa `deno check`. Y `ZenithError`
no se exporta del paquete: el código tipado tiene que lanzar `Object.assign(new Error(msg), { code })`.

### Rutas `express` que nadie sirve

`CloudCodeTrait.express.get/post/put/delete` guarda las rutas en un mapa que ningún componente lee, así que nunca se
montan. Las rutas propias que sí se sirven son las de `Zen.API.defineRoute` (`core/cloud.ts`). Hay que unificar
ambas o retirar `express`. Su envoltorio ya espera al handler; antes, un handler `async` respondía `{}`.

### Revisar los plugins que usan `defineSchema`

`Zen.Cloud.defineSchema()` ya funciona: `Zen.DB.insert()` aplica valores por defecto y exige los campos requeridos. Antes no hacía nada, así que hay que revisar los inserts de CRM y ERP. Solo se valida al insertar, no al actualizar.

### Conectar `defineSchema` con `SchemaManagementTrait`

Cada uno tiene su propio registro de clases. Hay que unificarlos para que las clases de los plugins aparezcan en las rutas de esquemas.

## Celdas

### `consume` no está en `Zen.Cells`

`engine.cells.consume()` registra el consumidor de una cola (`src/traits/cells/api.ts`), pero `Zen.Cells`
(`src/traits/cells/registry.ts`) no lo expone: solo se puede llamar con el motor en la mano.

### Proveedor celld en producción

Solo se ha probado con `celld dev`, un nodo con almacén local (`tests/unit/cells-celld.test.ts`). Falta
`celld deploy` contra un bucket real, una flota de dos o más nodos, el *failover* y el TLS del *ingress*. Hasta
entonces se activa con `cells.celld.experimental: true`.

### Service bindings de vuelta a Zenith

En celld, una celda no ve la IA, `db` ni las herramientas de Zenith. `AgentSessionCell` necesita un
`AGENT_RUNTIME` que llame a Zenith por HTTP.

### Bindings que faltan

R2 sobre `storage`, Workflows y Cron sobre alarmas, D1, WebSockets hibernables y facets. En celld no hay KV ni
Queue cableados.

### Pasar a celdas

`realtime` (salas), `ratelimit`, `workflow` y `ZenithAgentOrchestrator` (que `runAgent` acepte `sessionId`).

### Cuotas y métricas por celda

Faltan cuotas de CPU y de peticiones por celda, y contadores de celdas en `observability`.

## Facturación

### `features.saas` usa un Stripe simulado

`src/adapters/billing/stripe.adapter.ts` no habla con Stripe: `verifyWebhookSignature` da por buena cualquier
firma de más de 5 caracteres y los identificadores son inventados. Hoy nada lo llama. Además, `POST /billing/webhook`
no declara acceso, así que exige la master key y Stripe no podría entregar sus eventos. Antes de activar
`features.saas` hace falta el cliente real, la verificación de la firma con el secreto del webhook y la ruta
pública.

## Observabilidad

### `/ready` no comprueba nada

`ready()` de `src/traits/observability/observability.trait.ts` pone `database` y `cache` a `"ok"` sin consultar
nada, así que `/ready` responde 200 aunque la base esté caída. Tiene que hacer una consulta real a cada una.

## Plugin de e-commerce

### Migrar carritos y órdenes a `ownerId`

Los documentos anteriores no tienen `ownerId`. Hasta migrarlos, solo la Master Key accede a los carritos con usuario, y sus dueños no ven esas órdenes. Hay que copiar el id del puntero `user` a `ownerId` en `Cart` y `Order`.

### `sessionId` de invitados

El `sessionId` funciona como secreto del carrito y debe tener al menos 16 caracteres. Los clientes y SDK deben generarlo al azar con `crypto.randomUUID()` y mandarlo en cada llamada.

### Cargar las reglas por país

`store_setCountryRule` guarda impuesto, moneda y envío de cada país o subdivisión. No hay tasas por defecto: sin una regla activa para el destino, el checkout se rechaza. Hay que cargar las tasas reales de cada país donde se venda.

### Conversión de moneda

El carrito usa una sola moneda y debe coincidir con la de la regla del destino. No hay conversión.

### Compatibilidad con ScyllaDB

`ScyllaAdapter` no implementa `updateIf`, así que el checkout no funciona sobre ese motor: falla con un error claro en lugar de arriesgar una sobreventa.

## Herramientas

### El nombre de la base ignora el de la URI

`createMongoAdapter(mongoClient.db(config.appId))` usa el `appId` como nombre de la base y descarta la ruta de
`databaseURI`. Con el `.env` de `zen init` coinciden, porque la ruta es el `appId`; con otra URI, los datos van a una
base distinta de la que dice la URI.

### Plugins en el binario de `zen compile`

El binario enlaza `plugins/` de forma estática, y el cargador de plugins también importa `./plugins` del disco al
arrancar. No lo he probado, pero leído así un plugin se cargaría dos veces si la carpeta está junto al binario.

### `zen plugin sign` pide siempre la clave pública

Aunque la clave privada llegue por `--key` o `ZENITH_PLUGIN_KEY`, el comando busca `~/.zenith/keys/<autor>.pub`
y falla sin ella.

### En desarrollo, un plugin alterado solo se salta

Si el hash de un plugin no coincide con `plugins.lock.json`, en desarrollo se avisa y se salta el plugin; solo
`ZENITH_STRICT_PLUGINS=true` detiene el arranque. En producción siempre lo detiene.

### `zenith-backend/scripts/zen.ts`: un segundo `zen` antiguo

Usa puerto 3000 y las opciones `--app-id`, `--port` y `--target-dir`, distintas del CLI real (`zenith-cli`). Lo usan
las tareas `dev`, `compile` y `build` de `zenith-backend/deno.json` para el arranque multi-app. Hay más tareas
rotas: `lab:up` y `lab:down` apuntan a `lab-infra/docker-compose.yml` (el real está en
`lab-infra/docker/docker-compose.yml`) y `verify` llama a `coverage:check`, que no existe.

### Descubrir los traits con `barrits build`

`generateOpenApiFromState` delega ya en barrits (ver [OpenAPI](./03-openapi.md)). Queda pendiente,
por separado, pegar los JSDoc a los `export` y corregir `barrits.config.ts`, para que `barrits build` describa
los traits de Zenith (IoC, inspección). Esto no hace falta para la OpenAPI.

## Laboratorio e infraestructura

### Laboratorio

Se recrea desde cero; no hay datos que migrar. El procedimiento, los requisitos de cómputo y las correcciones
probadas están en [Laboratorio](./07-laboratorio.md).

Pendiente:
- **Credenciales MQTT de los dispositivos.** EMQX ya no acepta conexiones anónimas, así que cada dispositivo
  necesita usuario y contraseña en EMQX. Lo correcto es que EMQX le pregunte a Zenith por HTTP
  (`deviceId`/`deviceToken` contra `deviceTokenHash` del trait IoT); esa ruta aún no existe.
- **Recursos de la VM:** se recomiendan 6 vCPU, 16 GB y 100 GB de disco (hoy 4, 12 y 60).

### El chart con la configuración de producción

desplegar `values-prod.yaml` completo, con ingress-nginx, Vault y cert-manager, en un clúster de
prueba.

### Imágenes fijadas solo por etiqueta

Las imágenes base del Dockerfile (`denoland/deno:2.9.8`, `debian:13-slim`) y las de las herramientas del CI que
corren con `docker run` están fijadas por etiqueta, sin digest (salvo gitleaks). Dependabot no actualiza las
imágenes de `docker run`: se suben a mano.

### Imagen por defecto del chart y módulo de Terraform

- El chart apunta por defecto a `ghcr.io/zuccadev-labs/zenith-backend`, donde ningún pipeline publica; la imagen
  está en el registro Zot (`k8s/helm/zenith/README.md`).
- El módulo de `infra/terraform` no se puede aplicar: no tiene archivos `.tf` en su raíz y el `source` de
  `envs/prod` apunta a una ruta que no existe (`infra/terraform/README.md`).

### Una ruta local en el historial de Git

El historial de este repositorio público contiene una ruta absoluta de la máquina de desarrollo (estaba en
`zenith-backend/tests/unit/engine-push.test.ts`). Quitarla exige reescribir el historial.

### Notas de la imagen Docker

- **Base de ejecución:** `debian:13-slim`. distroless no sirve porque `@node-rs/argon2` busca `/usr/bin/ldd`
  para elegir el binario de glibc.
- **Sistema de archivos de solo lectura:** montar `/data` con escritura y `/tmp` con escritura y `exec`; ahí se
  extraen y se cargan los addons nativos.
- **`apps.config.ts`:** trae por defecto las IP del laboratorio (Scylla en `192.168.14.50:53042`). En producción
  hay que pasar todas las URI por entorno.

### Antigüedad mínima de las dependencias

`deno.json` mantiene la protección de Deno (no instala versiones con menos de 24 h) para todo lo de terceros y
exime solo nuestros paquetes, `@zuccadev-labs/barrits` y `@zuccadev-labs/zutool-ffi`.

`deno.lock` está versionado desde el 2026-11-10. La imagen Docker instala con `deno install --frozen`, así que se
construye con las versiones exactas del lock y sus hashes, sin volver a resolverlas. La protección de 24 h solo se
aplica al añadir o actualizar una dependencia.

### Dependencias que no están en su última versión

El 2026-11-09 todo estaba en su última versión estable o LTS, con tres excepciones, forzadas por compatibilidad:
- **TypeScript 6.0.3 en el ejemplo de Vite:** typescript-eslint 8.74 solo admite `<6.1`. El SDK ya usa TypeScript 7.
- **`@solana/web3.js` 1.99:** la 3.x existe, pero el wallet-adapter exige `^1.99`.
- **Proxmox en Pulumi:** se usa `VmLegacy`, el recurso estable de la v8; `Vm` está marcado como experimental.

## Lo que falta en el análisis del CI

- **CodeQL.** Con el repositorio público su licencia ya lo permite; es el siguiente análisis que añadiría.

## Archivo: lo resuelto

Cada entrada conserva lo que encontré y cómo lo arreglé, con su fecha.

### LiveQuery entre réplicas, `Zen.DB`, canales y archivos compartidos (2026-12-01)

- **LiveQuery entre réplicas.** Los eventos viajan por `_LiveQueryEvent`, una colección *capped* de la base de la
  app que cada réplica lee con un cursor *tailable* (`traits/realtime/fanout.ts`). Se elige con
  `liveQuery.fanout` (`local` o `mongo`; `mongo` por defecto en producción) o `ZENITH_LIVEQUERY_FANOUT`. No hace falta
  Redis ni NATS. Lo prueban dos réplicas de la misma app contra MongoDB 9 en `realtime-e2e.test.ts`
  ([LiveQuery](../users/13-livequery.md)).
- **`Zen.DB` no funcionaba.** `ZenAppRegistry` no se llenaba en ningún sitio, así que toda llamada lanzaba «not
  initialized». Ahora `createZenithApp` registra el adaptador y LiveQuery de cada app, y las escrituras de `Zen.DB`
  generan eventos con el objeto de antes.
- **El ACL de `Zen.DB` miraba `_rperm`/`_wperm`,** campos que Zenith no guarda: con el registro arreglado, Cloud
  Code habría leído y escrito saltándose el ACL. Ahora usa la misma regla que `/classes` (`withReadAcl` y
  `aclAllows`, con los roles del usuario), y una consulta sin `where` ya no se salta el filtro.
- **Oyentes de los canales.** `RealtimeTrait.subscribe` quita su oyente del bus al darse de baja o al cerrarse el
  socket, no duplica una suscripción repetida y borra los canales vacíos.
- **Compartir archivos.** `PUT /zen/files/:filename/acl`: quien puede escribir el ACL de un `_File` (quien lo subió)
  lo sustituye, y los usuarios a los que da lectura piden su propia URL firmada
  ([Archivos](../users/03-archivos.md)).
- **Lo que el árbol no debe llevar.** `.gitignore` deja fuera los binarios de `zen compile` (`*.exe`,
  `zenith-backend/bin/`) y el estado local de las celdas (`.zenith/cells/`); las pruebas de integración guardan las
  celdas en un directorio temporal.

### LiveQuery, sala de medios, `Zen-Internal-Token`, archivos de usuarios y lo demás de prioridad alta (2026-11-30)

- **LiveQuery no tenía quien atendiera el WebSocket.** `mod.ts` buscaba `engine["realtime-pubsub"]`, que no
  existía, y en `zen dev` ni siquiera había ruta. Ahora `GET /livequery` (pieza `realtime`) habla el protocolo de
  LiveQuery de Parse por el mismo manejador que el resto de rutas, así que funciona en `zen dev`, en una app
  compilada y en la imagen. Para suscribirse hace falta sesión (o la master key en las cabeceras, solo desde
  localhost); las clases con `_` son de master, la clase tiene que existir y su CLP permitir `find`, y `where` pasa
  por las mismas comprobaciones que en `/classes`. Cada evento se comprueba otra vez contra el CLP y el ACL del
  objeto para quien está suscrito. Los eventos salen de `/classes` y `/batch`, y `enter`/`leave` se deciden con el
  objeto antes y después. Corren `beforeConnect`, `beforeSubscribe` y `afterLiveQueryEvent`. Lo fijan
  `tests/integration/livequery-ws.test.ts` y `realtime-e2e.test.ts`, que corre en el e2e del CI.
- **La sala de medios del SDK no tenía servidor.** `GET /media/:roomId` (pieza `mediaStream`) hace la señalización:
  el participante es el `objectId` del usuario con sesión, las ofertas, respuestas y candidatos solo llegan a su
  destinatario en la misma sala, y `beforeWatch` decide quién entra. Máximo 16 por sala. Lo fija
  `tests/integration/media-room-ws.test.ts`.
- **El SDK mandaba dos veces una suscripción hecha mientras conectaba.** Ya no.
- **`Zen-Internal-Token` no se aceptaba nunca.** La forma con opciones de `extractContext` descartaba la clave
  pública, así que ningún token pasaba. Ahora lo compruebo en `src/security/internal-token.ts`: algoritmo fijo
  RS256 (`none` y `HS256` se rechazan antes de mirar la firma), `sub`, `iat` y `exp` obligatorios, vida de 5
  minutos como máximo y `aud` igual al appId si viene. Un token que no cumple es un 401, nunca una petición
  anónima; cada uno deja una línea de auditoría y cuenta en `zenith_internal_token_total`, con la alerta
  `ZenithInternalTokenRejected`. La clave sigue en Vault o en MongoDB, pero en producción sin Vault el acceso queda
  apagado salvo `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo`, porque quien pudiera leer la base podría firmar tokens
  master. Se firman con `engine.mintInternalToken` o con `signInternalToken`.
- **Subir archivos desde el SDK de cliente.** `ZenithFile.save()` fallaba porque `POST /files/:filename` solo
  aceptaba la master key. Ahora sube un usuario con sesión, una API key con `files:write` o la master key; sin
  credenciales, solo si la app pone `files.allowAnonymous`. Los límites van en `files`: `maxBytes` (10 MiB, contado
  mientras llega el cuerpo, sin fiarme de `Content-Length`) y `allowedTypes` (imágenes, PDF, texto plano, audio y
  vídeo comunes; nada que un navegador muestre como página o ejecute, salvo que lo liste la app). Los primeros
  bytes tienen que coincidir con el tipo declarado. El nombre guardado lleva un prefijo aleatorio, como en Parse;
  la respuesta trae una URL firmada que vale una hora y el dueño la renueva. Borrar sigue siendo solo master. Lo
  fija `tests/integration/files-upload.test.ts`.
- **`zen logs` y `zen migrate` llamaban a rutas que no existían.** Ahora el logger estructurado del motor guarda
  sus últimas 1000 entradas en memoria y `GET /zen/logs` las sirve con filtros de nivel mínimo, `service`, `since`
  y `limit`; `GET /zen/logs/stream` las envía en directo como server-sent events. El trait de migraciones sirve
  `GET /zen/migrations/status`, `POST /zen/migrations/run` y `POST /zen/migrations/rollback`, todas solo master, y
  `zen dev` y `zen compile` registran en el motor los archivos de `migrations/`. Un intento fallido ya no cuenta
  como aplicado, y el arranque del monorepo ejecuta la migración inicial (llamaba a un `runPendingMigrations` que
  no existía).
- **`$inQuery` ejecutaba su subconsulta sin ACL ni CLP.** Ahora la resuelve el CRUD como quien pregunta: el CLP
  `find` y el ACL de lectura de la subclase, hasta 5 subconsultas y 1000 objetos por subconsulta (si pasa, 400 en
  vez de cortar la lista). El adaptador de Mongo ya no ejecuta subconsultas. `$inQuery` y `$notInQuery` quedan
  abiertos a usuarios en `/classes`.
- **`POST /zen/workspace/invitations/accept` tomaba `userId` del cuerpo.** Ahora el miembro es el usuario de la
  sesión; otro `userId` es 403. Solo la master key puede nombrar al miembro. La ruta sigue siendo solo master.
- **`zenith-cli/ai_harness.ts`** no lo usaba nada y sus herramientas eran simuladas. Lo quité.

### e2e de engine-auth, alertas de la app de ejemplo y Pages (2026-11-30)

- **El e2e de engine-auth fallaba al compilar zutool.** zutool toma `zutool-core`, `engine-kit` y `zutool-capture`
  de `zuccadev-labs/engines` (privado) como dependencia git, y el CI solo tenía la deploy key de zutool. Ahora hay
  una segunda deploy key de solo lectura, la de `engines` (secreto `ENGINES_DEPLOY_KEY`), que cargo usa por SSH
  solo para la URL de ese repositorio y con la clave de host publicada por GitHub. zutool se trae en un commit fijo
  (`ZUTOOL_REF` en `ci.yml`), así que un commit nuevo en zutool no cambia el CI de Zenith.
- **Tres alertas de Dependabot sobre `stream-json` 1.9.1** en la app de ejemplo. Llegaba por `jayson` 4, desde
  `@solana/web3.js`. `jayson` 5 ya no depende de `stream-json` y su cliente de navegador, el único que usa
  `@solana/web3.js`, tiene la misma API; `overrides` fija `jayson` en `^5.1.0`. `npm audit` queda en cero.
- **La alerta de secret scanning `whsec_…`** es el vector de prueba público de Standard Webhooks y solo está en el
  historial anterior a la reescritura; la cerré como «used in tests».
- **GitHub Pages** está activado con origen «GitHub Actions»: `pages.yml` publica al llegar a `main`.

### Límite por API key, IP detrás de un proxy, RustFS y push (2026-11-30)

- **Una API key que pasaba su límite no recibía 429.** La petición seguía como anónima y una ruta `user` respondía
  como si faltara la credencial. Ahora responde 429 con el código 155; lo fija una prueba en
  `tests/integration/pipeline-auth.test.ts`.
- **Detrás de un proxy de confianza, un cliente podía hacerse pasar por localhost.** Se tomaba la primera entrada de
  `X-Forwarded-For`, que escribe el cliente, así que `X-Forwarded-For: 127.0.0.1` abría la master key estática.
  Ahora se recorre desde la derecha saltando los proxies declarados, y una IP reenviada nunca cuenta como local. La
  prueba que afirmaba lo contrario está cambiada.
- **La imagen no podía configurar engine-auth ni `trustedProxies`.** `apps.config.ts` los lee ahora del entorno
  (`ENGINE_AUTH_*`, con prefijo `APP1_`/`APP2_` opcional, y `ZENITH_TRUSTED_PROXIES`); el chart los documenta.
- **Credenciales por defecto de RustFS.** Sin `RUSTFS_ACCESS_KEY` y `RUSTFS_SECRET_KEY`, en producción el cliente S3
  ya no usa `admin`/`admin`: no lleva credenciales fijas y el almacenamiento falla al usarse. En desarrollo sigue
  `admin`/`admin`, con un aviso. No bloquea el arranque porque `objectStorage` es una pieza del núcleo.
- **`/push` no entregaba nunca.** Los destinos salían de un mapa en memoria que solo llenaba una ruta inalcanzable
  (`/installations` se reescribe a `/classes/_Installation`). Ahora salen de `_Installation`, por canal o por `where`,
  con 16 envíos a la vez como máximo. La ruta muerta se quitó: una ruta menos con todas las piezas.
- **El `preStop` del chart dormía todo el periodo de gracia**, así que Zenith recibía SIGTERM con unos 2 s antes del
  SIGKILL. Ahora duerme `preStopSleepSeconds` (10).
- **La URL firmada de un archivo respondía 401.** `GET /zen/files/:filename/url` devolvía una URL sin Application
  ID, y el enlace no se abría sin cabeceras. Ahora lleva `&appId=<app>`.
- **El SDK de cliente guardaba la contraseña.** `ZenithUser.signUp()` la dejaba en el objeto y la escribía en
  `localStorage` con el usuario actual. Ya no.
- **El binario de un proyecto recién creado no arrancaba en producción.** Exigía `plugins.lock.json` aunque no
  hubiera plugins; ahora solo si la carpeta de plugins tiene archivos `.ts`/`.js`. Los mensajes nombran los comandos
  reales (`zen plugins-lock`, `zen plugin sign <file> --author=<id>`), y la pista de arranque de producción es un
  comando `zen api-keys` válido.
- **`Zen-Internal-Token` aceptaba tokens sin `exp`.** Ahora lo exige. El token sigue sin aceptarse en el servidor
  (ver [arriba](#zen-internal-token-no-se-acepta-nunca)).
- **Fachada de engine-auth:**
  - un refresco fallido borraba la sesión de Parse con cualquier error; ahora solo con `invalid_grant`, y con los
    demás la petición sigue como anónima;
  - el registro aceptaba nombres de campo que empiezan por `_` o contienen `$` o `.`; ahora responde 400 (código 105)
    antes de crear la cuenta;
  - sin JWKS todavía, una descarga fallida ya no se reintenta hasta pasados 30 s.

  `tests/unit/engine-auth-facade.test.ts` lo prueba sin el motor real.
- **`/swagger`** carga `swagger-ui-dist` 5.36.0 con hashes SRI y `persistAuthorization` en `false` (guardaba la
  clave en `localStorage`).
- **`/version`** devuelve la versión publicada (`src/version.ts`), sin la versión de Deno.
- **Las acciones `http` de los workflows** no filtraban el destino. Ahora pasan por `safeFetch`: solo https, sin
  destinos privados ni de metadatos, sin redirecciones y con timeout.
- **`zenith-backend/zen.config.ts`** no lo cargaba nada y traía una master key por defecto: borrado.
- **CI y publicación:** gitleaks y Semgrep montan el repositorio de solo lectura; Semgrep 1.187.0, zizmor 1.33.1,
  Checkov 3.4.11, `sbom-action` v0.24.4 y cosign v3.1.6. `release.yml` instala con `npm ci --ignore-scripts`,
  construye con `npm run build` explícito y publica con `--ignore-scripts`. Los paquetes npm tienen `.npmrc` con
  `min-release-age=1` y Dependabot espera un día.
- **La prueba de mTLS** (`tests/unit/mtls.test.ts`) vuelve a pasar.
- **Con un usuario con sesión, la API key del SDK no se comprobaba.** El SDK manda la sesión como
  `Authorization: Bearer`, y el servidor tomaba cualquier `Bearer` por una API key, así que ignoraba la de
  `X-API-Key` y auditaba cada petición como `key.rejected`. Ahora un `Bearer` solo cuenta como API key si empieza
  por `sk_`, `pk_` o `rk_`; lo fija una prueba en `tests/integration/pipeline-auth.test.ts`.
- **El modo producción se decidía de dos formas.** El cargador de plugins y Cloud Code solo miraban
  `--mode=production`; el resto también `ZENITH_MODE=production`. Ahora todo `mod.ts` usa las dos.
- **`zen deploy`.** El manifiesto de `k8s` usaba el puerto 3000, una sonda `/healthz` que no existe y no pasaba
  `ZENITH_APP_ID`; ahora usa el 1337, una sonda TCP y lee `ZENITH_APP_ID` del secret. Con `docker --push`, una
  subida fallida terminaba con ✅; ahora el comando falla. La ayuda de `zen generate` daba `localhost:3000` como URL
  por defecto; es `localhost:1337`.

### Lo que encontré el 2026-11-26 y no era un fallo

El adaptador de MongoDB sí actualiza `updatedAt`: `buildUpdatePayload` descarta el valor que llega y pone
`new Date()` en cada `update`. Lo había apuntado como pendiente, pero el código no lo hace. Falta una prueba que
lo fije.

### El CI corre en cada pull request (2026-11-19)

Antes de abrir el repositorio, GitHub no lanzaba las ejecuciones en el repositorio privado y `tools/ship.sh` las
lanzaba a mano. Con el repositorio público, `ci.yml` corre en cada push a `main` y en cada pull request, y las
atestaciones de GitHub, la firma *keyless* y los rulesets de `main` están activos
([Cadena de suministro](./05-cadena-de-suministro.md)).

### Publicación: hecha el 2026-11-19

Lo que preparé el 2026-11-10 y publiqué después ([Publicación](../package/README.md)):

Los paquetes pasaban `deno publish --dry-run` y `npm pack`, con licencia MIT:
- **Servidor:** `@zuccadev-labs/zenith` 0.1.0 (motor, con los subpaths `./openapi` y `./plugin-signing`) y
  `@zuccadev-labs/zenith-cli` 0.2.0 (`zen`), en JSR; `@zuccadev-labs/create-zenith` 0.1.0, en npm.
- **Cliente:** `@zuccadev-labs/zenith-client` 0.2.0, en npm. Antes se llamaba `@zuccadev-labs/zenith-sdk`; se
  renombró para que el nombre diga de qué lado está. El ejemplo de Vite lo importaba como `@zuccadev-labs/zenith`,
  el nombre del motor.

Orden de publicación: primero el motor, luego el CLI (depende de él) y por último `create-zenith`. `zen init`
escribe `jsr:@zuccadev-labs/zenith@^ENGINE_VERSION`; desde el monorepo enlaza el motor local (`ZENITH_ENGINE`
fuerza cualquiera de los dos). El CLI usa el motor local por `links` en su `deno.json`. Hay que publicar con
`--unstable-kv` en los comandos documentados, porque el motor abre Deno KV al componer.

### Errores de tipos (2026-11-10)

Las pruebas se ejecutan con `--no-check`, así que la verificación de tipos de la publicación encontró 14
errores. Varios eran fallos reales:
- **`grpc.callService`** hacía `new` sobre el módulo de grpc-js, así que fallaba siempre, e ignoraba el nombre del
  servicio. Ahora es una llamada unaria a `/<servicio>/<método>` con mensajes JSON.
- **El SSE de notificaciones** enviaba texto a `Response`. Deno exige bytes; ahora pasa por `TextEncoderStream`.
- **El cliente de Vault nunca se había subido a git.** La regla `**/secrets/` de `.gitignore` ignoraba
  `src/security/secrets/`, así que un clon no arrancaba. Ahora hay una excepción para esa carpeta.

### Errores de tipos del ejemplo y del CLI (2026-11-10)

El ejemplo de Vite (20) y el CLI (7) compilan sin errores. Quedan avisos de estilo de lint, que ya existían: 61 en
el ejemplo y unos 45 en el CLI, sobre todo `any`.

### Scopes de las API keys (2026-11-10)

Antes, `denied()` daba acceso `user` a cualquier API key válida, así que una `pk_` de solo lectura podía escribir.
Ahora se comprueba en dos capas:
- **Router:** una ruta `user` solo acepta API keys si declara `scope`. Sin `scope`, las rechaza (falla en cerrado).
- **CRUD:** cada operación comprueba su scope (`data:read`, `data:create`, `data:write` o `data:delete`; para
  `_User`, `users:read` o `users:write`). `/batch` comprueba cada suboperación, porque pasa por las mismas
  funciones. Las rutas del CRUD declaran `scope: "per-operation"`.

La OpenAPI documenta el scope en la `security` de cada operación. Una sesión con una key a la vez queda
limitada por la key. Pruebas: `tests/integration/api-key-scopes.test.ts` (verificada por mutación) y
`core-router`. No había keys emitidas en producción, así que el cambio no afectó a ningún cliente.

Las keys con scope `*` tienen su propia política ([ADR-015](../investigations/adr/15-api-key-access-policy.md)):
- solo `sk_`;
- `allowedIps` obligatoria;
- caducan en 90 días como máximo;
- no pueden gestionar keys.

Cualquier key puede llevar `allowedIps`. Pendiente, como en Stripe: políticas por ASN o país, aprobación de
acciones sensibles para keys de agentes y avisos activos de los intentos bloqueados.

### barrits y OpenAPI (análisis del 2026-11-10)

**El estándar de barrits** (guía `docs/users/ES/packages/ts_js/10-deno-baas-core.md`, ejemplo
`examples/example-deno-baas`) funciona así:
1. Cada endpoint es un trait con JSDoc pegado a su `export`: `@barrits-trait` y
   `@barrits-tags http:method=GET http:path=/api/x`, o la etiqueta `http-endpoint`.
2. `barrits build` genera `.barrits/build-manifest.json`.
3. `generateOpenApiSchema(manifest)` (`src/barrits/schema/openapi.ts`) produce la OpenAPI 3.1.

**Por qué no da el swagger completo de Zenith:**
- **Un trait, una operación.** Los traits de Zenith exponen listas de rutas: con las features por defecto,
  43 traits exponían 217 rutas de entonces (223 con `/health`, `/zen/api-keys` y las de metadatos). Solo el CRUD tiene 7.
- **Sin detalle.** No genera parámetros, `requestBody`, seguridad ni respuestas distintas de 200, y marca la API
  como `x-experimental`. Las 217 rutas de entonces de los traits de Zenith ya traen todo eso en `_openapi`.
- **Las rutas no están en el AST.** Se construyen dentro de `create()`, así que un análisis estático del código
  no las ve. Solo existen tras la composición.
- **Ni el ejemplo oficial usa el manifiesto real:** lo construye a mano («in a real BaaS, the manifest is
  generated at build time») e importa de `src/`, no del paquete.
- **El paquete no lo publica bien.** JSR 0.3.0 no exporta `./schema/openapi` ni `./ioc`. La guía los importa
  como `@zuccadev-labs/barrits/schema` y el README como `/schema/openapi`, y ninguna de las dos rutas existe en
  JSR. El ejemplo, además, tiene una errata: `@baritr-provides`.
- **Zenith no se descubre.** Los 68 bloques `@barrits-trait` están encima de los `import`, no pegados al
  `export`. `barrits.config.ts` usa `traitsDiscovery.conventions`, que no existe (la clave correcta es
  `discoveryRoots`). Sin carpeta `barrits/`, la CLI sube por las carpetas padre hasta dar con el repositorio de barrits.

**Hecho en barrits 0.3.1 (2026-11-10), como versión aditiva tras la 0.3.0 publicada:**
- un contrato de rutas por capacidad (`*routes` con `method`, `path`, `access`, `scope` y `_openapi`) y
  `generateOpenApiFromRoutes`, validado con el código real de Zenith (221 de 221 rutas de entonces por defecto y 265 de 265 con
  todas las features);
- `jsr.json` exporta `./schema/openapi`, `./ioc` y `./deno/cli`, y la documentación usa esas rutas;
- la errata `@baritr-provides` y los ejemplos rotos, corregidos.

### Dos sistemas de API keys (2026-11-11)

Queda uno solo: `/zen/api-keys` (`security/api-keys`). Se retiraron `/zen/apikeys` y la clase `ZenithApiKey` del
trait workspace. `ZenithAPIKey` del SDK usa ya `/zen/api-keys`, con la master key. El nombre `ZenithApiKey` sigue
reservado en `metadata`.

### Dos traits de webhooks que se solapaban (2026-11-11)

Queda `webhooks/webhook.manager.trait.ts`, completo según Standard Webhooks: outbox, reintentos, rotación,
reentrega, recuperación y SSRF. Se retiró `cloud/webhook.trait.ts`. El bus de eventos pasó al núcleo; antes,
con la configuración por defecto, ningún webhook se disparaba. Se añadieron los Cloud Code Hooks de Parse
(`/hooks`).

### La cola de trabajos no era duradera (2026-11-11)

`queue/job.queue.trait.ts` guarda los trabajos en `_Job` y los reparte entre instancias con el mismo
mecanismo que los webhooks (`core/outbox.ts`: `updateIf` con concesión). Un trabajo de una instancia que se
cae lo retoma otra al vencer la concesión. Tiene reintentos exponenciales, una cola de mensajes muertos con
`retry` y claves de idempotencia. Probado con MongoDB real: un trabajo encolado por una instancia lo procesa
otra arrancada después (`tests/integration/pieces-e2e.test.ts`).

### `beforeSave` no podía cambiar un objeto al actualizarlo (2026-11-11)

`updateObject` guarda también lo que cambia el trigger (`triggerChanges` en `crud.guard.ts`) y vuelve a
validar el resultado, como Parse Server. Probado con MongoDB real y un hook de `/hooks`; la prueba falla si se
quita el arreglo.

### Verificación de endpoints de webhooks (2026-11-11)

Implementada la extensión de Standard Webhooks: un endpoint nuevo empieza `unverified`, no recibe eventos y
`POST /zen/webhooks/:id/verify` le manda un desafío firmado. Pasa con `webhook-challenge-response` (coincide con el
vector de la especificación). Cambiar la URL lo vuelve a `unverified`. `ZENITH_WEBHOOKS_VERIFY=0` lo desactiva.

### URLs firmadas de `storage` (2026-11-11)

`GET /files/:objectId/:filename` (público) sirve el archivo solo con firma HMAC válida y sin caducar (tiempo
constante; máximo 7 días, como AWS SigV4). `GET /zen/files/:filename/url` (master) la genera, con el prefijo de
montaje (`X-Forwarded-Prefix`). De paso: nadie creaba el directorio de archivos y el error de escritura se tragaba,
así que cada subida perdía el contenido; y el contenido se guardaba con un id distinto del `objectId` del registro.
Probado con MongoDB y en el contenedor.

### `zenith-cli/deno.lock` (2026-11-11)

El lock refleja el grafo de las pruebas y los puntos de entrada; `deno test --frozen`, `deno check --frozen` y
`zen generate` con el motor local pasan con él congelado.

### `package-lock.json` ignorado (2026-11-11)

Ya se versiona. El SDK no compilaba desde cero (React era solo `peerDependency`); ahora también es
`devDependency` y `npm ci && tsc` pasa en limpio.

### Pruebas de mTLS y pin SPKI (2026-11-11)

Las 8 pruebas de `mtls.test.ts` no fallaban por el `openssl` del sistema (3.5.7 admite `-addext`): la prueba
pasaba `"-addext basicConstraints=…"` como un solo argumento. Al corregirlo apareció un fallo real en
`extractSpkiFromCertDer`: leía mal la longitud de `tbsCertificate` y nunca encontraba la clave, así que
`computeSpkiPin` fallaba con cualquier certificado. Además devolvía solo el contenido del SPKI, no la
estructura completa que hashea RFC 7469. Ahora el pin coincide con el de OpenSSL
(`x509 -pubkey | pkey -pubin -outform der | sha256`).

### El CI no se ejecutaba: reescrito el 2026-11-11

El workflow probaba una carpeta que no existe (`src/test/`), sin `--unstable-kv` ni Mongo, y con
`trivy-action@master` sin fijar. El nuevo (`ci.yml`, ver [Pruebas](./02-pruebas.md)) ejecuta lint (0 errores tras limpiar
40), typecheck, pruebas unitarias con lock congelado, integración contra MongoDB, CLI, SDK, build de la imagen y
Trivy. Que GitHub lance las ejecuciones en el repo privado depende de la organización (Settings → Actions y
facturación de minutos): no lo puedo cambiar con los permisos de este token.

### La imagen Docker no arrancaba (2026-11-11)

El binario de `deno compile` no incluía `apps.config.ts`; ahora va con `--include`. Además: actualizaciones de
seguridad de Debian en la imagen final (Trivy: 0 CRITICAL/HIGH con arreglo) y `ZENITH_FILES_DIR=/data/files`.
Probado arrancando el contenedor de solo lectura con MongoDB y ScyllaDB reales.

### La prueba del laboratorio completo (2026-11-11)

Estaba escrita antes de ADR-012/013 y no podía pasar. Ahora arranca engine-auth real y pasa 20/20 contra MongoDB,
ScyllaDB, RustFS, LuxDB y engine-auth locales (receta en [Pruebas](./02-pruebas.md)). Destapó:
- **`GET /sessions/me` (Parse Server) no existía.** Ya existe: devuelve la sesión en el formato de Parse, sin el
  refresh token sellado.
- **`loadCloudCode` no aceptaba URLs `file://`:** las daba por "no encontradas" y no cargaba el código cloud.
- **`GET /login` con la contraseña en la URL:** Parse lo admite y Zenith responde 405 a propósito. Las credenciales
  en una URL acaban en logs de proxies y servidores; solo `POST /login`.
- **`/functions/:name` se abre por función (hecho el 2026-11-11).** Con el validador de Parse (`requireUser`, roles,
  `fields`) o `public: true`; sin validador sigue siendo solo master ([ADR-013](../investigations/adr/13-composition-and-access.md)). Ver
  [Webhooks y Cloud Code Hooks](../users/06-webhooks-y-hooks.md).

### Validadores y triggers de `Zen.Cloud` (2026-11-11)

Revisando `/functions` aparecieron tres fallos, ya corregidos y probados (unidad, engine-auth real y `zen dev` con
MongoDB):
- **Los validadores no se aplicaban** (ni en funciones ni en triggers), aunque la OpenAPI decía que sí.
- **Los triggers de `Zen.Cloud` no se ejecutaban nunca:** `beforeSave`/`afterSave`/`before|afterFind`/
  `before|afterDelete`, los de archivos y los de login/logout. Solo se copiaban las funciones.
- **`response.error(141, …)` tumbaba la respuesta:** el código de Parse se usaba como estado HTTP.

### El chart en un Kubernetes real (2026-11-11)

Desplegado en kind con Calico: el pod llega a Ready, pasa `helm test` y la NetworkPolicy se aplica de verdad en
entrada y salida. Fallos encontrados y corregidos (detalle en [Pruebas](./02-pruebas.md)):
- puerto fijo en la app;
- `/health` inaccesible para las sondas;
- sin volúmenes escribibles y UID incorrecto;
- NetworkPolicy sin salida a bases de datos externas;
- `helm test` siempre fallido.
