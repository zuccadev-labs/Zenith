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

| Operación                                       | Ruta            | Acceso  |
| ----------------------------------------------- | --------------- | ------- |
| [GraphQL GET endpoint](#get-graphql)            | `GET /graphql`  | Usuario |
| [GraphQL endpoint over the CRUD](#post-graphql) | `POST /graphql` | Usuario |

## GraphQL GET endpoint {#get-graphql}

`GET /graphql`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

GraphQL GET endpoint (queries only)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/graphql" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## GraphQL endpoint over the CRUD {#post-graphql}

`POST /graphql`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

GraphQL endpoint over the CRUD (as the caller)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/graphql" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
