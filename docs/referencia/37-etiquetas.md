---
title: "Etiquetas (API)"
sidebar_label: "Etiquetas"
description: "Etiquetas personales o de un workspace y su asignación a registros."
tipo: referencia
sidebar_position: 37
generado: zen generate docs
---

# Etiquetas

Etiquetas personales o de un workspace y su asignación a registros.

| Operación                                                                                             | Ruta                                                | Acceso  |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| [List the tags the caller may read](#get-zen-tags)                                                    | `GET /zen/tags`                                     | Usuario |
| [Create a tag](#post-zen-tags)                                                                        | `POST /zen/tags`                                    | Usuario |
| [Update a tag](#put-zen-tags-objectid)                                                                | `PUT /zen/tags/{objectId}`                          | Usuario |
| [Delete a tag and its assignments](#delete-zen-tags-objectid)                                         | `DELETE /zen/tags/{objectId}`                       | Usuario |
| [Assign a tag to a record the caller can read](#post-zen-tags-tagid-assign)                           | `POST /zen/tags/{tagId}/assign`                     | Usuario |
| [The records with this tag that the caller can read](#get-zen-tags-tagid-records)                     | `GET /zen/tags/{tagId}/records`                     | Usuario |
| [Remove a tag from a record the caller can read](#post-zen-tags-tagid-unassign)                       | `POST /zen/tags/{tagId}/unassign`                   | Usuario |
| [The tags the caller may read on a record it can read](#get-zen-tags-record-targetclassname-targetid) | `GET /zen/tags/record/{targetClassName}/{targetId}` | Usuario |

## List the tags the caller may read {#get-zen-tags}

`GET /zen/tags`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/tags" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Create a tag {#post-zen-tags}

`POST /zen/tags`

**Acceso:** usuario con sesión.

Create a tag (personal, or a workspace's as its admin)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/tags" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Update a tag {#put-zen-tags-objectid}

`PUT /zen/tags/{objectId}`

**Acceso:** usuario con sesión.

Update a tag (owner or workspace admin)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/tags/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Delete a tag and its assignments {#delete-zen-tags-objectid}

`DELETE /zen/tags/{objectId}`

**Acceso:** usuario con sesión.

Delete a tag and its assignments (owner or workspace admin)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/tags/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Assign a tag to a record the caller can read {#post-zen-tags-tagid-assign}

`POST /zen/tags/{tagId}/assign`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `tagId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/tags/<tagId>/assign" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## The records with this tag that the caller can read {#get-zen-tags-tagid-records}

`GET /zen/tags/{tagId}/records`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `tagId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/tags/<tagId>/records" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Remove a tag from a record the caller can read {#post-zen-tags-tagid-unassign}

`POST /zen/tags/{tagId}/unassign`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `tagId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/tags/<tagId>/unassign" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## The tags the caller may read on a record it can read {#get-zen-tags-record-targetclassname-targetid}

`GET /zen/tags/record/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/tags/record/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
