---
title: "Base vectorial (API)"
sidebar_label: "Base vectorial"
description: "Colecciones vectoriales: crearlas, insertar vectores y buscar."
tipo: referencia
sidebar_position: 58
generado: zen generate docs
---

# Base vectorial

Colecciones vectoriales: crearlas, insertar vectores y buscar.

:::note
Pieza opcional: estas rutas se montan con `features.vectordb: true` en `zen.config.ts`.
:::

| Operación                                                                                | Ruta                                       | Acceso |
| ---------------------------------------------------------------------------------------- | ------------------------------------------ | ------ |
| [Crea una colección de vectores](#post-vectordb-collections)                             | `POST /vectordb/collections`               | Master |
| [Busca en una colección por texto o vector](#post-vectordb-collections-name-search)      | `POST /vectordb/collections/{name}/search` | Master |
| [Inserta o actualiza un vector en una colección](#post-vectordb-collections-name-upsert) | `POST /vectordb/collections/{name}/upsert` | Master |

## Crea una colección de vectores {#post-vectordb-collections}

`POST /vectordb/collections`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/vectordb/collections" \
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

| Nombre   | Tipo      | Requerido |
| -------- | --------- | --------- |
| `query`  | `string`  | No        |
| `topK`   | `integer` | No        |
| `filter` | `object`  | No        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/vectordb/collections/<name>/search" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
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

| Nombre     | Tipo        | Requerido |
| ---------- | ----------- | --------- |
| `id`       | `string`    | Sí        |
| `vector`   | `unknown[]` | Sí        |
| `metadata` | `object`    | No        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/vectordb/collections/<name>/upsert" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"id":"<id>","vector":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::
