---
title: "Foro (API)"
sidebar_label: "Foro"
description: "Categorías, miembros, hilos y respuestas."
tipo: referencia
sidebar_position: 35
generado: zen generate docs
---

# Foro

Categorías, miembros, hilos y respuestas.

| Operación                                                                               | Ruta                                                       | Acceso  |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------- |
| [Listar Categorías del Foro](#get-zen-forum-categories)                                 | `GET /zen/forum/categories`                                | Usuario |
| [Crear Categoría](#post-zen-forum-categories)                                           | `POST /zen/forum/categories`                               | Master  |
| [Editar Categoría](#put-zen-forum-categories-objectid)                                  | `PUT /zen/forum/categories/{objectId}`                     | Master  |
| [List the members of a category](#get-zen-forum-categories-objectid-members)            | `GET /zen/forum/categories/{objectId}/members`             | Usuario |
| [Add a member to a category](#post-zen-forum-categories-objectid-members)               | `POST /zen/forum/categories/{objectId}/members`            | Usuario |
| [Remove a member from a category](#delete-zen-forum-categories-objectid-members-userid) | `DELETE /zen/forum/categories/{objectId}/members/{userId}` | Usuario |
| [Editar Respuesta](#put-zen-forum-replies-objectid)                                     | `PUT /zen/forum/replies/{objectId}`                        | Usuario |
| [Eliminar Respuesta](#delete-zen-forum-replies-objectid)                                | `DELETE /zen/forum/replies/{objectId}`                     | Usuario |
| [Aceptar Respuesta](#post-zen-forum-replies-replyid-accept)                             | `POST /zen/forum/replies/{replyId}/accept`                 | Usuario |
| [Listar Hilos](#get-zen-forum-threads)                                                  | `GET /zen/forum/threads`                                   | Usuario |
| [Crear Hilo](#post-zen-forum-threads)                                                   | `POST /zen/forum/threads`                                  | Usuario |
| [Obtener Hilo con sus respuestas](#get-zen-forum-threads-objectid)                      | `GET /zen/forum/threads/{objectId}`                        | Usuario |
| [Editar Hilo](#put-zen-forum-threads-objectid)                                          | `PUT /zen/forum/threads/{objectId}`                        | Usuario |
| [Eliminar Hilo con sus respuestas](#delete-zen-forum-threads-objectid)                  | `DELETE /zen/forum/threads/{objectId}`                     | Usuario |
| [Responder Hilo](#post-zen-forum-threads-threadid-replies)                              | `POST /zen/forum/threads/{threadId}/replies`               | Usuario |

## Listar Categorías del Foro {#get-zen-forum-categories}

`GET /zen/forum/categories`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/forum/categories" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Categoría {#post-zen-forum-categories}

`POST /zen/forum/categories`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/forum/categories" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Editar Categoría {#put-zen-forum-categories-objectid}

`PUT /zen/forum/categories/{objectId}`

**Acceso:** master key.

Editar Categoría (moderación)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/forum/categories/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## List the members of a category {#get-zen-forum-categories-objectid-members}

`GET /zen/forum/categories/{objectId}/members`

**Acceso:** usuario con sesión.

List the members of a category (moderators)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/forum/categories/xWMyZ4YYGX/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Add a member to a category {#post-zen-forum-categories-objectid-members}

`POST /zen/forum/categories/{objectId}/members`

**Acceso:** usuario con sesión.

Add a member to a category (moderators)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/forum/categories/xWMyZ4YYGX/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Remove a member from a category {#delete-zen-forum-categories-objectid-members-userid}

`DELETE /zen/forum/categories/{objectId}/members/{userId}`

**Acceso:** usuario con sesión.

Remove a member from a category (moderators)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `userId`   | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/forum/categories/xWMyZ4YYGX/members/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Editar Respuesta {#put-zen-forum-replies-objectid}

`PUT /zen/forum/replies/{objectId}`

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
curl -X PUT "http://localhost:1337/zen/forum/replies/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar Respuesta {#delete-zen-forum-replies-objectid}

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
curl -X DELETE "http://localhost:1337/zen/forum/replies/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Aceptar Respuesta {#post-zen-forum-replies-replyid-accept}

`POST /zen/forum/replies/{replyId}/accept`

**Acceso:** usuario con sesión.

Aceptar Respuesta (marcar como solución)

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `replyId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/forum/replies/<replyId>/accept" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Listar Hilos {#get-zen-forum-threads}

`GET /zen/forum/threads`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/forum/threads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Hilo {#post-zen-forum-threads}

`POST /zen/forum/threads`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/forum/threads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Obtener Hilo con sus respuestas {#get-zen-forum-threads-objectid}

`GET /zen/forum/threads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/forum/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Editar Hilo {#put-zen-forum-threads-objectid}

`PUT /zen/forum/threads/{objectId}`

**Acceso:** usuario con sesión.

Editar Hilo (autor; estado y fijado: master)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/forum/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar Hilo con sus respuestas {#delete-zen-forum-threads-objectid}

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
curl -X DELETE "http://localhost:1337/zen/forum/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Responder Hilo {#post-zen-forum-threads-threadid-replies}

`POST /zen/forum/threads/{threadId}/replies`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `threadId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/forum/threads/<threadId>/replies" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
