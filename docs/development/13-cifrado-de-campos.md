---
description: "Cómo funciona por dentro la pieza fieldEncryption: el adaptador decorado, el contrato con el engine-vault de syncbin, las claves por tenant, los índices ciegos, la migración, la rotación, la destrucción de claves de un cliente, el ajuste de LiveQuery y qué camino de datos cubre cada parte."
tipo: explicacion
---

# ¿Cómo cifra Zenith los campos sensibles por dentro?

Decorando el adaptador de la base de datos. La pieza `fieldEncryption` (`zenith-backend/src/traits/fieldencryption/`)
envuelve el adaptador (`database-crud`) antes de que el arranque lo inyecte (`mod.ts`, `injectDatabase`): todo lo que
escribe pasa por él cifrado y todo lo que lee sale en claro. Lo que el usuario ve está en
[Cifrado de campos](../users/22-cifrado-de-campos.md).

## Por qué en el adaptador

Lo puse ahí y no en el CRUD porque el CRUD no es el único que escribe: `Zen.DB`, el CRM, las exportaciones, la
autenticación y los jobs usan `db` o el adaptador directamente. En el adaptador no hay un camino que se escape, y nada
por encima tiene que saber que existe el cifrado. El precio es que el adaptador no conoce la petición: el tenant se
saca de la fila (`tenantId` en una clase `tenantScoped`) o es la app.

## Archivos

| Archivo                         | Qué hace                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `key-wrap-provider.ts`          | La interfaz `KeyWrapProvider` y su adaptador al engine-vault. El único archivo que conoce el contrato                    |
| `field-crypto.ts`               | `KeyRing` (claves de datos), `FieldCrypto` (sellar, abrir, reescribir consultas, decorar el adaptador, migrar, recifrar) |
| `field-encryption.trait.ts`     | La pieza: configuración, carga, rutas `/field-encryption/*` (master), auditoría de destrucciones y ajustes               |
| `boot.ts`                       | Las comprobaciones del arranque                                                                                          |
| `tests/unit/_keywrap_double.ts` | El doble de las dos funciones del engine-vault (mismo JSON, formas y códigos), detrás del adaptador real, `testOnly`     |

## El contrato con el engine-vault

`vault_keywrap` 0.2.0 y `vault` 1.2.0, publicados y firmados en registry.zucca.dev. JSON por
`Feature.call`/`callAsync` de `@zuccadev-labs/syncbin-ffi`:

| Función         | Operación       | Argumentos                                           | Respuesta                     |
| --------------- | --------------- | ---------------------------------------------------- | ----------------------------- |
| `vault_keywrap` | `dek.new`       | `{tenant, keyring}`                                  | `{kid, alg, wrapped, dek}`    |
| `vault_keywrap` | `dek.unwrap`    | `{tenant, wrapped, keyring}`                         | `{dek, kid, current}`         |
| `vault_keywrap` | `dek.rewrap`    | `{tenant, wrapped, keyring}`                         | `{wrapped, kid}`              |
| `vault_keywrap` | `dek.destroy`   | `{tenant, keyring}`                                  | `{destroyed, kid, immediate}` |
| `vault_keywrap` | `blind`         | `{tenant, field, value, purpose: "zenith", keyring}` | `{mac}`                       |
| `vault`         | `envelope.seal` | `{key, aad, plaintext}`                              | `"zseal:v1:…"`                |
| `vault`         | `envelope.open` | `{key, previousKeys?, aad, sealed}`                  | `{value, sealed, current}`    |

- **`keyring`** es `fieldEncryption.keyring`, `{provider, ref}`, y va en cada operación de `vault_keywrap`. Es
  obligatorio: `configure` falla sin él (`keyringOf` en `key-wrap-provider.ts`), y también si el `keyring` o
  `fieldEncryption` traen `key`, `keyPath` o `masterKey`. `vault_keywrap` acepta también una clave maestra (`key`,
  `keyPath`), y rechaza `keyring` junto a ella salvo en `dek.unwrap` y `dek.rewrap`; Zenith no usa nunca ese camino.
  Su esquema no admite más campos que `provider` y `ref` (`additionalProperties: false`), y `provider` solo `local`
  en esta versión.
- **`local`** crea el directorio `ref` con 0700 y `master.key` con 0600 al primer uso, o toma la maestra de
  `SYNCBIN_KEYRING_MASTER` (64 hex) sin crear archivo. Dentro guarda una KEK por tenant (`tenants/`).
- **`kid`** es el id de la KEK del tenant (16 hex), creada al primer uso. `wrapped` es
  `zwrap:v2:aes256gcm-wrap:<kid>:<base64url>`; `alg`, `aes256gcm-wrap`. `dek` son 64 hex: el adaptador los pasa a
  bytes para la caché (que se pone a cero) y otra vez a hex como `key` de `envelope.*`.
- **`current: false`** en `dek.unwrap` dice que la abrió una maestra anterior; con `local` no pasa todavía, porque no
  hay rotación de la maestra.
- **`dek.destroy`** borra la KEK del tenant y responde su `kid` (`null` si no tenía, así que repetirlo no falla).
  Después `dek.unwrap` y `dek.rewrap` de lo que envolvía fallan con código `invalid` y «tenant key destroyed
  (<kid>)»: el adaptador lo convierte en `TenantKeyDestroyedError` y `revealRow` lo lee como un tenant destruido
  (`null`, no el error 1). `immediate: false` diría que el keyring solo lo programó; la pieza lo devuelve como
  `keyringImmediate: false` y lo audita (`zenith.keyring_immediate`). `info().operations` siempre la lista en 0.2.0;
  si faltara, `loadFeature` para el arranque.
- **`blind`** es un MAC de 16 bytes en base64url (22 caracteres), con una clave derivada de la KEK del tenant: un
  `dek.destroy` invalida también los `_bi_*`. `tenant`, `field` y `purpose` no pueden llevar `|`: el adaptador lo
  comprueba antes de llamar, y `configure` rechaza un `appId` con `|` (el tenant es `appId` o `appId/tenantId`, y
  `tenantId` cumple `TENANT_ID_PATTERN`; `field` es `Clase.campo`, y ni la clase ni el campo admiten `|`). `value`
  es la forma canónica del valor (`s:`, `n:`, `b:`, `d:<ISO>`), para que una fecha en ISO y
  un `Date` den el mismo.
- **`envelope.seal/open`**: `aad`, `plaintext` y `value` son texto UTF-8 (Zenith sella JSON, y el AAD es
  `tenant|clase|objectId|campo`); `key` y `previousKeys`, 64 hex. `envelope.open` responde `sealed: false` cuando lo
  que recibe no es un sobre y lo devuelve tal cual: el adaptador lo rechaza. Con `current: false` (lo abrió una de
  `previousKeys`) el adaptador lo vuelve a sellar con `key`, que es lo que usa el recifrado.
- No uso `seal`/`open` a secas: no llevan AAD.
- Las operaciones de claves van por `callAsync`; `envelope.*` por `call`.

La carga abre las dos funciones (de `libDir`, `$SYNCBIN_LIB_DIR` o, con `installed`, del manifiesto de syncbin con
su sha256) y comprueba con `info()` que están las operaciones, `dek.destroy` incluida. Si syncbin renombra algo,
cambia solo `key-wrap-provider.ts`.

### Qué hace la biblioteca real que el adaptador no impide

Tras `dek.destroy`, `dek.new` y `blind` para ese tenant crean una KEK nueva. Zenith no los llama para un tenant
destruido gracias a la lápida (`_TenantKeyShred`); si alguien borra la lápida (una copia restaurada de toda la base),
una consulta de igualdad crea una KEK nueva que no abre nada viejo. La prueba con la biblioteca real lo recorre.

## Claves de datos

- `_TenantKey`: `{objectId: "<sha256(tenant)[0..24]>.<generación>", tenant, generation, alg, kek, wrapped,
  createdAt}`. El `kid` de un valor guardado es ese `objectId`. Se lee y escribe con el adaptador **sin decorar**; el
  decorado la esconde (lecturas vacías, escrituras 119, fuera de `listClasses`).
- La primera clave de un tenant se crea al primer uso. Dos instancias a la vez chocan en el `objectId` (E11000 en
  MongoDB) y la segunda usa la de la primera.
- Desenvueltas, en un mapa con TTL (`cacheTtlSeconds`, 5 min por defecto) y un máximo de 1000; al salir, `fill(0)`. La
  clave viaja al engine-vault en hex en cada sellado, y el valor en claro como texto: esas copias en cadenas de
  JavaScript no se pueden poner a cero.
- La generación activa de un tenant se recuerda 30 s: tras una rotación en otra instancia, se sigue sellando con la
  anterior como mucho ese tiempo, y lo sellado sigue abriéndose.

## Destruir las claves de un cliente

`KeyRing.shred(tenant)`, desde `POST /field-encryption/keys/shred` o desde `deleteTenant` de la pieza `multiTenant`:

1. Inserta la lápida en `_TenantKeyShred`: `{objectId: "<sha256(tenant)[0..24]>", tenant, shreddedAt}`. El
   `objectId` fijo hace que una segunda destrucción choque (E11000) y diga `already: true`. No se borra nunca.
2. Borra cada fila de `_TenantKey` de ese tenant (las busca primero, por páginas de 200, y luego las borra).
3. Olvida y pone a cero sus claves en memoria y su generación activa.
4. La pieza llama a `destroyTenant` (`dek.destroy`; `keyring: destroyed` o `failed`) y escribe la línea de
   auditoría.

**Que ninguna instancia vuelva a crearle una clave.** `#create` lee la lápida sin memoria antes de pedir `dek.new`, y
otra vez después de insertar la fila: si la destrucción llegó entre las dos, borra la fila que acaba de crear, pone la
clave a cero y responde 119 sin haber sellado nada. Lo decidí así, y no con una vuelta atrás auditada, porque un
«reactivar» tendría que crear claves nuevas para un id cuyos datos viejos ya no se abren: es un cliente nuevo, y para
eso hay otro id. La pieza `multiTenant` se niega a crear un cliente con un id destruido.

**Cuánto tarda otra instancia en enterarse.** `KeyRing.dek()` comprueba la lápida antes de mirar la caché, así que una
clave en memoria no sirve más allá de `shredCheckMs` (5 s): «destruido» se recuerda para siempre, «no destruido» como
mucho 5 s. Cuesta una lectura de `_TenantKeyShred` por tenant y por instancia cada 5 s, con el mapa acotado. No me
fié solo de `cacheTtlSeconds` (300 s por defecto). `active()`, `rotate()` y `revealRow` pasan por la misma
comprobación.

**Cómo se leen sus filas.** `revealRow` devuelve `null` en cada valor sellado de un tenant destruido, en vez del error
1: una lista con varios clientes no se rompe por uno, y `null` es lo que se lee de un dato suprimido. En una consulta
de igualdad, `rewriteWhere` no calcula MAC para un tenant destruido, así que no encuentra sus filas. `reencryptPage`
se salta sus filas; `encryptPage` pone a `null` lo que de ese tenant frenaría una migración (un valor en claro, o uno
sellado sin índice ciego en un campo que pasa a `searchable`).

**El límite que no puedo cerrar desde aquí.** `dek.destroy` borra la KEK del keyring vivo, no de sus copias: una copia
del directorio del keyring (`local`) hecha antes, más una de `_TenantKey`, desenvuelve las claves destruidas. Por eso
la guía de uso pide dejar ese directorio fuera de las copias generales o con retención corta. Una copia de
`_TenantKey` sola ya no abre nada (lo prueban el doble y la biblioteca real).

## El ajuste de LiveQuery

`_FieldEncryptionSettings` guarda una fila, `{objectId: "settings", liveQueryOnSensitive, updatedAt}`, escrita por
`PUT /field-encryption/settings` (master) y auditada. `FieldCrypto.settings()` la lee con 10 s de memoria; si no hay
fila, vale `fieldEncryption.liveQueryOnSensitive` de la configuración, y si no, `equality`. Lo guardado gana siempre,
así que una réplica arrancada con otra configuración sigue lo que se guardó.

La pieza `realtime` llama a `checkLiveQueryWhere` (opcional, `uses:field-encryption`) al final de cada `subscribe` y
`update`, después de `beforeSubscribe` y de sus propias comprobaciones. Con `equality` recorre el `where` (también
`$or`, `$and`, `$nor`, hasta 16 niveles; más, 102) y acepta en un campo sensible lo mismo que `fieldCondition` acepta
en `/classes`: `$exists`, igualdad con `null` y, si es `searchable`, `$eq`, `$in`, `$ne`, `$nin`. El resto, un camino
dentro del campo o un `_bi_*` responden 102. No distingue la master key: `/classes` tampoco lo hace.

## Consultas

`rewriteWhere` recorre el `where` (también dentro de `$or`, `$and`, `$nor`) y cambia cada condición sobre un campo
sensible: igualdad a `_bi_<campo>`, `$exists` tal cual, el resto 102. En una clase `tenantScoped` el MAC depende del
tenant: si el `where` fija `tenantId` (lo hace siempre el CRUD para quien no es master), se usa ese; si no, se
calcula para la app y cada tenant con claves (hasta 200; más, 102 pidiendo `tenantId`).

## Migración y rotación

- `_FieldEncryptionState` marca los campos en migración: mientras están, un valor en claro se lee tal cual y la
  igualdad mira también el campo en claro. Fuera de ella, un valor en claro es error 1.
- `encryptPage` escribe con `updateIf` condicionado al valor leído (o a `updatedAt` en un `Object`/`Array`).
- La última página espera `MIGRATION_SETTLE_MS` (35 s) desde el inicio: el esquema se relee cada 30 s en cada
  instancia (`schema.trait.ts`).
- `reencryptPage` abre con la clave activa y la vieja en `previousKeys`, y guarda lo que devuelve, condicionado a
  `campo.ct`.

## Qué cubre cada camino

| Camino                                           | Cómo queda cubierto                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| REST, `/batch`, GraphQL, `include`, subconsultas | Pasan por `db` → adaptador decorado                                                                                 |
| Triggers                                         | Ven lo que el CRUD tiene antes de escribir y lo que devuelve el adaptador: en claro                                 |
| `Zen.DB`                                         | El CRUD o el `database-crud` de la app: ambos decorados                                                             |
| LiveQuery en el proceso                          | Recibe el objeto que devuelve el CRUD: en claro, sin `_bi_*`                                                        |
| LiveQuery entre réplicas                         | `codecFanout` sella los campos sensibles antes de `_LiveQueryEvent` y los abre al recibirlos                        |
| Agregaciones y `distinct`                        | 102 si nombran un campo sensible o `_bi_*`; la salida se limpia de valores cifrados y `_bi_*`                       |
| Exportaciones (CSV, RGPD)                        | Leen por `db`: en claro para quien puede exportar                                                                   |
| `zen parse import`                               | Escribe directo en MongoDB: se niega si el destino tiene campos sensibles                                           |
| `encryptPII` de `compliance`                     | Con la pieza, exige que el campo sea `sensitive` y deja el cifrado al adaptador; sin ella, Vault Transit como antes |
| Logs                                             | Solo clase, campo y objectId; nunca valores, claves ni textos sellados (hay una prueba)                             |
| Metadatos de archivos                            | No aplica: un `File` no puede ser sensible, y los archivos van al almacenamiento de objetos                         |

## Lo que no he comprobado

- La biblioteca real solo en linux/amd64, con el keyring `local` y MongoDB
  (`tests/integration/field-encryption-engine-vault.test.ts`, que se omite sin `SYNCBIN_LIB_DIR` o sin
  `ZENITH_TEST_MONGO_URI`). El CI no la descarga: allí solo corre el doble.
- ScyllaDB: sin prueba; su `INSERT` sobrescribe, así que la carrera de la primera clave no está protegida.
- `_User`: no admite campos sensibles; engine-auth y el perfil leen `_User` por campos.
- `immediate: false`: ningún keyring publicado lo responde; solo el doble de pruebas.
- Varias instancias sobre un mismo directorio `local` compartido por red.
- Una suscripción de LiveQuery hecha con `any` no se revisa al pasar a `equality`: sigue hasta que el cliente la
  renueve.
- La destrucción de claves y el ajuste de LiveQuery sobre ScyllaDB: sin prueba (sí sobre MongoDB real).
- El rendimiento: cada valor sensible es una llamada FFI al leer y otra al escribir, y cada consulta de igualdad una
  por valor y tenant. No lo he medido.
