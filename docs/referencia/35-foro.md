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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/forum/categories" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una categoría {#post-zen-forum-categories}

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

## Edita una categoría {#put-zen-forum-categories-objectid}

`PUT /zen/forum/categories/{objectId}`

**Acceso:** master key.

Edita una categoría (moderación)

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

## Lista los miembros de una categoría {#get-zen-forum-categories-objectid-members}

`GET /zen/forum/categories/{objectId}/members`

**Acceso:** usuario con sesión.

Lista los miembros de una categoría (moderadores)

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

## Añade un miembro a una categoría {#post-zen-forum-categories-objectid-members}

`POST /zen/forum/categories/{objectId}/members`

**Acceso:** usuario con sesión.

Añade un miembro a una categoría (moderadores)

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

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/forum/categories/xWMyZ4YYGX/members/uWMyZ4YYGX" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/forum/replies/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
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
curl -X DELETE "http://localhost:1337/zen/forum/replies/xWMyZ4YYGX" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/forum/replies/<replyId>/accept" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los hilos del foro {#get-zen-forum-threads}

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

## Crea un hilo {#post-zen-forum-threads}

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

## Lee un hilo con sus respuestas {#get-zen-forum-threads-objectid}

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

## Edita un hilo {#put-zen-forum-threads-objectid}

`PUT /zen/forum/threads/{objectId}`

**Acceso:** usuario con sesión.

Edita un hilo (su autor; el estado y el fijado, la master key)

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
curl -X DELETE "http://localhost:1337/zen/forum/threads/xWMyZ4YYGX" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/forum/threads/<threadId>/replies" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
