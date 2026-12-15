---
description: "Cómo funciona por dentro la pieza fieldEncryption: el adaptador decorado, el contrato con el engine-vault de syncbin, las claves por tenant, los índices ciegos, la migración y la rotación, y qué camino de datos cubre cada parte."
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
| `field-encryption.trait.ts`     | La pieza: configuración, carga, rutas `/field-encryption/*` (master)                                                     |
| `boot.ts`                       | Las comprobaciones del arranque                                                                                          |
| `tests/unit/_keywrap_double.ts` | El doble de pruebas del engine-vault, en WebCrypto, marcado `testOnly`                                                   |

## El contrato con el engine-vault

JSON por `Feature.call`/`callAsync` de `@zuccadev-labs/syncbin-ffi`, binarios en base64url:

| Función         | Operación       | Argumentos                                  | Respuesta                  |
| --------------- | --------------- | ------------------------------------------- | -------------------------- |
| `vault_keywrap` | `dek.new`       | `{tenant}`                                  | `{kid, alg, wrapped, dek}` |
| `vault_keywrap` | `dek.unwrap`    | `{tenant, wrapped}`                         | `{dek, kid, current}`      |
| `vault_keywrap` | `dek.rewrap`    | `{tenant, wrapped}`                         | `{wrapped, kid}`           |
| `vault_keywrap` | `blind`         | `{tenant, field, value, purpose: "zenith"}` | `{mac}`                    |
| `vault`         | `envelope.seal` | `{key, aad, plaintext}`                     | `"zseal:v1:…"`             |
| `vault`         | `envelope.open` | `{key, previousKeys?, aad, sealed}`         | `{value, sealed, current}` |

- `kid` y `alg` de una clave de datos nombran la clave maestra que la envuelve: `aes256gcm-wrap` o
  `x25519-mlkem768` (entonces la maestra es un par de claves que solo tiene el keyring). `current: false` en
  `dek.unwrap` significa que la maestra rotó.
- `envelope.open` con `previousKeys` abre lo sellado con cualquiera de ellas y lo devuelve sellado otra vez con `key`
  (`current: false`). Es lo que usa el recifrado.
- No uso `seal`/`open` a secas: no llevan AAD.
- `blind` es un HMAC-SHA256 truncado a 16 bytes, en base64url. `field` es `Clase.campo`; `value`, la forma canónica
  del valor (`s:`, `n:`, `b:`, `d:<ISO>`), para que una fecha en ISO y un `Date` den el mismo.
- Las operaciones de claves van por `callAsync` (pueden ir a un keyring remoto); `envelope.*` por `call`.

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
- LiveQuery evalúa el `where` de cada suscripción en memoria, sobre el objeto ya descifrado: ahí un campo sensible
  admite cualquier operador (`$regex` incluido), siempre sobre objetos que el suscriptor puede leer. No lo limité a
  la igualdad; está por decidir si debe responder 102 como `/classes`.
- El rendimiento: cada valor sensible es una llamada FFI al leer y otra al escribir, y cada consulta de igualdad una
  por valor y tenant. No lo he medido.
