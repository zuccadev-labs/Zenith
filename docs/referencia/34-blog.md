---
title: "Blog (API)"
sidebar_label: "Blog"
description: "Posts, votos y acceso premium."
tipo: referencia
sidebar_position: 34
generado: zen generate docs
---

# Blog

Posts, votos y acceso premium.

| Operación                                                                      | Ruta                                       | Acceso  |
| ------------------------------------------------------------------------------ | ------------------------------------------ | ------- |
| [Listar Blog Posts](#get-zen-blog-posts)                                       | `GET /zen/blog/posts`                      | Usuario |
| [Crear Blog Post](#post-zen-blog-posts)                                        | `POST /zen/blog/posts`                     | Usuario |
| [Actualizar Blog Post](#put-zen-blog-posts-objectid)                           | `PUT /zen/blog/posts/{objectId}`           | Usuario |
| [Eliminar Blog Post](#delete-zen-blog-posts-objectid)                          | `DELETE /zen/blog/posts/{objectId}`        | Usuario |
| [Obtener Post por slug](#get-zen-blog-posts-slug)                              | `GET /zen/blog/posts/{slug}`               | Usuario |
| [List premium access grants](#get-zen-blog-premium-grants)                     | `GET /zen/blog/premium/grants`             | Master  |
| [Grant premium access to a user](#put-zen-blog-premium-grants-userid)          | `PUT /zen/blog/premium/grants/{userId}`    | Master  |
| [Revoke a user's premium access grant](#delete-zen-blog-premium-grants-userid) | `DELETE /zen/blog/premium/grants/{userId}` | Master  |
| [Votar](#post-zen-content-vote)                                                | `POST /zen/content/vote`                   | Usuario |

## Listar Blog Posts {#get-zen-blog-posts}

`GET /zen/blog/posts`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/blog/posts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Blog Post {#post-zen-blog-posts}

`POST /zen/blog/posts`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/blog/posts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Blog Post {#put-zen-blog-posts-objectid}

`PUT /zen/blog/posts/{objectId}`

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
curl -X PUT "http://localhost:1337/zen/blog/posts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar Blog Post {#delete-zen-blog-posts-objectid}

`DELETE /zen/blog/posts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/blog/posts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Obtener Post por slug {#get-zen-blog-posts-slug}

`GET /zen/blog/posts/{slug}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `slug` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/blog/posts/<slug>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## List premium access grants {#get-zen-blog-premium-grants}

`GET /zen/blog/premium/grants`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/blog/premium/grants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Grant premium access to a user {#put-zen-blog-premium-grants-userid}

`PUT /zen/blog/premium/grants/{userId}`

**Acceso:** master key.

Grant premium access to a user (optional expiresAt, note)

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/blog/premium/grants/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Revoke a user's premium access grant {#delete-zen-blog-premium-grants-userid}

`DELETE /zen/blog/premium/grants/{userId}`

**Acceso:** master key.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/blog/premium/grants/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Votar {#post-zen-content-vote}

`POST /zen/content/vote`

**Acceso:** usuario con sesión.

Votar (Blog Post / Forum Thread / Reply)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/content/vote" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
