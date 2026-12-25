---
title: "GraphQL (API)"
sidebar_label: "GraphQL"
description: "Consultas y mutaciones GraphQL sobre el CRUD, con los permisos de quien llama."
tipo: referencia
sidebar_position: 12
generado: zen generate docs
---

# GraphQL

Consultas y mutaciones GraphQL sobre el CRUD, con los permisos de quien llama.

| Operación                              | Ruta            | Acceso  |
| -------------------------------------- | --------------- | ------- |
| [GraphQL por GET](#get-graphql)        | `GET /graphql`  | Usuario |
| [GraphQL sobre el CRUD](#post-graphql) | `POST /graphql` | Usuario |

## GraphQL por GET {#get-graphql}

`GET /graphql`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

Solo consultas.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/graphql" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## GraphQL sobre el CRUD {#post-graphql}

`POST /graphql`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

Con los permisos de quien llama.

**Cuerpo** (`application/json`)

| Nombre          | Tipo     | Requerido |
| --------------- | -------- | --------- |
| `query`         | `string` | Sí        |
| `variables`     | `object` | No        |
| `operationName` | `string` | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/graphql" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"<query>"}'
```
