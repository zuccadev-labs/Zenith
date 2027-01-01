---
title: "Usuarios y sesiones (API)"
sidebar_label: "Usuarios y sesiones"
description: "Registro, inicio y cierre de sesión, la sesión y el usuario actuales."
tipo: referencia
sidebar_position: 1
generado: zen generate docs
---

# Usuarios y sesiones

Registro, inicio y cierre de sesión, la sesión y el usuario actuales.

| Operación                                                                                     | Ruta                                              | Acceso  |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------- |
| [Estado del segundo factor del usuario de la sesión](#get-account-mfa)                        | `GET /account/mfa`                                | Usuario |
| [Desactiva el segundo factor](#post-account-mfa-disable)                                      | `POST /account/mfa/disable`                       | Usuario |
| [Genera códigos de recuperación nuevos](#post-account-mfa-recovery)                           | `POST /account/mfa/recovery`                      | Usuario |
| [Confirma el segundo factor con el primer código](#post-account-mfa-totp-confirm)             | `POST /account/mfa/totp/confirm`                  | Usuario |
| [Empieza a activar el segundo factor](#post-account-mfa-totp-enroll)                          | `POST /account/mfa/totp/enroll`                   | Usuario |
| [Passkeys de la cuenta](#get-account-passkeys)                                                | `GET /account/passkeys`                           | Usuario |
| [Cambia el nombre de una passkey](#put-account-passkeys-id)                                   | `PUT /account/passkeys/{id}`                      | Usuario |
| [Borra una passkey](#delete-account-passkeys-id)                                              | `DELETE /account/passkeys/{id}`                   | Usuario |
| [Empieza a registrar una passkey](#post-account-passkeys-register-options)                    | `POST /account/passkeys/register/options`         | Usuario |
| [Termina de registrar una passkey](#post-account-passkeys-register-verify)                    | `POST /account/passkeys/register/verify`          | Usuario |
| [Sesiones abiertas del usuario de la sesión](#get-account-sessions)                           | `GET /account/sessions`                           | Usuario |
| [Cierra una sesión del usuario de la sesión](#delete-account-sessions-sid)                    | `DELETE /account/sessions/{sid}`                  | Usuario |
| [Cierra las demás sesiones del usuario de la sesión](#post-account-sessions-revoke-others)    | `POST /account/sessions/revoke-others`            | Usuario |
| [Proveedores de inicio de sesión vinculados a la cuenta](#get-account-socials)                | `GET /account/socials`                            | Usuario |
| [Comprueba si un nombre de usuario es válido y está libre](#post-account-username-check)      | `POST /account/username/check`                    | Pública |
| [Crea la cuenta de otra persona y le manda el enlace para su contraseña](#post-account-users) | `POST /account/users`                             | Master  |
| [La cuenta de un usuario en engine-auth](#get-account-users-objectid)                         | `GET /account/users/{objectId}`                   | Master  |
| [Bloquea o desbloquea una cuenta](#put-account-users-objectid)                                | `PUT /account/users/{objectId}`                   | Master  |
| [Borra una cuenta](#delete-account-users-objectid)                                            | `DELETE /account/users/{objectId}`                | Master  |
| [Manda otra vez el enlace para elegir la contraseña](#post-account-users-objectid-invite)     | `POST /account/users/{objectId}/invite`           | Master  |
| [Sesiones abiertas de un usuario](#get-account-users-objectid-sessions)                       | `GET /account/users/{objectId}/sessions`          | Master  |
| [Cierra una sesión de un usuario](#delete-account-users-objectid-sessions-sid)                | `DELETE /account/users/{objectId}/sessions/{sid}` | Master  |
| [Cierra todas las sesiones de un usuario](#post-account-users-objectid-sessions-revoke)       | `POST /account/users/{objectId}/sessions/revoke`  | Master  |
| [Rechazado](#get-login)                                                                       | `GET /login`                                      | Pública |
| [Inicia sesión](#post-login)                                                                  | `POST /login`                                     | Pública |
| [Completa un inicio de sesión con segundo factor](#post-login-mfa)                            | `POST /login/mfa`                                 | Pública |
| [Opciones de WebAuthn para una passkey como segundo factor](#post-login-mfa-webauthn-options) | `POST /login/mfa/webauthn/options`                | Pública |
| [Inicia sesión con una passkey, sin contraseña](#post-login-passkey)                          | `POST /login/passkey`                             | Pública |
| [Opciones de WebAuthn para iniciar sesión con una passkey](#post-login-passkey-options)       | `POST /login/passkey/options`                     | Pública |
| [Cierra la sesión](#post-logout)                                                              | `POST /logout`                                    | Pública |
| [Cierra una sesión por cookie](#post-session-logout)                                          | `POST /session/logout`                            | Pública |
| [Renueva una sesión por cookie](#post-session-refresh)                                        | `POST /session/refresh`                           | Pública |
| [Lista las sesiones de quien pregunta](#get-sessions)                                         | `GET /sessions`                                   | Usuario |
| [Lee una sesión de quien pregunta](#get-sessions-objectid)                                    | `GET /sessions/{objectId}`                        | Usuario |
| [Cierra una sesión de quien pregunta](#delete-sessions-objectid)                              | `DELETE /sessions/{objectId}`                     | Usuario |
| [Sesión actual](#get-sessions-me)                                                             | `GET /sessions/me`                                | Pública |
| [Registra un usuario o inicia sesión con authData](#post-users)                               | `POST /users`                                     | Pública |
| [Usuario actual](#get-users-me)                                                               | `GET /users/me`                                   | Pública |
| [Roles y segmentos del usuario de la sesión](#get-users-me-roles)                             | `GET /users/me/roles`                             | Usuario |
| [Rechazado](#get-verifypassword)                                                              | `GET /verifyPassword`                             | Pública |
| [Comprueba una contraseña sin abrir sesión](#post-verifypassword)                             | `POST /verifyPassword`                            | Pública |

## Estado del segundo factor del usuario de la sesión {#get-account-mfa}

`GET /account/mfa`

**Acceso:** usuario con sesión.

`{available, totp, pending, recoveryLeft}` de engine-auth, más sessionMfa (esta sesión pasó un segundo factor) y required (la política lo exige a este usuario).

**Respuestas**

- `200`: correcto. Campos: `available`, `totp`, `pending`, `recoveryLeft`, `sessionMfa`, `required`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/account/mfa" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Desactiva el segundo factor {#post-account-mfa-disable}

`POST /account/mfa/disable`

**Acceso:** usuario con sesión.

`{code | recoveryCode}`. Responde `{disabled}`. Un usuario al que la política se lo exige recibe 403 (119).

**Cuerpo** (`application/json`)

| Nombre         | Tipo     | Requerido |
| -------------- | -------- | --------- |
| `code`         | `string` | No        |
| `recoveryCode` | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `disabled`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/mfa/disable" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Genera códigos de recuperación nuevos {#post-account-mfa-recovery}

`POST /account/mfa/recovery`

**Acceso:** usuario con sesión.

`{code | recoveryCode}`. Responde `{recoveryCodes}`; los anteriores dejan de valer.

**Cuerpo** (`application/json`)

| Nombre         | Tipo     | Requerido |
| -------------- | -------- | --------- |
| `code`         | `string` | No        |
| `recoveryCode` | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `recoveryCodes`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/mfa/recovery" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Confirma el segundo factor con el primer código {#post-account-mfa-totp-confirm}

`POST /account/mfa/totp/confirm`

**Acceso:** usuario con sesión.

`{code}`. Responde `{recoveryCodes}`: 10 códigos de recuperación que se muestran solo esta vez. Esta sesión no pasa a tener segundo factor: hay que iniciar sesión otra vez.

**Cuerpo** (`application/json`)

| Nombre | Tipo     | Requerido |
| ------ | -------- | --------- |
| `code` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `recoveryCodes`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/mfa/totp/confirm" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"code":"<code>"}'
```

## Empieza a activar el segundo factor {#post-account-mfa-totp-enroll}

`POST /account/mfa/totp/enroll`

**Acceso:** usuario con sesión.

Empieza a activar el segundo factor (TOTP)

Responde `{secret, otpauthUri}` para la app de autenticación. No vale hasta confirmarlo con su primer código.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `secret`, `otpauthUri`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/mfa/totp/enroll" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Passkeys de la cuenta {#get-account-passkeys}

`GET /account/passkeys`

**Acceso:** usuario con sesión.

Responde `{results: [{id, credentialId, name, transports, aaguid, backupEligible, backupState, createdAt, lastUsedAt}]}`, la más antigua primero. Sin engineAuth.passkeys, 501.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].credentialId`, `results[].name`, `results[].transports`, `results[].aaguid`, `results[].backupEligible`, `results[].backupState`, `results[].createdAt`, `results[].lastUsedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/account/passkeys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia el nombre de una passkey {#put-account-passkeys-id}

`PUT /account/passkeys/{id}`

**Acceso:** usuario con sesión.

`{name}`: de 1 a 64 caracteres. id es el de la passkey o su credentialId. Una que no es de la cuenta responde 404 (101).

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre | Tipo     | Requerido |
| ------ | -------- | --------- |
| `name` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/account/passkeys/<id>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Borra una passkey {#delete-account-passkeys-id}

`DELETE /account/passkeys/{id}`

**Acceso:** usuario con sesión.

id es el de la passkey o su credentialId. La única forma de entrar en la cuenta no se borra: 403 (119). Una que no es de la cuenta responde 404 (101).

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/account/passkeys/<id>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Empieza a registrar una passkey {#post-account-passkeys-register-options}

`POST /account/passkeys/register/options`

**Acceso:** usuario con sesión.

Responde `{ceremony, options}`: options va a navigator.credentials.create() y su respuesta, con ceremony, a POST /account/passkeys/register/verify. 5 minutos, un solo uso. Pide un inicio de sesión reciente (engineAuth.reauthWindowSeconds, 600 s por defecto): si no, 403 (210) con reason: reauth_required. Sin engineAuth.passkeys, 501.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `ceremony`, `options`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/passkeys/register/options" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Termina de registrar una passkey {#post-account-passkeys-register-verify}

`POST /account/passkeys/register/verify`

**Acceso:** usuario con sesión.

`{ceremony, response, name?}`: response es el toJSON() de la credencial creada. Responde `{passkey}`. Un ceremony caducado o usado responde 400 (142) con reason: ceremony_expired. Pide un inicio de sesión reciente, como las opciones, y avisa por correo a la cuenta si los correos de cuenta están encendidos.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `ceremony` | `string` | Sí        |
| `response` | `object` | Sí        |
| `name`     | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `passkey`, `passkey.id`, `passkey.credentialId`, `passkey.name`, `passkey.transports`, `passkey.aaguid`, `passkey.backupEligible`, `passkey.backupState`, `passkey.createdAt`, `passkey.lastUsedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/passkeys/register/verify" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ceremony":"<ceremony>","response":{}}'
```

## Sesiones abiertas del usuario de la sesión {#get-account-sessions}

`GET /account/sessions`

**Acceso:** usuario con sesión.

Responde `{results: [{sid, current, clientId, provider, amr, parentSid, createdAt, lastSeenAt, expiresAt, objectId?, device?, installationId?, app?}]}`: las sesiones vivas de la cuenta en engine-auth, de cualquier cliente, la más reciente primero; current marca esta. objectId es la \_Session de este Zenith, si la hay; device, el navegador y el sistema desde los que se inició (`{browser?, system?}`), si se reconocen. Sin engineAuth.accountSocket, 501.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].sid`, `results[].current`, `results[].clientId`, `results[].provider`, `results[].amr`, `results[].parentSid`, `results[].createdAt`, `results[].lastSeenAt`, `results[].expiresAt`, `results[].expiresAt.__type`, `results[].expiresAt.iso`, `results[].objectId`, `results[].device`, `results[].device.browser`, `results[].device.system`, `results[].installationId`, `results[].app`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/account/sessions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra una sesión del usuario de la sesión {#delete-account-sessions-sid}

`DELETE /account/sessions/{sid}`

**Acceso:** usuario con sesión.

Cierra en engine-auth la sesión sid de la cuenta y las traspasadas desde ella, y sus \_Session aquí. Responde `{revoked}`. Un sid que no es una sesión viva de la cuenta responde 404 (101), exista o no.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `sid`  | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/account/sessions/<sid>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra las demás sesiones del usuario de la sesión {#post-account-sessions-revoke-others}

`POST /account/sessions/revoke-others`

**Acceso:** usuario con sesión.

Cierra en engine-auth todas las sesiones de la cuenta menos esta (y las traspasadas desde esta), y sus \_Session aquí. Responde `{revoked}`: cuántas sesiones de engine-auth se cerraron.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/sessions/revoke-others" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Proveedores de inicio de sesión vinculados a la cuenta {#get-account-socials}

`GET /account/socials`

**Acceso:** usuario con sesión.

Responde `{results: [{provider, id, email, linked, createdAt}]}`: las identidades de proveedores (Google, Apple, GitHub…) de la cuenta en engine-auth. id es el authData.&lt;proveedor>.id de Parse. Se vinculan con PUT /users/&lt;su id> y authData. Sin engineAuth.social, 501.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].provider`, `results[].id`, `results[].email`, `results[].linked`, `results[].createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/account/socials" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Comprueba si un nombre de usuario es válido y está libre {#post-account-username-check}

`POST /account/username/check`

**Acceso:** pública, sin credenciales.

`{username}`. Responde `{available, username}`: si está libre y la forma en que se guardaría (RFC 8265). Un nombre no válido responde 400 (142) con reason: username_length, username_character o username_mixed_script. 30 por minuto por IP. Sin engineAuth.accountSocket, 501.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `username` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `available`, `username`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/username/check" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"username":"<username>"}'
```

## Crea la cuenta de otra persona y le manda el enlace para su contraseña {#post-account-users}

`POST /account/users`

**Acceso:** master key.

Crea la cuenta de otra persona y le manda el enlace para su contraseña (master)

Con `{email}` y, opcional, `{username}`, aunque el registro esté cerrado. Nadie más ve la contraseña ni el enlace, que vale una vez y como mucho 7 días. Responde 201 con la cuenta e invited: false si el correo no pudo salir (se repite con /invite). Un correo con cuenta, 203; un nombre cogido, 202. Sin los correos de cuenta, 501.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `email`    | `string` | Sí        |
| `username` | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `email`, `emailVerified`, `username`, `disabled`, `provider`, `verifyBy`, `invited`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"<email>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## La cuenta de un usuario en engine-auth {#get-account-users-objectid}

`GET /account/users/{objectId}`

**Acceso:** master key.

La cuenta de un usuario en engine-auth (master)

Lo que su \_User no sabe: disabled (bloqueada), provider (con qué se creó) y verifyBy (hasta cuándo tiene para confirmar el correo). 404 (101) si no hay cuenta.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `email`, `emailVerified`, `username`, `disabled`, `provider`, `verifyBy`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/account/users/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Bloquea o desbloquea una cuenta {#put-account-users-objectid}

`PUT /account/users/{objectId}`

**Acceso:** master key.

Bloquea o desbloquea una cuenta (master)

Con `{disabled}`. Bloqueada, no entra de ninguna forma, se cierran sus sesiones y se revocan las claves de sus dispositivos. Desbloquearla no abre ninguna sesión ni devuelve esas claves.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre     | Tipo      | Requerido |
| ---------- | --------- | --------- |
| `disabled` | `boolean` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `email`, `emailVerified`, `username`, `disabled`, `provider`, `verifyBy`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/account/users/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"disabled":true}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra una cuenta {#delete-account-users-objectid}

`DELETE /account/users/{objectId}`

**Acceso:** master key.

Borra una cuenta (master)

La de engine-auth y lo que Zenith guarda de ella: su \_User (con sus triggers), sesiones, instalaciones, claves de dispositivo, membresías e invitaciones pendientes. Los demás objetos suyos se quedan. No se puede deshacer; si falla a medias, repetirla la termina.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `deleted`, `user`, `sessions`, `installations`, `memberships`, `invitations`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/account/users/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Manda otra vez el enlace para elegir la contraseña {#post-account-users-objectid-invite}

`POST /account/users/{objectId}/invite`

**Acceso:** master key.

Manda otra vez el enlace para elegir la contraseña (master)

Mientras no haya confirmado su correo; después, 409 (ya puede pedirla al entrar). Como mucho 3 por hora y dirección.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/users/xWMyZ4YYGX/invite" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Sesiones abiertas de un usuario {#get-account-users-objectid-sessions}

`GET /account/users/{objectId}/sessions`

**Acceso:** master key.

Sesiones abiertas de un usuario (master)

Como GET /account/sessions para el usuario objectId, sin marcar ninguna como actual. Sin engineAuth.accountSocket, 501.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].sid`, `results[].current`, `results[].clientId`, `results[].provider`, `results[].amr`, `results[].parentSid`, `results[].createdAt`, `results[].lastSeenAt`, `results[].expiresAt`, `results[].expiresAt.__type`, `results[].expiresAt.iso`, `results[].objectId`, `results[].device`, `results[].device.browser`, `results[].device.system`, `results[].installationId`, `results[].app`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/account/users/xWMyZ4YYGX/sessions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cierra una sesión de un usuario {#delete-account-users-objectid-sessions-sid}

`DELETE /account/users/{objectId}/sessions/{sid}`

**Acceso:** master key.

Cierra una sesión de un usuario (master)

Cierra en engine-auth la sesión sid del usuario objectId y las traspasadas desde ella, y sus \_Session aquí. Responde `{revoked}`; 404 (101) si no es una sesión viva de ese usuario.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `sid`      | ruta | `string` | Sí        |                        |

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/account/users/xWMyZ4YYGX/sessions/<sid>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cierra todas las sesiones de un usuario {#post-account-users-objectid-sessions-revoke}

`POST /account/users/{objectId}/sessions/revoke`

**Acceso:** master key.

Cierra todas las sesiones de un usuario (master)

Cierra en engine-auth todas las sesiones del usuario objectId y sus \_Session aquí. Responde `{revoked}`.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/account/users/xWMyZ4YYGX/sessions/revoke" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Rechazado {#get-login}

`GET /login`

**Acceso:** pública, sin credenciales.

Las credenciales van con POST /login.

**Respuestas**

- Errores: `400`, `401`, `403`, `404`, `405`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/login" \
  -H "X-Parse-Application-Id: miapp"
```

## Inicia sesión {#post-login}

`POST /login`

**Acceso:** pública, sin credenciales.

Con username o email y password.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `username` | `string` | No        |
| `email`    | `string` | No        |
| `password` | `string` | Sí        |

**Respuestas**

- `200`: correcto. El usuario, con los campos de su perfil, y su sesión. Campos: `objectId`, `username`, `email`, `emailVerified`, `createdAt`, `updatedAt`, `sessionToken`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/login" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"password":"<password>"}'
```

## Completa un inicio de sesión con segundo factor {#post-login-mfa}

`POST /login/mfa`

**Acceso:** pública, sin credenciales.

`{mfaToken, code | recoveryCode | webauthn}`: el mfaToken de la respuesta 401 (código 210) de POST /login (o de POST /users con authData) y el código de la app de autenticación, uno de recuperación o, con engineAuth.passkeys, una passkey (webauthn: `{ceremony, response}`, con las opciones de POST /login/mfa/webauthn/options). Responde como POST /login. Un código erróneo responde 400 (210) y se puede reintentar con el mismo mfaToken; uno caducado, usado o agotado (5 intentos), 400 (101).

**Cuerpo** (`application/json`)

| Nombre              | Tipo     | Requerido |
| ------------------- | -------- | --------- |
| `mfaToken`          | `string` | Sí        |
| `code`              | `string` | No        |
| `recoveryCode`      | `string` | No        |
| `webauthn`          | `object` | No        |
| `webauthn.ceremony` | `string` | Sí        |
| `webauthn.response` | `object` | Sí        |

**Respuestas**

- `200`: correcto. El usuario, con los campos de su perfil, y su sesión. Campos: `objectId`, `username`, `email`, `emailVerified`, `createdAt`, `updatedAt`, `sessionToken`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/login/mfa" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"mfaToken":"<mfaToken>"}'
```

## Opciones de WebAuthn para una passkey como segundo factor {#post-login-mfa-webauthn-options}

`POST /login/mfa/webauthn/options`

**Acceso:** pública, sin credenciales.

`{mfaToken}`: el de la respuesta 401 (código 210). Responde `{ceremony, options}`: options va a navigator.credentials.get() y su respuesta, con ceremony, a POST /login/mfa como webauthn. Sin engineAuth.passkeys, o si engine-auth no ofrece passkeys, 501.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `mfaToken` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ceremony`, `options`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/login/mfa/webauthn/options" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"mfaToken":"<mfaToken>"}'
```

## Inicia sesión con una passkey, sin contraseña {#post-login-passkey}

`POST /login/passkey`

**Acceso:** pública, sin credenciales.

`{ceremony, response}`: el ceremony de POST /login/passkey/options y la respuesta de navigator.credentials.get() (su toJSON()). Responde como POST /login; la sesión cuenta como segundo factor si hubo verificación de usuario (amr con hwk y user). Una passkey que no vale (también sin verificación de usuario) responde 404 (101) sea cual sea la razón; un ceremony caducado o usado, 400 (142) con reason: ceremony_expired.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `ceremony` | `string` | Sí        |
| `response` | `object` | Sí        |

**Respuestas**

- `200`: correcto. El usuario, con los campos de su perfil, y su sesión. Campos: `objectId`, `username`, `email`, `emailVerified`, `createdAt`, `updatedAt`, `sessionToken`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/login/passkey" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"ceremony":"<ceremony>","response":{}}'
```

## Opciones de WebAuthn para iniciar sesión con una passkey {#post-login-passkey-options}

`POST /login/passkey/options`

**Acceso:** pública, sin credenciales.

Sin cuerpo. Responde `{ceremony, options}` para navigator.credentials.get(): siempre la misma forma (credencial detectable), sin nombrar ninguna cuenta. El ceremony vale 5 minutos y un solo uso. Sin engineAuth.passkeys, o si engine-auth no ofrece passkeys, 501.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `ceremony`, `options`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/login/passkey/options" \
  -H "X-Parse-Application-Id: miapp"
```

## Cierra la sesión {#post-logout}

`POST /logout`

**Acceso:** pública, sin credenciales.

Cierra también la sesión de engine-auth.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/logout" \
  -H "X-Parse-Application-Id: miapp"
```

## Cierra una sesión por cookie {#post-session-logout}

`POST /session/logout`

**Acceso:** pública, sin credenciales.

Con la cookie de la sesión: la cierra (también en engine-auth) y borra la cookie. Responde `{}` aunque la cookie no exista. Solo desde los orígenes de engineAuth.cookieSessions; sin configurar, 501.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/session/logout" \
  -H "X-Parse-Application-Id: miapp"
```

## Renueva una sesión por cookie {#post-session-refresh}

`POST /session/refresh`

**Acceso:** pública, sin credenciales.

Con la cookie de la sesión y la cabecera Zen-Session-Proof (la prueba firmada con la clave del navegador). Responde como POST /login, con un sessionToken nuevo, accessExpiresAt y sessionExpiresAt, y una cookie nueva; la anterior deja de valer. Una cookie desconocida, una prueba que no vale o una cookie ya usada (que revoca la sesión) responden 400 (209) y borran la cookie; una carrera con otra pestaña, 409 (reason: refresh_raced): reintenta. Solo desde los orígenes de engineAuth.cookieSessions; sin configurar, 501.

No lee cuerpo.

**Respuestas**

- `200`: correcto. El usuario, con los campos de su perfil, y su sesión. Campos: `objectId`, `username`, `email`, `sessionToken`, `accessExpiresAt`, `accessExpiresAt.__type`, `accessExpiresAt.iso`, `sessionExpiresAt`, `sessionExpiresAt.__type`, `sessionExpiresAt.iso`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/session/refresh" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista las sesiones de quien pregunta {#get-sessions}

`GET /sessions`

**Acceso:** usuario con sesión.

Lista las sesiones de quien pregunta (Parse Server)

Las que tiene abiertas en este Zenith, la más reciente primero, sin sessionToken: solo se guarda su hash. Con la master key, las de todos. Las de cualquier cliente de engine-auth, con el navegador y para cerrarlas, en /account/sessions.

**Parámetros**

| Nombre  | En       | Tipo     | Requerido |
| ------- | -------- | -------- | --------- |
| `where` | consulta | `string` | No        |
| `limit` | consulta | `string` | No        |
| `skip`  | consulta | `string` | No        |
| `order` | consulta | `string` | No        |
| `count` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].user`, `results[].createdWith`, `results[].createdWith.action`, `results[].createdWith.authProvider`, `results[].restricted`, `results[].expiresAt`, `results[].expiresAt.__type`, `results[].expiresAt.iso`, `results[].installationId`, `results[].createdAt`, `results[].updatedAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/sessions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee una sesión de quien pregunta {#get-sessions-objectid}

`GET /sessions/{objectId}`

**Acceso:** usuario con sesión.

Lee una sesión de quien pregunta (Parse Server)

Por su objectId, sin sessionToken. La de otra persona responde 101, como si no existiera. Con la master key, cualquiera.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `user`, `createdWith`, `createdWith.action`, `createdWith.authProvider`, `restricted`, `expiresAt`, `expiresAt.__type`, `expiresAt.iso`, `installationId`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/sessions/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra una sesión de quien pregunta {#delete-sessions-objectid}

`DELETE /sessions/{objectId}`

**Acceso:** usuario con sesión.

Cierra una sesión de quien pregunta (Parse Server)

Por su objectId. La cierra también en engine-auth. La de otra persona responde 101. Con la master key, cualquiera.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/sessions/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Sesión actual {#get-sessions-me}

`GET /sessions/me`

**Acceso:** pública, sin credenciales.

Sesión actual (Parse Server)

**Respuestas**

- `200`: correcto. Campos: `objectId`, `sessionToken`, `user`, `createdWith`, `createdWith.action`, `createdWith.authProvider`, `restricted`, `mfa`, `mfaSetupRequired`, `expiresAt`, `expiresAt.__type`, `expiresAt.iso`, `installationId`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/sessions/me" \
  -H "X-Parse-Application-Id: miapp"
```

## Registra un usuario o inicia sesión con authData {#post-users}

`POST /users`

**Acceso:** pública, sin credenciales.

Crea la cuenta de engine-auth y el perfil de Parse. Con authData.&lt;proveedor> (engineAuth.social) inicia sesión con ese proveedor, o crea la cuenta si el proveedor da el correo por verificado: 201 si la creó, 200 si ya existía; un token que el proveedor no acepta, 101; un proveedor que no está en engineAuth.social, 252.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido | Descripción                               |
| ---------- | -------- | --------- | ----------------------------------------- |
| `username` | `string` | No        |                                           |
| `password` | `string` | No        |                                           |
| `email`    | `string` | No        |                                           |
| `authData` | `object` | No        | Por proveedor: `{ google: { id_token } }` |

Los campos del perfil.

**Respuestas**

- `200`: correcto. El usuario, con los campos de su perfil, y su sesión. Campos: `objectId`, `username`, `email`, `emailVerified`, `createdAt`, `updatedAt`, `sessionToken`.
- `201`: creado. El usuario, con los campos de su perfil, y su sesión. Campos: `objectId`, `username`, `email`, `emailVerified`, `createdAt`, `updatedAt`, `sessionToken`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Usuario actual {#get-users-me}

`GET /users/me`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto. El usuario, con los campos de su perfil. Campos: `objectId`, `username`, `email`, `emailVerified`, `createdAt`, `updatedAt`, `sessionToken`, `sessionApp`, `mfaSetupRequired`, `roles`, `segments`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/users/me" \
  -H "X-Parse-Application-Id: miapp"
```

## Roles y segmentos del usuario de la sesión {#get-users-me-roles}

`GET /users/me/roles`

**Acceso:** usuario con sesión.

Responde `{roles, segments}`: los nombres de \_Role del usuario, también los heredados, y los segmentos que lo contienen (pieza segmentation; sin ella, []). Lo mismo llega en GET /users/me con la cabecera "Zen-Include: roles".

**Respuestas**

- `200`: correcto. Campos: `roles`, `segments`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/users/me/roles" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Rechazado {#get-verifypassword}

`GET /verifyPassword`

**Acceso:** pública, sin credenciales.

Las credenciales van con POST /verifyPassword.

**Respuestas**

- Errores: `400`, `401`, `403`, `404`, `405`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/verifyPassword" \
  -H "X-Parse-Application-Id: miapp"
```

## Comprueba una contraseña sin abrir sesión {#post-verifypassword}

`POST /verifyPassword`

**Acceso:** pública, sin credenciales.

Con username o email y password. Responde el usuario, sin sessionToken. Una contraseña errónea responde como POST /login y cuenta en los mismos límites; una cuenta con segundo factor responde 401 (210).

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `username` | `string` | No        |
| `email`    | `string` | No        |
| `password` | `string` | Sí        |

**Respuestas**

- `200`: correcto. El usuario, con los campos de su perfil. Campos: `objectId`, `username`, `email`, `emailVerified`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/verifyPassword" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"password":"<password>"}'
```
