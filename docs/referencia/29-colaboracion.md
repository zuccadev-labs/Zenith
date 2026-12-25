---
title: "Colaboración (API)"
sidebar_label: "Colaboración"
description: "Notas, tareas, comentarios y adjuntos vinculados a cualquier registro."
tipo: referencia
sidebar_position: 29
generado: zen generate docs
---

# Colaboración

Notas, tareas, comentarios y adjuntos vinculados a cualquier registro.

| Operación                                                                          | Ruta                                                | Acceso  |
| ---------------------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| [Sube un adjunto](#post-zen-attachments)                                           | `POST /zen/attachments`                             | Usuario |
| [Borra un adjunto](#delete-zen-attachments-objectid)                               | `DELETE /zen/attachments/{objectId}`                | Usuario |
| [Lista los adjuntos de un registro](#get-zen-attachments-targetclassname-targetid) | `GET /zen/attachments/{targetClassName}/{targetId}` | Usuario |
| [Crea un comentario](#post-zen-comments)                                           | `POST /zen/comments`                                | Usuario |
| [Edita un comentario](#put-zen-comments-objectid)                                  | `PUT /zen/comments/{objectId}`                      | Usuario |
| [Borra un comentario](#delete-zen-comments-objectid)                               | `DELETE /zen/comments/{objectId}`                   | Usuario |
| [Lista los comentarios de un registro](#get-zen-comments-targetclassname-targetid) | `GET /zen/comments/{targetClassName}/{targetId}`    | Usuario |
| [Crea una nota](#post-zen-notes)                                                   | `POST /zen/notes`                                   | Usuario |
| [Actualiza una nota](#put-zen-notes-objectid)                                      | `PUT /zen/notes/{objectId}`                         | Usuario |
| [Borra una nota](#delete-zen-notes-objectid)                                       | `DELETE /zen/notes/{objectId}`                      | Usuario |
| [Lista las notas de un registro](#get-zen-notes-targetclassname-targetid)          | `GET /zen/notes/{targetClassName}/{targetId}`       | Usuario |
| [Lista las tareas](#get-zen-tasks)                                                 | `GET /zen/tasks`                                    | Usuario |
| [Crea una tarea](#post-zen-tasks)                                                  | `POST /zen/tasks`                                   | Usuario |
| [Actualiza una tarea](#put-zen-tasks-objectid)                                     | `PUT /zen/tasks/{objectId}`                         | Usuario |
| [Borra una tarea](#delete-zen-tasks-objectid)                                      | `DELETE /zen/tasks/{objectId}`                      | Usuario |

## Sube un adjunto {#post-zen-attachments}

`POST /zen/attachments`

**Acceso:** usuario con sesión.

Sube un adjunto (multipart/form-data)

**Cuerpo** (`multipart/form-data`)

| Nombre | Tipo     | Requerido |
| ------ | -------- | --------- |
| `file` | `string` | Sí        |

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `mimeType`, `size`, `url`, `fileId`, `fileName`, `targetClassName`, `targetId`, `author`, `createdAt`, `updatedAt`, `ACL`, `downloadUrl`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/attachments" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Borra un adjunto {#delete-zen-attachments-objectid}

`DELETE /zen/attachments/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/attachments/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los adjuntos de un registro {#get-zen-attachments-targetclassname-targetid}

`GET /zen/attachments/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].mimeType`, `results[].size`, `results[].url`, `results[].fileId`, `results[].fileName`, `results[].targetClassName`, `results[].targetId`, `results[].author`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].downloadUrl`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/attachments/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un comentario {#post-zen-comments}

`POST /zen/comments`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre                | Tipo       | Requerido |
| --------------------- | ---------- | --------- |
| `body`                | `string`   | Sí        |
| `targetClassName`     | `string`   | Sí        |
| `targetId`            | `string`   | Sí        |
| `mentions`            | `object[]` | No        |
| `mentions[].objectId` | `string`   | Sí        |
| `mentions[].username` | `string`   | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `body`, `author`, `targetClassName`, `targetId`, `mentions`, `editedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/comments" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"body":"<body>","targetClassName":"<targetClassName>","targetId":"<targetId>"}'
```

## Edita un comentario {#put-zen-comments-objectid}

`PUT /zen/comments/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre                | Tipo       | Requerido |
| --------------------- | ---------- | --------- |
| `body`                | `string`   | Sí        |
| `mentions`            | `object[]` | No        |
| `mentions[].objectId` | `string`   | Sí        |
| `mentions[].username` | `string`   | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `body`, `author`, `targetClassName`, `targetId`, `mentions`, `editedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/comments/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"body":"<body>"}'
```

## Borra un comentario {#delete-zen-comments-objectid}

`DELETE /zen/comments/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/comments/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los comentarios de un registro {#get-zen-comments-targetclassname-targetid}

`GET /zen/comments/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].body`, `results[].author`, `results[].targetClassName`, `results[].targetId`, `results[].mentions`, `results[].editedAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/comments/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una nota {#post-zen-notes}

`POST /zen/notes`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre            | Tipo      | Requerido | Descripción |
| ----------------- | --------- | --------- | ----------- |
| `title`           | `string`  | No        |             |
| `body`            |           | No        | JSON        |
| `bodyText`        | `string`  | No        |             |
| `isPinned`        | `boolean` | No        |             |
| `targetClassName` | `string`  | Sí        |             |
| `targetId`        | `string`  | Sí        |             |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `title`, `body`, `bodyText`, `targetClassName`, `targetId`, `author`, `isPinned`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/notes" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"targetClassName":"<targetClassName>","targetId":"<targetId>"}'
```

## Actualiza una nota {#put-zen-notes-objectid}

`PUT /zen/notes/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre     | Tipo      | Requerido | Descripción |
| ---------- | --------- | --------- | ----------- |
| `title`    | `string`  | No        |             |
| `body`     |           | No        | JSON        |
| `bodyText` | `string`  | No        |             |
| `isPinned` | `boolean` | No        |             |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `body`, `bodyText`, `targetClassName`, `targetId`, `author`, `isPinned`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/notes/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una nota {#delete-zen-notes-objectid}

`DELETE /zen/notes/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/notes/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las notas de un registro {#get-zen-notes-targetclassname-targetid}

`GET /zen/notes/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].body`, `results[].bodyText`, `results[].targetClassName`, `results[].targetId`, `results[].author`, `results[].isPinned`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/notes/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las tareas {#get-zen-tasks}

`GET /zen/tasks`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].body`, `results[].status`, `results[].priority`, `results[].dueAt`, `results[].completedAt`, `results[].assignee`, `results[].author`, `results[].targetClassName`, `results[].targetId`, `results[].position`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/tasks" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una tarea {#post-zen-tasks}

`POST /zen/tasks`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre            | Tipo                                      | Requerido |
| ----------------- | ----------------------------------------- | --------- |
| `title`           | `string`                                  | Sí        |
| `body`            | `string`                                  | No        |
| `status`          | `"todo" \| "in_progress" \| "done"`       | No        |
| `priority`        | `"low" \| "medium" \| "high" \| "urgent"` | No        |
| `dueAt`           | `string \| null (date-time)`              | No        |
| `position`        | `number`                                  | No        |
| `assigneeId`      | `string \| null`                          | No        |
| `targetClassName` | `string`                                  | No        |
| `targetId`        | `string`                                  | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `title`, `body`, `status`, `priority`, `dueAt`, `completedAt`, `assignee`, `author`, `targetClassName`, `targetId`, `position`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/tasks" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<title>"}'
```

## Actualiza una tarea {#put-zen-tasks-objectid}

`PUT /zen/tasks/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre       | Tipo                                      | Requerido |
| ------------ | ----------------------------------------- | --------- |
| `title`      | `string`                                  | No        |
| `body`       | `string`                                  | No        |
| `status`     | `"todo" \| "in_progress" \| "done"`       | No        |
| `priority`   | `"low" \| "medium" \| "high" \| "urgent"` | No        |
| `dueAt`      | `string \| null (date-time)`              | No        |
| `position`   | `number`                                  | No        |
| `assigneeId` | `string \| null`                          | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `body`, `status`, `priority`, `dueAt`, `completedAt`, `assignee`, `author`, `targetClassName`, `targetId`, `position`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/tasks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una tarea {#delete-zen-tasks-objectid}

`DELETE /zen/tasks/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/tasks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
