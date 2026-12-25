---
title: "Base vectorial (API)"
sidebar_label: "Base vectorial"
description: "Colecciones vectoriales: crearlas, insertar vectores y buscar."
tipo: referencia
sidebar_position: 59
generado: zen generate docs
---

# Base vectorial

Colecciones vectoriales: crearlas, insertar vectores y buscar.

:::note
Pieza opcional: estas rutas se montan con `features.vectordb: true` en `zen.config.ts`.
:::

| Operación                                                                                | Ruta                                              | Acceso |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------- | ------ |
| [Lista las colecciones de vectores](#get-vectordb-collections)                           | `GET /vectordb/collections`                       | Master |
| [Crea una colección de vectores](#post-vectordb-collections)                             | `POST /vectordb/collections`                      | Master |
| [Borra una colección con sus vectores](#delete-vectordb-collections-name)                | `DELETE /vectordb/collections/{name}`             | Master |
| [Borra un vector de una colección](#delete-vectordb-collections-name-points-id)          | `DELETE /vectordb/collections/{name}/points/{id}` | Master |
| [Busca en una colección por texto o vector](#post-vectordb-collections-name-search)      | `POST /vectordb/collections/{name}/search`        | Master |
| [Inserta o actualiza un vector en una colección](#post-vectordb-collections-name-upsert) | `POST /vectordb/collections/{name}/upsert`        | Master |

## Lista las colecciones de vectores {#get-vectordb-collections}

`GET /vectordb/collections`

**Acceso:** master key.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/vectordb/collections" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea una colección de vectores {#post-vectordb-collections}

`POST /vectordb/collections`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                               | Requerido |
| ----------- | ---------------------------------- | --------- |
| `name`      | `string`                           | Sí        |
| `dimension` | `integer`                          | Sí        |
| `distance`  | `"cosine" \| "euclidean" \| "dot"` | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/vectordb/collections" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","dimension":0}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra una colección con sus vectores {#delete-vectordb-collections-name}

`DELETE /vectordb/collections/{name}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/vectordb/collections/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un vector de una colección {#delete-vectordb-collections-name-points-id}

`DELETE /vectordb/collections/{name}/points/{id}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En       | Tipo     | Requerido |
| ---------- | -------- | -------- | --------- |
| `name`     | ruta     | `string` | Sí        |
| `id`       | ruta     | `string` | Sí        |
| `tenantId` | consulta | `string` | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/vectordb/collections/<name>/points/<id>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Busca en una colección por texto o vector {#post-vectordb-collections-name-search}

`POST /vectordb/collections/{name}/search`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre     | Tipo                 | Requerido | Descripción                |
| ---------- | -------------------- | --------- | -------------------------- |
| `query`    | `string \| number[]` | Sí        | Un texto o un vector       |
| `topK`     | `integer`            | No        |                            |
| `filter`   | `object`             | No        | Condiciones sobre metadata |
| `tenantId` | `string \| null`     | No        | Cliente dueño del vector   |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/vectordb/collections/<name>/search" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"query":"<query>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Inserta o actualiza un vector en una colección {#post-vectordb-collections-name-upsert}

`POST /vectordb/collections/{name}/upsert`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre     | Tipo             | Requerido | Descripción                                        |
| ---------- | ---------------- | --------- | -------------------------------------------------- |
| `id`       | `string`         | Sí        |                                                    |
| `vector`   | `number[]`       | No        |                                                    |
| `text`     | `string`         | No        | En lugar de vector: el texto que se convierte      |
| `metadata` | `object`         | No        |                                                    |
| `ACL`      | `object`         | No        | Quién puede encontrarlo; sin ACL, solo el servidor |
| `tenantId` | `string \| null` | No        | Cliente dueño del vector                           |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/vectordb/collections/<name>/upsert" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"id":"<id>"}'
```

:::info
La master key solo se acepta desde localhost.
:::
