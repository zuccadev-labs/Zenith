---
title: "Notificaciones (API)"
sidebar_label: "Notificaciones"
description: "Notificaciones del usuario: listarlas, marcarlas como leídas y recibirlas por SSE."
tipo: referencia
sidebar_position: 14
generado: zen generate docs
---

# Notificaciones

Notificaciones del usuario: listarlas, marcarlas como leídas y recibirlas por SSE.

| Operación                                                                      | Ruta                                     | Acceso  |
| ------------------------------------------------------------------------------ | ---------------------------------------- | ------- |
| [Lista las notificaciones del usuario](#get-zen-notifications)                 | `GET /zen/notifications`                 | Usuario |
| [Crea una notificación](#post-zen-notifications)                               | `POST /zen/notifications`                | Master  |
| [Borra una notificación](#delete-zen-notifications-objectid)                   | `DELETE /zen/notifications/{objectId}`   | Usuario |
| [Marca una notificación como leída](#put-zen-notifications-objectid-read)      | `PUT /zen/notifications/{objectId}/read` | Usuario |
| [Marca todas las notificaciones como leídas](#post-zen-notifications-read-all) | `POST /zen/notifications/read-all`       | Usuario |
| [Notificaciones en tiempo real](#get-zen-notifications-stream)                 | `GET /zen/notifications/stream`          | Usuario |

## Lista las notificaciones del usuario {#get-zen-notifications}

`GET /zen/notifications`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].userId`, `results[].type`, `results[].title`, `results[].body`, `results[].link`, `results[].targetClassName`, `results[].targetId`, `results[].source`, `results[].tenantId`, `results[].isRead`, `results[].readAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `unreadCount`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/notifications" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una notificación {#post-zen-notifications}

`POST /zen/notifications`

**Acceso:** master key.

Para administradores y agentes.

**Cuerpo** (`application/json`)

| Nombre            | Tipo     | Requerido |
| ----------------- | -------- | --------- |
| `userId`          | `string` | Sí        |
| `body`            | `string` | Sí        |
| `title`           | `string` | No        |
| `type`            | `string` | No        |
| `link`            | `string` | No        |
| `targetClassName` | `string` | No        |
| `targetId`        | `string` | No        |
| `source`          | `string` | No        |
| `tenantId`        | `string` | No        |

**Respuestas**

- `201`: creado. Campos: `objectId`, `userId`, `type`, `title`, `body`, `link`, `targetClassName`, `targetId`, `source`, `tenantId`, `isRead`, `readAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/notifications" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>","body":"<body>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra una notificación {#delete-zen-notifications-objectid}

`DELETE /zen/notifications/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/notifications/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Marca una notificación como leída {#put-zen-notifications-objectid-read}

`PUT /zen/notifications/{objectId}/read`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `userId`, `type`, `title`, `body`, `link`, `targetClassName`, `targetId`, `source`, `tenantId`, `isRead`, `readAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/notifications/xWMyZ4YYGX/read" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Marca todas las notificaciones como leídas {#post-zen-notifications-read-all}

`POST /zen/notifications/read-all`

**Acceso:** usuario con sesión.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `markedRead`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/notifications/read-all" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Notificaciones en tiempo real {#get-zen-notifications-stream}

`GET /zen/notifications/stream`

**Acceso:** usuario con sesión.

Notificaciones en tiempo real (SSE)

**Respuestas**

- `200`: correcto. `text/event-stream`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/notifications/stream" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
