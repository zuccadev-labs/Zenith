---
title: "Búsqueda (API)"
sidebar_label: "Búsqueda"
description: "Búsqueda de texto entre clases y sugerencias, sobre lo que quien llama puede leer."
tipo: referencia
sidebar_position: 13
generado: zen generate docs
---

# Búsqueda

Búsqueda de texto entre clases y sugerencias, sobre lo que quien llama puede leer.

| Operación                                                          | Ruta                               | Acceso  |
| ------------------------------------------------------------------ | ---------------------------------- | ------- |
| [Búsqueda de texto completo en varias clases](#get-zen-search)     | `GET /zen/search`                  | Usuario |
| [Estado de los índices de búsqueda](#get-zen-search-indexes)       | `GET /zen/search/indexes`          | Master  |
| [Rehace los índices de búsqueda](#post-zen-search-indexes-rebuild) | `POST /zen/search/indexes/rebuild` | Master  |
| [Sugerencias de búsqueda](#get-zen-search-suggest)                 | `GET /zen/search/suggest`          | Usuario |

## Búsqueda de texto completo en varias clases {#get-zen-search}

`GET /zen/search`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

Con lo que quien llama puede leer por /classes.

**Parámetros**

| Nombre   | En       | Tipo      | Requerido | Descripción                                                                             |
| -------- | -------- | --------- | --------- | --------------------------------------------------------------------------------------- |
| `q`      | consulta | `string`  | No        | Search term                                                                             |
| `types`  | consulta | `string`  | No        | Classes to search, e.g. Contact,Deal,Note                                               |
| `limit`  | consulta | `integer` | No        | Maximum results (default 20, at most 100)                                               |
| `filter` | consulta | `string`  | No        | FilterGroup JSON for advanced filters                                                   |
| `mode`   | consulta | `string`  | No        | text\|semantic (default: text; semantic, by meaning, on the classes of search.semantic) |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[]._type`, `results[]._score`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/search" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Estado de los índices de búsqueda {#get-zen-search-indexes}

`GET /zen/search/indexes`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].name`, `results[].className`, `results[].objects`, `results[].upToDateAt`, `results[].rebuilding`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/search/indexes" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Rehace los índices de búsqueda {#post-zen-search-indexes-rebuild}

`POST /zen/search/indexes/rebuild`

**Acceso:** master key.

`className` limita a una clase. Hasta que termina, faltan resultados.

**Cuerpo** (`application/json`)

| Nombre      | Tipo     | Requerido | Descripción     |
| ----------- | -------- | --------- | --------------- |
| `className` | `string` | No        | Sin ella, todas |

**Respuestas**

- `202`: aceptado. Campos: `rebuilding`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/search/indexes/rebuild" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Sugerencias de búsqueda {#get-zen-search-suggest}

`GET /zen/search/suggest`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

Autocompletado de la caja de búsqueda, con lo que quien llama puede leer.

**Respuestas**

- `200`: correcto. Campos: `suggestions`, `suggestions[].label`, `suggestions[].type`, `suggestions[].objectId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/search/suggest" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
