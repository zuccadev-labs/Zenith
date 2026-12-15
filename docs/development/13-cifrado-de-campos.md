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
| `tests/unit/_keywrap_double.ts` | El doble de pruebas del engine-vault, en WebCrypto, marcado `testOnly`                                                   |

## El contrato con el engine-vault

JSON por `Feature.call`/`callAsync` de `@zuccadev-labs/syncbin-ffi`, binarios en base64url:

| Función         | Operación       | Argumentos                                  | Respuesta                         |
| --------------- | --------------- | ------------------------------------------- | --------------------------------- |
| `vault_keywrap` | `dek.new`       | `{tenant}`                                  | `{kid, alg, wrapped, dek}`        |
| `vault_keywrap` | `dek.unwrap`    | `{tenant, wrapped}`                         | `{dek, kid, current}`             |
| `vault_keywrap` | `dek.rewrap`    | `{tenant, wrapped}`                         | `{wrapped, kid}`                  |
| `vault_keywrap` | `blind`         | `{tenant, field, value, purpose: "zenith"}` | `{mac}`                           |
| `vault_keywrap` | `dek.destroy`   | `{tenant, keyring?}` (opcional)             | `{destroyed, kid, pendingUntil?}` |
| `vault`         | `envelope.seal` | `{key, aad, plaintext}`                     | `"zseal:v1:…"`                    |
| `vault`         | `envelope.open` | `{key, previousKeys?, aad, sealed}`         | `{value, sealed, current}`        |

- `kid` y `alg` de una clave de datos nombran la clave maestra que la envuelve: `aes256gcm-wrap` o
  `x25519-mlkem768` (entonces la maestra es un par de claves que solo tiene el keyring). `current: false` en
  `dek.unwrap` significa que la maestra rotó.
- `envelope.open` con `previousKeys` abre lo sellado con cualquiera de ellas y lo devuelve sellado otra vez con `key`
  (`current: false`). Es lo que usa el recifrado.
- No uso `seal`/`open` a secas: no llevan AAD.
- `blind` es un HMAC-SHA256 truncado a 16 bytes, en base64url. `field` es `Clase.campo`; `value`, la forma canónica
  del valor (`s:`, `n:`, `b:`, `d:<ISO>`), para que una fecha en ISO y un `Date` den el mismo.
- Las operaciones de claves van por `callAsync` (pueden ir a un keyring remoto); `envelope.*` por `call`.
- `dek.destroy` es la única opcional: si `info().operations` la anuncia, el proveedor tiene `destroyTenant`; si no,
  la destrucción de claves de un cliente se queda en Zenith. Lo que syncbin debe hacer con ella: destruir lo que el
  keyring guarda solo para ese `tenant` (una clave maestra por cliente y la clave de sus índices ciegos), de modo que
  un `wrapped` de ese cliente ya no se desenvuelva. Con una sola clave maestra para todos, no hay nada que destruir y
  no debería anunciarla. Según syncbin (en diseño, sin publicar), solo la anuncia con un keyring configurado.
- `keyring` es `fieldEncryption.keyring` tal cual (`{provider, ref, …}`): Zenith no lo interpreta, y solo viaja en
  `dek.destroy`; el resto de llamadas no cambia. Su forma la fijará una versión posterior del adaptador.
- `pendingUntil` llega cuando el keyring solo programa el borrado (un KMS de nube tarda de 7 a 30 días): hasta esa
  fecha la clave existe. Va en la respuesta de la ruta y en la línea de auditoría (`zenith.keyring_pending_until`).
- Tras `dek.destroy`, `dek.unwrap` de ese tenant falla con código `invalid` y «tenant key destroyed». El adaptador lo
  convierte en `TenantKeyDestroyedError` y `revealRow` lo lee como un tenant destruido: `null`, no el error 1.

La carga abre las dos funciones (de `libDir`, `$SYNCBIN_LIB_DIR` o, con `installed`, del manifiesto de syncbin con
su sha256) y comprueba con `info()` que están las operaciones. Si syncbin renombra algo, cambia solo
`key-wrap-provider.ts`. Supuesto que debe confirmar syncbin: `key`, `aad`, `plaintext` y `value` van en base64url.

## Claves de datos

- `_TenantKey`: `{objectId: "<sha256(tenant)[0..24]>.<generación>", tenant, generation, alg, kek, wrapped,
  createdAt}`. El `kid` de un valor guardado es ese `objectId`. Se lee y escribe con el adaptador **sin decorar**; el
  decorado la esconde (lecturas vacías, escrituras 119, fuera de `listClasses`).
- La primera clave de un tenant se crea al primer uso. Dos instancias a la vez chocan en el `objectId` (E11000 en
  MongoDB) y la segunda usa la de la primera.
- Desenvueltas, en un mapa con TTL (`cacheTtlSeconds`, 5 min por defecto) y un máximo de 1000; al salir, `fill(0)`. La
  clave viaja al engine-vault en base64url en cada sellado: esa copia en texto no se puede poner a cero.
- La generación activa de un tenant se recuerda 30 s: tras una rotación en otra instancia, se sigue sellando con la
  anterior como mucho ese tiempo, y lo sellado sigue abriéndose.

## Destruir las claves de un cliente

`KeyRing.shred(tenant)`, desde `POST /field-encryption/keys/shred` o desde `deleteTenant` de la pieza `multiTenant`:

1. Inserta la lápida en `_TenantKeyShred`: `{objectId: "<sha256(tenant)[0..24]>", tenant, shreddedAt}`. El
   `objectId` fijo hace que una segunda destrucción choque (E11000) y diga `already: true`. No se borra nunca.
2. Borra cada fila de `_TenantKey` de ese tenant (las busca primero, por páginas de 200, y luego las borra).
3. Olvida y pone a cero sus claves en memoria y su generación activa.
4. La pieza llama a `destroyTenant` si el proveedor lo tiene (`keyring: destroyed`, `failed` o `unsupported`) y
   escribe la línea de auditoría.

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

**El límite que no puedo cerrar desde aquí.** Una copia de seguridad de `_TenantKey` (o de toda la base) más la clave
maestra del keyring desenvuelve las claves destruidas. Solo `dek.destroy`, destruyendo una clave por cliente en el
keyring, alcanza a las copias. Hay una prueba que lo enseña en los dos sentidos.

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

- Las funciones reales del engine-vault (no publicadas): solo el doble de pruebas y una prueba del adaptador con
  funciones falsas que comprueba nombres y argumentos.
- ScyllaDB: sin prueba; su `INSERT` sobrescribe, así que la carrera de la primera clave no está protegida.
- `_User`: no admite campos sensibles; engine-auth y el perfil leen `_User` por campos.
- `dek.destroy` contra un keyring real: ninguno publicado lo ofrece; solo el doble de pruebas y el adaptador con
  funciones falsas.
- Una suscripción de LiveQuery hecha con `any` no se revisa al pasar a `equality`: sigue hasta que el cliente la
  renueve.
- La destrucción de claves y el ajuste de LiveQuery sobre ScyllaDB: sin prueba (sí sobre MongoDB real).
- El rendimiento: cada valor sensible es una llamada FFI al leer y otra al escribir, y cada consulta de igualdad una
  por valor y tenant. No lo he medido.
