---
title: "Device Authorization (API)"
sidebar_label: "Device Authorization"
description: "Rutas de Device Authorization."
tipo: referencia
sidebar_position: 65
generado: zen generate docs
---

# Device Authorization

Rutas de Device Authorization.

| Operación                                                                    | Ruta                                  | Acceso  |
| ---------------------------------------------------------------------------- | ------------------------------------- | ------- |
| [Lista mis claves de dispositivo](#get-account-device-keys)                  | `GET /account/device-keys`            | Usuario |
| [Revoca una de mis claves de dispositivo](#delete-account-device-keys-keyid) | `DELETE /account/device-keys/{keyId}` | Usuario |
| [Aprueba un dispositivo](#post-device-approve)                               | `POST /device/approve`                | Usuario |
| [Pide un código para autorizar un dispositivo](#post-device-code)            | `POST /device/code`                   | Pública |
| [Rechaza un dispositivo](#post-device-deny)                                  | `POST /device/deny`                   | Usuario |
| [Recoge la clave de dispositivo](#post-device-token)                         | `POST /device/token`                  | Pública |
| [Muestra qué dispositivo pide acceso](#get-device-verify)                    | `GET /device/verify`                  | Usuario |

## Lista mis claves de dispositivo {#get-account-device-keys}

`GET /account/device-keys`

**Acceso:** usuario con sesión.

Con la sesión de Parse. Las claves de dispositivo no revocadas del usuario, de todos sus clientes: `{results: [{keyId, name, platform, tenantId, app, scopes, projects, environments, createdAt, lastUsedAt, expiresAt}]}`. Nunca la clave ni su hash.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].keyId`, `results[].name`, `results[].platform`, `results[].tenantId`, `results[].app`, `results[].scopes`, `results[].projects`, `results[].environments`, `results[].createdAt`, `results[].lastUsedAt`, `results[].expiresAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/account/device-keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Revoca una de mis claves de dispositivo {#delete-account-device-keys-keyid}

`DELETE /account/device-keys/{keyId}`

**Acceso:** usuario con sesión.

Con la sesión de Parse. Efecto inmediato. Una clave que no es tuya, o desconocida, 101.

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `keyId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/account/device-keys/<keyId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Aprueba un dispositivo {#post-device-approve}

`POST /device/approve`

**Acceso:** usuario con sesión.

Con la sesión de Parse de un inicio reciente (engineAuth.reauthWindowSeconds; si no, 403, 210, reason: reauth_required). `{user_code, tenantId, scopes?, projects?, environments?, expiresInDays?}`: un cliente del que eres miembro (si no, 119); scopes dentro de las funciones de la micro-app (por defecto todas); projects y environments van a metadata.device de la clave. La clave se crea en la siguiente consulta del dispositivo. Pasa las políticas de keys y el tope de la licencia. Código desconocido, caducado o usado, 101.

**Cuerpo** (`application/json`)

| Nombre          | Tipo       | Requerido |
| --------------- | ---------- | --------- |
| `user_code`     | `string`   | Sí        |
| `tenantId`      | `string`   | Sí        |
| `scopes`        | `string[]` | No        |
| `projects`      | `string[]` | No        |
| `environments`  | `string[]` | No        |
| `expiresInDays` | `integer`  | No        |

**Respuestas**

- `200`: correcto. Campos: `approved`, `app`, `tenantId`, `scopes`, `expiresInDays`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/device/approve" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_code":"<user_code>","tenantId":"<tenantId>"}'
```

## Pide un código para autorizar un dispositivo {#post-device-code}

`POST /device/code`

**Acceso:** pública, sin credenciales.

Pide un código para autorizar un dispositivo (RFC 8628)

Sin sesión. `{app, name, platform}`: la micro-app (una de engineAuth.deviceAuthorization.apps, o cualquiera declarada), el nombre del dispositivo (1 a 64 caracteres) y su plataforma (1 a 32). Responde `{device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval}`. 10 por minuto e IP. Sin engineAuth.deviceAuthorization, 501.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `app`      | `string` | Sí        |
| `name`     | `string` | Sí        |
| `platform` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in`, `interval`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/device/code" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"app":"<app>","name":"<name>","platform":"<platform>"}'
```

## Rechaza un dispositivo {#post-device-deny}

`POST /device/deny`

**Acceso:** usuario con sesión.

Con la sesión de Parse. `{user_code}`: la siguiente consulta del dispositivo responde access_denied. Código desconocido, caducado o usado, 101.

**Cuerpo** (`application/json`)

| Nombre      | Tipo     | Requerido |
| ----------- | -------- | --------- |
| `user_code` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `denied`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/device/deny" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_code":"<user_code>"}'
```

## Recoge la clave de dispositivo {#post-device-token}

`POST /device/token`

**Acceso:** pública, sin credenciales.

Recoge la clave de dispositivo (RFC 8628)

Sin sesión. `{device_code}` en JSON o en formulario, con grant_type urn:ietf:params:oauth:grant-type:device_code opcional. Aprobado: `{apiKey, keyId, tenantId, app, expiresAt, scopes}`, una sola vez. Si no, 400 con `{code, error, error_description}`: authorization_pending (124), slow_down (155, con interval: 5 s más), access_denied (119), expired_token (101), invalid_request o unsupported_grant_type (142). 120 por minuto e IP.

**Cuerpo** (`application/json`, `application/x-www-form-urlencoded`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `device_code` | `string` | Sí        |
| `grant_type`  | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `apiKey`, `keyId`, `tenantId`, `app`, `expiresAt`, `scopes`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/device/token" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"device_code":"<device_code>"}'
```

## Muestra qué dispositivo pide acceso {#get-device-verify}

`GET /device/verify`

**Acceso:** usuario con sesión.

Con la sesión de Parse y ?user_code= (mayúsculas o minúsculas, con o sin guion). Responde `{app, name, platform, requestedFrom, createdAt, expiresAt}`: requestedFrom es la dirección que pidió el código, para que la página la muestre. Un código desconocido, caducado o ya usado, 101. 20 por minuto y usuario, y 100 códigos fallidos por minuto entre todos los usuarios (después, 429 hasta que pasa el minuto). No acepta API keys.

**Respuestas**

- `200`: correcto. Campos: `app`, `name`, `platform`, `requestedFrom`, `createdAt`, `expiresAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/device/verify" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
