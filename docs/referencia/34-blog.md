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

| Operación                                                                        | Ruta                                       | Acceso  |
| -------------------------------------------------------------------------------- | ------------------------------------------ | ------- |
| [Lista los posts del blog](#get-zen-blog-posts)                                  | `GET /zen/blog/posts`                      | Usuario |
| [Crea un post del blog](#post-zen-blog-posts)                                    | `POST /zen/blog/posts`                     | Usuario |
| [Actualiza un post del blog](#put-zen-blog-posts-objectid)                       | `PUT /zen/blog/posts/{objectId}`           | Usuario |
| [Borra un post del blog](#delete-zen-blog-posts-objectid)                        | `DELETE /zen/blog/posts/{objectId}`        | Usuario |
| [Lee un post por su slug](#get-zen-blog-posts-slug)                              | `GET /zen/blog/posts/{slug}`               | Usuario |
| [Lista los accesos premium concedidos](#get-zen-blog-premium-grants)             | `GET /zen/blog/premium/grants`             | Master  |
| [Concede acceso premium a un usuario](#put-zen-blog-premium-grants-userid)       | `PUT /zen/blog/premium/grants/{userId}`    | Master  |
| [Revoca el acceso premium de un usuario](#delete-zen-blog-premium-grants-userid) | `DELETE /zen/blog/premium/grants/{userId}` | Master  |
| [Vota un contenido](#post-zen-content-vote)                                      | `POST /zen/content/vote`                   | Usuario |

## Lista los posts del blog {#get-zen-blog-posts}

`GET /zen/blog/posts`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].slug`, `results[].excerpt`, `results[].body`, `results[].bodyText`, `results[].coverImage`, `results[].tags`, `results[].author`, `results[].status`, `results[].isPremium`, `results[].readingTime`, `results[].viewCount`, `results[].likeCount`, `results[].voteCount`, `results[].seoTitle`, `results[].seoDesc`, `results[].canonicalUrl`, `results[].publishedAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].locked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/blog/posts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un post del blog {#post-zen-blog-posts}

`POST /zen/blog/posts`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre         | Tipo                                   | Requerido | Descripción            |
| -------------- | -------------------------------------- | --------- | ---------------------- |
| `title`        | `string`                               | Sí        |                        |
| `slug`         | `string`                               | No        |                        |
| `excerpt`      | `string`                               | No        |                        |
| `body`         |                                        | No        | JSON                   |
| `bodyText`     | `string`                               | No        |                        |
| `coverImage`   | `string \| null`                       | No        |                        |
| `tags`         | `string[]`                             | No        |                        |
| `status`       | `"draft" \| "published" \| "archived"` | No        |                        |
| `seoTitle`     | `string`                               | No        |                        |
| `seoDesc`      | `string`                               | No        |                        |
| `canonicalUrl` | `string \| null`                       | No        |                        |
| `isPremium`    | `boolean`                              | No        | Solo con la master key |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `title`, `slug`, `excerpt`, `body`, `bodyText`, `coverImage`, `tags`, `author`, `status`, `isPremium`, `readingTime`, `viewCount`, `likeCount`, `voteCount`, `seoTitle`, `seoDesc`, `canonicalUrl`, `publishedAt`, `createdAt`, `updatedAt`, `ACL`, `locked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/blog/posts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<title>"}'
```

## Actualiza un post del blog {#put-zen-blog-posts-objectid}

`PUT /zen/blog/posts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre         | Tipo                                   | Requerido | Descripción            |
| -------------- | -------------------------------------- | --------- | ---------------------- |
| `title`        | `string`                               | No        |                        |
| `slug`         | `string`                               | No        |                        |
| `excerpt`      | `string`                               | No        |                        |
| `body`         |                                        | No        | JSON                   |
| `bodyText`     | `string`                               | No        |                        |
| `coverImage`   | `string \| null`                       | No        |                        |
| `tags`         | `string[]`                             | No        |                        |
| `status`       | `"draft" \| "published" \| "archived"` | No        |                        |
| `seoTitle`     | `string`                               | No        |                        |
| `seoDesc`      | `string`                               | No        |                        |
| `canonicalUrl` | `string \| null`                       | No        |                        |
| `isPremium`    | `boolean`                              | No        | Solo con la master key |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `slug`, `excerpt`, `body`, `bodyText`, `coverImage`, `tags`, `author`, `status`, `isPremium`, `readingTime`, `viewCount`, `likeCount`, `voteCount`, `seoTitle`, `seoDesc`, `canonicalUrl`, `publishedAt`, `createdAt`, `updatedAt`, `ACL`, `locked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/blog/posts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un post del blog {#delete-zen-blog-posts-objectid}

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
curl -X DELETE "http://localhost:1409/zen/blog/posts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un post por su slug {#get-zen-blog-posts-slug}

`GET /zen/blog/posts/{slug}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `slug` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `slug`, `excerpt`, `body`, `bodyText`, `coverImage`, `tags`, `author`, `status`, `isPremium`, `readingTime`, `viewCount`, `likeCount`, `voteCount`, `seoTitle`, `seoDesc`, `canonicalUrl`, `publishedAt`, `createdAt`, `updatedAt`, `ACL`, `locked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/blog/posts/<slug>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los accesos premium concedidos {#get-zen-blog-premium-grants}

`GET /zen/blog/premium/grants`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].user`, `results[].grantedBy`, `results[].note`, `results[].expiresAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/blog/premium/grants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Concede acceso premium a un usuario {#put-zen-blog-premium-grants-userid}

`PUT /zen/blog/premium/grants/{userId}`

**Acceso:** master key.

Concede acceso premium a un usuario (expiresAt y note opcionales)

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                         | Requerido |
| ----------- | ---------------------------- | --------- |
| `expiresAt` | `string \| null (date-time)` | No        |
| `note`      | `string`                     | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `user`, `grantedBy`, `note`, `expiresAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/blog/premium/grants/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Revoca el acceso premium de un usuario {#delete-zen-blog-premium-grants-userid}

`DELETE /zen/blog/premium/grants/{userId}`

**Acceso:** master key.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `success`, `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/blog/premium/grants/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Vota un contenido {#post-zen-content-vote}

`POST /zen/content/vote`

**Acceso:** usuario con sesión.

Vota un contenido (post del blog, hilo del foro o respuesta)

**Cuerpo** (`application/json`)

| Nombre            | Tipo                                          | Requerido |
| ----------------- | --------------------------------------------- | --------- |
| `targetClassName` | `"BlogPost" \| "ForumThread" \| "ForumReply"` | Sí        |
| `targetId`        | `string`                                      | Sí        |
| `value`           | `1 \| -1`                                     | Sí        |

**Respuestas**

- `200`: correcto. Campos: `voteCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/content/vote" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"targetClassName":"BlogPost","targetId":"<targetId>","value":1}'
```
