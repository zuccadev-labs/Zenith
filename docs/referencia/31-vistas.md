---
title: "Vistas (API)"
sidebar_label: "Vistas"
description: "Vistas guardadas con sus filtros, su orden y sus campos."
tipo: referencia
sidebar_position: 31
generado: zen generate docs
---

# Vistas

Vistas guardadas con sus filtros, su orden y sus campos.

| Operación                                                                | Ruta                           | Acceso  |
| ------------------------------------------------------------------------ | ------------------------------ | ------- |
| [Lista las vistas de un objectType](#get-zen-views)                      | `GET /zen/views`               | Usuario |
| [Crea una vista con su configuración completa](#post-zen-views)          | `POST /zen/views`              | Usuario |
| [Lee una vista con sus filtros, orden y campos](#get-zen-views-objectid) | `GET /zen/views/{objectId}`    | Usuario |
| [Actualiza una vista](#put-zen-views-objectid)                           | `PUT /zen/views/{objectId}`    | Usuario |
| [Borra una vista](#delete-zen-views-objectid)                            | `DELETE /zen/views/{objectId}` | Usuario |

## Lista las vistas de un objectType {#get-zen-views}

`GET /zen/views`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].objectType`, `results[].type`, `results[].icon`, `results[].isDefault`, `results[].isShared`, `results[].owner`, `results[].workspaceId`, `results[].kanbanFieldName`, `results[].position`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/views" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una vista con su configuración completa {#post-zen-views}

`POST /zen/views`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre                   | Tipo                                                                                                                                       | Requerido | Descripción            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ---------------------- |
| `name`                   | `string`                                                                                                                                   | Sí        |                        |
| `objectType`             | `string`                                                                                                                                   | Sí        |                        |
| `type`                   | `"table" \| "kanban" \| "calendar" \| "list" \| "board"`                                                                                   | No        |                        |
| `icon`                   | `string`                                                                                                                                   | No        |                        |
| `isDefault`              | `boolean`                                                                                                                                  | No        |                        |
| `isShared`               | `boolean`                                                                                                                                  | No        |                        |
| `workspaceId`            | `string \| null`                                                                                                                           | No        |                        |
| `kanbanFieldName`        | `string \| null`                                                                                                                           | No        |                        |
| `position`               | `number`                                                                                                                                   | No        |                        |
| `ownerId`                | `string`                                                                                                                                   | No        | Solo con la master key |
| `filters`                | `object[]`                                                                                                                                 | No        |                        |
| `filters[].fieldName`    | `string`                                                                                                                                   | Sí        |                        |
| `filters[].operator`     | `"eq" \| "neq" \| "gt" \| "gte" \| "lt" \| "lte" \| "in" \| "notIn" \| "like" \| "ilike" \| "is" \| "isNot" \| "startsWith" \| "endsWith"` | Sí        |                        |
| `filters[].value`        | `string \| null`                                                                                                                           | No        |                        |
| `filters[].displayValue` | `string \| null`                                                                                                                           | No        |                        |
| `filters[].isActive`     | `boolean`                                                                                                                                  | No        |                        |
| `filters[].position`     | `number`                                                                                                                                   | No        |                        |
| `sorts`                  | `object[]`                                                                                                                                 | No        |                        |
| `sorts[].fieldName`      | `string`                                                                                                                                   | Sí        |                        |
| `sorts[].direction`      | `"asc" \| "desc"`                                                                                                                          | No        |                        |
| `sorts[].position`       | `number`                                                                                                                                   | No        |                        |
| `fields`                 | `object[]`                                                                                                                                 | No        |                        |
| `fields[].fieldName`     | `string`                                                                                                                                   | Sí        |                        |
| `fields[].isVisible`     | `boolean`                                                                                                                                  | No        |                        |
| `fields[].width`         | `number`                                                                                                                                   | No        |                        |
| `fields[].position`      | `number`                                                                                                                                   | No        |                        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `objectType`, `type`, `icon`, `isDefault`, `isShared`, `owner`, `workspaceId`, `kanbanFieldName`, `position`, `createdAt`, `updatedAt`, `ACL`, `filters`, `filters[].objectId`, `filters[].view`, `filters[].fieldName`, `filters[].operator`, `filters[].value`, `filters[].displayValue`, `filters[].isActive`, `filters[].position`, `filters[].createdAt`, `filters[].updatedAt`, `filters[].ACL`, `sorts`, `sorts[].objectId`, `sorts[].view`, `sorts[].fieldName`, `sorts[].direction`, `sorts[].position`, `sorts[].createdAt`, `sorts[].updatedAt`, `sorts[].ACL`, `fields`, `fields[].objectId`, `fields[].view`, `fields[].fieldName`, `fields[].isVisible`, `fields[].width`, `fields[].position`, `fields[].createdAt`, `fields[].updatedAt`, `fields[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/views" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","objectType":"<objectType>"}'
```

## Lee una vista con sus filtros, orden y campos {#get-zen-views-objectid}

`GET /zen/views/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `objectType`, `type`, `icon`, `isDefault`, `isShared`, `owner`, `workspaceId`, `kanbanFieldName`, `position`, `createdAt`, `updatedAt`, `ACL`, `filters`, `filters[].objectId`, `filters[].view`, `filters[].fieldName`, `filters[].operator`, `filters[].value`, `filters[].displayValue`, `filters[].isActive`, `filters[].position`, `filters[].createdAt`, `filters[].updatedAt`, `filters[].ACL`, `sorts`, `sorts[].objectId`, `sorts[].view`, `sorts[].fieldName`, `sorts[].direction`, `sorts[].position`, `sorts[].createdAt`, `sorts[].updatedAt`, `sorts[].ACL`, `fields`, `fields[].objectId`, `fields[].view`, `fields[].fieldName`, `fields[].isVisible`, `fields[].width`, `fields[].position`, `fields[].createdAt`, `fields[].updatedAt`, `fields[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/views/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza una vista {#put-zen-views-objectid}

`PUT /zen/views/{objectId}`

**Acceso:** usuario con sesión.

Sincroniza sus filtros y su orden.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre                   | Tipo                                                                                                                                       | Requerido | Descripción            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ---------------------- |
| `name`                   | `string`                                                                                                                                   | No        |                        |
| `objectType`             | `string`                                                                                                                                   | No        |                        |
| `type`                   | `"table" \| "kanban" \| "calendar" \| "list" \| "board"`                                                                                   | No        |                        |
| `icon`                   | `string`                                                                                                                                   | No        |                        |
| `isDefault`              | `boolean`                                                                                                                                  | No        |                        |
| `isShared`               | `boolean`                                                                                                                                  | No        |                        |
| `workspaceId`            | `string \| null`                                                                                                                           | No        |                        |
| `kanbanFieldName`        | `string \| null`                                                                                                                           | No        |                        |
| `position`               | `number`                                                                                                                                   | No        |                        |
| `ownerId`                | `string`                                                                                                                                   | No        | Solo con la master key |
| `filters`                | `object[]`                                                                                                                                 | No        |                        |
| `filters[].fieldName`    | `string`                                                                                                                                   | Sí        |                        |
| `filters[].operator`     | `"eq" \| "neq" \| "gt" \| "gte" \| "lt" \| "lte" \| "in" \| "notIn" \| "like" \| "ilike" \| "is" \| "isNot" \| "startsWith" \| "endsWith"` | Sí        |                        |
| `filters[].value`        | `string \| null`                                                                                                                           | No        |                        |
| `filters[].displayValue` | `string \| null`                                                                                                                           | No        |                        |
| `filters[].isActive`     | `boolean`                                                                                                                                  | No        |                        |
| `filters[].position`     | `number`                                                                                                                                   | No        |                        |
| `sorts`                  | `object[]`                                                                                                                                 | No        |                        |
| `sorts[].fieldName`      | `string`                                                                                                                                   | Sí        |                        |
| `sorts[].direction`      | `"asc" \| "desc"`                                                                                                                          | No        |                        |
| `sorts[].position`       | `number`                                                                                                                                   | No        |                        |
| `fields`                 | `object[]`                                                                                                                                 | No        |                        |
| `fields[].fieldName`     | `string`                                                                                                                                   | Sí        |                        |
| `fields[].isVisible`     | `boolean`                                                                                                                                  | No        |                        |
| `fields[].width`         | `number`                                                                                                                                   | No        |                        |
| `fields[].position`      | `number`                                                                                                                                   | No        |                        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `objectType`, `type`, `icon`, `isDefault`, `isShared`, `owner`, `workspaceId`, `kanbanFieldName`, `position`, `createdAt`, `updatedAt`, `ACL`, `filters`, `filters[].objectId`, `filters[].view`, `filters[].fieldName`, `filters[].operator`, `filters[].value`, `filters[].displayValue`, `filters[].isActive`, `filters[].position`, `filters[].createdAt`, `filters[].updatedAt`, `filters[].ACL`, `sorts`, `sorts[].objectId`, `sorts[].view`, `sorts[].fieldName`, `sorts[].direction`, `sorts[].position`, `sorts[].createdAt`, `sorts[].updatedAt`, `sorts[].ACL`, `fields`, `fields[].objectId`, `fields[].view`, `fields[].fieldName`, `fields[].isVisible`, `fields[].width`, `fields[].position`, `fields[].createdAt`, `fields[].updatedAt`, `fields[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/views/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una vista {#delete-zen-views-objectid}

`DELETE /zen/views/{objectId}`

**Acceso:** usuario con sesión.

En cascada.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/views/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
