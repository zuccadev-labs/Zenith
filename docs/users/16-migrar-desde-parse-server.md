---
description: "Qué funciona igual que en Parse Server, qué cambia a propósito, qué falta todavía y cómo preparar una app de Parse para pasar a Zenith."
tipo: explicacion
---

# Migrar desde Parse Server

Los SDK de Parse hablan con Zenith por las mismas rutas y cabeceras, y casi todos los códigos de error coinciden. El
de JavaScript, que manda las credenciales y el método en el cuerpo en lugar de en cabeceras, también: está probado
con `parse` 8.7.2 en Deno, en cada cambio de Zenith, y con el 8.7.0 en Chrome (registro, objetos con `Parse.ACL`, consultas,
archivos con `Parse.File`, LiveQuery, `Parse.Config` y `Parse.Schema.purge`). Para LiveQuery, `Parse.liveQueryServerURL` apunta a `/livequery?appId=<tu
App ID>` ([LiveQuery](./08-livequery.md#con-el-sdk-de-parse-para-js)).
Lo que cambia, cambia sobre todo a propósito, para que el servidor no dependa de que el cliente se porte bien. Esta
página reúne las diferencias para que sepas qué revisar antes de cambiar de servidor.

## Lo que funciona igual

| Qué              | Rutas o dónde                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Objetos          | `/classes/<Clase>`, `/classes/<Clase>/<objectId>`, `/batch`, `/aggregate`                                                                                              |
| Usuarios         | `POST /users`, `POST /login`, `POST /logout`, `/users/me`, `/sessions/me`, `/sessions`                                                                                 |
| Esquemas         | `/schemas`, `/schemas/<Clase>`                                                                                                                                         |
| Cloud Code       | `/functions/<nombre>`, `/jobs/<nombre>`, triggers de objetos, archivos y login                                                                                         |
| Varias apps      | Varias en un proceso, cada una en su ruta con su base y su Cloud Code: `serveZenith` en lugar de `app.use` ([Varias apps](./76-varias-apps.md))                        |
| Cloud Code Hooks | `/hooks/functions`, `/hooks/triggers`                                                                                                                                  |
| Archivos         | `/files/<nombre>`, `/files/<app>/metadata/<nombre>`                                                                                                                    |
| Instalaciones    | `/installations`                                                                                                                                                       |
| LiveQuery        | El protocolo de LiveQuery por WebSocket, en `/livequery`                                                                                                               |
| Cabeceras        | `X-Parse-Application-Id`, `X-Parse-Session-Token`, `X-Parse-Master-Key`…; cada una tiene también su nombre propio `Zen-*` (`Zen-Application-Id`, `Zen-Session-Token`…) |
| Errores          | `{ "code": …, "error": "…" }`, con casi todos los números de Parse                                                                                                     |

Las cabeceras también se aceptan con el prefijo `Zen-` (`Zen-Application-Id`, `Zen-Session-Token`…). Los códigos
de error que no coinciden están en [Errores](./18-errores.md#diferencias-con-parse-server).

## Lo que cambia a propósito

| En Parse Server                                                 | En Zenith                                              |
| --------------------------------------------------------------- | ------------------------------------------------------ |
| La master key vale desde cualquier sitio                        | Solo desde la máquina del servidor                     |
| Un cliente crea una clase al guardar en ella                    | La clase tiene que estar definida antes                |
| Un objeto sin ACL es público                                    | Es solo de quien lo crea                               |
| Una función de Cloud Code la llama cualquiera                   | Solo la master key, salvo que la abras                 |
| El tamaño de los archivos se limita con `maxUploadSize` (20 MB) | Con `files.maxBytes`, en bytes (10 MiB)                |
| Las contraseñas están en `_User`                                | Las cuentas están en engine-auth; `_User` es el perfil |
| La master key crea usuarios en `/classes/_User`                 | La cuenta se crea con `POST /users`; `password` da 501 |
| `GET /login?username=…`                                         | Solo `POST /login`: responde 405 a `GET`               |
| Una REST API key única                                          | API keys con scopes, lista de IP y rotación            |
| Crear y actualizar responden con unos pocos campos              | Responden con el objeto entero                         |
| Un hook `after*` que falla puede romper la petición             | Se registra en el log y no deshace nada                |
| Sin sesión se lee un objeto sin ACL                             | Sin sesión solo se lee lo que tiene `*` en el ACL      |
| El CLP por defecto deja escribir sin sesión                     | Escribir sin sesión pide un CLP `*` puesto a propósito |
| La URL de un archivo vale para siempre                          | Es firmada, caduca en una hora y se renueva al leer    |
| Un archivo lo lee quien tenga su URL                            | Solo quien sube, salvo `files.publicRead` o su ACL     |
| Cambiar la contraseña con `PUT /users/<id>`                     | Responde 501: la contraseña está en engine-auth        |
| El registro (`POST /users`) cabe en un `/batch`                 | Se manda solo: dentro de un lote responde 119          |
| Escucha en el puerto 1337 por defecto                           | En el 1409 (`ZENITH_PORT` lo cambia)                   |
| `request.headers` trae todas las cabeceras                      | Llega sin credenciales                                 |
| El primer valor de un campo fija su tipo                        | Solo se comprueba lo que declara el esquema            |
| Un `{"__type": "Object"}` donde va un puntero da 111            | Se guarda como su puntero                              |

Cada fila tiene su explicación en la página del tema: [Seguridad](./05-seguridad.md) para la master key, el ACL,
los CLP, las lecturas sin sesión y las API keys; [Objetos](./02-objetos.md) para las respuestas;
[Cloud Code](./07-cloud-code.md) para las funciones; [Usuarios y sesiones](./04-usuarios-y-sesiones.md) para las
cuentas y el perfil; [Archivos](./06-archivos.md) para las URL; [Objetos](./02-objetos.md#lotes) para el registro
dentro de un lote.

### Consultas que responden distinto

`$text`, `$containedBy` y `$geoIntersects` responden como en Parse Server 9.11.0, comparado consulta a consulta, salvo donde él
calla o falla:

| Consulta                                                               | En Parse Server                      | En Zenith          |
| ---------------------------------------------------------------------- | ------------------------------------ | ------------------ |
| `$text` en un campo que el índice de texto no tiene                    | Busca en los otros campos del índice | 102                |
| `$text` en `$nor`, junto a `$nearSphere` o con un idioma que no existe | 500                                  | 102                |
| Dos `$text` en una consulta                                            | Vale el último                       | 102                |
| `$containedBy` con otra condición del mismo campo                      | La otra condición se olvida          | Se cumplen las dos |
| Un `Polygon` que no lo es, o con una latitud de más de 90              | 500, o lo guarda                     | 111                |

### Cloud Code

Tienes dos caminos: seguir con tu `main.js` o pasarlo a `Zen.Cloud`.

#### Seguir con tu `main.js`

Deja tu archivo en `cloud/main.js` y crea a su lado `cloud/main.ts`:

```ts title="cloud/main.ts"
import Parse from "npm:parse@8/node";
import { useParse } from "@zuccadev-labs/zenith/parse";

useParse(Parse, { openFunctions: true });
Object.assign(globalThis, { Parse });
await import("./main.js");
```

- **Funciona:** `Parse.Cloud.define` y `job`, los triggers de objetos, de consultas, de sesión y de `Parse.Config`, y `Parse.Query`, `save()`,
  `destroy()`, `Parse.File` y `Parse.Cloud.run` dentro de ellos, con `useMasterKey` o con la sesión del usuario.
- **`openFunctions: true`** deja que cualquiera llame a una función cuyo validador no dice quién puede, como en Parse Server.
  Sin esa opción, esas funciones son solo para la master key.
- **La master key no viaja:** `useMasterKey: true` vale dentro de Cloud Code aunque el servidor no la acepte por HTTP.

Lo que cambia:

| Qué                                                               | En Zenith                                                                  |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `require(…)` y `module.exports` en tu código                      | Deno los lee si el archivo se llama `.cjs`; en un `.js`, usa `import`      |
| `request.user.getSessionToken()`                                  | Da una marca que solo vale en las llamadas de esa petición, no el token    |
| Triggers de LiveQuery y de archivos                               | Dan un error al arrancar: escríbelos con `Zen.Cloud`                       |
| Cambiar una relación en `beforeSave`                              | Da un error: hazlo en `afterSave`                                          |
| `include`, `select`, `exclude` o `readPreference` en `beforeFind` | Dan un error: ahí solo cambian el filtro, el orden, `limit` y `skip`       |
| Una función que se llama a sí misma                               | Se corta a las 32 llamadas                                                 |
| Dos apps en el mismo proceso                                      | Cada una con su propio archivo: Deno carga un mismo `main.js` una sola vez |

#### Las opciones de tu `new ParseServer({ … })`

`zen.config.ts` no lee las opciones que Zenith no tiene. Si copias una (`masterKeyIps`, `accountLockout`,
`preventLoginWithUnverifiedEmail`, `requestKeywordDenylist`, `fileUpload`…), el arranque lo avisa en el log, con lo que hace
lo mismo aquí:

```text
[ZenithBoot] masterKeyIps is an option of Parse Server that Zenith does NOT read: …
```

Bloquear una cuenta tras varios fallos ya lo hace engine-auth, sin configurarlo: 10 intentos fallidos, 15 minutos.

#### Pasarlo a `Zen.Cloud`

Los nombres son los mismos (`define`, `beforeSave`, `afterFind`…) y los objetos llegan como datos, no como `Parse.Object`:

| En Parse Server                                        | En Zenith                                                                              |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `Parse.Cloud.define`, `Parse.Cloud.beforeSave`…        | `Zen.Cloud.define`, `Zen.Cloud.beforeSave`…                                            |
| `req.object.get("title")`, `req.object.set("n", 1)`    | `req.object.title`, `req.object.n = 1`                                                 |
| `req.object.id`                                        | `req.object.objectId`                                                                  |
| `req.query.equalTo("owner", id)`                       | `req.query.where = { ...req.query.where, owner: id }`, o devolverlo así en `req.query` |
| `new Parse.Query("Todo").equalTo("done", true).find()` | `Zen.DB.find("Todo", { where: { done: true } })`                                       |
| `object.save(null, { useMasterKey: true })`            | `Zen.DB.create` y `Zen.DB.update`, con `{ useMasterKey: true }`                        |

### Diferencias que no avisan

| Qué                                           | En Parse Server                 | En Zenith                                                                                      |
| --------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------- |
| Una operación que el CLP no nombra            | Solo la master key              | Abierta. `zen parse import` la cierra; en `POST /schemas`, escríbela tú como `{}`              |
| Un `limit` mayor que 1000 sin la master key   | Se cumple, salvo con `maxLimit` | Se queda en 1000; se cambia con `maxLimit` en `zen.config.ts`                                  |
| Un `objectId` elegido por el cliente al crear | 105, o se guarda si lo permites | Se ignora; con `allowCustomObjectId: true` se guarda, y entonces es obligatorio, como en Parse |

### ¿Por qué?

Parse Server confía en que la master key no salga del servidor y en que el cliente no invente clases ni olvide un
ACL. Preferí que el servidor no dependa de eso. A cambio, una app de Parse que use la master key desde fuera, o que
cree clases desde el cliente, necesita cambios antes de migrar. Las decisiones están en
[ADR-012](../investigations/adr/12-engine-auth.md), [ADR-013](../investigations/adr/13-composition-and-access.md),
[ADR-014](../investigations/adr/14-classes-for-users.md) y [ADR-015](../investigations/adr/15-api-key-access-policy.md).

## Lo que falta

| Qué                                                    | Qué pasa hoy                                                                                                                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registro sin email y usuarios anónimos                 | No existen: engine-auth pide el email al registrar                                                                                                   |
| `authData` de un proveedor que engine-auth no tiene    | 252, o 501 si está en la lista y engine-auth no                                                                                                      |
| Lotes de más de 50 operaciones                         | Responden 400. `transaction: true` pide MongoDB como replica set (108 sin él)                                                                        |
| `rateLimit` en un trigger de sesión o de archivos      | No se aplica, y el log lo avisa; en funciones y en los de clases, sí                                                                                 |
| Ver a otros usuarios desde un cliente                  | Cada uno ve solo el suyo: `include` de otro da el puntero, y consultar `_User`, 119. Publica lo que quieras enseñar en una clase tuya                |
| `loginAs`                                              | No existe: engine-auth no marca una sesión abierta en nombre de otro                                                                                 |
| `POST /sessions` y `PUT /sessions/me`                  | No existen: las sesiones las crea engine-auth. Leer una y cerrarla, sí: `GET` y `DELETE /sessions/<id>`                                              |
| El CLP de `_User`, `_Role` y demás clases del servidor | Se guarda, con un aviso en el log, y no se aplica: cada persona llega solo a su `_User`, y lo demás es de la master key. `protectedFields` sí cuenta |
| El `sessionToken` al listar `/sessions`                | No viene: solo se guarda su hash                                                                                                                     |
| `includeReadPreference` y `subqueryReadPreference`     | No hacen nada: eso se lee del nodo principal                                                                                                         |
| `Parse.Analytics`                                      | Responde `{}` y no guarda nada, como Parse Server sin adaptador de analítica                                                                         |
| `/upgradeToRevocableSession`                           | No existe: todas las sesiones de Zenith son ya revocables                                                                                            |
| `passwordPolicy`                                       | Solo el mínimo de caracteres, con `engineAuth.passwordMinLength`; ni patrón, ni caducidad, ni historial                                              |
| `maintenanceKey`                                       | No existe: la master key ya da ese acceso                                                                                                            |
| Esquema GraphQL de Parse                               | Está ([GraphQL](./63-graphql.md)), salvo `challenge` y `createUser` sin master key                                                                   |

Los usuarios anónimos no existen por diseño, no por falta de tiempo: `POST /users` y `POST /login` con
`authData.anonymous` responden 400, 252, como Parse Server con `enableAnonymousUsers: false`. engine-auth
tampoco las tiene desde la 0.2.3, y Zenith rechaza sus tokens si usas uno anterior ([Usuarios anónimos](./04-usuarios-y-sesiones.md#usuarios-anónimos)).

`authData` de Google, Apple, GitHub y cualquier proveedor OpenID Connect u `oauth2` funciona con engine-auth 0.2.3 y
`engineAuth.social.providers`: `Parse.User.logInWith` es `POST /users` con `authData`, y `linkWith` y `_unlinkFrom` son
`PUT /users/<id>` con la sesión del usuario. La clave de `authData` es el `id` del proveedor en engine-auth, así que
llámalo como en Parse (`google`, `apple`, `github`). Lo que cambia: `authData` no se guarda en `_User` ni sale en
`/users/me` (lo vinculado está en `GET /account/socials`), Google y Apple piden el `nonce`, GitHub entra con el código
de OAuth (`{id, code, redirect_uri}`), vincular pide un inicio de sesión de los últimos 10 minutos, y una cuenta con el
mismo correo no se une sola ([Iniciar sesión con un proveedor](./04-usuarios-y-sesiones.md#iniciar-sesión-con-un-proveedor-authdata)).
El `access_token` que manda el SDK de Parse para GitHub (`{id, access_token}`) vale solo si ese proveedor tiene
`tokenCheck` en engine-auth 0.3.1 o posterior, que comprueba con GitHub que el token se emitió para tu app; sin él,
Zenith lo rechaza (404, 101) y la app tiene que pasar al código.

Recuperar la contraseña, verificar el correo y cambiar la contraseña, el email o el nombre de usuario van por
`/account/…` (`/account/resetPassword`, `/account/verifyEmail`, `/account/password`, `/account/email`,
`/account/username`), no por las rutas de Parse; sin un proveedor de correo configurado, las que envían correo
responden 501 ([Usuarios y sesiones](./04-usuarios-y-sesiones.md)).

`/config` y `/serverInfo` vienen con la pieza `parseConfig`, encendida por defecto
([Rutas para paneles](./43-api-para-paneles.md)). `DELETE /purge/<Clase>` vacía
una clase tuya con la master key, pero no las del servidor (`_User`, `_Role`…).

`POST /push` existe con la pieza `push` encendida (viene apagada) y solo para la master key: envía a las
instalaciones que eligen `channels`, `where` o una audiencia (`/push_audiences`), al momento o a su hora, y deja su
`_PushStatus` ([Notificaciones push](./32-push.md), con lo que cambia respecto a Parse). LiveQuery pide una sesión para suscribirse y solo ve los cambios que
pasan por `/classes`, `/batch` y Cloud Code ([LiveQuery](./08-livequery.md)).

## Instalaciones desde el dispositivo

Un SDK de Parse da de alta su dispositivo al arrancar, antes de que nadie inicie sesión. Por eso `POST
/installations`, `GET /installations/<id>` y `PUT /installations/<id>` están abiertas sin credenciales, con estas
reglas:

- **Cada dispositivo ve solo la suya.** La identifica su `X-Parse-Installation-Id`, que todos los SDK de Parse
  mandan, y el usuario con el que se creó, si había sesión. Para cualquier otro no existe (código 101). Sin sesión,
  la cabecera es obligatoria para registrarla.
- **Registrar otra vez** el mismo `installationId` actualiza la instalación y responde 200, si es tuya. Si es de
  otro dispositivo, responde 409 y no la toca.
- **Campos que acepta:** `installationId`, `deviceType`, `deviceToken`, `pushType`, `GCMSenderId`, `channels`
  (también con `AddUnique` y `Remove`), `badge` (también con `Increment`), `appVersion`, `appName`,
  `appIdentifier`, `parseVersion`, `timeZone`, `localeIdentifier` y `user`, que solo puede apuntar a ti. Otro campo
  responde 400 con el código 105. El ACL lo pone el servidor.
- **`installationId` y `deviceType`** no cambian después de crearla.
- **Listar, contar y borrar** instalaciones es solo de la master key.

Con una API key sin sesión vale lo mismo que sin sesión; la key necesita `data:create` para registrar y
`data:write` para actualizar.

:::note[Diferente de Parse]
En Parse Server, quien conoce el `objectId` de una instalación la lee y la cambia. En Zenith, solo su dispositivo o
su usuario: un `objectId` filtrado no sirve para redirigir los push de otro.
:::

## Cómo se guardan los datos en MongoDB

Como en Parse Server: las fechas (`{"__type": "Date"}`, `createdAt` y `updatedAt`) son fechas BSON, los `GeoPoint`
son puntos GeoJSON con un índice `2dsphere`, y cada relación vive en su colección `_Join:<campo>:<Clase>`, con
`owningId` y `relatedId`. Lo que cambia respecto a una base de Parse Server son los nombres: `objectId` es `_id` y
`createdAt` y `updatedAt` se llaman así, no `_created_at` y `_updated_at`.

Un `Polygon` es un polígono GeoJSON que conserva su `__type`. Hasta la versión 0.11 se guardaba como lo mandaba el cliente; la
migración `004_polygons_as_geojson` los convierte al arrancar.

Hasta la versión 0.2, Zenith guardaba `createdAt` como texto y las fechas y los `GeoPoint` como el objeto JSON que
mandaba el cliente. La migración `002_parse_values_as_bson` los convierte al arrancar, una sola vez, y el servidor lee
los dos formatos, así que responde lo mismo antes y después. Un campo de texto que no es `createdAt` ni `updatedAt`
sigue siendo texto aunque parezca una fecha.

## Copiar los datos de Parse Server

`zen parse import` copia una base MongoDB de Parse Server en la de tu app. Lee el origen y escribe en el destino
directamente; el servidor no tiene que estar en marcha. Primero mira qué haría:

```bash
export PARSE_SERVER_DATABASE_URI="mongodb://usuario:clave@parse-db:27017/parse"
zen parse import --dry-run
```

`--dry-run` lee y convierte todo, imprime cuántos objetos hay por clase y qué campos se omiten, y no escribe nada.
Después, desde la carpeta del proyecto (el destino sale de `ZENITH_DATABASE_URI` en `.env`, o de `--to`):

```bash
zen parse import
zen parse import --classes GameScore,Player   # solo esas clases y sus relaciones
```

El comando se niega si el destino ya tiene objetos o esquemas de las clases que copia. Con `--merge` escribe
encima: cada objeto se reemplaza por el de Parse por su `objectId` y cada relación se añade si falta, así que
repetirlo da el mismo resultado. Lo que cambiaste en el destino para esos objetos se pierde. Las URI se imprimen sin
contraseña y sin parámetros, y la progresión sale tras cada lote de `--batch` documentos (500 por defecto).

Una clase del destino con campos sensibles (pieza `fieldEncryption`) se rechaza siempre, también con `--merge`: el
comando escribe directamente en MongoDB y dejaría valores en claro. Importa antes de marcar los campos y cífralos
después con `zen fields encrypt` ([Cifrado de campos](./22-cifrado-de-campos.md)).

### Qué se copia y qué se convierte

| En Parse Server                                                                | En Zenith                                                                |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `_id`                                                                          | `_id`, el mismo `objectId`                                               |
| `_created_at`, `_updated_at`                                                   | `createdAt`, `updatedAt`, fechas BSON                                    |
| `_p_<campo>: "Clase$id"`                                                       | `<campo>`, un `Pointer`                                                  |
| `_acl` (o, sin él, `_rperm` y `_wperm`)                                        | `ACL`, con los mismos usuarios, roles y `*`                              |
| Un `GeoPoint` (`[longitud, latitud]`)                                          | Un punto GeoJSON, con su índice `2dsphere`                               |
| Un `File` (el nombre)                                                          | `{"__type": "File", "name": …}`                                          |
| Un `Polygon`                                                                   | El mismo polígono GeoJSON, con `"__type": "Polygon"`                     |
| Unos `Bytes`                                                                   | Su valor de Parse (`{"__type": "Bytes"}`)                                |
| Las fechas, números, textos, listas y objetos                                  | Igual                                                                    |
| Un campo relación (Parse no lo guarda en el objeto)                            | Su marca, `{"__type": "Relation", "className": …}`                       |
| `_Join:<campo>:<Clase>` (relaciones, también `users` y `roles` de `_Role`)     | Igual, `{owningId, relatedId}`                                           |
| La entrada de `_SCHEMA` de una clase tuya: campos, CLP, índices y obligatorios | Su entrada en `_SCHEMA`, con los tipos de la API de Parse (`"Pointer"`…) |
| `_User` y `_Role`                                                              | Sus objetos; el esquema lo pone el motor                                 |

Se omiten:

- **Los campos que empiezan por `_`** que no están arriba: el hash de la contraseña (`_hashed_password`), los tokens
  de verificación y de recuperación, `authData` (`_auth_data_<proveedor>`) y los contadores de bloqueo. No se leen
  para el informe: solo sus nombres.
- **`_Session`:** las sesiones están en engine-auth. Cada usuario inicia sesión otra vez.
- **`_Installation`,** salvo con `--installations`.
- **Las clases internas de Parse Server:** `_PushStatus`, `_JobStatus`, `_JobSchedule`, `_Hooks`, `_GlobalConfig`,
  `_GraphQLConfig`, `_Audience` y `_Idempotency`.
- **Los archivos:** solo se copia su nombre. El contenido (GridFS o S3) se mueve aparte al almacenamiento de Zenith
  ([Archivos](./06-archivos.md)).
- **Los índices** que usan campos internos de Parse (`_p_…`, `_rperm`…).

El informe final dice, por clase, cuántos objetos no tenían ACL. En Parse eran públicos; en Zenith los lee y los
cambia cualquier usuario con sesión, y nadie sin ella. Si tu app contaba con que fueran públicos, dales
`{"*": {"read": true}}`. También lista los campos propios de `_User`, `_Role` e `_Installation`, que el esquema del
motor no declara.

### Las cuentas

Con `--accounts` y la ruta del socket local de engine-auth (`engineAuth.accountSocket`), el comando crea en
engine-auth la cuenta de cada `_User` que tiene email o nombre de usuario, con su `objectId` como id, así que su `sub`
es el perfil copiado:

```bash
zen parse import --accounts /run/engine-auth/account.sock
```

Cada cuenta lleva el email (verificado si lo estaba en Parse), el nombre de usuario y el hash bcrypt de la contraseña
que Parse Server guarda en `_hashed_password`. Con engine-auth 0.1.13 o posterior, el usuario entra con la contraseña
que tenía; engine-auth comprueba el bcrypt y lo cambia por Argon2id en su primer inicio de sesión. El hash solo va al
socket: no sale en el informe, ni en el JSON de `--json`, ni en un log. Un `_hashed_password` que no tiene la forma de
un bcrypt (`$2a$`, `$2b$` o `$2y$`) no se manda, y esa cuenta pone su contraseña con `/account/resetPassword`
([Usuarios y sesiones](./04-usuarios-y-sesiones.md)).

Los usuarios anónimos de Parse (con `_auth_data_anonymous` y el nombre de usuario al azar que les pone Parse Server)
que no tienen ni email ni contraseña no se mandan a engine-auth: Zenith no tiene usuarios anónimos
([Usuarios anónimos](./04-usuarios-y-sesiones.md#usuarios-anónimos)). Su perfil `_User` sí se copia, para que los
punteros y relaciones que lo nombran sigan valiendo, pero no tiene cuenta y nadie puede iniciar sesión con él. Uno que
llegó a tener email o contraseña en Parse se manda como cualquier otro.

Con engine-auth 0.2.3, cada cuenta lleva además el `id` de sus proveedores de Parse (`_auth_data_<proveedor>.id`,
salvo `anonymous`): engine-auth vincula la cuenta a su proveedor de ese `id`, y el usuario entra con Google, Apple o
GitHub como antes. El comando lee solo ese `id`, dentro de MongoDB: los tokens del proveedor no salen de la base, ni
al socket ni al informe. Un proveedor que Parse dejó a `null` (desvinculado) no se manda. La identidad importada
aparece en `GET /account/socials` con `linked: false`.

El informe dice cuántas cuentas se crearon, cuántas ya estaban, cuántas llevaron su contraseña, cuántas llevaron
proveedores de `authData`, cuántos usuarios se quedaron sin cuenta por no tener ni email ni nombre de usuario y
cuántos usuarios anónimos se omitieron. Además lista, por motivo:

| Motivo             | Qué pasó                                                                                                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `email_taken`      | Conflicto: otra cuenta de engine-auth tiene ese email. No se crea                                                                                                                                                                            |
| `username_taken`   | Conflicto: otra cuenta tiene ese nombre de usuario. No se crea                                                                                                                                                                               |
| `bad_username`     | Aviso: engine-auth no acepta ese nombre ([Nombres de usuario](./04-usuarios-y-sesiones.md#nombres-de-usuario)); la cuenta se crea sin él y, con engine-auth 0.1.14, con una sugerencia (`juan pérez` → `juan-pérez`), que el informe muestra |
| `unsupported_hash` | Aviso: engine-auth no sabe comprobar ese hash; la cuenta se crea sin contraseña                                                                                                                                                              |
| `authdata_unknown` | Aviso (0.2.3): engine-auth no tiene un proveedor con ese `id` (el informe lo muestra entre paréntesis); la cuenta se crea sin él                                                                                                             |
| `authdata_invalid` | Aviso (0.2.3): el `authData` de ese proveedor no tiene un `id` válido; la cuenta se crea sin él                                                                                                                                              |
| `identity_taken`   | Aviso (0.2.3): esa identidad del proveedor ya es de otra cuenta; la cuenta se crea sin ella                                                                                                                                                  |

Una cuenta sin nombre de usuario entra con su email. Con engine-auth 0.1.14, la que perdió el suyo por no ser válido
recibe al iniciar sesión `usernameRequired` y `usernameSuggestion`, para que la app le pida uno
([Elegir un nombre de usuario tras migrar](./04-usuarios-y-sesiones.md#elegir-un-nombre-de-usuario-tras-migrar-desde-parse)).
Un usuario de Parse sin email y con un nombre que engine-auth no acepta queda con una cuenta sin forma de iniciar
sesión: cambia su nombre en Parse antes de copiarlo, o dale un email.
Repetirlo no duplica nada: una cuenta que ya existe cuenta como «ya estaba» y se queda como estaba (no recibe el
nombre ni el hash de esta pasada). Con un engine-auth anterior a 0.1.13, las cuentas se crean como antes: sin nombre
de usuario, sin contraseña y sin avisos.

## Cómo preparar tu app

1. **Define tus clases** con `/schemas` o con `Zen.Cloud.defineSchema`, con sus CLP en `classLevelPermissions`
   ([Seguridad](./05-seguridad.md#permisos-de-clase-clp)).
2. **Revisa los ACL.** Si tu app contaba con que un objeto sin ACL fuera público, manda el ACL explícito
   (`{"*": {"read": true}}`).
3. **Abre tus funciones de Cloud Code** con `requireUser: true` o `public: true` ([Cloud Code](./07-cloud-code.md)).
4. **Saca la master key de los clientes.** Lo que hacían con ella pasa a una función de Cloud Code, a una API key
   o a un `Zen-Internal-Token`.
5. **Mueve las cuentas a engine-auth.** El `objectId` de cada `_User` pasa a ser su `sub` de engine-auth, con su
   nombre de usuario y su contraseña de Parse; quien no la tenga pone una nueva ([Las cuentas](#las-cuentas),
   [Usuarios y sesiones](./04-usuarios-y-sesiones.md)).
6. **Revisa los roles.** `_Role` cuenta como en Parse, con `users` y `roles` como listas de punteros; los grupos
   de engine-auth cuentan también ([Roles](./05-seguridad.md#roles)).
7. **Revisa lo que se lee sin sesión.** Lo que deba verse sin sesión necesita `*` en su ACL, y escribir sin sesión,
   un CLP que lo diga ([Lecturas sin sesión](./05-seguridad.md#lecturas-sin-sesión)).
8. **Fija `publicServerURL`** para que las URL de los archivos salgan con la dirección pública
   ([Archivos](./06-archivos.md)).
9. **Compara los códigos de error** que tu app trata a mano con [Errores](./18-errores.md#diferencias-con-parse-server).

:::caution
`zen parse import` lo probé el 2026-12-25 con una base escrita por Parse Server 9.11.0 (1201 objetos con todos los tipos,
relaciones, roles, permisos y cuentas): los objetos salen iguales salvo la dirección de los archivos, y cada usuario entra
con su contraseña. No lo he probado con la base de una app en producción. Servir con Zenith una base de
Parse Server sin pasarla por `zen parse import` no está probado.
:::

## Lo que no he comprobado

- `useParse` con el Cloud Code de una app en producción: la prueba usa `npm:parse` 8.7.2 y un `main.js` escrito para ella.
  Ese mismo `main.js` va en un binario de `zen compile` (a mano, el 2027-01-01).
- `zen parse import --accounts` con el `authData` de una base escrita por un Parse Server real: la prueba usa una base
  que imita la suya (`_auth_data_<proveedor>` con `id` y token, y uno a `null`). La vinculación de lo importado, contra
  engine-auth 0.2.3 real por su socket, con un proveedor OpenID Connect local, no con Google, Apple ni GitHub.
- `Parse.User.logInWith` y `linkWith` del SDK de Parse contra Zenith: las pruebas mandan sus peticiones sin el SDK.
- El `access_token` de GitHub con `tokenCheck`, contra la API de GitHub: la prueba usa engine-auth 0.3.1 real y un
  proveedor local que imita `POST /applications/{clientId}/token`.

## Relacionado

- [Primeros pasos](./01-primeros-pasos.mdx).
- [Referencia rápida](./17-referencia-rapida.md).
- [ADR-009](../investigations/adr/09-api-parity-closure.md): la paridad con la API de Parse.
