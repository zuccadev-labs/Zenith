---
description: "Los códigos de error del motor: los de Parse Server y los rangos propios de Zenith."
tipo: referencia
---

# Errores

Cuando algo falla, Zenith responde con un estado HTTP y un cuerpo `{ "code": <número>, "error": "<mensaje>" }`. Por
debajo de 300, casi todos los códigos son los de Parse Server con el mismo número; del 300 en adelante son propios
de Zenith.

```json
{ "code": 142, "error": "title is required" }
```

El SDK de cliente lanza un `ZenithError` con ese `code`, y exporta los códigos en `ZenithErrorCode`:

```ts title="SDK"
import { ZenithError, ZenithErrorCode } from "@zuccadev-labs/zenith-client";

try {
  await todo.save();
} catch (e) {
  if (e instanceof ZenithError && e.code === ZenithErrorCode.VALIDATION_ERROR) {
    console.log(e.message); // "title is required"
  }
}
```

El estado HTTP no es el código: un `VALIDATION_ERROR` responde 400 y un `REQUEST_LIMIT_EXCEEDED`, 429. Desde Cloud
Code, `response.error(código, mensaje)` responde 400 con ese código ([Cloud Code](./07-cloud-code.md)).

## API (1 y 100 a 299)

| Nombre                      | Código | Significado                                                                                                                                                                                                                                                                                           |
| --------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INTERNAL_SERVER_ERROR`     | 1      | Error interno: una excepción sin tratar o un fallo de infraestructura                                                                                                                                                                                                                                 |
| `CONNECTION_FAILED`         | 100    | No se pudo conectar con el backend                                                                                                                                                                                                                                                                    |
| `OBJECT_NOT_FOUND`          | 101    | El objeto o la sesión no existe, o no tienes permiso de lectura                                                                                                                                                                                                                                       |
| `INVALID_QUERY`             | 102    | Restricción o parámetro de consulta mal formado                                                                                                                                                                                                                                                       |
| `INVALID_CLASS_NAME`        | 103    | Nombre de clase no válido: empieza por letra y solo lleva letras, números o guion bajo                                                                                                                                                                                                                |
| `MISSING_OBJECT_ID`         | 104    | La operación necesita un `objectId`                                                                                                                                                                                                                                                                   |
| `INVALID_KEY_NAME`          | 105    | Nombre de campo no válido                                                                                                                                                                                                                                                                             |
| `INVALID_POINTER`           | 106    | Puntero mal formado                                                                                                                                                                                                                                                                                   |
| `INVALID_JSON`              | 107    | JSON mal formado en el cuerpo                                                                                                                                                                                                                                                                         |
| `COMMAND_UNAVAILABLE`       | 108    | La operación solo está disponible internamente                                                                                                                                                                                                                                                        |
| `NOT_INITIALIZED`           | 109    | El SDK no se inicializó antes de usarlo                                                                                                                                                                                                                                                               |
| `INCORRECT_TYPE`            | 111    | El tipo no coincide con el esquema                                                                                                                                                                                                                                                                    |
| `INVALID_CHANNEL_NAME`      | 112    | Nombre de canal no válido                                                                                                                                                                                                                                                                             |
| `PUSH_MISCONFIGURED`        | 115    | Un push mal pedido (400), o sin engine-push que lo entregue (503)                                                                                                                                                                                                                                     |
| `OBJECT_TOO_LARGE`          | 116    | El objeto supera el tamaño máximo                                                                                                                                                                                                                                                                     |
| `INVALID_LIMIT_ERROR`       | 117    | `limit` no válido                                                                                                                                                                                                                                                                                     |
| `INVALID_SKIP_ERROR`        | 118    | `skip` no válido                                                                                                                                                                                                                                                                                      |
| `OPERATION_FORBIDDEN`       | 119    | Lo impiden los CLP o las ACL. También lo usa una URL firmada inválida o caducada, y un cliente sin licencia de la micro-app (`reason: "license_required"`)                                                                                                                                            |
| `CACHE_MISS`                | 120    | El elemento no está en la caché                                                                                                                                                                                                                                                                       |
| `INVALID_NESTED_KEY`        | 121    | Operación no válida sobre un campo anidado                                                                                                                                                                                                                                                            |
| `INVALID_FILE_NAME`         | 122    | Nombre de archivo no válido                                                                                                                                                                                                                                                                           |
| `INVALID_ACL`               | 123    | ACL mal formada                                                                                                                                                                                                                                                                                       |
| `TIMEOUT`                   | 124    | La operación superó su tiempo máximo                                                                                                                                                                                                                                                                  |
| `INVALID_EMAIL_ADDRESS`     | 125    | Email con formato no válido                                                                                                                                                                                                                                                                           |
| `FILE_SAVE_ERROR`           | 130    | No se pudo guardar el archivo                                                                                                                                                                                                                                                                         |
| `DUPLICATE_VALUE`           | 137    | Se violó una restricción de unicidad                                                                                                                                                                                                                                                                  |
| `INVALID_ROLE_NAME`         | 139    | Nombre de rol no válido                                                                                                                                                                                                                                                                               |
| `EXCEEDED_COLLECTION_QUOTA` | 140    | Se alcanzó el máximo de clases                                                                                                                                                                                                                                                                        |
| `SCRIPT_FAILED`             | 141    | Falló una función de Cloud Code o un trigger                                                                                                                                                                                                                                                          |
| `VALIDATION_ERROR`          | 142    | Falló una validación: un validador de `Zen.Cloud`, un error lanzado en un trigger `before*`, o un nombre de usuario que engine-auth no acepta (con `reason`: `username_length`, `username_character` o `username_mixed_script`; [Nombres de usuario](./04-usuarios-y-sesiones.md#nombres-de-usuario)) |
| `WEBHOOK_ERROR`             | 143    | Falló un Cloud Code Hook                                                                                                                                                                                                                                                                              |
| `INVALID_IMAGE_DATA`        | 150    | Imagen no reconocida                                                                                                                                                                                                                                                                                  |
| `UNSAVED_FILE_ERROR`        | 151    | Se adjuntó un archivo sin guardar                                                                                                                                                                                                                                                                     |
| `INVALID_PUSH_TIME_ERROR`   | 152    | Hora de envío de push no válida                                                                                                                                                                                                                                                                       |
| `FILE_DELETE_ERROR`         | 153    | No se pudo borrar el archivo                                                                                                                                                                                                                                                                          |
| `REQUEST_LIMIT_EXCEEDED`    | 155    | Límite de peticiones superado (429)                                                                                                                                                                                                                                                                   |
| `DUPLICATE_REQUEST`         | 159    | Petición repetida: ya se aplicó (`result`) o sigue en marcha (`pending`) ([Objetos](./02-objetos.md#repetir-una-petición-sin-escribir-dos-veces))                                                                                                                                                     |
| `INVALID_EVENT_NAME`        | 160    | Nombre de evento no válido                                                                                                                                                                                                                                                                            |
| `CLASS_NOT_EMPTY`           | 255    | No se borra una clase que tiene objetos                                                                                                                                                                                                                                                               |

## Usuarios y sesiones (200 a 212)

| Nombre                   | Código | Significado                                                                                 |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------- |
| `USERNAME_MISSING`       | 200    | Falta el nombre de usuario                                                                  |
| `PASSWORD_MISSING`       | 201    | Falta la contraseña                                                                         |
| `USERNAME_TAKEN`         | 202    | El nombre de usuario ya existe                                                              |
| `EMAIL_TAKEN`            | 203    | El email ya está en otra cuenta (engine-auth anterior a 0.1.15 responde 202 sin distinguir) |
| `MISSING_EMAIL`          | 204    | Falta el email                                                                              |
| `AUTH_DATA_ERROR`        | 205    | `authData` de un proveedor externo no válida                                                |
| `SESSION_MISSING`        | 206    | La ruta necesita una sesión                                                                 |
| `MUST_CREATE_USER`       | 207    | El usuario tiene que existir antes                                                          |
| `ACCOUNT_ALREADY_LINKED` | 208    | El proveedor externo ya está vinculado a otra cuenta                                        |
| `INVALID_SESSION_TOKEN`  | 209    | Token de sesión caducado, revocado o no válido                                              |
| `MFA_REQUIRED`           | 210    | Hace falta un segundo factor, o un inicio de sesión reciente (`reason: "reauth_required"`)  |
| `ACCOUNT_LOCKED`         | 211    | Cuenta bloqueada                                                                            |
| `UNAUTHORIZED`           | 212    | Petición no autorizada                                                                      |

### Los errores de `/account`

Los mensajes de Zenith están en inglés y pueden cambiar. Un cliente de Parse compara el código, y un mismo código vale
para varios casos, así que todo error que responde una ruta `/account/…` lleva además `reason`, una palabra que no
cambia y que tu interfaz traduce:

```json
{ "reason": "wrong_password", "code": 101, "error": "The current password is wrong." }
```

| `reason`                                                                                   | Código   | Cuándo                                                                                            |
| ------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------- |
| `invalid_request`                                                                          | 142      | Falta un campo o está mal formado (107 si el cuerpo no es JSON)                                   |
| `email_missing`, `password_missing`                                                        | 204, 201 | Falta el correo o la contraseña                                                                   |
| `email_invalid`                                                                            | 125      | El correo no tiene forma de correo                                                                |
| `wrong_password`                                                                           | 101      | La contraseña actual no es esa                                                                    |
| `weak_password`, `password_too_long`, `password_unchanged`                                 | 142      | La contraseña nueva no vale, o es la que ya tenía                                                 |
| `breached_password`                                                                        | 142      | La contraseña nueva está en listas públicas de filtradas (engine-auth 0.6.9 o posterior)          |
| `email_taken`, `username_taken`                                                            | 203, 202 | Ya es de otra cuenta                                                                              |
| `username_length`, `username_character`, `username_mixed_script`, `identifier_not_allowed` | 142      | El [nombre de usuario](./04-usuarios-y-sesiones.md#nombres-de-usuario) no se acepta               |
| `link_invalid`                                                                             | 142      | El enlace del correo no vale o ha caducado: hay que pedir otro                                    |
| `email_not_sent`                                                                           | 1        | No se pudo mandar el correo de una invitación o de un cambio de correo (503); se puede reintentar |
| `account_disabled`                                                                         | 101      | La cuenta está desactivada o ya no existe                                                         |
| `not_applicable`                                                                           | 119      | La cuenta entra por LDAP o por un proveedor: eso no se cambia aquí                                |
| `session_invalid`                                                                          | 209      | La sesión caducó o se cerró                                                                       |
| `session_not_found`                                                                        | 101      | No hay una sesión viva con ese `sid`                                                              |
| `session_limited`                                                                          | 119      | La sesión vale solo para una micro-app                                                            |
| `reauth_required`                                                                          | 210, 119 | Hay que volver a iniciar sesión                                                                   |
| `handoff_invalid`                                                                          | 101      | El código de traspaso no vale, caducó o ya se usó                                                 |
| `code_missing`, `bad_code`                                                                 | 142, 210 | Falta el código del segundo factor, o no es ese                                                   |
| `mfa_enrolled`, `mfa_not_pending`, `mfa_not_enrolled`                                      | 142      | El segundo factor ya está puesto, no se había empezado a poner o no lo hay                        |
| `mfa_required_by_policy`, `mfa_unavailable`                                                | 119      | La política lo exige y no se quita, o la cuenta no puede tenerlo                                  |
| `bad_token`                                                                                | 101      | El proveedor no aceptó la prueba, o está mal formada                                              |
| `provider_unknown`                                                                         | 252      | No hay un proveedor con ese nombre                                                                |
| `identity_taken`, `already_linked`                                                         | 208      | Esa identidad es de otra cuenta, o la cuenta ya tiene una de ese proveedor                        |
| `last_factor`                                                                              | 119      | Es la única forma de entrar en la cuenta: no se quita                                             |
| `ceremony_expired`, `name_invalid`                                                         | 142      | Se tardó demasiado con la llave de acceso, o su nombre no vale                                    |
| `not_found`                                                                                | 101      | No hay tal llave de acceso, identidad o usuario                                                   |
| `forbidden`                                                                                | 119      | Otra cosa que esta sesión o este servidor no permite                                              |
| `rate_limited`                                                                             | 155      | Demasiados intentos (429)                                                                         |
| `unavailable`, `upstream_unavailable`                                                      | 100      | engine-auth o el proveedor no responde (502 o 503); se puede reintentar                           |
| `not_configured`                                                                           | -1       | El servidor no lo tiene configurado (501)                                                         |
| `internal_error`                                                                           | 1        | Otro fallo del servidor                                                                           |

Cualquier otra palabra viene tal cual de engine-auth: enseña un mensaje general. Lo que rechaza el router antes de
llegar a la ruta (401 sin sesión, 403 con una API key) y el límite general de peticiones llevan solo `code` y `error`.
`/login`, `/users` y las demás rutas de Parse responden como antes: llevan `reason` solo donde su guía lo dice.
Los rechazos del ERP lo llevan en su [guía](./65-crm-y-erp.md#un-pedido-que-descuenta-el-stock).

Una clave de dispositivo (`dk_…`) caducada responde 401, código 212, con `reason: "device_key_expired"`: el
dispositivo vuelve a pedir acceso. Una clave desconocida o revocada responde 212 sin `reason`. `POST /device/token`
responde sus errores con 400, el campo `error` de RFC 8628 y `error_description`: `authorization_pending` (124),
`slow_down` (155), `access_denied` (119), `expired_token` (101), `invalid_request` y `unsupported_grant_type` (142)
([Claves de dispositivo](./23-claves-de-dispositivo.md)).

## Zenith: LiveQuery (300 a 349)

| Nombre                         | Código | Significado                                                                                  |
| ------------------------------ | ------ | -------------------------------------------------------------------------------------------- |
| `LIVEQUERY_SOCKET_CLOSED`      | 300    | Se cerró el WebSocket de LiveQuery                                                           |
| `LIVEQUERY_SUBSCRIPTION_ERROR` | 301    | No se pudo suscribir a la consulta                                                           |
| `LIVEQUERY_UNAUTHORIZED`       | 302    | Reservado. Una suscripción sin permiso responde 119 (`OPERATION_FORBIDDEN`), como `/classes` |
| `LIVEQUERY_QUOTA_EXCEEDED`     | 303    | Demasiadas suscripciones en la conexión                                                      |

## Zenith: medios (350 a 399)

| Nombre                          | Código | Significado                                                             |
| ------------------------------- | ------ | ----------------------------------------------------------------------- |
| `STREAM_NOT_FOUND`              | 350    | Reservado. Lo devolvían las rutas de streams HLS, retiradas en la 0.4.1 |
| `STREAM_CODEC_UNSUPPORTED`      | 351    | Códec no soportado                                                      |
| `STREAM_QUOTA_EXCEEDED`         | 352    | Sala llena, o demasiadas salas en el servidor                           |
| `RECORDING_FAILED`              | 353    | Falló la grabación                                                      |
| `SFRAME_KEY_NEGOTIATION_FAILED` | 354    | Se rechazó la negociación de claves E2EE                                |
| `MEDIA_UNAUTHORIZED`            | 355    | Sin permiso para entrar o emitir en la sala                             |

## Zenith: LDAP y OAuth (400 a 449)

| Nombre                       | Código | Significado                             |
| ---------------------------- | ------ | --------------------------------------- |
| `LDAP_CONNECTION_FAILED`     | 400    | No se pudo conectar con el LDAP         |
| `LDAP_BIND_FAILED`           | 401    | Credenciales de bind de LDAP no válidas |
| `LDAP_USER_NOT_FOUND`        | 402    | Usuario no encontrado en el LDAP        |
| `OAUTH_PROVIDER_UNAVAILABLE` | 403    | El proveedor OAuth no responde          |

## Zenith: abuso (450 a 499)

| Nombre           | Código | Significado                                                                                                                         |
| ---------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `CAPTCHA_FAILED` | 450    | Falta la respuesta del [CAPTCHA](./51-captcha.md), no vale o no se pudo comprobar (`reason`: `missing`, `rejected` o `unavailable`) |

## Zenith: composición de traits (500 a 599)

| Nombre                     | Código | Significado                                                                                              |
| -------------------------- | ------ | -------------------------------------------------------------------------------------------------------- |
| `TRAIT_CONTRACT_VIOLATION` | 500    | Reservado. Una capacidad obligatoria que falta al componer detiene el arranque; no llega a una respuesta |
| `TRAIT_CONFLICT`           | 501    | Dos traits proveen la misma capacidad                                                                    |
| `MISSING_PROVIDER`         | 502    | Ningún trait provee una capacidad que se pidió                                                           |

## Zenith: shell y plugins (600 a 649)

| Nombre                        | Código | Significado                                  |
| ----------------------------- | ------ | -------------------------------------------- |
| `SHELL_COMMAND_NOT_ALLOWED`   | 600    | Comando de shell fuera de la lista permitida |
| `SHELL_EXECUTION_FAILED`      | 601    | Falló el comando de shell                    |
| `PLUGIN_INITIALIZATION_ERROR` | 602    | Falló la inicialización de un plugin         |

## Zenith: datos (650 a 699)

| Nombre           | Código | Significado                                                                                                                   |
| ---------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `OBJECT_CHANGED` | 650    | El objeto cambió después de la versión de `Zen-If-Updated-At` (409) ([Objetos](./02-objetos.md#no-pisar-un-cambio-más-nuevo)) |

## Diferencias con Parse Server

:::note[Diferente de Parse]

Unos pocos números no significan lo mismo que en Parse. Si tu app compara `error.code` con
`Parse.Error.INVALID_IMAGE_DATA`, `EMAIL_NOT_FOUND` o los de MFA, revísala con esta tabla.

:::

Comparado con `ParseError` del SDK de JavaScript de Parse, en el paquete `parse` 5.3.0
(https://www.npmjs.com/package/parse/v/5.3.0, archivo `lib/browser/ParseError.js`):

| Código        | En Zenith                                                                                                            | En Parse                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| -1            | No está en el enum; lo emite la fachada de engine-auth con el registro cerrado (403) y en lo que aún no ofrece (501) | `OTHER_CAUSE`                                            |
| 117, 118      | `INVALID_LIMIT_ERROR`, `INVALID_SKIP_ERROR`                                                                          | No existen                                               |
| 143           | `WEBHOOK_ERROR`                                                                                                      | `INVALID_IMAGE_DATA`                                     |
| 150           | `INVALID_IMAGE_DATA`                                                                                                 | No existe                                                |
| 205           | `AUTH_DATA_ERROR`                                                                                                    | `EMAIL_NOT_FOUND`                                        |
| 210           | `MFA_REQUIRED`                                                                                                       | `MFA_ERROR`                                              |
| 211           | `ACCOUNT_LOCKED`                                                                                                     | `MFA_TOKEN_REQUIRED`                                     |
| 212           | `UNAUTHORIZED`                                                                                                       | No existe                                                |
| 255           | `CLASS_NOT_EMPTY`                                                                                                    | `INVALID_SCHEMA_OPERATION`                               |
| 600, 601, 602 | `SHELL_COMMAND_NOT_ALLOWED`, `SHELL_EXECUTION_FAILED`, `PLUGIN_INITIALIZATION_ERROR`                                 | `AGGREGATE_ERROR`, `FILE_READ_ERROR`, `X_DOMAIN_REQUEST` |

Parse tiene además códigos que Zenith no define, como 126 a 129 (cabeceras y tamaño de archivos), 161, 162 y 250 a 252 (`authData` vinculada). De ellos, la fachada de engine-auth emite 252
(`UNSUPPORTED_SERVICE` en Parse) a un registro o inicio de sesión de usuario anónimo, como Parse Server con los
anónimos apagados ([Usuarios anónimos](./04-usuarios-y-sesiones.md#usuarios-anónimos)), y a un `authData` de un
proveedor que el servidor no acepta. Un `authData` que el proveedor rechaza responde 101 y una identidad que ya es de
otra cuenta, 208, como Parse Server. Un código de engine-auth que Zenith no conoce responde 400, código 1, «The
authentication service refused the request.», nunca con la descripción de engine-auth
([Iniciar sesión con un proveedor](./04-usuarios-y-sesiones.md#iniciar-sesión-con-un-proveedor-authdata)).

## Códigos que todavía no llegan

- De los rangos propios, hoy se emiten 301 y 303 (LiveQuery), 352 y 355 (sala de medios), 450 (CAPTCHA), 502 (falta
  configurar el servicio que necesita una pieza), 600 y 601 (`Zen.Shell`) y 650 (otro cambió el objeto antes). Un servicio
  externo o una base que no responde es 100. Los demás están definidos y reservados.
- El SDK de cliente todavía no tiene los tres códigos del rango 600 (`SHELL_COMMAND_NOT_ALLOWED`,
  `SHELL_EXECUTION_FAILED` y `PLUGIN_INITIALIZATION_ERROR`).
- El registro de usuarios responde 105 (`INVALID_KEY_NAME`) a un campo que empieza por `_` o contiene `$` o `.`.

## Relacionado

- [Seguridad](./05-seguridad.md): 401, 403 y 429.
- [Cloud Code](./07-cloud-code.md): errores de validadores y triggers.
- Código: `zenith-backend/src/core/errors.ts` (el SDK: `sdk/Typescript/src/core/ZenithError.ts`).
