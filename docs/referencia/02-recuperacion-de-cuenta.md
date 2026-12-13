---
title: "Recuperación de cuenta (API)"
sidebar_label: "Recuperación de cuenta"
description: "Restablecer la contraseña y verificar el email. Todavía responden 501."
tipo: referencia
sidebar_position: 2
generado: zen generate docs
---

# Recuperación de cuenta

Restablecer la contraseña y verificar el email. Todavía responden 501.

| Operación                                                                              | Ruta                             | Acceso  |
| -------------------------------------------------------------------------------------- | -------------------------------- | ------- |
| [Cambia el correo del usuario de la sesión](#post-account-email)                       | `POST /account/email`            | Pública |
| [Pide un código de un solo uso para pasar la sesión a otra web](#post-account-handoff) | `POST /account/handoff`          | Pública |
| [Canjea un código de traspaso por una sesión nueva](#post-account-handoff-redeem)      | `POST /account/handoff/redeem`   | Pública |
| [Cambia la contraseña del usuario de la sesión](#post-account-password)                | `POST /account/password`         | Pública |
| [Restablece la contraseña con el código del correo](#post-account-resetpassword)       | `POST /account/resetPassword`    | Pública |
| [Cambia el nombre de usuario del usuario de la sesión](#post-account-username)         | `POST /account/username`         | Pública |
| [Verifica el correo con el código del enlace](#post-account-verifyemail)               | `POST /account/verifyEmail`      | Pública |
| [Pide el correo para restablecer la contraseña](#post-requestpasswordreset)            | `POST /requestPasswordReset`     | Pública |
| [Pide de nuevo el correo de verificación](#post-verificationemailrequest)              | `POST /verificationEmailRequest` | Pública |

## Cambia el correo del usuario de la sesión {#post-account-email}

`POST /account/email`

**Acceso:** pública, sin credenciales.

`{email, currentPassword}`. El nuevo queda sin verificar y recibe el enlace; el anterior, un aviso.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/email" \
  -H "X-Parse-Application-Id: miapp"
```

## Pide un código de un solo uso para pasar la sesión a otra web {#post-account-handoff}

`POST /account/handoff`

**Acceso:** pública, sin credenciales.

Con la sesión de Parse y `{codeChallenge}` (S256 del codeVerifier de la web que recibe) y, opcional, `{app}`: una micro-app declarada, a la que queda limitada la sesión nueva (desconocida, 142). Responde `{code, expiresIn}`: 60 s, un solo uso, ligado al usuario, a esta sesión y al reto. Una sesión limitada a una app recibe 403 (119). Sin engineAuth.handoff, 501.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/handoff" \
  -H "X-Parse-Application-Id: miapp"
```

## Canjea un código de traspaso por una sesión nueva {#post-account-handoff-redeem}

`POST /account/handoff/redeem`

**Acceso:** pública, sin credenciales.

`{code, codeVerifier}`. Responde como POST /login (el usuario y un sessionToken nuevo; con sessionApp si el código nombraba una app). Un código erróneo, caducado o usado, o un codeVerifier que no corresponde, responde 101.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/handoff/redeem" \
  -H "X-Parse-Application-Id: miapp"
```

## Cambia la contraseña del usuario de la sesión {#post-account-password}

`POST /account/password`

**Acceso:** pública, sin credenciales.

`{currentPassword, password}`. Mantiene esta sesión y cierra las demás.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/password" \
  -H "X-Parse-Application-Id: miapp"
```

## Restablece la contraseña con el código del correo {#post-account-resetpassword}

`POST /account/resetPassword`

**Acceso:** pública, sin credenciales.

`{email, token, password}`. Cierra todas las sesiones de la cuenta.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/resetPassword" \
  -H "X-Parse-Application-Id: miapp"
```

## Cambia el nombre de usuario del usuario de la sesión {#post-account-username}

`POST /account/username`

**Acceso:** pública, sin credenciales.

`{username}`.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/username" \
  -H "X-Parse-Application-Id: miapp"
```

## Verifica el correo con el código del enlace {#post-account-verifyemail}

`POST /account/verifyEmail`

**Acceso:** pública, sin credenciales.

`{email, token}`.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/account/verifyEmail" \
  -H "X-Parse-Application-Id: miapp"
```

## Pide el correo para restablecer la contraseña {#post-requestpasswordreset}

`POST /requestPasswordReset`

**Acceso:** pública, sin credenciales.

Responde `{}` exista o no la cuenta. Sin las cuentas configuradas (engineAuth.accountSocket, email, accountLinks), 501.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/requestPasswordReset" \
  -H "X-Parse-Application-Id: miapp"
```

## Pide de nuevo el correo de verificación {#post-verificationemailrequest}

`POST /verificationEmailRequest`

**Acceso:** pública, sin credenciales.

Responde `{}` exista o no la cuenta.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/verificationEmailRequest" \
  -H "X-Parse-Application-Id: miapp"
```
