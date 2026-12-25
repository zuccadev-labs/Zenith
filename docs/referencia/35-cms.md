---
title: "CMS (API)"
sidebar_label: "CMS"
description: "Tipos de contenido, borradores, publicación, versiones y la lectura pública del contenido."
tipo: referencia
sidebar_position: 35
generado: zen generate docs
---

# CMS

Tipos de contenido, borradores, publicación, versiones y la lectura pública del contenido.

:::note
Pieza opcional: estas rutas se montan con `features.cms: true` en `zen.config.ts`.
:::

| Operación                                                                                                | Ruta                                                          | Acceso  |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------- |
| [Lista el contenido publicado de un cliente](#get-t-tenantid-cms-content-type)                           | `GET /t/{tenantId}/cms/content/{type}`                        | Pública |
| [Lee una entrada publicada de un cliente](#get-t-tenantid-cms-content-type-slug)                         | `GET /t/{tenantId}/cms/content/{type}/{slug}`                 | Pública |
| [Lista el contenido publicado de un tipo](#get-zen-cms-content-type)                                     | `GET /zen/cms/content/{type}`                                 | Pública |
| [Lee una entrada publicada por slug u objectId](#get-zen-cms-content-type-slug)                          | `GET /zen/cms/content/{type}/{slug}`                          | Pública |
| [Lista las entradas con su borrador](#get-zen-cms-entries)                                               | `GET /zen/cms/entries`                                        | Usuario |
| [Crea una entrada en borrador](#post-zen-cms-entries)                                                    | `POST /zen/cms/entries`                                       | Usuario |
| [Lee una entrada con su borrador](#get-zen-cms-entries-objectid)                                         | `GET /zen/cms/entries/{objectId}`                             | Usuario |
| [Cambia el borrador de una entrada](#put-zen-cms-entries-objectid)                                       | `PUT /zen/cms/entries/{objectId}`                             | Usuario |
| [Borra una entrada y sus versiones](#delete-zen-cms-entries-objectid)                                    | `DELETE /zen/cms/entries/{objectId}`                          | Usuario |
| [Vista previa del borrador](#get-zen-cms-entries-objectid-preview)                                       | `GET /zen/cms/entries/{objectId}/preview`                     | Usuario |
| [Crea un enlace de vista previa para quien no tiene cuenta](#post-zen-cms-entries-objectid-preview-link) | `POST /zen/cms/entries/{objectId}/preview-link`               | Usuario |
| [Anula los enlaces de vista previa de una entrada](#delete-zen-cms-entries-objectid-preview-link)        | `DELETE /zen/cms/entries/{objectId}/preview-link`             | Usuario |
| [Publica el borrador de una entrada](#post-zen-cms-entries-objectid-publish)                             | `POST /zen/cms/entries/{objectId}/publish`                    | Usuario |
| [Programa la publicación o la retirada](#post-zen-cms-entries-objectid-schedule)                         | `POST /zen/cms/entries/{objectId}/schedule`                   | Usuario |
| [Retira una entrada publicada](#post-zen-cms-entries-objectid-unpublish)                                 | `POST /zen/cms/entries/{objectId}/unpublish`                  | Usuario |
| [Lista las versiones publicadas de una entrada](#get-zen-cms-entries-objectid-versions)                  | `GET /zen/cms/entries/{objectId}/versions`                    | Usuario |
| [Lee una versión de una entrada](#get-zen-cms-entries-objectid-versions-version)                         | `GET /zen/cms/entries/{objectId}/versions/{version}`          | Usuario |
| [Copia una versión al borrador](#post-zen-cms-entries-objectid-versions-version-restore)                 | `POST /zen/cms/entries/{objectId}/versions/{version}/restore` | Usuario |
| [Lo que puede hacer quien llama en el CMS](#get-zen-cms-me)                                              | `GET /zen/cms/me`                                             | Usuario |
| [Lista la biblioteca de archivos](#get-zen-cms-media)                                                    | `GET /zen/cms/media`                                          | Usuario |
| [Añade a la biblioteca un archivo ya subido](#post-zen-cms-media)                                        | `POST /zen/cms/media`                                         | Usuario |
| [Cambia el título de un archivo de la biblioteca, o lo abre a cualquiera](#put-zen-cms-media-name)       | `PUT /zen/cms/media/{name}`                                   | Usuario |
| [Borra un archivo de la biblioteca](#delete-zen-cms-media-name)                                          | `DELETE /zen/cms/media/{name}`                                | Usuario |
| [Panel de edición](#get-zen-cms-panel)                                                                   | `GET /zen/cms/panel`                                          | Pública |
| [Abre un enlace de vista previa](#get-zen-cms-preview-token)                                             | `GET /zen/cms/preview/{token}`                                | Pública |
| [Lista los tipos de contenido](#get-zen-cms-types)                                                       | `GET /zen/cms/types`                                          | Usuario |
| [Crea un tipo de contenido](#post-zen-cms-types)                                                         | `POST /zen/cms/types`                                         | Usuario |
| [Lee un tipo de contenido](#get-zen-cms-types-type)                                                      | `GET /zen/cms/types/{type}`                                   | Usuario |
| [Sustituye la definición de un tipo de contenido](#put-zen-cms-types-type)                               | `PUT /zen/cms/types/{type}`                                   | Usuario |
| [Borra un tipo de contenido sin entradas](#delete-zen-cms-types-type)                                    | `DELETE /zen/cms/types/{type}`                                | Usuario |

## Lista el contenido publicado de un cliente {#get-t-tenantid-cms-content-type}

`GET /t/{tenantId}/cms/content/{type}`

**Acceso:** pública, sin credenciales.

Solo entradas publicadas de un tipo con public: true; lo demás responde 404. Un campo private no sale ni se puede filtrar.

**Parámetros**

| Nombre     | En       | Tipo     | Requerido | Descripción                                                           |
| ---------- | -------- | -------- | --------- | --------------------------------------------------------------------- |
| `tenantId` | ruta     | `string` | Sí        |                                                                       |
| `type`     | ruta     | `string` | Sí        |                                                                       |
| `locale`   | consulta | `string` | No        | Idioma; si el tipo no lo tiene, su idioma base o el de por defecto.   |
| `include`  | consulta | `string` | No        | Referencias que se traen enteras, separadas por comas (5 como mucho). |
| `where`    | consulta | `string` | No        | Filtro JSON sobre campos públicos.                                    |
| `q`        | consulta | `string` | No        | Palabras que debe tener la entrada, o su principio (8 como mucho).    |
| `order`    | consulta | `string` | No        | Hasta 3 campos, con - para descendente; por defecto -publishedAt.     |
| `limit`    | consulta | `string` | No        | De 1 a 100; por defecto 20.                                           |
| `skip`     | consulta | `string` | No        | De 0 a 10 000.                                                        |
| `count`    | consulta | `string` | No        | 1 para recibir también el total.                                      |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].locale`, `results[].slug`, `results[].fields`, `results[].publishedAt`, `results[].firstPublishedAt`, `locale`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/t/<tenantId>/cms/content/<type>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lee una entrada publicada de un cliente {#get-t-tenantid-cms-content-type-slug}

`GET /t/{tenantId}/cms/content/{type}/{slug}`

**Acceso:** pública, sin credenciales.

Solo entradas publicadas de un tipo con public: true; lo demás responde 404. Un campo private no sale ni se puede filtrar.

**Parámetros**

| Nombre     | En       | Tipo     | Requerido | Descripción                                                           |
| ---------- | -------- | -------- | --------- | --------------------------------------------------------------------- |
| `tenantId` | ruta     | `string` | Sí        |                                                                       |
| `type`     | ruta     | `string` | Sí        |                                                                       |
| `slug`     | ruta     | `string` | Sí        |                                                                       |
| `locale`   | consulta | `string` | No        | Idioma; si el tipo no lo tiene, su idioma base o el de por defecto.   |
| `include`  | consulta | `string` | No        | Referencias que se traen enteras, separadas por comas (5 como mucho). |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `locale`, `slug`, `fields`, `publishedAt`, `firstPublishedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/t/<tenantId>/cms/content/<type>/<slug>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista el contenido publicado de un tipo {#get-zen-cms-content-type}

`GET /zen/cms/content/{type}`

**Acceso:** pública, sin credenciales.

Solo entradas publicadas de un tipo con public: true; lo demás responde 404. Un campo private no sale ni se puede filtrar.

**Parámetros**

| Nombre    | En       | Tipo     | Requerido | Descripción                                                           |
| --------- | -------- | -------- | --------- | --------------------------------------------------------------------- |
| `type`    | ruta     | `string` | Sí        |                                                                       |
| `locale`  | consulta | `string` | No        | Idioma; si el tipo no lo tiene, su idioma base o el de por defecto.   |
| `include` | consulta | `string` | No        | Referencias que se traen enteras, separadas por comas (5 como mucho). |
| `where`   | consulta | `string` | No        | Filtro JSON sobre campos públicos.                                    |
| `q`       | consulta | `string` | No        | Palabras que debe tener la entrada, o su principio (8 como mucho).    |
| `order`   | consulta | `string` | No        | Hasta 3 campos, con - para descendente; por defecto -publishedAt.     |
| `limit`   | consulta | `string` | No        | De 1 a 100; por defecto 20.                                           |
| `skip`    | consulta | `string` | No        | De 0 a 10 000.                                                        |
| `count`   | consulta | `string` | No        | 1 para recibir también el total.                                      |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].locale`, `results[].slug`, `results[].fields`, `results[].publishedAt`, `results[].firstPublishedAt`, `locale`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/content/<type>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lee una entrada publicada por slug u objectId {#get-zen-cms-content-type-slug}

`GET /zen/cms/content/{type}/{slug}`

**Acceso:** pública, sin credenciales.

Solo entradas publicadas de un tipo con public: true; lo demás responde 404. Un campo private no sale ni se puede filtrar.

**Parámetros**

| Nombre    | En       | Tipo     | Requerido | Descripción                                                           |
| --------- | -------- | -------- | --------- | --------------------------------------------------------------------- |
| `type`    | ruta     | `string` | Sí        |                                                                       |
| `slug`    | ruta     | `string` | Sí        |                                                                       |
| `locale`  | consulta | `string` | No        | Idioma; si el tipo no lo tiene, su idioma base o el de por defecto.   |
| `include` | consulta | `string` | No        | Referencias que se traen enteras, separadas por comas (5 como mucho). |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `locale`, `slug`, `fields`, `publishedAt`, `firstPublishedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/content/<type>/<slug>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista las entradas con su borrador {#get-zen-cms-entries}

`GET /zen/cms/entries`

**Acceso:** usuario con sesión.

Permiso cms:read. Solo las del cliente de la petición.

**Parámetros**

| Nombre   | En       | Tipo     | Requerido | Descripción                                                 |
| -------- | -------- | -------- | --------- | ----------------------------------------------------------- |
| `type`   | consulta | `string` | No        | Solo las de este tipo.                                      |
| `status` | consulta | `string` | No        | draft, published o scheduled.                               |
| `q`      | consulta | `string` | No        | Palabras del borrador, o su principio, en cualquier idioma. |
| `limit`  | consulta | `string` | No        | De 1 a 100; por defecto 20.                                 |
| `skip`   | consulta | `string` | No        | De 0 a 10 000.                                              |
| `count`  | consulta | `string` | No        | 1 para recibir también el total.                            |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].tenantId`, `results[].rev`, `results[].status`, `results[].fields`, `results[].slug`, `results[].publishedVersion`, `results[].publishedAt`, `results[].publishAt`, `results[].unpublishAt`, `results[].scheduleError`, `results[].createdBy`, `results[].updatedBy`, `results[].createdAt`, `results[].updatedAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/entries" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una entrada en borrador {#post-zen-cms-entries}

`POST /zen/cms/entries`

**Acceso:** usuario con sesión.

Permiso cms:edit. Cuerpo: `{ type, fields, slug? }`.

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido | Descripción                                    |
| -------- | -------- | --------- | ---------------------------------------------- |
| `type`   | `string` | Sí        |                                                |
| `fields` | `object` | Sí        | Los campos del tipo; uno localized, por idioma |
| `slug`   |          | No        | Texto, o un objeto por idioma                  |

**Respuestas**

- `201`: creado. Campos: `objectId`, `type`, `tenantId`, `rev`, `status`, `fields`, `slug`, `publishedVersion`, `publishedAt`, `publishAt`, `unpublishAt`, `scheduleError`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cms/entries" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"<type>","fields":{}}'
```

## Lee una entrada con su borrador {#get-zen-cms-entries-objectid}

`GET /zen/cms/entries/{objectId}`

**Acceso:** usuario con sesión.

Permiso cms:read.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `tenantId`, `rev`, `status`, `fields`, `slug`, `publishedVersion`, `publishedAt`, `publishAt`, `unpublishAt`, `scheduleError`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia el borrador de una entrada {#put-zen-cms-entries-objectid}

`PUT /zen/cms/entries/{objectId}`

**Acceso:** usuario con sesión.

Permiso cms:edit. Lo publicado no cambia. Cuerpo: `{ fields?, slug?, rev? }`; con rev, 409 si alguien la cambió antes.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre   | Tipo      | Requerido | Descripción                                              |
| -------- | --------- | --------- | -------------------------------------------------------- |
| `fields` | `object`  | No        | Los campos del tipo; uno localized, por idioma           |
| `slug`   |           | No        | Texto, o un objeto por idioma                            |
| `rev`    | `integer` | No        | La revisión que leíste: 409 si alguien la cambió después |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `tenantId`, `rev`, `status`, `fields`, `slug`, `publishedVersion`, `publishedAt`, `publishAt`, `unpublishAt`, `scheduleError`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una entrada y sus versiones {#delete-zen-cms-entries-objectid}

`DELETE /zen/cms/entries/{objectId}`

**Acceso:** usuario con sesión.

Permiso cms:edit. Publicada o programada, hace falta cms:publish.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Vista previa del borrador {#get-zen-cms-entries-objectid-preview}

`GET /zen/cms/entries/{objectId}/preview`

**Acceso:** usuario con sesión.

Permiso cms:read. Con la forma de la API pública, más los campos private y las referencias a borradores.

**Parámetros**

| Nombre     | En       | Tipo     | Requerido | Descripción                                                           |
| ---------- | -------- | -------- | --------- | --------------------------------------------------------------------- |
| `objectId` | ruta     | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`.                                                |
| `locale`   | consulta | `string` | No        | Idioma; si el tipo no lo tiene, su idioma base o el de por defecto.   |
| `include`  | consulta | `string` | No        | Referencias que se traen enteras, separadas por comas (5 como mucho). |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `locale`, `slug`, `fields`, `publishedAt`, `firstPublishedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/preview" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un enlace de vista previa para quien no tiene cuenta {#post-zen-cms-entries-objectid-preview-link}

`POST /zen/cms/entries/{objectId}/preview-link`

**Acceso:** usuario con sesión.

Permiso cms:edit. Cuerpo opcional: `{ expiresIn? }` en segundos, de 60 a 30 días (7 días por defecto). El enlace enseña el borrador tal como esté al abrirlo, sin los campos private.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo      | Requerido | Descripción |
| ----------- | --------- | --------- | ----------- |
| `expiresIn` | `integer` | No        | Segundos    |

**Respuestas**

- `201`: creado. Campos: `token`, `url`, `expiresAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/preview-link" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Anula los enlaces de vista previa de una entrada {#delete-zen-cms-entries-objectid-preview-link}

`DELETE /zen/cms/entries/{objectId}/preview-link`

**Acceso:** usuario con sesión.

Permiso cms:edit. Todos los creados hasta ahora dejan de abrir.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/preview-link" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Publica el borrador de una entrada {#post-zen-cms-entries-objectid-publish}

`POST /zen/cms/entries/{objectId}/publish`

**Acceso:** usuario con sesión.

Permiso cms:publish. Cuerpo opcional: `{ rev }`.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre | Tipo      | Requerido | Descripción                                              |
| ------ | --------- | --------- | -------------------------------------------------------- |
| `rev`  | `integer` | No        | La revisión que leíste: 409 si alguien la cambió después |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `tenantId`, `rev`, `status`, `fields`, `slug`, `publishedVersion`, `publishedAt`, `publishAt`, `unpublishAt`, `scheduleError`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/publish" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Programa la publicación o la retirada {#post-zen-cms-entries-objectid-schedule}

`POST /zen/cms/entries/{objectId}/schedule`

**Acceso:** usuario con sesión.

Permiso cms:publish. Cuerpo: `{ publishAt?, unpublishAt?, rev? }`; null quita la fecha. Saldrá el borrador tal como está ahora.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo                         | Requerido | Descripción                                              |
| ------------- | ---------------------------- | --------- | -------------------------------------------------------- |
| `publishAt`   | `string \| null (date-time)` | No        |                                                          |
| `unpublishAt` | `string \| null (date-time)` | No        |                                                          |
| `rev`         | `integer`                    | No        | La revisión que leíste: 409 si alguien la cambió después |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `tenantId`, `rev`, `status`, `fields`, `slug`, `publishedVersion`, `publishedAt`, `publishAt`, `unpublishAt`, `scheduleError`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/schedule" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Retira una entrada publicada {#post-zen-cms-entries-objectid-unpublish}

`POST /zen/cms/entries/{objectId}/unpublish`

**Acceso:** usuario con sesión.

Permiso cms:publish. El borrador y las versiones se quedan. Cuerpo opcional: `{ rev }`.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre | Tipo      | Requerido | Descripción                                              |
| ------ | --------- | --------- | -------------------------------------------------------- |
| `rev`  | `integer` | No        | La revisión que leíste: 409 si alguien la cambió después |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `tenantId`, `rev`, `status`, `fields`, `slug`, `publishedVersion`, `publishedAt`, `publishAt`, `unpublishAt`, `scheduleError`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/unpublish" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista las versiones publicadas de una entrada {#get-zen-cms-entries-objectid-versions}

`GET /zen/cms/entries/{objectId}/versions`

**Acceso:** usuario con sesión.

Permiso cms:read. De la más nueva a la más antigua; limit y skip.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].version`, `results[].publishedAt`, `results[].publishedBy`, `results[].live`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/versions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee una versión de una entrada {#get-zen-cms-entries-objectid-versions-version}

`GET /zen/cms/entries/{objectId}/versions/{version}`

**Acceso:** usuario con sesión.

Permiso cms:read.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `version`  | ruta | `string` | Sí        |                        |

**Respuestas**

- `200`: correcto. Campos: `version`, `publishedAt`, `publishedBy`, `fields`, `slug`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/versions/<version>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Copia una versión al borrador {#post-zen-cms-entries-objectid-versions-version-restore}

`POST /zen/cms/entries/{objectId}/versions/{version}/restore`

**Acceso:** usuario con sesión.

Permiso cms:edit. Sustituye el borrador; no publica nada. Cuerpo opcional: `{ rev }`.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `version`  | ruta | `string` | Sí        |                        |

**Cuerpo** (`application/json`)

| Nombre | Tipo      | Requerido | Descripción                                              |
| ------ | --------- | --------- | -------------------------------------------------------- |
| `rev`  | `integer` | No        | La revisión que leíste: 409 si alguien la cambió después |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `tenantId`, `rev`, `status`, `fields`, `slug`, `publishedVersion`, `publishedAt`, `publishAt`, `unpublishAt`, `scheduleError`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cms/entries/xWMyZ4YYGX/versions/<version>/restore" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lo que puede hacer quien llama en el CMS {#get-zen-cms-me}

`GET /zen/cms/me`

**Acceso:** usuario con sesión.

read, edit, publish y types en el cliente de la petición, y places: el proyecto y los clientes donde puede leer borradores.

**Respuestas**

- `200`: correcto. Campos: `userId`, `username`, `read`, `edit`, `publish`, `types`, `places`, `places[].tenantId`, `places[].name`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/me" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista la biblioteca de archivos {#get-zen-cms-media}

`GET /zen/cms/media`

**Acceso:** usuario con sesión.

Permiso cms:read. Los archivos que comparten los editores del proyecto, o del cliente de la petición, del más nuevo al más antiguo. Las URL son firmadas y caducan.

**Parámetros**

| Nombre  | En       | Tipo     | Requerido | Descripción                                                       |
| ------- | -------- | -------- | --------- | ----------------------------------------------------------------- |
| `q`     | consulta | `string` | No        | Palabras del título, o su principio.                              |
| `kind`  | consulta | `string` | No        | image, video, audio o document.                                   |
| `names` | consulta | `string` | No        | Solo estos, por su nombre y separados por comas (100 como mucho). |
| `limit` | consulta | `string` | No        | De 1 a 100; por defecto 20.                                       |
| `skip`  | consulta | `string` | No        | De 0 a 10 000.                                                    |
| `count` | consulta | `string` | No        | 1 para recibir también el total.                                  |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].name`, `results[].title`, `results[].contentType`, `results[].size`, `results[].public`, `results[].url`, `results[].createdAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/media" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Añade a la biblioteca un archivo ya subido {#post-zen-cms-media}

`POST /zen/cms/media`

**Acceso:** usuario con sesión.

Permiso cms:edit. Quien puede escribirlo, que suele ser quien lo subió. Con public: true lo puede abrir cualquiera que tenga su enlace, y puede salir en contenido público.

**Cuerpo** (`application/json`)

| Nombre   | Tipo      | Requerido |
| -------- | --------- | --------- |
| `name`   | `string`  | Sí        |
| `title`  | `string`  | No        |
| `public` | `boolean` | No        |

**Respuestas**

- `201`: creado. Campos: `name`, `title`, `contentType`, `size`, `public`, `url`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cms/media" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Cambia el título de un archivo de la biblioteca, o lo abre a cualquiera {#put-zen-cms-media-name}

`PUT /zen/cms/media/{name}`

**Acceso:** usuario con sesión.

Permiso cms:edit. public solo admite true: algo publicado puede estar enseñándolo.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo      | Requerido |
| -------- | --------- | --------- |
| `title`  | `string`  | No        |
| `public` | `boolean` | No        |

**Respuestas**

- `200`: correcto. Campos: `name`, `title`, `contentType`, `size`, `public`, `url`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/cms/media/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un archivo de la biblioteca {#delete-zen-cms-media-name}

`DELETE /zen/cms/media/{name}`

**Acceso:** usuario con sesión.

Permiso cms:edit. 409 si está en alguna entrada: en su borrador, en lo publicado o en lo programado.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/cms/media/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Panel de edición {#get-zen-cms-panel}

`GET /zen/cms/panel`

**Acceso:** pública, sin credenciales.

Una página: pide la sesión y usa estas mismas rutas. Sin cms.panel: true en la configuración, 404.

**Respuestas**

- `200`: correcto. `text/html`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/panel" \
  -H "X-Parse-Application-Id: miapp"
```

## Abre un enlace de vista previa {#get-zen-cms-preview-token}

`GET /zen/cms/preview/{token}`

**Acceso:** pública, sin credenciales.

El borrador con la forma de la API pública, sin campos private. Caducado, anulado o falso, 404.

**Parámetros**

| Nombre    | En       | Tipo     | Requerido | Descripción                                                           |
| --------- | -------- | -------- | --------- | --------------------------------------------------------------------- |
| `token`   | ruta     | `string` | Sí        |                                                                       |
| `locale`  | consulta | `string` | No        | Idioma; si el tipo no lo tiene, su idioma base o el de por defecto.   |
| `include` | consulta | `string` | No        | Referencias que se traen enteras, separadas por comas (5 como mucho). |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `locale`, `slug`, `fields`, `publishedAt`, `firstPublishedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/preview/<token>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista los tipos de contenido {#get-zen-cms-types}

`GET /zen/cms/types`

**Acceso:** usuario con sesión.

Permiso cms:read.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].name`, `results[].label`, `results[].description`, `results[].fields`, `results[].fields[].name`, `results[].fields[].type`, `results[].locales`, `results[].defaultLocale`, `results[].public`, `results[].singleton`, `results[].slug`, `results[].slugFrom`, `results[].rev`, `results[].createdAt`, `results[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/types" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un tipo de contenido {#post-zen-cms-types}

`POST /zen/cms/types`

**Acceso:** usuario con sesión.

Permiso cms:types. name, fields, locales, defaultLocale, public, singleton, slug y slugFrom.

**Cuerpo** (`application/json`)

| Nombre                     | Tipo       | Requerido | Descripción |
| -------------------------- | ---------- | --------- | ----------- |
| `name`                     | `string`   | Sí        | blog-post   |
| `label`                    | `string`   | No        |             |
| `description`              | `string`   | No        |             |
| `fields`                   | `object[]` | Sí        |             |
| `fields[].name`            | `string`   | Sí        |             |
| `fields[].type`            | `string`   | Sí        |             |
| `fields[].label`           | `string`   | No        |             |
| `fields[].description`     | `string`   | No        |             |
| `fields[].required`        | `boolean`  | No        |             |
| `fields[].localized`       | `boolean`  | No        |             |
| `fields[].private`         | `boolean`  | No        |             |
| `fields[].maxLength`       | `integer`  | No        |             |
| `fields[].targetClass`     | `string`   | No        |             |
| `fields[].options`         | `object[]` | No        |             |
| `fields[].options[].value` | `string`   | Sí        |             |
| `fields[].options[].label` | `string`   | Sí        |             |
| `fields[].options[].color` | `string`   | No        |             |
| `locales`                  | `string[]` | No        |             |
| `defaultLocale`            | `string`   | No        |             |
| `public`                   | `boolean`  | No        |             |
| `singleton`                | `boolean`  | No        |             |
| `slug`                     | `boolean`  | No        |             |
| `slugFrom`                 | `string`   | No        |             |

**Respuestas**

- `201`: creado. Campos: `name`, `label`, `description`, `fields`, `fields[].name`, `fields[].type`, `locales`, `defaultLocale`, `public`, `singleton`, `slug`, `slugFrom`, `rev`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cms/types" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","fields":[]}'
```

## Lee un tipo de contenido {#get-zen-cms-types-type}

`GET /zen/cms/types/{type}`

**Acceso:** usuario con sesión.

Permiso cms:read.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `type` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `name`, `label`, `description`, `fields`, `fields[].name`, `fields[].type`, `locales`, `defaultLocale`, `public`, `singleton`, `slug`, `slugFrom`, `rev`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cms/types/<type>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Sustituye la definición de un tipo de contenido {#put-zen-cms-types-type}

`PUT /zen/cms/types/{type}`

**Acceso:** usuario con sesión.

Permiso cms:types. Con entradas, no cambian el tipo de un campo, localized, singleton, slug ni defaultLocale.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `type` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre                     | Tipo       | Requerido |
| -------------------------- | ---------- | --------- |
| `name`                     | `string`   | No        |
| `label`                    | `string`   | No        |
| `description`              | `string`   | No        |
| `fields`                   | `object[]` | Sí        |
| `fields[].name`            | `string`   | Sí        |
| `fields[].type`            | `string`   | Sí        |
| `fields[].label`           | `string`   | No        |
| `fields[].description`     | `string`   | No        |
| `fields[].required`        | `boolean`  | No        |
| `fields[].localized`       | `boolean`  | No        |
| `fields[].private`         | `boolean`  | No        |
| `fields[].maxLength`       | `integer`  | No        |
| `fields[].targetClass`     | `string`   | No        |
| `fields[].options`         | `object[]` | No        |
| `fields[].options[].value` | `string`   | Sí        |
| `fields[].options[].label` | `string`   | Sí        |
| `fields[].options[].color` | `string`   | No        |
| `locales`                  | `string[]` | No        |
| `defaultLocale`            | `string`   | No        |
| `public`                   | `boolean`  | No        |
| `singleton`                | `boolean`  | No        |
| `slug`                     | `boolean`  | No        |
| `slugFrom`                 | `string`   | No        |

**Respuestas**

- `200`: correcto. Campos: `name`, `label`, `description`, `fields`, `fields[].name`, `fields[].type`, `locales`, `defaultLocale`, `public`, `singleton`, `slug`, `slugFrom`, `rev`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/cms/types/<type>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"fields":[]}'
```

## Borra un tipo de contenido sin entradas {#delete-zen-cms-types-type}

`DELETE /zen/cms/types/{type}`

**Acceso:** usuario con sesión.

Permiso cms:types.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `type` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/cms/types/<type>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
