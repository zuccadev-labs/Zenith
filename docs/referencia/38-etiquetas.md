---
title: "Etiquetas (API)"
sidebar_label: "Etiquetas"
description: "Etiquetas personales o de un workspace y su asignación a registros."
tipo: referencia
sidebar_position: 38
generado: zen generate docs
---

# Etiquetas

Etiquetas personales o de un workspace y su asignación a registros.

| Operación                                                                 | Ruta                                                | Acceso  |
| ------------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| [Lista las etiquetas que quien llama puede leer](#get-zen-tags)           | `GET /zen/tags`                                     | Usuario |
| [Crea una etiqueta](#post-zen-tags)                                       | `POST /zen/tags`                                    | Usuario |
| [Actualiza una etiqueta](#put-zen-tags-objectid)                          | `PUT /zen/tags/{objectId}`                          | Usuario |
| [Borra una etiqueta y sus asignaciones](#delete-zen-tags-objectid)        | `DELETE /zen/tags/{objectId}`                       | Usuario |
| [Asigna una etiqueta a un registro](#post-zen-tags-tagid-assign)          | `POST /zen/tags/{tagId}/assign`                     | Usuario |
| [Registros con una etiqueta](#get-zen-tags-tagid-records)                 | `GET /zen/tags/{tagId}/records`                     | Usuario |
| [Quita una etiqueta de un registro](#post-zen-tags-tagid-unassign)        | `POST /zen/tags/{tagId}/unassign`                   | Usuario |
| [Etiquetas de un registro](#get-zen-tags-record-targetclassname-targetid) | `GET /zen/tags/record/{targetClassName}/{targetId}` | Usuario |

## Lista las etiquetas que quien llama puede leer {#get-zen-tags}

`GET /zen/tags`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].color`, `results[].icon`, `results[].description`, `results[].scope`, `results[].owner`, `results[].workspaceId`, `results[].createdBy`, `results[].legacyScope`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/tags" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una etiqueta {#post-zen-tags}

`POST /zen/tags`

**Acceso:** usuario con sesión.

Crea una etiqueta. Personal, o de un workspace si quien la crea es su administrador

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `name`        | `string` | Sí        |
| `color`       | `string` | No        |
| `icon`        | `string` | No        |
| `description` | `string` | No        |
| `workspaceId` | `string` | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `color`, `icon`, `description`, `scope`, `owner`, `workspaceId`, `createdBy`, `legacyScope`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/tags" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Actualiza una etiqueta {#put-zen-tags-objectid}

`PUT /zen/tags/{objectId}`

**Acceso:** usuario con sesión.

Actualiza una etiqueta. Su dueño o el administrador del workspace

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `name`        | `string` | No        |
| `color`       | `string` | No        |
| `icon`        | `string` | No        |
| `description` | `string` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `color`, `icon`, `description`, `scope`, `owner`, `workspaceId`, `createdBy`, `legacyScope`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/tags/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una etiqueta y sus asignaciones {#delete-zen-tags-objectid}

`DELETE /zen/tags/{objectId}`

**Acceso:** usuario con sesión.

Borra una etiqueta y sus asignaciones. Su dueño o el administrador del workspace

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `success`, `removedAssignments`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/tags/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Asigna una etiqueta a un registro {#post-zen-tags-tagid-assign}

`POST /zen/tags/{tagId}/assign`

**Acceso:** usuario con sesión.

Asigna una etiqueta a un registro. Un registro que quien llama puede leer

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `tagId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre            | Tipo     | Requerido |
| ----------------- | -------- | --------- |
| `targetClassName` | `string` | Sí        |
| `targetId`        | `string` | Sí        |

**Respuestas**

- `201`: creado. Campos: `objectId`, `tag`, `targetClassName`, `targetId`, `assignedBy`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/tags/<tagId>/assign" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"targetClassName":"<targetClassName>","targetId":"<targetId>"}'
```

## Registros con una etiqueta {#get-zen-tags-tagid-records}

`GET /zen/tags/{tagId}/records`

**Acceso:** usuario con sesión.

Registros con una etiqueta. Los que quien llama puede leer

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `tagId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].tag`, `results[].targetClassName`, `results[].targetId`, `results[].assignedBy`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/tags/<tagId>/records" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Quita una etiqueta de un registro {#post-zen-tags-tagid-unassign}

`POST /zen/tags/{tagId}/unassign`

**Acceso:** usuario con sesión.

Quita una etiqueta de un registro. Un registro que quien llama puede leer

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `tagId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre            | Tipo     | Requerido |
| ----------------- | -------- | --------- |
| `targetClassName` | `string` | Sí        |
| `targetId`        | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `success`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/tags/<tagId>/unassign" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"targetClassName":"<targetClassName>","targetId":"<targetId>"}'
```

## Etiquetas de un registro {#get-zen-tags-record-targetclassname-targetid}

`GET /zen/tags/record/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

Etiquetas de un registro. Las que quien llama puede leer, en un registro que puede leer

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].color`, `results[].icon`, `results[].description`, `results[].scope`, `results[].owner`, `results[].workspaceId`, `results[].createdBy`, `results[].legacyScope`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/tags/record/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
