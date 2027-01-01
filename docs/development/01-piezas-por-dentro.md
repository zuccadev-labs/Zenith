---
description: "Cómo se escribe una pieza nueva del motor y cómo se acopla un motor externo con un trait adaptador."
tipo: guia
---

# ¿Cómo añado una pieza al motor o acoplo un motor externo?

Una pieza es un trait de barrits con su entrada en el catálogo; un motor externo se acopla con un trait adaptador
que publica una capacidad. Qué piezas hay y cómo se encienden está en
[Piezas y motores](../users/10-piezas.md).

## Añadir una pieza

1. **Escribe el trait** en `src/traits/<área>/<nombre>.trait.ts` con `createTraitDescriptor`. Reutiliza lo que ya
   existe:
   - `core/trait-utils.ts` (respuestas, paginación, parámetros);
   - `core/crypto.ts` (aleatorios, hashes, HMAC);
   - `security/outbound-http.ts` (peticiones salientes con protección SSRF);
   - `security/webhook-signature.ts` (Standard Webhooks);
   - `security/sanitize.ts` (quitar credenciales antes de enviar);
   - el bus de eventos (`events`, en el núcleo) para publicar y suscribirse;
   - la capa `db` y las capacidades de otros traits.
2. **Declara lo que necesita** con `consumes` y lo opcional con `uses:<capacidad>`. Lo opcional no debe romper la
   pieza si falta.
3. **Expón sus rutas** en una capacidad cuya clave contenga `routes` (`miarea_routes`), con `access` y `_openapi`.
   El router las monta, la OpenAPI las documenta y la prueba de paridad comprueba que coinciden.
4. **Añade una entrada** en `src/traits/catalog.ts` con su `id`, su `group` y su `default`.
5. Las pruebas del catálogo comprueban que la pieza no está repetida, que el motor compone sin ella y que su
   dependencia, si la tiene, está declarada.
6. **Descríbelo para barrits** en el JSDoc del `export const <Nombre>Trait`, no en el del módulo:
   `@barrits-trait <name>` (el mismo `name` del descriptor), `@barrits-provides`, `@barrits-consumes`,
   `@barrits-tags uses:…` y `@barrits-runtime deno`. `deno task barrits build .` (en `zenith-backend/`) escribe
   `.barrits/build-manifest.json` con todos los traits y avisa si algo no cuadra.

### `barrits build`

`deno task barrits build .` describe hoy 77 traits: los 71 de `src/traits/` y 6 de fuera (los adaptadores de
`src/adapters/` y `src/core/server.trait.ts`). barrits 0.3.2 solo lee los JSDoc bajo una carpeta `traits/`, así que
`barrits.config.ts` pasa esos 6 como `contracts.traits`, leídos de su mismo JSDoc. El CLI además exige una carpeta
`barrits/`; por eso existe `zenith-backend/barrits/`, vacía. El trait de las funciones de tiempo de ejecución
(`core/runtime-features.ts`) no aparece: se crea al arrancar, a partir de la configuración.

Quedan siete avisos, que no son errores: tres adaptadores de base de datos proveen `database-crud` (a propósito: se
elige uno); el JSDoc de `ZenithParseConfig` nombra una capacidad, `fallback-routes`, que solo da al arrancar; y `ZenithCloudHooks`, `ZenithJobQueue` y `ZenithWebhookManager` se crean con una función
(`createJobQueueTrait()`…) en lugar de llamar a `createTraitDescriptor` en el propio `export`.

Antes las etiquetas estaban en el JSDoc del módulo, que barrits no asocia a ningún `export`, y
`barrits.config.ts` usaba claves (`traitsDiscovery`, `conventions`) que barrits ya no lee: `barrits build` no
encontraba ningún trait.

## Acoplar motores externos

Un motor del ecosistema, como engine-auth o los motores de zutool, se acopla siempre igual: **un trait adaptador
que publica una capacidad**. Las demás piezas consumen la capacidad, sin saber si detrás hay un servicio HTTP,
una biblioteca nativa o una implementación en memoria.

| Cómo corre el motor                       | Cómo se acopla                                                                                                                       | Ejemplo en Zenith                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Servicio aparte (HTTP/gRPC)               | El trait llama a su API con `fetch` o el cliente gRPC, con la URL y las credenciales de `zen.config.ts`                              | engine-auth: login, refresco y revocación (`traits/auth/engine-auth.ts`) |
| Biblioteca nativa (`.so`/`.dll`/`.dylib`) | `openFeature("<feature>")` de `@zuccadev-labs/syncbin-ffi` carga la biblioteca de esa feature por FFI; el trait expone sus funciones | JWT con `auth.verify` de `auth_core` o `auth` (`engine-auth.ts`)         |
| Dentro del proceso                        | El trait implementa la capacidad directamente                                                                                        | Caché LRU, cola de trabajos                                              |

Reglas:

- **Inyectable para pruebas.** El adaptador acepta su cliente o su biblioteca como opción (`fetch`, `feature`).
  Así se prueba sin el motor real: `tests/unit/engine-auth-facade.test.ts` inyecta `fetch` y la feature en la
  fachada de `engine-auth.ts`.
- **Una capacidad por responsabilidad** (`user-manager`, `storage`, `vectordb`…). Cambiar de motor es cambiar
  de adaptador, no de consumidores.
- **Opcional cuando se puede.** Si las demás piezas pueden vivir sin el motor, lo declaran con `uses:` y el
  adaptador es una pieza más del catálogo, que se enciende y se apaga como las otras.
- **Versionado independiente.** Cada motor publica su paquete (JSR, npm o la biblioteca nativa) y Zenith declara
  un rango compatible en `deno.json` (`@zuccadev-labs/barrits@^0.3.2`, `@zuccadev-labs/syncbin-ffi@^0.3.1`); la
  versión exacta la fija `deno.lock`. Los dos están exentos de `minimumDependencyAge`, así que una versión nueva
  entra sin esperar las 24 h. Mejorar un motor no obliga a tocar las demás piezas.

## Ponerse entre el motor y la base de datos

Una pieza que decide dónde se guarda cada clase da la capacidad `database-layer` (`core/database-layer.ts`): el
arranque le pasa el adaptador de la base principal y usa el que devuelve. Queda debajo de `database-crud`, y por tanto
debajo de `db`, del CRUD, de `Zen.DB`, del esquema, de las migraciones y del cifrado de campos: nada se la salta. Lo
único que va directo a la base principal son colecciones del propio motor (`_Installation` al crear su índice,
`_GlobalConfig`, las API keys, el límite de peticiones y el fan-out de LiveQuery).

Hoy la da una pieza, `classDatabases` (`traits/databases/`): `routed-adapter.ts` reparte cada llamada según la clase, y
la colección de una relación (`_Join:<campo>:<Clase>`) va con su clase. `closeConnections()` cierra lo que la capa
abrió, después de parar el trabajo en segundo plano (`core/lifecycle.ts`). Cómo se usa está en
[Varias bases de datos](../users/25-varias-bases-de-datos.md).

## Sesiones de engine-auth

Cómo guarda Zenith una sesión de Parse respaldada por engine-auth (la guía de uso está en
[Usuarios y sesiones](../users/04-usuarios-y-sesiones.md); el código, en `zenith-backend/src/traits/auth/engine-auth.ts`):

- El `sessionToken` (`r:` y 64 caracteres hexadecimales) es un identificador opaco. `_Session` solo guarda su
  SHA-256, el refresh token de engine-auth sellado con AES-256-GCM (`sessionKey`) y la identidad del último token
  de acceso verificado. Un cliente de Parse nunca ve un token de engine-auth.
- Mientras el token de acceso está vigente, una petición se resuelve desde `_Session`, con una caché de 5 s por
  instancia. Después, una sola instancia lo renueva bajo un arrendamiento (`updateIf`), para que dos peticiones
  simultáneas no presenten el mismo refresh token: engine-auth lo tomaría como un robo y cerraría la sesión.
- Funciona sobre MongoDB y sobre ScyllaDB, donde el arrendamiento es una transacción ligera (`IF`); con ScyllaDB lo
  he probado contra un nodo, no contra un clúster ([abajo](#scylladb-como-base-de-datos)).

## ScyllaDB como base de datos

:::warning

Hoy no se puede usar: el arranque necesita MongoDB para las cuentas, las claves, la configuración y el bus entre
réplicas, y con `databaseURI` `scylla://` se detiene. Lo que sigue describe el adaptador, que tiene sus pruebas pero
ninguna app lo usa como base principal.

:::

Con `databaseURI` `scylla://host:9042/<keyspace>` (o `cassandra://`) la pieza `database` usa `ScyllaAdapter`, con el
cliente conectado a ese keyspace. Lo que hay que saber:

- **Tablas:** cada clase es una tabla con clave primaria `id`, que es el `objectId` de Zenith. Los nombres de clase
  y de campo tienen que ser identificadores CQL simples (letras, números y `_`); otro nombre se rechaza en vez de
  acabar dentro de la sentencia. El adaptador los escribe entre comillas, así que las tablas se crean con los nombres
  entre comillas: sin ellas, CQL pasa `leaseUntil` a minúsculas y no admite `_Session`. Los valores van siempre como
  parámetros de una sentencia preparada. Las tablas tienen que existir: el adaptador solo crea las de las relaciones.
- **Tipos de columna:**

  | Valor de Parse                                | Columna                         | Se lee como                                   |
  | --------------------------------------------- | ------------------------------- | --------------------------------------------- |
  | `createdAt`, `updatedAt`                      | `timestamp`                     | Cadena ISO, como con MongoDB                  |
  | Date (`{"__type": "Date", "iso"}`)            | `timestamp`                     | `Date`; el CRUD responde `{"__type": "Date"}` |
  | GeoPoint                                      | `frozen<tuple<double, double>>` | `{"__type": "GeoPoint"}` (latitud primero)    |
  | Pointer, File y la marca de un campo Relation | `frozen<map<text, text>>`       | El mismo objeto                               |
  | Número entero grande                          | `bigint`                        | Número                                        |

  Un valor que no cabe en la columna tal cual (un decimal en un `bigint`, un texto en un `boolean`) responde 111: el
  cliente de Cassandra lo convertía o lo cortaba sin avisar. Una clase sin tabla o un campo sin columna responde 102.
  Una columna que la fila no tiene (`null`) no aparece en el objeto. `update` y `updateIf` escriben `updatedAt` con
  la hora de la escritura e ignoran el `createdAt` y el `updatedAt` que reciben, como el adaptador de MongoDB: toda
  tabla que se actualiza necesita la columna `updatedAt`.
- **Relaciones:** los miembros de la relación `<campo>` de `<Clase>` (`_Join:<campo>:<Clase>` en Parse Server) van
  a la tabla `_Join_<n>_<campo>_<Clase>`, donde `<n>` es la longitud del nombre del campo (así dos relaciones no
  comparten tabla). El adaptador la crea la primera vez que la usa, con `owningId` y `relatedId` y un índice en cada
  uno; un miembro es una fila con id fijo, así que añadirlo dos veces no lo duplica. `AddRelation`, `RemoveRelation`
  y `Batch` funcionan desde el CRUD y desde una pieza que escribe con `db`, y `$relatedTo` lee esa tabla. El nombre
  completo no puede pasar de 48 caracteres.
- **Escribir:** crear es `INSERT … IF NOT EXISTS`: con un `objectId` que ya existe falla con el código 11000, como en
  MongoDB, y el CRUD responde 137. Actualizar y borrar llevan `IF EXISTS`: en CQL, un `UPDATE` de una fila que no está
  la crea a medias. Son transacciones ligeras, así que cada escritura cuesta más que una simple. `update` entiende
  `Increment` y `Delete`; las demás operaciones atómicas (`Add`, `AddUnique`, `Remove`) responden 102.
- **Filtros:** igualdad y `$lt`, `$lte`, `$gt`, `$gte` y `$in`. Los demás responden 102 y no leen nada: `$ne`, `$nin`,
  `$or`, `$regex`, `$exists`, los campos con punto y buscar `null`, porque CQL no busca filas sin valor. Un filtro por algo que no sea `objectId` lleva
  `ALLOW FILTERING`: funciona, pero recorre la tabla. Para clases grandes hace falta un índice o una tabla pensada
  para esa consulta.
- **Consultas geográficas:** `$nearSphere` (con o sin distancia máxima), `$within` con `$box` y `$geoWithin` con
  `$polygon` o `$centerSphere`. Sin índice geográfico, la base filtra por la franja de latitudes que la condición
  permite (las tuplas se comparan por la latitud primero) y Zenith comprueba la condición exacta con la distancia
  sobre la esfera (6371 km de radio) y ordena por distancia. Una consulta que leería más de 10 000 filas
  (`MAX_SCAN`) responde 102. Diferencias con MongoDB: `$box` es un rango de latitudes y longitudes y `$polygon`
  se comprueba sobre el plano de las coordenadas, no con arcos sobre la esfera.
- **`order` y `skip`:** CQL solo ordena por columnas de agrupación y no sabe saltar filas. El adaptador lee todos los
  objetos que cumplen el filtro, los ordena como MongoDB (`compareByOrder`: sin valor primero, fechas por su hora,
  mayúsculas antes que minúsculas) y corta la página; los empates van por `objectId`. Si tendría que leer más de
  10 000 filas (`MAX_SCAN`) responde 102 en vez de devolver una página de una parte. Sin `order` ni `skip` no hay
  tope: la base aplica el `limit`.
- **`updateIf`** usa transacciones ligeras: `UPDATE … WHERE id = ? IF <condiciones>`, y solo se da por hecho si
  Scylla responde `[applied] = true`. CQL no sabe sumar a una columna normal, así que un `Increment` lee el valor,
  añade `IF columna = <lo leído>` y, si solo falló eso porque otra escritura se adelantó, vuelve a leer y lo
  reintenta (hasta 5 veces). `AddUnique` y `Remove` no están soportados dentro de `updateIf`.
- **Lo que dependía de `updateIf`** ya no se rechaza sobre Scylla: el arrendamiento de las sesiones de engine-auth
  (antes, `engineAuth` sobre Scylla hacía fallar el arranque), la reserva de stock y el checkout del
  [plugin de tienda](../users/15-tienda.md) y el reparto de trabajo del outbox.

Lo he probado con un cliente de Cassandra simulado que comprueba cada sentencia CQL
(`tests/unit/scylla-adapter.test.ts`) y contra un nodo de ScyllaDB en Docker (`tests/integration/scylla-adapter.test.ts`,
con `ZENITH_TEST_SCYLLA=host:puerto`): fechas, GeoPoints y las cinco consultas geográficas, relaciones escritas como
las escribe el CRUD y con `AddRelation`/`RemoveRelation`, `$relatedTo`, `updateIf` con `Increment`, ids repetidos, filas que no existen, valores que no caben, `order` y `skip`, y
lecturas de más de una página (5000 filas). El orden lo
compara con el de un MongoDB real `tests/integration/scylla-order-parity-mongo.test.ts`, con las filas servidas por el
cliente simulado.

### Lo que no he comprobado

- Un clúster de ScyllaDB: solo un nodo, y en la CI no hay ScyllaDB. Tampoco cómo se comportan las transacciones
  ligeras de `updateIf` con mucha contención entre réplicas.
- El CRUD entero sobre ScyllaDB: sus filtros de ACL usan `$or` y la búsqueda de roles campos con punto
  (`users.objectId`), que el adaptador no traduce a CQL; la prueba contra el nodo llama al adaptador como lo llama
  el CRUD, no por `/classes`.
