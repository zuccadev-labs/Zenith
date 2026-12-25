---
title: "Foro (API)"
sidebar_label: "Foro"
description: "Categorías, miembros, hilos y respuestas."
tipo: referencia
sidebar_position: 36
generado: zen generate docs
---

# Foro

Categorías, miembros, hilos y respuestas.

| Operación                                                                                 | Ruta                                                       | Acceso  |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------- |
| [Lista las categorías del foro](#get-zen-forum-categories)                                | `GET /zen/forum/categories`                                | Usuario |
| [Crea una categoría](#post-zen-forum-categories)                                          | `POST /zen/forum/categories`                               | Master  |
| [Edita una categoría](#put-zen-forum-categories-objectid)                                 | `PUT /zen/forum/categories/{objectId}`                     | Master  |
| [Lista los miembros de una categoría](#get-zen-forum-categories-objectid-members)         | `GET /zen/forum/categories/{objectId}/members`             | Usuario |
| [Añade un miembro a una categoría](#post-zen-forum-categories-objectid-members)           | `POST /zen/forum/categories/{objectId}/members`            | Usuario |
| [Quita un miembro de una categoría](#delete-zen-forum-categories-objectid-members-userid) | `DELETE /zen/forum/categories/{objectId}/members/{userId}` | Usuario |
| [Edita una respuesta](#put-zen-forum-replies-objectid)                                    | `PUT /zen/forum/replies/{objectId}`                        | Usuario |
| [Borra una respuesta](#delete-zen-forum-replies-objectid)                                 | `DELETE /zen/forum/replies/{objectId}`                     | Usuario |
| [Acepta una respuesta](#post-zen-forum-replies-replyid-accept)                            | `POST /zen/forum/replies/{replyId}/accept`                 | Usuario |
| [Lista los hilos del foro](#get-zen-forum-threads)                                        | `GET /zen/forum/threads`                                   | Usuario |
| [Crea un hilo](#post-zen-forum-threads)                                                   | `POST /zen/forum/threads`                                  | Usuario |
| [Lee un hilo con sus respuestas](#get-zen-forum-threads-objectid)                         | `GET /zen/forum/threads/{objectId}`                        | Usuario |
| [Edita un hilo](#put-zen-forum-threads-objectid)                                          | `PUT /zen/forum/threads/{objectId}`                        | Usuario |
| [Borra un hilo con sus respuestas](#delete-zen-forum-threads-objectid)                    | `DELETE /zen/forum/threads/{objectId}`                     | Usuario |
| [Responde a un hilo](#post-zen-forum-threads-threadid-replies)                            | `POST /zen/forum/threads/{threadId}/replies`               | Usuario |

## Lista las categorías del foro {#get-zen-forum-categories}

`GET /zen/forum/categories`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].slug`, `results[].description`, `results[].icon`, `results[].position`, `results[].postCount`, `results[].isPrivate`, `results[].workspaceId`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/forum/categories" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una categoría {#post-zen-forum-categories}

`POST /zen/forum/categories`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre        | Tipo      | Requerido |
| ------------- | --------- | --------- |
| `name`        | `string`  | Sí        |
| `slug`        | `string`  | No        |
| `description` | `string`  | No        |
| `icon`        | `string`  | No        |
| `position`    | `number`  | No        |
| `isPrivate`   | `boolean` | No        |
| `workspaceId` | `string`  | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `slug`, `description`, `icon`, `position`, `postCount`, `isPrivate`, `workspaceId`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/forum/categories" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Edita una categoría {#put-zen-forum-categories-objectid}

`PUT /zen/forum/categories/{objectId}`

**Acceso:** master key.

Edita una categoría (moderación)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo      | Requerido |
| ------------- | --------- | --------- |
| `name`        | `string`  | No        |
| `slug`        | `string`  | No        |
| `description` | `string`  | No        |
| `icon`        | `string`  | No        |
| `position`    | `number`  | No        |
| `isPrivate`   | `boolean` | No        |
| `workspaceId` | `string`  | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `slug`, `description`, `icon`, `position`, `postCount`, `isPrivate`, `workspaceId`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/forum/categories/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los miembros de una categoría {#get-zen-forum-categories-objectid-members}

`GET /zen/forum/categories/{objectId}/members`

**Acceso:** usuario con sesión.

Lista los miembros de una categoría (moderadores)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].category`, `results[].user`, `results[].addedBy`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/forum/categories/xWMyZ4YYGX/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Añade un miembro a una categoría {#post-zen-forum-categories-objectid-members}

`POST /zen/forum/categories/{objectId}/members`

**Acceso:** usuario con sesión.

Añade un miembro a una categoría (moderadores)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `userId` | `string` | Sí        |

**Respuestas**

- `201`: creado. Campos: `objectId`, `category`, `user`, `addedBy`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/forum/categories/xWMyZ4YYGX/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

## Quita un miembro de una categoría {#delete-zen-forum-categories-objectid-members-userid}

`DELETE /zen/forum/categories/{objectId}/members/{userId}`

**Acceso:** usuario con sesión.

Quita un miembro de una categoría (moderadores)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `userId`   | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `success`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/forum/categories/xWMyZ4YYGX/members/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Edita una respuesta {#put-zen-forum-replies-objectid}

`PUT /zen/forum/replies/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido | Descripción |
| ---------- | -------- | --------- | ----------- |
| `body`     |          | No        | JSON        |
| `bodyText` | `string` | No        |             |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `body`, `bodyText`, `thread`, `author`, `voteCount`, `isAccepted`, `editedAt`, `parent`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/forum/replies/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una respuesta {#delete-zen-forum-replies-objectid}

`DELETE /zen/forum/replies/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/forum/replies/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Acepta una respuesta {#post-zen-forum-replies-replyid-accept}

`POST /zen/forum/replies/{replyId}/accept`

**Acceso:** usuario con sesión.

Acepta una respuesta (la marca como solución)

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `replyId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `success`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/forum/replies/<replyId>/accept" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los hilos del foro {#get-zen-forum-threads}

`GET /zen/forum/threads`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].body`, `results[].bodyText`, `results[].category`, `results[].author`, `results[].status`, `results[].tags`, `results[].viewCount`, `results[].replyCount`, `results[].voteCount`, `results[].solvedReply`, `results[].lastReplyAt`, `results[].isPinned`, `results[].isPremium`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].locked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/forum/threads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un hilo {#post-zen-forum-threads}

`POST /zen/forum/threads`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre       | Tipo                                         | Requerido | Descripción            |
| ------------ | -------------------------------------------- | --------- | ---------------------- |
| `title`      | `string`                                     | Sí        |                        |
| `body`       |                                              | No        | JSON                   |
| `bodyText`   | `string`                                     | No        |                        |
| `tags`       | `string[]`                                   | No        |                        |
| `categoryId` | `string`                                     | Sí        |                        |
| `status`     | `"open" \| "closed" \| "pinned" \| "solved"` | No        | Solo con la master key |
| `isPinned`   | `boolean`                                    | No        | Solo con la master key |
| `isPremium`  | `boolean`                                    | No        | Solo con la master key |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `title`, `body`, `bodyText`, `category`, `author`, `status`, `tags`, `viewCount`, `replyCount`, `voteCount`, `solvedReply`, `lastReplyAt`, `isPinned`, `isPremium`, `createdAt`, `updatedAt`, `ACL`, `locked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/forum/threads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"categoryId":"<categoryId>","title":"<title>"}'
```

## Lee un hilo con sus respuestas {#get-zen-forum-threads-objectid}

`GET /zen/forum/threads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `body`, `bodyText`, `category`, `author`, `status`, `tags`, `viewCount`, `replyCount`, `voteCount`, `solvedReply`, `lastReplyAt`, `isPinned`, `isPremium`, `createdAt`, `updatedAt`, `ACL`, `locked`, `replies`, `replies[].objectId`, `replies[].body`, `replies[].bodyText`, `replies[].thread`, `replies[].author`, `replies[].voteCount`, `replies[].isAccepted`, `replies[].editedAt`, `replies[].parent`, `replies[].createdAt`, `replies[].updatedAt`, `replies[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/forum/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Edita un hilo {#put-zen-forum-threads-objectid}

`PUT /zen/forum/threads/{objectId}`

**Acceso:** usuario con sesión.

Edita un hilo (su autor; el estado y el fijado, la master key)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                         | Requerido | Descripción            |
| ----------- | -------------------------------------------- | --------- | ---------------------- |
| `title`     | `string`                                     | No        |                        |
| `body`      |                                              | No        | JSON                   |
| `bodyText`  | `string`                                     | No        |                        |
| `tags`      | `string[]`                                   | No        |                        |
| `status`    | `"open" \| "closed" \| "pinned" \| "solved"` | No        | Solo con la master key |
| `isPinned`  | `boolean`                                    | No        | Solo con la master key |
| `isPremium` | `boolean`                                    | No        | Solo con la master key |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `body`, `bodyText`, `category`, `author`, `status`, `tags`, `viewCount`, `replyCount`, `voteCount`, `solvedReply`, `lastReplyAt`, `isPinned`, `isPremium`, `createdAt`, `updatedAt`, `ACL`, `locked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/forum/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un hilo con sus respuestas {#delete-zen-forum-threads-objectid}

`DELETE /zen/forum/threads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/forum/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Responde a un hilo {#post-zen-forum-threads-threadid-replies}

`POST /zen/forum/threads/{threadId}/replies`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `threadId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido | Descripción                    |
| ---------- | -------- | --------- | ------------------------------ |
| `body`     |          | Sí        | JSON                           |
| `bodyText` | `string` | No        |                                |
| `parentId` | `string` | No        | La respuesta a la que contesta |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `body`, `bodyText`, `thread`, `author`, `voteCount`, `isAccepted`, `editedAt`, `parent`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/forum/threads/<threadId>/replies" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"body":"<body>"}'
```
