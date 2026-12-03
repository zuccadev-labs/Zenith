---
title: "Email (API)"
sidebar_label: "Email"
description: "Canales IMAP/SMTP, hilos, mensajes y envío."
tipo: referencia
sidebar_position: 39
generado: zen generate docs
---

# Email

Canales IMAP/SMTP, hilos, mensajes y envío.

| Operación                                                         | Ruta                                         | Acceso  |
| ----------------------------------------------------------------- | -------------------------------------------- | ------- |
| [Listar canales de email](#get-zen-email-channels)                | `GET /zen/email/channels`                    | Usuario |
| [Crear canal IMAP/SMTP](#post-zen-email-channels)                 | `POST /zen/email/channels`                   | Usuario |
| [Actualizar canal](#put-zen-email-channels-objectid)              | `PUT /zen/email/channels/{objectId}`         | Usuario |
| [Eliminar canal](#delete-zen-email-channels-objectid)             | `DELETE /zen/email/channels/{objectId}`      | Usuario |
| [Forzar sync de canal](#post-zen-email-channels-objectid-sync)    | `POST /zen/email/channels/{objectId}/sync`   | Usuario |
| [Enviar email outbound](#post-zen-email-send)                     | `POST /zen/email/send`                       | Usuario |
| [Listar hilos de email](#get-zen-email-threads)                   | `GET /zen/email/threads`                     | Usuario |
| [Obtener hilo](#get-zen-email-threads-objectid)                   | `GET /zen/email/threads/{objectId}`          | Usuario |
| [Asignar hilo a usuario](#post-zen-email-threads-objectid-assign) | `POST /zen/email/threads/{objectId}/assign`  | Usuario |
| [Cerrar hilo](#post-zen-email-threads-objectid-close)             | `POST /zen/email/threads/{objectId}/close`   | Usuario |
| [Mensajes de un hilo](#get-zen-email-threads-threadid-messages)   | `GET /zen/email/threads/{threadId}/messages` | Usuario |

## Listar canales de email {#get-zen-email-channels}

`GET /zen/email/channels`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/email/channels" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear canal IMAP/SMTP {#post-zen-email-channels}

`POST /zen/email/channels`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/email/channels" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar canal {#put-zen-email-channels-objectid}

`PUT /zen/email/channels/{objectId}`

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
curl -X PUT "http://localhost:1337/zen/email/channels/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar canal {#delete-zen-email-channels-objectid}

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
curl -X DELETE "http://localhost:1337/zen/email/channels/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Forzar sync de canal {#post-zen-email-channels-objectid-sync}

`POST /zen/email/channels/{objectId}/sync`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/email/channels/xWMyZ4YYGX/sync" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Enviar email outbound {#post-zen-email-send}

`POST /zen/email/send`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/email/send" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Listar hilos de email {#get-zen-email-threads}

`GET /zen/email/threads`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/email/threads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Obtener hilo {#get-zen-email-threads-objectid}

`GET /zen/email/threads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/email/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Asignar hilo a usuario {#post-zen-email-threads-objectid-assign}

`POST /zen/email/threads/{objectId}/assign`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/email/threads/xWMyZ4YYGX/assign" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cerrar hilo {#post-zen-email-threads-objectid-close}

`POST /zen/email/threads/{objectId}/close`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/email/threads/xWMyZ4YYGX/close" \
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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/email/threads/<threadId>/messages" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
