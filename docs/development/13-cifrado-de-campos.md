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

`vault_keywrap` 0.3.0 y `vault` 1.3.0 (engine-vault 0.3.0, con `keyring_hashicorp` 0.1.0), publicados y firmados en
registry.zucca.dev, más `keyring.check` de `vault_keywrap` 0.4.0. La prueba de integración pasa con engine-vault 0.3.1
(`vault_keywrap` 0.3.1, `keyring_hashicorp` 0.1.1), 0.3.2 (`vault_keywrap` 0.4.0, `vault` 1.3.1,
`keyring_hashicorp` 0.1.2) y, en el CI, 0.10.1 (`vault_keywrap` 0.6.0, `vault` 1.3.2, `keyring_hashicorp` 0.2.0). Entre la
0.3.1 y la 0.3.2 el esquema de cada operación que usa Zenith es el mismo
(`features.json` de las dos, comparado): solo se añade `keyring.check`. JSON por `Feature.call`/`callAsync` de
`@zuccadev-labs/syncbin-ffi`:

| Función         | Operación       | Argumentos                                           | Respuesta                            |
| --------------- | --------------- | ---------------------------------------------------- | ------------------------------------ |
| `vault_keywrap` | `dek.new`       | `{tenant, keyring}`                                  | `{kid, alg, wrapped, dek}`           |
| `vault_keywrap` | `dek.unwrap`    | `{tenant, wrapped, keyring}`                         | `{dek, kid, current}`                |
| `vault_keywrap` | `dek.rewrap`    | `{tenant, wrapped, keyring}`                         | `{wrapped, kid}`                     |
| `vault_keywrap` | `dek.destroy`   | `{tenant, keyring}`                                  | `{destroyed, kid, immediate}`        |
| `vault_keywrap` | `blind`         | `{tenant, field, value, purpose: "zenith", keyring}` | `{mac}`                              |
| `vault_keywrap` | `keyring.check` | `{keyring}`                                          | `{provider, feature, version, path}` |
| `vault`         | `envelope.seal` | `{key, aad, plaintext}`                              | `"zseal:v1:…"`                       |
| `vault`         | `envelope.open` | `{key, previousKeys?, aad, sealed, strict: true}`    | `{value, sealed, current}`           |

- **`keyring`** es `fieldEncryption.keyring`, `{provider, ref}`, y va en cada operación de `vault_keywrap`. Es
  obligatorio: `configure` falla sin él (`keyringOf` en `key-wrap-provider.ts`), si `provider` no es `local` ni
  `hashicorp`, si trae otro campo que `provider` y `ref` (un `token`, una dirección o un `namespace` de Vault no
  entran nunca en la configuración) y si el `keyring` o `fieldEncryption` traen `key`, `keyPath` o `masterKey`.
  `vault_keywrap` acepta también una clave maestra (`key`, `keyPath`), y rechaza `keyring` junto a ella salvo en
  `dek.unwrap` y `dek.rewrap`; Zenith no usa nunca ese camino. Su esquema tampoco admite más campos que `provider` y
  `ref` (`additionalProperties: false`).
- **`local`** crea el directorio `ref` con 0700 y `master.key` con 0600 al primer uso, o toma la maestra de
  `SYNCBIN_KEYRING_MASTER` (64 hex) sin crear archivo. Dentro guarda una KEK por tenant (`tenants/`).
- **`hashicorp`** es la función `keyring_hashicorp`, que `vault_keywrap` carga la primera vez que hace falta, de la
  primera carpeta cuyo `features.json` la lista con su sha256: `SYNCBIN_KEYRING_DIR`, `SYNCBIN_LIB_DIR` o la carpeta
  de `libzutool_vault_keywrap` (la de `libDir`). Una biblioteca sin esa entrada no se carga nunca, aunque esté al
  lado: el despliegue lleva el `features/features.json` del paquete de engine-vault junto a las bibliotecas. `ref` es la ruta
  del motor Transit (`transit`). El conector lee del entorno del proceso `SYNCBIN_KEYRING_VAULT_ADDR`,
  `SYNCBIN_KEYRING_VAULT_TOKEN` (obligatoria con la dirección) y `SYNCBIN_KEYRING_VAULT_NAMESPACE` (desde la 0.1.1);
  sin `SYNCBIN_KEYRING_VAULT_ADDR`, `VAULT_ADDR`, `VAULT_TOKEN` (o `~/.vault-token`) y `VAULT_NAMESPACE`, sin mezclar
  nunca los dos juegos. Recomiendo las `SYNCBIN_KEYRING_VAULT_*`: `VAULT_ADDR` es también la del plugin de Vault de
  Zenith (`adapters/vault.adapter.ts`, las claves de `Zen-Internal-Token`), y con ella los dos compartirían Vault y
  token. Zenith no lee ni pasa ninguna de ellas. Cada tenant es una clave de Transit
  `syncbin-<32 hex>`, y un tenant destruido deja otra, `syncbin-<32 hex>-destroyed`, que es la marca. Usa de Transit
  `keys/<nombre>` (leer, crear, `config` con `deletion_allowed` y borrar), `encrypt/`, `decrypt/` y `hmac/`: la
  política está en la [guía de uso](../users/22-cifrado-de-campos.md#hashicorp-vault).
- **`kid`** es el id de la KEK del tenant (16 hex), creada al primer uso. `wrapped` es
  `zwrap:v2:<alg>:<kid>:<base64url>`, con `alg` `aes256gcm-wrap` (`local`) o `hc-transit` (`hashicorp`). Lo que
  guardó la 0.2.0 con `local` (`zwrap:v2`, sobres e índices ciegos) se abre igual con la 0.3.0; el esquema admite
  también `zwrap:v1`. `dek` son 64 hex: el adaptador los pasa a bytes para la caché (que se pone a cero) y otra vez a
  hex como `key` de `envelope.*`.
- **`current: false`** en `dek.unwrap` dice que la abrió una maestra anterior: el adaptador llama a `dek.rewrap`. Con
  `local` no pasa todavía, porque no hay rotación de la maestra; con `hashicorp` pasa al rotar la clave de Transit
  (`keys/<nombre>/rotate`), y el `kid` reenvuelto es el mismo.
- **`dek.destroy`** borra la KEK del tenant y responde su `kid` (`null` si no tenía, así que repetirlo no falla). Es
  definitivo: después `dek.unwrap` y `dek.rewrap` de lo que envolvía fallan con código `invalid` y «tenant key
  destroyed (<kid>)», y `dek.new` y `blind` de ese tenant también, con «tenant key destroyed (<kid>): pass
  allowRecreate…». El adaptador convierte las cuatro en `TenantKeyDestroyedError`. Zenith **nunca** manda
  `allowRecreate`: devolverle claves a un cliente destruido no es una decisión del servidor. `immediate: false` diría
  que el keyring solo lo programó; la pieza lo devuelve como `keyringImmediate: false` y lo audita
  (`zenith.keyring_immediate`). `info().operations` siempre la lista desde la 0.2.0; si faltara, `loadFeature` para
  el arranque.
- **`keyring.check`** (`vault_keywrap` 0.4.0) busca y carga el conector del keyring y comprueba que responde
  `kek.wrap`, `kek.unwrap`, `kek.destroy` y `kek.mac`, sin tocar ninguna clave; `ref` se acepta pero no se usa. Con
  `local` no carga nada (`feature: "vault_keywrap"`, `path: null`). engine-vault no tiene configuración de keyrings:
  el keyring viaja en cada petición, así que sin esta llamada un conector mal instalado aparecería en la primera
  operación que lo usa. `load()` de la pieza la llama una vez con `fieldEncryption.keyring`, por
  `KeyWrapProvider.checkKeyring`, después de abrir las funciones:

  | Respuesta                                                              | El arranque                                                                                  |
  | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
  | `{provider, feature, version, path}`                                   | Sigue, y escribe una línea con los cuatro (`path=none (built in)` con `local`)               |
  | `bad_args`, «the keyring provider `<p>` is not installed: …»           | Para, con el mensaje del engine-vault y qué poner en la carpeta de las bibliotecas           |
  | `external` (un conector que no responde lo que debe, o un sha256 malo) | Para, con el mensaje del engine-vault                                                        |
  | `unknown_operation` (`vault_keywrap` 0.3.x)                            | Sigue, con un aviso: así arrancan las instalaciones que todavía no tienen engine-vault 0.3.2 |

  El mensaje de «not installed» distingue tres casos: la biblioteca sin `features.json`, un `features.json` que no
  lista el conector y el conector en ninguna de las carpetas, que nombra. El doble de pruebas responde `keyring.check`
  como la 0.4.0 con `local`, o `unknown_operation` con `keyringCheck: false`.
- **Una clave envuelta de otro tenant** falla con `invalid` (en la 0.2.0 era `bad_args`), como una que no se abre.
  El adaptador no la confunde con un tenant destruido, y `KeyRing` ya rechaza antes un valor que nombra la clave de
  otro tenant (error 1).
- **`blind`** es un MAC de 16 bytes en base64url (22 caracteres), con una clave derivada de la KEK del tenant: un
  `dek.destroy` invalida también los `_bi_*`. `tenant`, `field` y `purpose` no pueden llevar `|`: el adaptador lo
  comprueba antes de llamar, y `configure` rechaza un `appId` con `|` (el tenant es `appId` o `appId/tenantId`, y
  `tenantId` cumple `TENANT_ID_PATTERN`; `field` es `Clase.campo`, y ni la clase ni el campo admiten `|`). `value`
  es la forma canónica del valor (`s:`, `n:`, `b:`, `d:<ISO>`), para que una fecha en ISO y
  un `Date` den el mismo.
- **`envelope.seal/open`**: `aad`, `plaintext` y `value` son texto UTF-8 (Zenith sella JSON, y el AAD es
  `tenant|clase|objectId|campo`); `key` y `previousKeys`, 64 hex. `envelope.open` va siempre con `strict: true`: lo
  que no es un sobre falla con `invalid` en vez de volver tal cual. Si aun así una respuesta dijera `sealed: false`,
  el adaptador la rechaza. Abrir nunca vuelve a sellar: con `current: false` (lo abrió una de `previousKeys`) el
  adaptador lo sella otra vez con `key` mediante `envelope.seal`, que es lo que usa el recifrado.
- No uso `seal`/`open` a secas: no llevan AAD.
- Las operaciones de claves van por `callAsync`; `envelope.*` por `call`.

La carga abre las dos funciones (de `libDir`, `$SYNCBIN_LIB_DIR` o, con `installed`, del manifiesto de syncbin con
su sha256) y comprueba con `info()` que están las operaciones, `dek.destroy` incluida. Si syncbin renombra algo,
cambia solo `key-wrap-provider.ts`.

### Una copia restaurada sin la lápida

La lápida (`_TenantKeyShred`) es la primera barrera, y el keyring la segunda. Si una copia de toda la base anterior a
la destrucción vuelve sin la lápida y con las filas de `_TenantKey`, el keyring sigue negándose:

| Operación                          | Qué responde el keyring             | Qué hace Zenith                                         |
| ---------------------------------- | ----------------------------------- | ------------------------------------------------------- |
| Leer (`dek.unwrap`)                | `invalid`, «tenant key destroyed»   | `revealRow` lee `null`                                  |
| Igualdad (`blind`)                 | `invalid`, «…: pass allowRecreate…» | `rewriteWhere` no pone MAC de ese tenant: no hay filas  |
| Escribir (`dek.unwrap`, `dek.new`) | `invalid`                           | 119, como con la lápida (`asShredded`)                  |
| `rotate`                           | `invalid` en `dek.new`              | 119; no se crea ninguna fila en `_TenantKey`            |
| `reencrypt`, `encrypt`             | `invalid`                           | Se salta la fila; lo que frenaría una migración, `null` |

Zenith no vuelve a escribir la lápida por su cuenta: `zen fields status` no lista al cliente en `shredded` hasta que
se repite `zen fields shred`, que lo hace sin daño. Lo prueban el doble y la biblioteca real con los dos keyrings.

Con `local`, `dek.destroy` de un tenant que nunca tuvo KEK responde `kid: null` y no deja marca: un `dek.new`
posterior le crea una. Con `hashicorp` sí deja la marca y lo rechaza. Para Zenith solo importa sin la lápida, y en
ese caso el tenant no tenía nada cifrado.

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

| Camino                                           | Cómo queda cubierto                                                                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| REST, `/batch`, GraphQL, `include`, subconsultas | Pasan por `db` → adaptador decorado                                                                                           |
| Triggers                                         | Ven lo que el CRUD tiene antes de escribir y lo que devuelve el adaptador: en claro                                           |
| `Zen.DB`                                         | El CRUD o el `database-crud` de la app: ambos decorados                                                                       |
| LiveQuery en el proceso                          | Recibe el objeto que devuelve el CRUD: en claro, sin `_bi_*`                                                                  |
| LiveQuery entre réplicas                         | `codecFanout` sella los campos sensibles antes de `_LiveQueryEvent` y los abre al recibirlos                                  |
| Agregaciones y `distinct`                        | 102 si nombran un campo sensible o `_bi_*`; la salida se limpia de valores cifrados y `_bi_*`                                 |
| Exportaciones (CSV, RGPD)                        | Leen por `db`: en claro para quien puede exportar                                                                             |
| `zen parse import`                               | Escribe directo en MongoDB: se niega si el destino tiene campos sensibles                                                     |
| `encryptPII` de `compliance`                     | Con la pieza, exige que el campo sea `sensitive` y deja el cifrado al adaptador; sin ella, Vault Transit; sin Vault, un error |
| Logs                                             | Solo clase, campo y objectId; nunca valores, claves ni textos sellados (hay una prueba)                                       |
| Metadatos de archivos                            | No aplica: un `File` no puede ser sensible, y los archivos van al almacenamiento de objetos                                   |

## Lo que no he comprobado

- La biblioteca real solo en linux/amd64, con MongoDB y los keyrings `local` y `hashicorp`
  (`tests/integration/field-encryption-engine-vault.test.ts`, que se omite sin `SYNCBIN_LIB_DIR` o sin
  `ZENITH_TEST_MONGO_URI`, y la pasada de `hashicorp` sin `ZENITH_TEST_VAULT_TRANSIT` y `SYNCBIN_KEYRING_VAULT_ADDR`
  o `VAULT_ADDR`). `hashicorp`, contra un Vault 2.2.2 en modo dev, con un token que solo tiene la política de la guía;
  con la 0.1.1, por `SYNCBIN_KEYRING_VAULT_*` (con un `VAULT_ADDR` que apuntaba a otra parte) y por `VAULT_*`, y
  `SYNCBIN_KEYRING_VAULT_ADDR` sin su token falla al arrancar el keyring. No contra OpenBao, ni con un namespace
  (Vault Enterprise), ni por TLS. El CI corre las dos pasadas con engine-vault 0.10.1; en un pull request sin acceso a los
  secretos, solo el doble.
- `keyring.check` con las bibliotecas reales de engine-vault 0.3.2 (`local`; `hashicorp` con su `features.json`, sin
  la biblioteca y con ella pero sin `features.json`) y su ausencia con las de 0.3.1. No he probado un `features.json`
  que no lista el conector, un sha256 que no coincide, un conector que responde `external` ni `SYNCBIN_KEYRING_DIR`.
- `zwrap:v1`: el esquema de la 0.3.0 lo admite, pero Zenith nunca lo guardó con un keyring; no tengo valores en v1
  que probar.
- `zen fields rewrap` con `hashicorp` cuenta `rewrapped` por cambio de `kid`, y tras rotar la clave de Transit el
  `kid` no cambia: reenvuelve, pero cuenta 0.
- ScyllaDB: sin prueba. Su `INSERT` ya no sobrescribe (`IF NOT EXISTS`), que es lo que protege la carrera de la
  primera clave.
- `_User`: no admite campos sensibles; engine-auth y el perfil leen `_User` por campos.
- `immediate: false`: ningún keyring publicado lo responde; solo el doble de pruebas.
- Varias instancias sobre un mismo directorio `local` compartido por red.
- Una suscripción de LiveQuery hecha con `any` no se revisa al pasar a `equality`: sigue hasta que el cliente la
  renueve.
- La destrucción de claves y el ajuste de LiveQuery sobre ScyllaDB: sin prueba (sí sobre MongoDB real).
- El rendimiento: cada valor sensible es una llamada FFI al leer y otra al escribir, y cada consulta de igualdad una
  por valor y tenant. No lo he medido.
