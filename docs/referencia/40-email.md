---
title: "Email (API)"
sidebar_label: "Email"
description: "Canales IMAP/SMTP, hilos, mensajes y envío."
tipo: referencia
sidebar_position: 40
generado: zen generate docs
---

# Email

Canales IMAP/SMTP, hilos, mensajes y envío.

| Operación                                                                                                   | Ruta                                         | Acceso  |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------- |
| [Lista los canales de email](#get-zen-email-channels)                                                       | `GET /zen/email/channels`                    | Usuario |
| [Crea un canal IMAP/SMTP](#post-zen-email-channels)                                                         | `POST /zen/email/channels`                   | Usuario |
| [Actualiza un canal de email](#put-zen-email-channels-objectid)                                             | `PUT /zen/email/channels/{objectId}`         | Usuario |
| [Borra un canal de email](#delete-zen-email-channels-objectid)                                              | `DELETE /zen/email/channels/{objectId}`      | Usuario |
| [Sincroniza ya un canal de email](#post-zen-email-channels-objectid-sync)                                   | `POST /zen/email/channels/{objectId}/sync`   | Usuario |
| [Empieza a conectar un buzón de Google o Microsoft](#post-zen-email-channels-connect)                       | `POST /zen/email/channels/connect`           | Usuario |
| [Termina la conexión con lo que el proveedor devolvió a tu página](#post-zen-email-channels-connect-finish) | `POST /zen/email/channels/connect/finish`    | Usuario |
| [Envía un email](#post-zen-email-send)                                                                      | `POST /zen/email/send`                       | Usuario |
| [Lista los hilos de email](#get-zen-email-threads)                                                          | `GET /zen/email/threads`                     | Usuario |
| [Lee un hilo de email](#get-zen-email-threads-objectid)                                                     | `GET /zen/email/threads/{objectId}`          | Usuario |
| [Asigna un hilo a un usuario](#post-zen-email-threads-objectid-assign)                                      | `POST /zen/email/threads/{objectId}/assign`  | Usuario |
| [Cierra un hilo](#post-zen-email-threads-objectid-close)                                                    | `POST /zen/email/threads/{objectId}/close`   | Usuario |
| [Mensajes de un hilo](#get-zen-email-threads-threadid-messages)                                             | `GET /zen/email/threads/{threadId}/messages` | Usuario |

## Lista los canales de email {#get-zen-email-channels}

`GET /zen/email/channels`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].email`, `results[].provider`, `results[].status`, `results[].syncInterval`, `results[].lastSyncAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/email/channels" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un canal IMAP/SMTP {#post-zen-email-channels}

`POST /zen/email/channels`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre         | Tipo                                                                             | Requerido | Descripción            |
| -------------- | -------------------------------------------------------------------------------- | --------- | ---------------------- |
| `name`         | `string`                                                                         | No        |                        |
| `email`        | `string`                                                                         | Sí        |                        |
| `provider`     | `"imap" \| "gmail" \| "outlook" \| "sendgrid" \| "ses" \| "mailgun" \| "custom"` | Sí        |                        |
| `imapHost`     | `string \| null`                                                                 | No        |                        |
| `imapPort`     | `integer`                                                                        | No        |                        |
| `smtpHost`     | `string \| null`                                                                 | No        |                        |
| `smtpPort`     | `integer`                                                                        | No        |                        |
| `imapTls`      | `"implicit" \| "starttls"`                                                       | No        |                        |
| `smtpTls`      | `"implicit" \| "starttls"`                                                       | No        |                        |
| `syncInterval` | `integer`                                                                        | No        |                        |
| `credentials`  |                                                                                  | No        | JSON                   |
| `workspaceId`  | `string \| null`                                                                 | No        |                        |
| `ACL`          |                                                                                  | No        | JSON                   |
| `ownerId`      | `string`                                                                         | No        | Solo con la master key |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `email`, `provider`, `status`, `syncInterval`, `lastSyncAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/email/channels" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"<email>","provider":"imap"}'
```

## Actualiza un canal de email {#put-zen-email-channels-objectid}

`PUT /zen/email/channels/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre         | Tipo                                                                             | Requerido | Descripción |
| -------------- | -------------------------------------------------------------------------------- | --------- | ----------- |
| `name`         | `string`                                                                         | No        |             |
| `email`        | `string`                                                                         | No        |             |
| `provider`     | `"imap" \| "gmail" \| "outlook" \| "sendgrid" \| "ses" \| "mailgun" \| "custom"` | No        |             |
| `imapHost`     | `string \| null`                                                                 | No        |             |
| `imapPort`     | `integer`                                                                        | No        |             |
| `smtpHost`     | `string \| null`                                                                 | No        |             |
| `smtpPort`     | `integer`                                                                        | No        |             |
| `imapTls`      | `"implicit" \| "starttls"`                                                       | No        |             |
| `smtpTls`      | `"implicit" \| "starttls"`                                                       | No        |             |
| `syncInterval` | `integer`                                                                        | No        |             |
| `credentials`  |                                                                                  | No        | JSON        |
| `workspaceId`  | `string \| null`                                                                 | No        |             |
| `ACL`          |                                                                                  | No        | JSON        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `provider`, `status`, `syncInterval`, `lastSyncAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/email/channels/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un canal de email {#delete-zen-email-channels-objectid}

`DELETE /zen/email/channels/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/email/channels/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Sincroniza ya un canal de email {#post-zen-email-channels-objectid-sync}

`POST /zen/email/channels/{objectId}/sync`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `synced`, `threads`, `more`, `busy`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/email/channels/xWMyZ4YYGX/sync" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Empieza a conectar un buzón de Google o Microsoft {#post-zen-email-channels-connect}

`POST /zen/email/channels/connect`

**Acceso:** usuario con sesión.

Empieza a conectar un buzón de Google o Microsoft: la dirección donde la persona da permiso

**Cuerpo** (`application/json`)

| Nombre        | Tipo                      | Requerido |
| ------------- | ------------------------- | --------- |
| `provider`    | `"google" \| "microsoft"` | Sí        |
| `redirectURI` | `string`                  | Sí        |
| `channelId`   | `string`                  | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/email/channels/connect" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"provider":"google","redirectURI":"<redirectURI>"}'
```

## Termina la conexión con lo que el proveedor devolvió a tu página {#post-zen-email-channels-connect-finish}

`POST /zen/email/channels/connect/finish`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `state`       | `string` | Sí        |
| `code`        | `string` | Sí        |
| `name`        | `string` | No        |
| `workspaceId` | `string` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `provider`, `status`, `syncInterval`, `lastSyncAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/email/channels/connect/finish" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"state":"<state>","code":"<code>"}'
```

## Envía un email {#post-zen-email-send}

`POST /zen/email/send`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre      | Tipo             | Requerido |
| ----------- | ---------------- | --------- |
| `channelId` | `string`         | Sí        |
| `to`        | `string[]`       | Sí        |
| `subject`   | `string`         | Sí        |
| `body`      | `string`         | Sí        |
| `html`      | `string \| null` | No        |
| `threadId`  | `string \| null` | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `threadId`, `channelId`, `from`, `to`, `subject`, `bodyText`, `messageId`, `direction`, `sentAt`, `isRead`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/email/send" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"channelId":"<channelId>","to":[],"subject":"<subject>","body":"<body>"}'
```

## Lista los hilos de email {#get-zen-email-threads}

`GET /zen/email/threads`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].subject`, `results[].targetClassName`, `results[].targetId`, `results[].channelId`, `results[].participants`, `results[].messageCount`, `results[].status`, `results[].isRead`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/email/threads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un hilo de email {#get-zen-email-threads-objectid}

`GET /zen/email/threads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `subject`, `targetClassName`, `targetId`, `channelId`, `participants`, `messageCount`, `status`, `isRead`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/email/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Asigna un hilo a un usuario {#post-zen-email-threads-objectid-assign}

`POST /zen/email/threads/{objectId}/assign`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `userId` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `subject`, `targetClassName`, `targetId`, `channelId`, `participants`, `messageCount`, `status`, `isRead`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/email/threads/xWMyZ4YYGX/assign" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

## Cierra un hilo {#post-zen-email-threads-objectid-close}

`POST /zen/email/threads/{objectId}/close`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `subject`, `targetClassName`, `targetId`, `channelId`, `participants`, `messageCount`, `status`, `isRead`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/email/threads/xWMyZ4YYGX/close" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Mensajes de un hilo {#get-zen-email-threads-threadid-messages}

`GET /zen/email/threads/{threadId}/messages`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `threadId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].threadId`, `results[].channelId`, `results[].from`, `results[].to`, `results[].subject`, `results[].bodyText`, `results[].messageId`, `results[].direction`, `results[].sentAt`, `results[].isRead`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/email/threads/<threadId>/messages" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
