---
description: "Lo que falta o falla en Zenith, ordenado por prioridad, y el archivo de lo que ya se resolvió."
tipo: referencia
---

# ¿Qué falta o falla, y con qué prioridad?

Lo de arriba es lo que más me importa arreglar: fallos de seguridad y cosas que se anuncian y no funcionan. Debajo
va lo pendiente por área y, al final, el archivo de lo resuelto, con su fecha. La última revisión completa, comprobando
cada punto contra el código, GitHub y el servidor, la hice el 2026-12-13;
la de las piezas, el 2026-12-24.

## Prioridad alta

La revisión del 2026-12-24 comparó lo que Zenith anuncia con lo que hace el código. Tres piezas no hacían nada útil
y salieron del motor en la 0.4.1: `federation`, `zeromq` y los streams HLS. En la 0.7.0 salieron otras tres:
`marketplace` solo apuntaba instalaciones (el market del ecosistema es syncbin), `edge` corría WebAssembly sin límite
de memoria dentro del servidor y `web3` comprobaba firmas de wallet sin abrir sesión. Esto es lo que sigue faltando:

- **Correo y calendario:** `emailSync` y `calendarSync` traen IMAP, SMTP y CalDAV. Gmail, Outlook y Google Calendar se
  conectan con el permiso de la persona ([cómo](../users/68-correo-y-calendario.md#conectar-con-google-o-microsoft)). El
  calendario de Microsoft y el feed `ical` los pone la app con `registerAdapter`. Con una
  cuenta real solo se ha probado Google (2026-12-29); falta Microsoft.
- **CDN:** de los proveedores de la pieza `cdn`, solo Cloudflare se ha probado contra el servicio real
  ([CDN](../users/27-cdn.md#lo-que-no-he-comprobado)).
- **Celdas en varias réplicas:** el proveedor `local` funciona en un solo proceso. El de varias réplicas es ahora
  `workerd`, experimental y sin probar contra un bucket real
  ([Celdas](../users/11-celdas.md#lo-que-no-he-comprobado)).
- **ScyllaDB como base principal:** existe el adaptador, pero el arranque exige MongoDB. Le faltan `$or`, `$ne`,
  `$exists` y los campos con punto, que usan las ACL y los roles, y las piezas que crean índices únicos.

- **PostgreSQL:** funciona a través de FerretDB desde la 0.16.0 y el CI lo prueba en cada cambio, pero sin transacciones
  (código 108) y con las diferencias que cuenta [PostgreSQL](../users/77-postgresql.md). El 2026-12-31 le pasé 20.000 objetos de MongoDB y
  medí su velocidad; faltan una base grande y un despliegue de producción.

Y los fallos menores que dejó la auditoría del 2027-01-01, sin arreglar en la 0.21.0:

- **Avisos al momento:** `GET /zen/notifications/stream` sigue abierto cuando la sesión que lo abrió se cierra.
- **Agentes:** dos mensajes a la vez en la misma conversación se leen y se escriben enteros, y uno puede perderse.
- **Comentarios:** una mención a alguien que no existe se guarda sin comprobar.
- **IA:** `ai.embed` no cuenta en el límite por usuario.
- **MQTT:** el bloqueo por contraseñas falladas es por dispositivo: quien conozca su id puede dejarlo fuera un rato.
- **Contraseñas:** el mínimo que Zenith comprueba (8) es menor que el de engine-auth (15), que es el que vale.
- **Clases sin esquema:** guardar con la master key en una clase que no existe no crea su esquema, como sí hace Parse.
- **Paneles:** los contadores del menú paran en 500.

## Lo que espera a engine-auth

engine-auth vive en otro repositorio (zutool). Hasta que lo tenga:

- **`ZenithUser.verifyEmail(token)`** del SDK sigue marcado como obsoleto y rechaza al momento con el código 108:
  verificar el correo va por `/account/verifyEmail`.
- **Registrar solo con usuario y contraseña.** `POST /api/signup` de engine-auth exige `email` (con engine-auth
  0.1.1, sin él responde 422 «missing field `email`», y con `""`, 400 «Enter a valid e-mail address.»).
- **Usuarios anónimos** de Parse (por diseño). El `authData` de proveedores y las llaves de acceso funcionan con
  engine-auth 0.2.3 ([Usuarios y sesiones](../users/04-usuarios-y-sesiones.md#iniciar-sesión-con-un-proveedor-authdata)).
- **Entrar con un enlace o un código por correo, o con un código por SMS.** Los códigos de engine-auth (hasta la 0.6.9)
  solo valen para verificar el correo y para restablecer la contraseña, y ninguno abre una sesión; las cuentas no
  tienen teléfono. No lo compongo en Zenith con lo que hay (`account/code-redeem` y `account/session-issue`): esa
  sesión se saltaría el segundo factor de la cuenta y diría que vino de otra web.
- **`loginAs`.** En Parse, la master key abre una sesión en nombre de un usuario. engine-auth puede emitirla
  (`account/session-issue` sin `parentSid`), pero queda como un traspaso (`amr: handoff`): nadie sabría después que fue otra persona.
  Falta una operación propia que la marque como suplantación y registre quién la pidió y por qué.
- **SAML.** engine-auth habla OIDC, OAuth 2 y LDAP. Mientras tanto, una empresa con SAML puede entrar por un
  intermediario que lo traduzca a OIDC, como Keycloak, dado de alta como proveedor (sin probar).
- **Quitar el intento con la fachada `auth`.** Zenith verifica los tokens con `auth_core` (engine-auth 0.2.0) y, si no
  está, con la fachada `libzutool_auth`. engine-auth 0.3.0 ya no trae la fachada y el CI prueba solo con `auth_core`;
  el segundo intento queda para despliegues con un engine-auth anterior a la 0.2.0, y se puede quitar cuando no
  quede ninguno. Zenith no tiene una opción `installed` para
  cargar el verificador desde el manifiesto de syncbin, como la tiene `fieldEncryption`: se carga de `libDir`.

## Probar contra servicios reales

El código está y tiene pruebas, pero falta pasarlo por el servicio de verdad:

- **ScyllaDB:** `updateIf` con transacciones ligeras (sesiones de engine-auth y checkout de la tienda), contra un
  clúster con contención entre réplicas. Hoy, con un cliente simulado que comprueba el CQL y contra un nodo
  (`tests/integration/scylla-adapter.test.ts`).
- **El chart con `values-prod.yaml`** junto a ingress-nginx, Vault, cert-manager y Prometheus: el 2026-12-31 lo instalé
  en kind sin ellos, con dos réplicas y MongoDB. Hasta entonces el pod no arrancaba en un clúster normal: pedía
  `net.core.somaxconn`, que Kubernetes rechaza.
- **Terraform:** `fmt` y `validate` pasan en el CI con el proveedor AWS 6.74, los módulos `eks` 21, `vpc` 6, `alb` 10,
  `s3-bucket` 5, `acm` 6 e `iam` 6 y Kubernetes 1.37; nunca se ha hecho `plan` contra una cuenta de AWS, ni antes ni
  después de esa migración. El módulo de DigitalOcean (`modules/zenith-do`, entorno `envs/do-test`) también pasa
  `validate`, y el 2026-12-24 lo apliqué y lo destruí en una cuenta real.
- **IoT:** la autenticación de EMQX por HTTP está probada con EMQX 6.3 y clientes mosquitto, no con un ESP32 en el
  laboratorio.
- **Micro-apps ([ADR-022](../investigations/adr/22-micro-apps-on-one-zenith.md)):**
  - SurrealDB (`externalStores`), TEI (`vectordb`) y MongoDB de verdad: la memoria de `agent-memory-engine` pasó
    sus 12 pruebas de punta a punta contra un Zenith local el 2026-12-04;
  - los proveedores de identidad de los clientes, probados el 2026-12-13 con Keycloak 26.4 de verdad (realm, grupo,
    rol de realm y scope) contra `/t/<cliente>/mcp`: firma, emisor, audiencia, scopes, grupos y roles bien; otro
    emisor, un token manipulado, otro cliente y `/mcp` global, 401. Salió que un token sin `sub` se aceptaba con una
    identidad vacía (corregido, ver el archivo). Falta Entra ID, Auth0 u Okta;
  - el servidor MCP, probado el 2026-12-13 con Claude Code como cliente (`--mcp-config` HTTP con una API key):
    ve solo las herramientas permitidas, las llama y recibe los errores de Cloud Code como resultado. Falta un IDE.
- **Laboratorio:** que la partición raíz crezca al clonar la plantilla de 60 GB a 100 GB en Proxmox. Hoy no hay
  laboratorio encendido.

## Publicación

Decisiones y pasos del mantenedor, no del código:

- **«Claude» entre los contribuidores de GitHub:** viene de 46 commits antiguos que solo siguen alcanzables por las
  referencias de las PR #1–#4 de Dependabot. Solo el soporte de GitHub puede borrar `refs/pull/*` y recalcular los
  contribuidores: el mantenedor tiene que enviarles la petición.

## Celdas: hoja de ruta

Funciones nuevas, no fallos. El proveedor local funciona y está probado; esto es lo siguiente:

- **workerd en producción:** el clúster contra S3 o R2, nodos en máquinas distintas, cortes de red, Kubernetes y
  el proxy con TLS. Con dos nodos en una máquina y RustFS 1.1.0 el _failover_ funciona
  ([ADR-025](../investigations/adr/25-cells-on-workerd.md#verificación)). Hasta entonces se activa con
  `cells.workerd.experimental: true`.
- **La vuelta de workerd a Zenith entre máquinas:** la IA, `db`, las funciones, los agentes, KV, R2, D1, los workflows, las colas y los
  WebSockets funcionan en workerd como en `local` ([Celdas](../users/11-celdas.md#lo-que-zenith-da-a-una-celda)), probado
  con dos réplicas en una máquina. Falta probarlo con `https`, en máquinas distintas y con un clúster.
- **Identidad de más de 5 minutos:** la de un WebSocket que abre un usuario se renueva
  ([Celdas](../users/11-celdas.md#la-identidad-de-un-websocket)). Faltan los que abre una API key, un dispositivo o un
  token OAuth, y los de una celda con otra.
- **Bindings que faltan:** WebSockets hibernables y facets.
- **Pasar a celdas** `realtime` (salas), `ratelimit`, `workflow` y `ZenithAgentOrchestrator`.
- **CPU por celda:** las [peticiones](../users/11-celdas.md#límites-y-métricas-por-clase) se cuentan y se limitan; la CPU no,
  porque ni Deno ni workerd la dan por llamada.

## Planeado y nunca construido

Lo prometieron un ADR o un documento previo y no existe. No hay fecha:

- **Permisos de los plugins.** El manifiesto los declara y los firma ([ADR-004](../investigations/adr/04-plugin-signing.md)),
  pero nada los hace cumplir: un plugin corre con todo el acceso del motor.
- **Plugins oficiales firmados**, con una raíz de confianza de Zenith y una lista de claves revocadas que se descargue. Hoy
  una clave se revoca a mano, en el almacén de cada servidor.
- **API keys por red:** reglas por Tor, ASN o país ([ADR-015](../investigations/adr/15-api-key-access-policy.md)). Hoy, por IP y CIDR.
- **Rotación automática de los certificados de mTLS**, hoy a mano ([ADR-002](../investigations/adr/02-mtls.md)).
- **La sección `webhooks` de la OpenAPI**, con el cuerpo de cada evento que sale.
- **Métricas por OTLP** ([ADR-006](../investigations/adr/06-prometheus-remote-write-loki.md)). Hoy van por `/metrics` o
  `remote_write`; por OTLP salen solo las trazas.
- **Vault: certificados (PKI) y credenciales temporales de MongoDB** ([ADR-008](../investigations/adr/08-hashicorp-vault.md)). El
  cliente sabe pedir un certificado, pero ninguna pieza lo usa.
- **Adaptadores propios de PostgreSQL y MySQL.** PostgreSQL funciona a través de FerretDB; MySQL, no.
- **SDK propios para móviles.** `sdk/Swift`, `sdk/Android`, `sdk/Dart` y las demás están vacías: se usan los de Parse.

Y lo que funciona sin pantalla en ninguno de los dos paneles: el buzón compartido, los calendarios, los agentes, las series
temporales, los vectores, el índice de búsqueda, las reglas de IoT, las llamadas y la CDN.

## Huecos de compatibilidad con Parse

Lo que la guía de uso dice al lector como límite ([Migrar desde Parse Server](../users/16-migrar-desde-parse-server.md#lo-que-falta)),
con lo que hay detrás en el código:

- **Esquema GraphQL de Parse:** está ([GraphQL](../users/63-graphql.md)). Faltan `challenge` y `/graphql-config`.
- **Registro.** El email es obligatorio (lo exige engine-auth, [arriba](#lo-que-espera-a-engine-auth));
  no hay usuarios anónimos; `authData` va por los proveedores de engine-auth 0.2.3.

## Lo que la guía de uso no ha comprobado

Las páginas de uso lo dicen en una línea cuando afecta al lector; aquí está entero:

- **Parse Server:** una base de producción. El 2026-12-25 importé una escrita por Parse Server 9.11.0 (1201 objetos con
  todos los tipos, relaciones, roles, CLP, ACL y cuentas) y comparé las respuestas de los dos servidores: los objetos
  salen iguales salvo la dirección de los archivos, y cada usuario entra con su contraseña y lee lo mismo. Faltan los
  proveedores de `authData` con cuentas de verdad y una base servida sin importar.
- **SDK de Parse para JS:** la CI pasa `parse` 8.7.2 en cada cambio (`tests/integration/parse-js-sdk.test.ts`), en Deno. En Chrome,
  a mano, el 8.7.0 (headless, la página en otro origen que la API). Faltan Firefox y Safari, y React Native.
- **Cloud Code de Parse Server (`useParse`):** la CI corre un `main.js` con el SDK 8.7.2 (`tests/integration/parse-cloud-code.test.ts`).
  En un binario de `zen compile` lo pasé a mano el 2027-01-01. Falta el de una app en producción.
- **SDK de cliente sin conexión:** probado en Chrome, Firefox y WebKit contra un Zenith real, con usuarios de engine-auth solo en local (la
  CI salta ese caso). Faltan un Safari de Apple y un teléfono con AsyncStorage
  ([Sin conexión](../users/55-sin-conexion.md#lo-que-no-he-comprobado)).
- **SDK de Parse para móviles:** el de Android 4.4.0, en un emulador, y el de Dart 9.7.1, enteros salvo el push. Del de
  Apple 7.1.0 solo las peticiones que hace, repetidas con curl: falta en un Mac. Faltan teléfonos de verdad y una app
  Flutter.
- **LiveQuery:** el SDK de Parse para Apple contra este servidor (sí los de Zenith, Android y Dart); el fan-out de MongoDB con mucho tráfico de escritura
  (sí con dos réplicas de la misma app contra MongoDB 9, en `tests/integration/realtime-e2e.test.ts`).
- **Medios:** Safari y redes distintas. Las
  llamadas entre Chrome y Firefox en una máquina, sí ([Medios](../users/12-medios-en-tiempo-real.md#límites)).
- **Llamadas grandes con LiveKit (`mediaSfu`):** redes distintas, TURN tras un NAT real, teléfonos, Safari,
  LiveKit Cloud y varios nodos de LiveKit. El cifrado de extremo a extremo está probado en Chrome; en los demás
  navegadores, en teléfonos y con las librerías nativas de LiveKit, no. De la grabación faltan las llamadas largas, AWS S3, las
  credenciales temporales y varios Egress. No se graban las salas del LiveKit propio de un cliente.
- **`zen`:** `zen deploy --target docker` y `--target k8s` contra un registro y un clúster reales; la instalación con
  el nombre `zenith` desde JSR (`zenith-cli/mod.ts` es la entrada `.` y se presenta como `zenith`).
- **Stripe y ScyllaDB:** ver [arriba](#probar-contra-servicios-reales).
- **Calendario y correo:** ver [Acceso por pieza](./11-acceso-por-pieza.md#lo-que-no-he-comprobado).

## Lo que sigue siendo de la master key, a propósito

Está en [Acceso por pieza](./11-acceso-por-pieza.md), pieza por pieza
y con su razón. Los dos casos que se podrían abrir más adelante con trabajo previo:

- **Reservar un slot de calendario** (`POST /zen/calendar/slots/:objectId/book`): crea un evento en el calendario de
  otro con un correo que nadie verifica. Abrirlo pide límites y verificación del correo.
- **Automatizaciones:** una regla ejecuta acciones con el acceso del servidor. Abrirla pediría ejecutar cada acción
  con los permisos de quien la escribió.

## Riesgos aceptados

- **Una ruta local en el historial de Git.** El historial de este repositorio público contiene una ruta absoluta de
  la máquina de desarrollo (estaba en `zenith-backend/tests/unit/engine-push.test.ts`). Quitarla exige reescribir
  todo el historial y forzar el _push_; el 2026-12-01 decidí dejarla: es una ruta de carpeta, no un secreto.

## Dependencias

### Antigüedad mínima de las dependencias

`deno.json` mantiene la protección de Deno (no instala versiones con menos de 24 h) para todo lo de terceros y
exime solo nuestros paquetes, `@zuccadev-labs/barrits` y `@zuccadev-labs/syncbin-ffi`. Los `.npmrc` hacen lo mismo
con `min-release-age=1`.

`deno.lock` está versionado desde el 2026-11-10. La imagen Docker instala con `deno install --frozen`, así que se
construye con las versiones exactas del lock y sus hashes, sin volver a resolverlas. La protección de 24 h solo se
aplica al añadir o actualizar una dependencia.

### Dependencias que no están en su última versión

El 2026-11-09 todo estaba en su última versión estable o LTS, con dos excepciones, forzadas por compatibilidad:

- **TypeScript 6.0.3 en el ejemplo de Vite:** typescript-eslint 8.74 solo admite `<6.1`. El SDK ya usa TypeScript 7.
- **Proxmox en Pulumi:** se usa `VmLegacy`, el recurso estable de la v8; `Vm` está marcado como experimental.

## Archivo: lo resuelto

Cada entrada conserva lo que encontré y cómo lo arreglé, con su fecha.

### Almacenes del ERP (2026-12-25)

Había clases para almacenes y ninguna ruta las movía. Ahora cada producto dice cuánto tiene en cada almacén, los traspasos son una
sola escritura y cada cambio del stock deja su movimiento ([CRM y ERP](../users/65-crm-y-erp.md#varios-almacenes)). Probado con
dos motores a la vez y con un proceso muerto a mitad de los traspasos. Un pedido cuyo servidor muere a mitad de la entrega, o de
devolver lo que tomó, lo termina otro solo: probado matando el proceso en cada una de sus escrituras, y despertando a uno que
parecía muerto. De paso, `_Session` tiene índices: cada petición con
sesión recorría todas las sesiones de la app.

### Tipos de las clases de una app (2026-12-25)

`zen generate sdk` da los tipos de la API, no los de tus clases. `zen types` escribe estos últimos y el SDK los usa
([Tipos de tu app](../users/49-tipos-de-tu-app.md)).

### Las respuestas en la OpenAPI (2026-12-25)

Ninguna ruta decía qué responde: el generador ponía una por método (`201` con un objeto para todo POST, `204` para todo
DELETE), y en muchas no era verdad. Ahora lo dicen las 507 operaciones, y una prueba falla si una nueva calla
([Lo que responde cada ruta](03-openapi.md#lo-que-responde-cada-ruta)). Comparé las descripciones con 2846 respuestas
reales de 381 operaciones, grabadas mientras corrían las pruebas, y corregí las que no coincidían; las demás salen de
leer el código. Una prueba repite la comparación con más de cien rutas de un motor en marcha.

### Los cuerpos en la OpenAPI (2026-12-25)

De las 235 operaciones POST, PUT o PATCH, 193 no decían qué cuerpo leen: 183 callaban y 10 decían solo `object`. Ahora lo
dicen todas (35 no leen ninguno, y también lo dicen), y las que comprueban su cuerpo con `pickFields` toman el
esquema de esas mismas reglas.

### Copias de una app entera (2026-12-25)

Solo se podía exportar clase a clase, sin archivos, esquemas ni usuarios. `zen backup` y `zen restore` copian y restauran la app
entera ([Copias y restauración](../users/48-copias-y-restauracion.md)). Siguen fuera, a propósito, las cuentas de
engine-auth y la vuelta a un instante concreto: para eso están las copias de cada base.

### Canales y presencia (2026-12-25)

- **`realtime`** tenía canales y presencia que ningún cliente podía usar: no había ruta ni mensaje que llegara a ellos.
  Ahora van por el WebSocket de LiveQuery, cerrados hasta que una regla los abre, y son los mismos en todas las
  réplicas ([Canales y presencia](../users/36-canales-y-presencia.md)).

### Registro de eventos y Kafka (2026-12-25)

- **`events`** simulaba Kafka con mensajes en el log, y `/events/replay` leía solo la memoria del proceso. Ahora lee
  `_Event`, y con `events.kafka` un cliente de verdad (`@platformatic/kafka`) manda cada evento y lee los topics que
  digas ([Registro de eventos y Kafka](../users/39-eventos-y-kafka.md)). `kafkajs` no tiene versiones desde
  2023, así que no lo usé.

### gRPC (2026-12-25)

- **`grpc`** cargaba los certificados y no abría ningún puerto; tampoco había código detrás de `zenith.proto`. Ahora
  escucha en `grpc.port`, y `Call` pasa por el mismo manejador que HTTP, así que no hay una segunda copia de las reglas
  de acceso ([gRPC](../users/40-grpc.md)). Quité del resumen la reflexión, que nunca existió.

### Las piezas que no hacían lo que anunciaban (2026-12-25)

- **`runner`:** un script cualquiera cerraba el servidor (los permisos de un worker piden una opción de Deno que nadie
  pasaba), `memoryMb` no se miraba y un bucle seguía corriendo tras su plazo, porque Deno no para un worker ocupado.
  Ahora cada script corre en un proceso propio que se mata al pasar su tiempo o su memoria. `/shell/exec` aplica su
  plazo y comprueba las opciones de cada comando ([Scripts y comandos](../users/35-scripts-y-comandos.md)).

### Dispositivos y alertas (2026-12-25)

- **`iot`** tenía reglas de alerta que ninguna ruta podía crear, y guardaba los dispositivos en la memoria del proceso:
  tras reiniciar, o en otra réplica, su telemetría era un error. Todo está ahora en la base de datos, y
  `/iot/mqtt/message` recibe lo que llega al broker, que antes nadie llevaba a Zenith
  ([Dispositivos y alertas](../users/38-dispositivos-y-alertas.md)).

### Series temporales (2026-12-25)

- **`timeseries`** consultaba solo la memoria del proceso, y el adaptador de ScyllaDB no lo usaba nadie. Los puntos van
  ahora a una colección de series temporales de MongoDB, o a ScyllaDB si `timeseries.uri` la nombra
  ([Series temporales](../users/37-series-temporales.md)).
- **El adaptador de ScyllaDB** fallaba en un nodo actual (`SimpleStrategy` no vale con tablets) y su
  `deleteDevice` no borraba nada y callaba el error.

### Revisión del 2026-12-14

- **`$select` y `$dontSelect`** en las consultas de `/classes`, con la semántica de Parse Server. El CRUD resuelve la
  subconsulta como `$inQuery`: como quien pregunta, con el CLP `find` y el ACL de lectura de su clase, hasta 1000
  objetos y dentro del máximo de 5 subconsultas. La base de datos solo recibe `campo` `$in`/`$nin` la lista de
  valores de `key`.
- **Fechas, GeoPoints y relaciones en ScyllaDB.** El adaptador recibía los valores de Parse tal cual, no tenía
  consultas geográficas y sus nombres de tabla no admitían `_Join:<campo>:<Clase>`. Ahora guarda las fechas como
  `timestamp` y las lee como con MongoDB, los GeoPoints como tuplas `(latitud, longitud)`, resuelve `$nearSphere`,
  `$within` y `$geoWithin` (franja de latitudes en la base, condición exacta en Zenith) y lleva cada relación a su
  tabla `_Join_<n>_<campo>_<Clase>`, que crea al usarla. Probarlo contra un nodo destapó que ninguna sentencia
  funcionaba con un ScyllaDB real: los nombres sin comillas se pasaban a minúsculas (`_Session` ni siquiera era
  válido) y el cliente no tenía keyspace. Ahora los nombres van entre comillas y la URI admite `/<keyspace>`
  ([ScyllaDB como base de datos](./01-piezas-por-dentro.md#scylladb-como-base-de-datos)).
- **Copiar los datos de una base de Parse:** `zen parse import` copia una base MongoDB de Parse Server en la de una
  app: objetos convertidos a como los guarda Zenith, `_SCHEMA`, relaciones `_Join`, `_User` sin hashes ni tokens y
  `_Role`; con `--accounts`, las cuentas en engine-auth (`account/import`), con el nombre de usuario y el hash
  bcrypt de Parse desde engine-auth 0.1.13. Se niega a escribir sobre
  datos sin `--merge` y repetirlo da lo mismo ([Migrar desde Parse Server](../users/16-migrar-desde-parse-server.md#copiar-los-datos-de-parse-server)).

### Revisión del 2026-12-13

- **Un token del proveedor de identidad de un cliente sin `sub` se aceptaba.** Zenith montaba un principal OAuth con
  `sub: ""`, así que todos esos tokens compartían una identidad y el código que guarda por `req.principal.sub`
  mezclaría datos de personas distintas. Ahora es 401 (`missing_subject`, RFC 9068). Lo encontró la prueba con
  Keycloak: un cliente sin el scope `basic` emite tokens sin `sub`.
- **`/batch` con `/users` y `/roles`,** como Parse Server: cada operación sigue el camino de su ruta. El registro y
  `/users/me` se rechazan dentro de un lote (el registro va a engine-auth con su límite por dirección, que un lote
  multiplicaría).
- **La carrera de dos aceptaciones de la misma invitación** devolvía 409 o 404 según el momento; ahora el que pierde
  recibe siempre 404.
- **Un test de MFA fallaba a veces en el CI:** reconstruía el token esperado con el reloj y, al cambiar de segundo,
  no coincidía.
- **`/schemas` comprueba todos los tipos de Parse** (String, Number, Boolean, Date, Object, Array, Pointer, Relation,
  GeoPoint, Polygon, File, Bytes y ACL) y sus operaciones (`Increment`, `Add`, `AddRelation`…), con el código 111;
  antes solo `Number` y `Boolean`. Solo se comprueba lo que la escritura cambia: lo ya guardado sigue legible.
- **`Zen.DB.insert`, `update` y `delete` pasan por el CRUD:** como el usuario de la petición, con CLP, ACL por
  defecto y triggers; con `useMasterKey`, como el servidor. Antes escribían directamente en el adaptador. Antes de
  cambiarlo comprobé que ningún proyecto que depende de Zenith (zucca-backend, la memoria de agentes, las apps)
  escribe con `Zen.DB`.
- **Lo que esta lista decía que faltaba y ya estaba:** cambiar la contraseña, el email o el nombre de usuario
  (`/account/password|email|username`, desde engine-auth 0.1.5) y el MFA con TOTP (0.3.15).

### Un servidor de prueba en Internet: lo que salió al desplegar (2026-12-05)

Desplegué el binario de `zen compile` en un servidor de prueba (Debian 13, una CPU, 2 GiB) con MongoDB 9 en replica
set de un nodo, engine-auth y Caddy delante con TLS. Pasaron el SDK de Parse para JS contra la URL pública (registro,
ACL entre dos usuarios, archivos, LiveQuery por `wss`, cerrar sesión) y 65 sondas de seguridad desde fuera. Salieron
cuatro cosas:

- **`addField` no se comprobaba.** Un usuario que podía crear guardaba cualquier campo en una clase con
  `addField: {}`: el campo quedaba en el documento y el esquema no lo sabía. Ahora `crud.trait.ts` lo rechaza con 119
  al crear y al cambiar (`undeclaredFields` en `crud.guard.ts`); para una petición anónima `addField` es una
  escritura, así que pide `*` a propósito.
- **HSTS no salía detrás de un proxy.** El motor solo miraba si la URL era `https:`, y detrás de Caddy siempre es
  `http:`. Ahora cuenta `X-Forwarded-Proto: https` cuando la conexión viene de `trustedProxies` (`viaHttps` en
  `pipeline.ts`).
- **El binario de `zen compile` solo arrancaba en la máquina que lo compiló.** `zen init`, desde un clon, escribía
  el motor como URL `file://` absoluta; `deno compile` lo metía en el binario, pero el binario lo buscaba en el disco.
  Ahora escribe una ruta relativa, y también las rutas `./` del mapa de imports del motor, que apuntaban a la carpeta
  del proyecto.
- **Lo que no es del motor**, pero conviene saber al desplegar, va en [Producción](../users/13-produccion.md): MongoDB
  tiene que ser replica set (las API keys usan un _change stream_), el usuario necesita también la base
  `zenith_api_keys`, el servidor escucha en todas las interfaces y Caddy registra en su log las cabeceras con
  credenciales salvo `Authorization` y `Cookie`.

Quedaron sin cambiar entonces (lo de hoy, en [Objetos](../users/02-objetos.md)): un campo nuevo que `addField` permite no se añade al esquema (Parse sí lo añade), la validación
del esquema solo comprueba los tipos `Number` y `Boolean`, y la pieza `runner` monta `/shell/exec` (solo master; el
binario de `zen compile` no tiene permiso para lanzar procesos, así que no ejecuta nada).

### `Parse.File` y LiveQuery con el SDK de Parse para JS (2026-12-04)

- **`Parse.File` en base64 no se guardaba bien.** Un archivo creado desde un `File` del navegador, desde
  `{base64}`, desde un array de bytes o desde un Buffer con metadatos llega como `{base64, _ContentType, fileData}`
  en el cuerpo JSON. Zenith habría guardado ese JSON como el archivo, y además lo cortaba en `maxBodyBytes` (1 MiB).
  Ahora `core/parse-js-body.ts` lo convierte en la subida binaria que espera `POST /files/:nombre`: los bytes
  decodificados con `_ContentType` como tipo, así que la ruta aplica sus propias comprobaciones de tamaño, tipo y
  contenido. Ese cuerpo se lee hasta el tamaño en base64 de `files.maxBytes`. `fileData` (metadatos y etiquetas) se
  guarda desde la 0.18. Probado con el SDK en las cinco formas, con el archivo leído por su URL y desde el objeto que lo lleva.
- **LiveQuery con el SDK de Parse** funcionaba sin cambios: llegan `create`, `update`, `leave`, `enter` y `delete`.
  Como el SDK no manda cabeceras, `liveQueryServerURL` lleva el App ID en la query (`/livequery?appId=…`); lo
  documenté en [LiveQuery](../users/08-livequery.md#con-el-sdk-de-parse-para-js).
- **En un navegador.** `parse.min.js` en Chrome headless, servido desde otro origen que la API: registro con el
  usuario actual guardado por el SDK, objetos con `Parse.ACL`, consultas y conteo, `Parse.File` desde un `File` del
  navegador y desde base64, un evento de LiveQuery y cerrar sesión. No hizo falta ningún cambio.

### El SDK de Parse para JS, el ACL en las respuestas, `/config`, `/serverInfo` y `/purge` (2026-12-04)

- **El SDK de Parse para JS no llegaba a hablar con Zenith.** No manda cabeceras `X-Parse-*`: cada petición es
  un `POST` con `Content-Type: text/plain` y un cuerpo JSON con `_ApplicationId`, `_SessionToken`, `_MasterKey`,
  `_InstallationId` y el método real en `_method`. Zenith respondía «Invalid Application ID» a todo. Lo encontré al
  probar esta rama con `parse` 8.7.0. Ahora `core/parse-js-body.ts` convierte esa petición en la que mandan los
  demás SDK antes de que nada la lea: las credenciales pasan a sus cabeceras (y a las mismas comprobaciones, así que
  la master key sigue valiendo solo desde loopback) y, en un `GET`, el resto del cuerpo pasa a la query.

- **El ACL en las respuestas.** Salía como se guarda, con `r` y `w`. El SDK de Parse para JS rechaza esas claves al
  construir un `Parse.ACL`, y el propio SDK de Zenith (`CRMAcl`) ya esperaba `read` y `write`. Ahora todas las
  respuestas pasan por `wireJson` (`core/trait-utils.ts`), que escribe cualquier campo `ACL` con `read` y `write`:
  REST, GraphQL, Cloud Code, archivos y LiveQuery. Lo guardado y los filtros siguen con `r` y `w`.
- **`/config` y `/serverInfo`.** Son la pieza `parseConfig` (`traits/parse-config/`), encendida por defecto. Los
  parámetros viven en el documento `params` de `_GlobalConfig`, el mismo que ya usaba `Zen.Config.save`, y
  `Zen.Config` pasa por la pieza. Antes guardaba una copia en Deno KV que otra réplica nunca refrescaba. Las claves
  de firma están en otro documento (`jwt_keys`) que la pieza no lee.
- **`/purge`.** `DELETE /purge/:className`, solo con la master key, vacía una clase de 500 en 500 objetos sin
  tocar su esquema. Las clases del servidor (`_User`, `_Role`, `_GlobalConfig`…) responden 119.

### Roles de `_Role`, el propio `_User`, lecturas sin sesión y URLs de archivos (2026-12-03)

- **Roles de `_Role`.** `engine-auth.ts` devolvía `roles: []` y nadie implementaba `resolveUserRoles`, así que
  `role:<nombre>` solo se cumplía con los grupos de engine-auth, y `Zen.DB` leía `_Role.users` por su cuenta, sin
  herencia. Ahora `security/roles.ts` resuelve los roles directos y heredados (`roles`), con 8 niveles y 500 roles
  como máximo, ciclos cortados y una caché de 5 s por usuario que borra cualquier escritura en `_Role`; la pieza de
  usuarios lo expone como `resolveUserRoles`, y `Zen.DB`, el ACL y LiveQuery (al revisar las sesiones) usan el
  mismo. Si no se pueden leer, la petición responde 503.
- **El propio `_User`.** `GET` y `PUT /users/:id` dejan a un usuario leer y guardar su perfil
  (`traits/rest/users-self.ts`). `password`, `username` y `email` responden 501 (son de engine-auth);
  `emailVerified`, `authData`, `ACL`, `roles` y los campos de sesión, 403. El esquema de sistema de `_User` ya no
  exige `username` ni `password`: con él, ningún perfil se podía guardar.
- **Lecturas sin sesión.** `/classes` y `/batch` son públicas: una petición anónima lee lo que tiene `*` en el ACL
  (nunca un objeto sin ACL) y escribe solo donde el CLP pone `*` a propósito; el CLP por defecto de `POST /schemas`
  no abre escrituras anónimas (`isImplicitDefaultClp`). Un token que no vale responde 209.
- **URLs de archivos.** Son absolutas (`publicServerURL`, o el origen de la petición) y se firman de nuevo al leer
  cada objeto, solo para quien puede leer el archivo; `files.publicRead` hace públicas las subidas nuevas.
- **LiveQuery filtraba campos en `leave`.** Cuando un cambio de ACL dejaba a un suscriptor sin lectura, el `leave`
  llevaba el objeto nuevo con sus campos privados. Ahora solo lo nombra.

### La guía de uso, al estilo de la documentación de Parse (2026-12-03)

Reescribí `docs/users/` para quien usa Zenith: segunda persona, un ejemplo (`Todo`) en todas las páginas, el SDK y
curl uno junto al otro y las diferencias con Parse en una nota por tema. Páginas nuevas: Objetos, Consultas, Cloud
Code y Producción; Acceso y API keys pasó a Seguridad, con ACL, CLP y roles. La revisión pieza por pieza del acceso
y las clases de las piezas pasaron a [Acceso por pieza](./11-acceso-por-pieza.md), los detalles de ScyllaDB a
[Piezas por dentro](./01-piezas-por-dentro.md#scylladb-como-base-de-datos) y lo que el código no hace a
[Huecos de compatibilidad con Parse](#huecos-de-compatibilidad-con-parse). Corregí contra el código que `/forum`
edita categorías en `PUT /zen/forum/categories/:objectId`, no en `PUT /zen/forum/categories`.

Las notas de historia que la guía contaba y ya no cuenta:

- **Plugins en desarrollo.** Antes, en desarrollo, un plugin alterado solo se saltaba con un aviso y hacía falta
  `ZENITH_STRICT_PLUGINS=true` para detener el arranque. Lo cambié porque un hash que no cuadra es justo lo que el
  lock tiene que parar, también en la máquina de quien desarrolla. `ZENITH_STRICT_PLUGINS` ya no hace nada y avisa
  de que está obsoleta; `ZENITH_ALLOW_UNVERIFIED_PLUGINS=true` es la salida explícita para desarrollo, y en
  producción se ignora.
- **`zen compile`.** Antes el binario cargaba los plugins dos veces, la copia enlazada y la del disco, y la enlazada
  se ejecutaba antes de comprobar nada.
- **API key rechazada.** Antes una API key que no valía se descartaba en silencio y la petición seguía como el
  usuario de la sesión.
- **`verifyEmail` y `linkWith` del SDK.** Antes llamaban a la ruta y recibían un 404 o un 400 con el código 201
  («A password is required.»), que no explicaba nada. Los dejé en el SDK, en lugar de quitarlos, para que el código
  que ya los usa siga compilando. Preferí que la recuperación de contraseña y la verificación respondan 501 a que
  funcionen a medias.
- **`Zen.API.defineRoute` y `express`.** Hasta entonces ni una ni otra servían nada: guardaban las rutas en listas
  que nadie leía. Decidí unirlas en lugar de retirar `express`, porque las dos ya prometían lo mismo. `requireApiKey`
  se describía como «el nombre de la cabecera o el valor»; ahora cualquier valor que no sea `false` pide una API key.
- **`onLiveQueryEvent`** era un alias de `afterLiveQueryEvent`; quien lo usaba para filtrar eventos de objetos tiene
  que pasar a `afterLiveQueryEvent`.
- **Clases de las piezas.** Antes las piezas llamaban a un `cloud.defineSchema` que no existe (el detalle está en
  [Acceso por pieza](./11-acceso-por-pieza.md#clases-de-las-piezas-del-motor)).
- **Neo4j.** Antes el arranque conectaba un adaptador simulado de Neo4j, con `unsafe_default` como contraseña si
  faltaba `NEO4J_PASSWORD`; lo quité, así que `NEO4J_URI`, `NEO4J_USER` y `NEO4J_PASSWORD` ya no se leen.
- **celld.** Un celld que no responde, que tarda o que rechaza el token salía como 400 `bad_request`; ahora es 502
  `remote` o 504 `timeout`.
- **Claves E2EE.** Antes `POST /e2ee/keys` generaba el par en el servidor y tiraba la privada, así que la clave no
  servía para nada; lo rediseñé para que la genere el cliente. Las claves generadas por el servidor antes de ese
  cambio no se sirven.
- **Facturación.** Sin `STRIPE_API_KEY` o `STRIPE_WEBHOOK_SECRET`, el servidor caía en una clave inventada y en una
  verificación de firma que aceptaba cualquier cosa. El servidor llamaba a `consumeQuota`, pero ninguna pieza daba
  esa capacidad, así que no se contaba nada.
- **Tienda.** Hasta la versión de las funciones `store_*` con validador, el plugin las definía sin él, así que por
  HTTP solo las llamaba la master key y cada proyecto las envolvía en funciones propias; esas siguen funcionando.

### Tono de la documentación y versiones al día (2026-12-03)

**Documentación.** Revisé las 117 páginas contra el estándar de zuix. Las investigaciones previas, los ADR y el
archivo tenían autores y equipos inventados, metadatos en inglés en el cuerpo, emojis y frases de folleto: ahora son
notas mías, en español y con la estructura de su plantilla, sin cambiar ninguna decisión. Al contrastarlas con el
código corregí afirmaciones falsas: `06-registro-de-imagenes.md` decía que ningún pipeline publica en GHCR, la IP del
laboratorio es fija y no se elige al arrancar, el ejemplo de Unbound usaba un comodín que Unbound no admite, `zen
deploy` no despliega (construye la imagen o escribe el manifiesto), y varios ADR citaban archivos o rutas que ya no
existen. El Markdown se formatea con `deno.docs.json` (120 columnas, sin reajustar la prosa) y el CI lo comprueba;
`tools/docs-coverage.ts` acepta ahora las celdas alineadas.

**Dependencias.** El CI fallaba por un aviso nuevo de `ws` (GHSA-37g9-w4hg-h9qr): `ws` 8.23.1 en los lockfiles del
motor y del CLI, y en el ejemplo vite-react un `override` solo para la rama 8.x. En el ejemplo, además, `terser` y
`stream-json` (las alertas de Dependabot) y los 56 errores de ESLint que arrastraba. Se quedan en su versión mayor
anterior TypeScript 6 (typescript-eslint no admite la 7) y `@solana/web3.js` 1.x (los adaptadores de wallet la
exigen). Imágenes del CI: Trivy 0.77.0, Checkov 3.4.14, Terraform 1.17.3, Semgrep 1.188.0, el digest nuevo de
`mongo:9.0.8` y `setup-node` v7.2.0. Laboratorio: MariaDB 13.1.2, Qdrant 1.20.3, ScyllaDB 2026.4.0, RustFS 1.0.7,
Zitadel 4.21.0 y Novu 3.21.0; PostgreSQL sigue en 18.7 porque la 19 exige migrar los volúmenes.

**Terraform.** Proveedor AWS 6.74 con los módulos en su última versión mayor y Kubernetes 1.37 (la 1.29 ya no tenía
soporte en EKS). El rol IRSA del VPC CNI confiaba en `kube-system:vpc-cni`, una cuenta de servicio que no usa nadie:
ahora es `kube-system:aws-node`.

### La documentación contra el estándar de zuix (2026-12-02)

`zudocs verify --strict` fallaba con dos anclas rotas: cambié el título de [Métricas](./04-metricas.md) y no los
enlaces que llevaban a él. Lo que no está probado contra servicios reales (Stripe, ScyllaDB, Terraform, la imagen de
GHCR) estaba dicho de pasada; ahora tiene su sección «Lo que no he comprobado». La guía de agentes remitía a una
sección que no existía: ahora enlaza el estándar. `pages.yml` compila con la etiqueta v0.5.0 de zuix (`32274f0`) y no
con el commit de la rama que la precedió. `verify --strict` y el build dan 0 errores y 0 avisos.

### Todo lo demás de la lista, por áreas (2026-12-01)

**Acceso de usuarios.** Revisé las rutas `master` pieza por pieza y abrí las que guardan datos con dueño, con su
comprobación en el handler, listas de campos que rechazan lo demás (142) y 404 para lo ajeno
([Acceso por pieza](./11-acceso-por-pieza.md)): notificaciones,
favoritos y etiquetas, workspace, sesiones de agentes (`userAccess`), instalaciones desde el dispositivo, vistas,
notas, tareas, comentarios y adjuntos, timeline, blog y foro (con acceso premium y categorías privadas), claves
públicas E2EE (el servidor ya no genera ni tira claves privadas), CRM, lectura de órdenes y facturas del ERP,
calendario y correo, y búsqueda, exportación CSV y GraphQL a través del CRUD. CRM, ERP, calendario y correo llevan
un ACL por registro, con migraciones que se lo dan a los registros antiguos desde su dueño. Además:

- las rutas `/roles` del trait `acl`, a las que nunca se llegaba, ya no existen;
- una API key válida cuenta en su propio límite, no en el de la IP; los límites cuentan en MongoDB, compartidos
  entre réplicas (`rateLimit.store`, `mongo` por defecto en producción);
- una API key rechazada junto a una sesión válida responde 401 y queda en la auditoría;
- un verificador de engine-auth que lanza es 503, no un 500;
- `zenithContext` se abre en cada petición: `Zen.DB` dentro de Cloud Code ve la app y el usuario que llamaron.

**Cloud Code.** `onLiveQueryEvent`, `beforePublish` y `onStreamEvent` se ejecutan; el segundo argumento de una
función es el objeto `response` de Parse (`.error`, `.success`) y `CloudFunctionHandler` lo declara; el paquete
exporta `ZenithError` y `ZenithErrorCode`; `Zen.API.defineRoute` y `express.*` se sirven con las reglas del router;
`defineSchema` y las clases de las piezas (`defineTraitSchema`) aparecen en `/schemas` y el CRUD las conoce; CRM y
ERP crean con sus definiciones; las órdenes del ERP viven en `ErpOrder` (migración `erp_001_order_class`);
`Zen.Cells.consume` existe.

**Facturación, observabilidad y tienda.** Cliente real de Stripe sobre `fetch`, con la firma de los webhooks y la
ruta pública; espejo de suscripciones; medición de uso por ventanas y envío a los medidores de Stripe, con un hook
de cuotas. `/ready` consulta la base y la caché. La tienda migra carritos y órdenes a `ownerId`, convierte moneda
con tasas del operador y sus funciones `store_*` llevan validador. ScyllaDB tiene `updateIf`.

**Herramientas.** La base sale de la ruta de `databaseURI`; un binario de `zen compile` carga sus plugins una vez y
`zen compile` los comprueba; `zen plugin sign` deriva la clave pública; un plugin alterado detiene el arranque
también en desarrollo; adiós a `scripts/zen.ts`, a `swagger.json` y a `src/modules`; las tareas de `deno.json`
funcionan; el cliente de celld tiene timeout configurable, exige `https` y responde 502/504; `barrits build` ve los
70 traits; `zen deploy` sondea `/healthz` y `/readyz`.

**Infraestructura y CI.** Imágenes fijadas por digest (y `image-pins.sh` en el CI), CodeQL (sus 19 alertas
iniciales corregidas o descartadas con su razón), imagen del motor en GHCR al etiquetar, módulo de Terraform
aplicable con `fmt` y `validate` en el CI, autenticación MQTT de EMQX contra Zenith, recursos de la VM del
laboratorio y `apps.config.ts` sin las IP del laboratorio.

**Lo que una revisión de la documentación contra el código encontró sin conectar.** gRPC no podía arrancar en
producción porque nadie daba `mtls`: ahora lo da la pieza `ZenithMTls` y el arranque se para con una configuración
rota. `REDIS_URI` no hacía nada: la caché usa Redis o LuxDB cuando lo tiene (cliente RESP propio, claves bajo
`zenith:<appId>:`). `features.graph` conectaba a un Neo4j simulado con una contraseña por defecto: fuera. El
remote_write de Prometheus y el envío a Loki (ADR-006) estaban escritos y sin usar: se activan con
`PROMETHEUS_REMOTE_WRITE_URL` y `LOKI_URL`, y el remote_write manda protobuf con snappy, probado contra Prometheus.
`zen logs --tail` acepta lo mismo que el servidor (1–1000), las rutas `/media/*` que no existían ya no salen en la
OpenAPI y los códigos de error que nadie usaba se usan o se quitaron.

**Ruta local en el historial:** pasa a riesgo aceptado (arriba).

### LiveQuery entre réplicas, `Zen.DB`, canales y archivos compartidos (2026-12-01)

- **LiveQuery entre réplicas.** Los eventos viajan por `_LiveQueryEvent`, una colección _capped_ de la base de la
  app que cada réplica lee con un cursor _tailable_ (`traits/realtime/fanout.ts`). Se elige con
  `liveQuery.fanout` (`local` o `mongo`; `mongo` por defecto en producción) o `ZENITH_LIVEQUERY_FANOUT`. No hace falta
  Redis ni NATS. Lo prueban dos réplicas de la misma app contra MongoDB 9 en `realtime-e2e.test.ts`
  ([LiveQuery](../users/08-livequery.md)).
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
  ([Archivos](../users/06-archivos.md)).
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
  (ver [arriba](#livequery-sala-de-medios-zen-internal-token-archivos-de-usuarios-y-lo-demás-de-prioridad-alta-2026-11-30)).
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
  subida fallida terminaba como si hubiera ido bien; ahora el comando falla. La ayuda de `zen generate` daba
  `localhost:3000` como URL por defecto; es `localhost:1337`.

### Lo que encontré el 2026-11-26 y no era un fallo

El adaptador de MongoDB sí actualiza `updatedAt`: `buildUpdatePayload` descarta el valor que llega y pone
`new Date()` en cada `update`. Lo había apuntado como pendiente, pero el código no lo hace. Desde el 2026-12-01 lo
fija `tests/integration/mongo-adapter-updated-at.test.ts`.

### El CI corre en cada pull request (2026-11-19)

Antes de abrir el repositorio, GitHub no lanzaba las ejecuciones en el repositorio privado y `tools/ship.sh` las
lanzaba a mano. Con el repositorio público, `ci.yml` corre en cada push a `main` y en cada pull request, y las
atestaciones de GitHub, la firma _keyless_ y los rulesets de `main` están activos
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
facturación de minutos), no del repositorio.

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
  [Webhooks y Cloud Code Hooks](../users/09-webhooks-y-hooks.md).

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
