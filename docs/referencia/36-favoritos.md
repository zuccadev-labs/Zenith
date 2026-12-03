---
title: "Favoritos (API)"
sidebar_label: "Favoritos"
description: "Los favoritos del usuario y su orden."
tipo: referencia
sidebar_position: 36
generado: zen generate docs
---

# Favoritos

Los favoritos del usuario y su orden.

| Operación                                             | Ruta                         | Acceso  |
| ----------------------------------------------------- | ---------------------------- | ------- |
| [Listar favoritos del usuario](#get-zen-favorites)    | `GET /zen/favorites`         | Usuario |
| [Reordenar favoritos](#put-zen-favorites-reorder)     | `PUT /zen/favorites/reorder` | Usuario |
| [Agregar/quitar favorito](#post-zen-favorites-toggle) | `POST /zen/favorites/toggle` | Usuario |

## Listar favoritos del usuario {#get-zen-favorites}

`GET /zen/favorites`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/favorites" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Reordenar favoritos {#put-zen-favorites-reorder}

`PUT /zen/favorites/reorder`

**Acceso:** usuario con sesión.

Reordenar favoritos (drag & drop)

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/favorites/reorder" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Agregar/quitar favorito {#post-zen-favorites-toggle}

`POST /zen/favorites/toggle`

**Acceso:** usuario con sesión.

Agregar/quitar favorito (toggle idempotente)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/favorites/toggle" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
