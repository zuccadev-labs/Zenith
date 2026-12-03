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

| Operación                                                                                     | Ruta                      | Acceso  |
| --------------------------------------------------------------------------------------------- | ------------------------- | ------- |
| [Full-text search across classes, as the caller reads them through /classes](#get-zen-search) | `GET /zen/search`         | Usuario |
| [Search suggestions](#get-zen-search-suggest)                                                 | `GET /zen/search/suggest` | Usuario |

## Full-text search across classes, as the caller reads them through /classes {#get-zen-search}

`GET /zen/search`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

**Parámetros**

| Nombre   | En       | Tipo      | Requerido | Descripción                                                  |
| -------- | -------- | --------- | --------- | ------------------------------------------------------------ |
| `q`      | consulta | `string`  | No        | Search term                                                  |
| `types`  | consulta | `string`  | No        | Classes to search, e.g. Contact,Deal,Note                    |
| `limit`  | consulta | `integer` | No        | Maximum results (default 20, at most 100)                    |
| `filter` | consulta | `string`  | No        | FilterGroup JSON for advanced filters                        |
| `mode`   | consulta | `string`  | No        | text\|semantic (default: text; semantic is the master key's) |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/search" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Search suggestions {#get-zen-search-suggest}

`GET /zen/search/suggest`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

Search suggestions (searchbox autocomplete), as the caller reads them

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/search/suggest" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
