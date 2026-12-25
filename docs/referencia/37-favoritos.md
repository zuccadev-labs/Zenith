---
title: "Favoritos (API)"
sidebar_label: "Favoritos"
description: "Los favoritos del usuario y su orden."
tipo: referencia
sidebar_position: 37
generado: zen generate docs
---

# Favoritos

Los favoritos del usuario y su orden.

| Operación                                               | Ruta                         | Acceso  |
| ------------------------------------------------------- | ---------------------------- | ------- |
| [Lista los favoritos del usuario](#get-zen-favorites)   | `GET /zen/favorites`         | Usuario |
| [Reordena los favoritos](#put-zen-favorites-reorder)    | `PUT /zen/favorites/reorder` | Usuario |
| [Añade o quita un favorito](#post-zen-favorites-toggle) | `POST /zen/favorites/toggle` | Usuario |

## Lista los favoritos del usuario {#get-zen-favorites}

`GET /zen/favorites`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].user`, `results[].targetClassName`, `results[].targetId`, `results[].position`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/favorites" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Reordena los favoritos {#put-zen-favorites-reorder}

`PUT /zen/favorites/reorder`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre | Tipo       | Requerido | Descripción                                      |
| ------ | ---------- | --------- | ------------------------------------------------ |
| `ids`  | `string[]` | Sí        | Los objectId de los favoritos, en su orden nuevo |

**Respuestas**

- `200`: correcto. Campos: `success`, `reordered`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/favorites/reorder" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ids":[]}'
```

## Añade o quita un favorito {#post-zen-favorites-toggle}

`POST /zen/favorites/toggle`

**Acceso:** usuario con sesión.

Alterna de forma idempotente.

**Cuerpo** (`application/json`)

| Nombre            | Tipo     | Requerido |
| ----------------- | -------- | --------- |
| `targetClassName` | `string` | Sí        |
| `targetId`        | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `added`, `favorite`, `favorite.objectId`, `favorite.user`, `favorite.targetClassName`, `favorite.targetId`, `favorite.position`, `favorite.createdAt`, `favorite.updatedAt`, `favorite.ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/favorites/toggle" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"targetClassName":"<targetClassName>","targetId":"<targetId>"}'
```
