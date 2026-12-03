---
title: "Objetos (API)"
sidebar_label: "Objetos"
description: "Crear, leer, actualizar y borrar objetos de cualquier clase, operaciones en lote e instalaciones de dispositivos."
tipo: referencia
sidebar_position: 4
generado: zen generate docs
---

# Objetos

Crear, leer, actualizar y borrar objetos de cualquier clase, operaciones en lote e instalaciones de dispositivos.

| Operación                                                                         | Ruta                                             | Acceso  |
| --------------------------------------------------------------------------------- | ------------------------------------------------ | ------- |
| [Aggregate or list distinct values of a class](#get-aggregate-classname)          | `GET /aggregate/{className}`                     | Master  |
| [Run up to 50 operations in one request](#post-batch)                             | `POST /batch`                                    | Usuario |
| [Register this device's installation](#post-classes-installation)                 | `POST /classes/_Installation`                    | Pública |
| [Get this device's installation](#get-classes-installation-objectid)              | `GET /classes/_Installation/{objectId}`          | Pública |
| [Update this device's installation](#put-classes-installation-objectid)           | `PUT /classes/_Installation/{objectId}`          | Pública |
| [List objects in a class](#get-classes-classname)                                 | `GET /classes/{className}`                       | Usuario |
| [Create a new object](#post-classes-classname)                                    | `POST /classes/{className}`                      | Usuario |
| [Get a single object](#get-classes-classname-objectid)                            | `GET /classes/{className}/{objectId}`            | Usuario |
| [Update an object](#put-classes-classname-objectid)                               | `PUT /classes/{className}/{objectId}`            | Usuario |
| [Delete an object](#delete-classes-classname-objectid)                            | `DELETE /classes/{className}/{objectId}`         | Usuario |
| [Atomic increment on a numeric field](#post-classes-classname-objectid-increment) | `POST /classes/{className}/{objectId}/Increment` | Usuario |

## Aggregate or list distinct values of a class {#get-aggregate-classname}

`GET /aggregate/{className}`

**Acceso:** master key.

Aggregate or list distinct values of a class (master key)

**Parámetros**

| Nombre      | En       | Tipo     | Requerido |
| ----------- | -------- | -------- | --------- |
| `className` | ruta     | `string` | Sí        |
| `pipeline`  | consulta | `string` | No        |
| `distinct`  | consulta | `string` | No        |
| `where`     | consulta | `string` | No        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/aggregate/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Run up to 50 operations in one request {#post-batch}

`POST /batch`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

Run up to 50 operations in one request (not a transaction)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/batch" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Register this device's installation {#post-classes-installation}

`POST /classes/_Installation`

**Acceso:** pública, sin credenciales.

Register this device's installation (or update it, if it already exists)

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/classes/_Installation" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Get this device's installation {#get-classes-installation-objectid}

`GET /classes/_Installation/{objectId}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/classes/_Installation/<objectId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Update this device's installation {#put-classes-installation-objectid}

`PUT /classes/_Installation/{objectId}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/classes/_Installation/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## List objects in a class {#get-classes-classname}

`GET /classes/{className}`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

**Parámetros**

| Nombre      | En       | Tipo     | Requerido |
| ----------- | -------- | -------- | --------- |
| `className` | ruta     | `string` | Sí        |
| `where`     | consulta | `string` | No        |
| `limit`     | consulta | `string` | No        |
| `skip`      | consulta | `string` | No        |
| `order`     | consulta | `string` | No        |
| `include`   | consulta | `string` | No        |
| `keys`      | consulta | `string` | No        |
| `count`     | consulta | `string` | No        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/classes/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Create a new object {#post-classes-classname}

`POST /classes/{className}`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/classes/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Get a single object {#get-classes-classname-objectid}

`GET /classes/{className}/{objectId}`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

**Parámetros**

| Nombre      | En       | Tipo     | Requerido |
| ----------- | -------- | -------- | --------- |
| `className` | ruta     | `string` | Sí        |
| `objectId`  | ruta     | `string` | Sí        |
| `include`   | consulta | `string` | No        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/classes/<className>/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Update an object {#put-classes-classname-objectid}

`PUT /classes/{className}/{objectId}`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |
| `objectId`  | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/classes/<className>/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Delete an object {#delete-classes-classname-objectid}

`DELETE /classes/{className}/{objectId}`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |
| `objectId`  | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/classes/<className>/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Atomic increment on a numeric field {#post-classes-classname-objectid-increment}

`POST /classes/{className}/{objectId}/Increment`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |
| `objectId`  | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/classes/<className>/<objectId>/Increment" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```
