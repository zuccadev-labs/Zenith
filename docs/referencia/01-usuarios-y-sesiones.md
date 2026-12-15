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

| Operación                                                                                  | Ruta                                              | Acceso  |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------- |
| [Estado del segundo factor del usuario de la sesión](#get-account-mfa)                     | `GET /account/mfa`                                | Usuario |
| [Desactiva el segundo factor](#post-account-mfa-disable)                                   | `POST /account/mfa/disable`                       | Usuario |
| [Genera códigos de recuperación nuevos](#post-account-mfa-recovery)                        | `POST /account/mfa/recovery`                      | Usuario |
| [Confirma el segundo factor con el primer código](#post-account-mfa-totp-confirm)          | `POST /account/mfa/totp/confirm`                  | Usuario |
| [Empieza a activar el segundo factor](#post-account-mfa-totp-enroll)                       | `POST /account/mfa/totp/enroll`                   | Usuario |
| [Sesiones abiertas del usuario de la sesión](#get-account-sessions)                        | `GET /account/sessions`                           | Usuario |
| [Cierra una sesión del usuario de la sesión](#delete-account-sessions-sid)                 | `DELETE /account/sessions/{sid}`                  | Usuario |
| [Cierra las demás sesiones del usuario de la sesión](#post-account-sessions-revoke-others) | `POST /account/sessions/revoke-others`            | Usuario |
| [Comprueba si un nombre de usuario es válido y está libre](#post-account-username-check)   | `POST /account/username/check`                    | Pública |
| [Sesiones abiertas de un usuario](#get-account-users-objectid-sessions)                    | `GET /account/users/{objectId}/sessions`          | Master  |
| [Cierra una sesión de un usuario](#delete-account-users-objectid-sessions-sid)             | `DELETE /account/users/{objectId}/sessions/{sid}` | Master  |
| [Cierra todas las sesiones de un usuario](#post-account-users-objectid-sessions-revoke)    | `POST /account/users/{objectId}/sessions/revoke`  | Master  |
| [Rechazado](#get-login)                                                                    | `GET /login`                                      | Pública |
| [Inicia sesión](#post-login)                                                               | `POST /login`                                     | Pública |
| [Completa un inicio de sesión con segundo factor](#post-login-mfa)                         | `POST /login/mfa`                                 | Pública |
| [Cierra la sesión](#post-logout)                                                           | `POST /logout`                                    | Pública |
| [Sesión actual](#get-sessions-me)                                                          | `GET /sessions/me`                                | Pública |
| [Registra un usuario](#post-users)                                                         | `POST /users`                                     | Pública |
| [Usuario actual](#get-users-me)                                                            | `GET /users/me`                                   | Pública |

## Estado del segundo factor del usuario de la sesión {#get-account-mfa}

`GET /account/mfa`

**Acceso:** usuario con sesión.

`{available, totp, pending, recoveryLeft}` de engine-auth, más sessionMfa (esta sesión pasó un segundo factor) y required (la política lo exige a este usuario).

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/account/mfa" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Desactiva el segundo factor {#post-account-mfa-disable}

`POST /account/mfa/disable`

**Acceso:** usuario con sesión.

`{code | recoveryCode}`. Responde `{disabled}`. Un usuario al que la política se lo exige recibe 403 (119).

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/mfa/disable" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Genera códigos de recuperación nuevos {#post-account-mfa-recovery}

`POST /account/mfa/recovery`

**Acceso:** usuario con sesión.

`{code | recoveryCode}`. Responde `{recoveryCodes}`; los anteriores dejan de valer.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/mfa/recovery" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Confirma el segundo factor con el primer código {#post-account-mfa-totp-confirm}

`POST /account/mfa/totp/confirm`

**Acceso:** usuario con sesión.

`{code}`. Responde `{recoveryCodes}`: 10 códigos de recuperación que se muestran solo esta vez. Esta sesión no pasa a tener segundo factor: hay que iniciar sesión otra vez.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/mfa/totp/confirm" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Empieza a activar el segundo factor {#post-account-mfa-totp-enroll}

`POST /account/mfa/totp/enroll`

**Acceso:** usuario con sesión.

Empieza a activar el segundo factor (TOTP)

Responde `{secret, otpauthUri}` para la app de autenticación. No vale hasta confirmarlo con su primer código.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/mfa/totp/enroll" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Sesiones abiertas del usuario de la sesión {#get-account-sessions}

`GET /account/sessions`

**Acceso:** usuario con sesión.

Responde `{results: [{sid, current, clientId, provider, amr, parentSid, createdAt, lastSeenAt, expiresAt, objectId?, installationId?, app?}]}`: las sesiones vivas de la cuenta en engine-auth, de cualquier cliente, la más reciente primero; current marca esta. objectId es la \_Session de este Zenith, si la hay. Sin engineAuth.accountSocket, 501.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/account/sessions" \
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

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/account/sessions/<sid>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra las demás sesiones del usuario de la sesión {#post-account-sessions-revoke-others}

`POST /account/sessions/revoke-others`

**Acceso:** usuario con sesión.

Cierra en engine-auth todas las sesiones de la cuenta menos esta (y las traspasadas desde esta), y sus \_Session aquí. Responde `{revoked}`: cuántas sesiones de engine-auth se cerraron.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/sessions/revoke-others" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Comprueba si un nombre de usuario es válido y está libre {#post-account-username-check}

`POST /account/username/check`

**Acceso:** pública, sin credenciales.

`{username}`. Responde `{available, username}`: si está libre y la forma en que se guardaría (RFC 8265). Un nombre no válido responde 400 (142) con reason: username_length, username_character o username_mixed_script. 30 por minuto por IP. Sin engineAuth.accountSocket, 501.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/username/check" \
  -H "X-Parse-Application-Id: miapp"
```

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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/account/users/xWMyZ4YYGX/sessions" \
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

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/account/users/xWMyZ4YYGX/sessions/<sid>" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/users/xWMyZ4YYGX/sessions/revoke" \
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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/login" \
  -H "X-Parse-Application-Id: miapp"
```

## Inicia sesión {#post-login}

`POST /login`

**Acceso:** pública, sin credenciales.

Con username o email y password.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/login" \
  -H "X-Parse-Application-Id: miapp"
```

## Completa un inicio de sesión con segundo factor {#post-login-mfa}

`POST /login/mfa`

**Acceso:** pública, sin credenciales.

`{mfaToken, code | recoveryCode}`: el mfaToken de la respuesta 401 (código 210) de POST /login y el código de la app de autenticación o uno de recuperación. Responde como POST /login. Un código erróneo responde 400 (210) y se puede reintentar con el mismo mfaToken; uno caducado, usado o agotado (5 intentos), 400 (101).

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/login/mfa" \
  -H "X-Parse-Application-Id: miapp"
```

## Cierra la sesión {#post-logout}

`POST /logout`

**Acceso:** pública, sin credenciales.

Cierra también la sesión de engine-auth.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/logout" \
  -H "X-Parse-Application-Id: miapp"
```

## Sesión actual {#get-sessions-me}

`GET /sessions/me`

**Acceso:** pública, sin credenciales.

Sesión actual (Parse Server)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/sessions/me" \
  -H "X-Parse-Application-Id: miapp"
```

## Registra un usuario {#post-users}

`POST /users`

**Acceso:** pública, sin credenciales.

Crea la cuenta de engine-auth y el perfil de Parse.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/users" \
  -H "X-Parse-Application-Id: miapp"
```

## Usuario actual {#get-users-me}

`GET /users/me`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/users/me" \
  -H "X-Parse-Application-Id: miapp"
```
