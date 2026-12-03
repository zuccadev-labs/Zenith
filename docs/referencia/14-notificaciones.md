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

| Operación                                                                       | Ruta                                     | Acceso  |
| ------------------------------------------------------------------------------- | ---------------------------------------- | ------- |
| [Listar notificaciones del usuario](#get-zen-notifications)                     | `GET /zen/notifications`                 | Usuario |
| [Crear notificación](#post-zen-notifications)                                   | `POST /zen/notifications`                | Master  |
| [Eliminar notificación](#delete-zen-notifications-objectid)                     | `DELETE /zen/notifications/{objectId}`   | Usuario |
| [Marcar notificación como leída](#put-zen-notifications-objectid-read)          | `PUT /zen/notifications/{objectId}/read` | Usuario |
| [Marcar todas las notificaciones como leídas](#post-zen-notifications-read-all) | `POST /zen/notifications/read-all`       | Usuario |
| [SSE stream de notificaciones en tiempo real](#get-zen-notifications-stream)    | `GET /zen/notifications/stream`          | Usuario |

## Listar notificaciones del usuario {#get-zen-notifications}

`GET /zen/notifications`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/notifications" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear notificación {#post-zen-notifications}

`POST /zen/notifications`

**Acceso:** master key.

Crear notificación (admin/agent)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/notifications" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Eliminar notificación {#delete-zen-notifications-objectid}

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
curl -X DELETE "http://localhost:1337/zen/notifications/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Marcar notificación como leída {#put-zen-notifications-objectid-read}

`PUT /zen/notifications/{objectId}/read`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/notifications/xWMyZ4YYGX/read" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Marcar todas las notificaciones como leídas {#post-zen-notifications-read-all}

`POST /zen/notifications/read-all`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/notifications/read-all" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## SSE stream de notificaciones en tiempo real {#get-zen-notifications-stream}

`GET /zen/notifications/stream`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/notifications/stream" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
