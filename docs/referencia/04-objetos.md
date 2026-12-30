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

| Operación                                                                                   | Ruta                                             | Acceso  |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------- |
| [Agrega los objetos de una clase](#get-aggregate-classname)                                 | `GET /aggregate/{className}`                     | Master  |
| [Hasta 50 operaciones en una petición](#post-batch)                                         | `POST /batch`                                    | Pública |
| [Registra la instalación de este dispositivo](#post-classes-installation)                   | `POST /classes/_Installation`                    | Pública |
| [Lee la instalación de este dispositivo](#get-classes-installation-objectid)                | `GET /classes/_Installation/{objectId}`          | Pública |
| [Actualiza la instalación de este dispositivo](#put-classes-installation-objectid)          | `PUT /classes/_Installation/{objectId}`          | Pública |
| [Lista los objetos de una clase](#get-classes-classname)                                    | `GET /classes/{className}`                       | Pública |
| [Crea un objeto](#post-classes-classname)                                                   | `POST /classes/{className}`                      | Pública |
| [Lee un objeto](#get-classes-classname-objectid)                                            | `GET /classes/{className}/{objectId}`            | Pública |
| [Actualiza un objeto](#put-classes-classname-objectid)                                      | `PUT /classes/{className}/{objectId}`            | Pública |
| [Borra un objeto](#delete-classes-classname-objectid)                                       | `DELETE /classes/{className}/{objectId}`         | Pública |
| [Incrementa un campo numérico de forma atómica](#post-classes-classname-objectid-increment) | `POST /classes/{className}/{objectId}/Increment` | Pública |
| [Borra todos los objetos de una clase](#delete-purge-classname)                             | `DELETE /purge/{className}`                      | Master  |

## Agrega los objetos de una clase {#get-aggregate-classname}

`GET /aggregate/{className}`

**Acceso:** master key.

Pipeline de agregación o valores distintos de un campo. Solo con la master key.

**Parámetros**

| Nombre      | En       | Tipo     | Requerido |
| ----------- | -------- | -------- | --------- |
| `className` | ruta     | `string` | Sí        |
| `pipeline`  | consulta | `string` | No        |
| `distinct`  | consulta | `string` | No        |
| `where`     | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/aggregate/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Hasta 50 operaciones en una petición {#post-batch}

`POST /batch`

**Acceso:** pública, sin credenciales.

Cada operación se aplica por su cuenta. Con transaction: true se guardan todas o ninguna, y la respuesta es el error de la primera que falla; necesita MongoDB como replica set (108 sin él).

**Cuerpo** (`application/json`)

| Nombre              | Tipo                                   | Requerido | Descripción                     |
| ------------------- | -------------------------------------- | --------- | ------------------------------- |
| `requests`          | `object[]`                             | Sí        |                                 |
| `requests[].method` | `"GET" \| "POST" \| "PUT" \| "DELETE"` | Sí        |                                 |
| `requests[].path`   | `string`                               | Sí        | /classes/Task/abc               |
| `requests[].body`   | `object`                               | No        |                                 |
| `transaction`       | `boolean`                              | No        | Todas las operaciones o ninguna |

**Respuestas**

- `200`: correcto. Uno por operación, en su orden. Lista de `success` o `error`, `error.code`, `error.error`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/batch" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"requests":[]}'
```

## Registra la instalación de este dispositivo {#post-classes-installation}

`POST /classes/_Installation`

**Acceso:** pública, sin credenciales.

Si ya existe, la actualiza.

**Cuerpo** (`application/json`)

| Nombre             | Tipo       | Requerido | Descripción          |
| ------------------ | ---------- | --------- | -------------------- |
| `installationId`   | `string`   | No        |                      |
| `deviceType`       | `string`   | No        |                      |
| `deviceToken`      | `string`   | No        |                      |
| `pushType`         | `string`   | No        |                      |
| `GCMSenderId`      | `string`   | No        |                      |
| `appVersion`       | `string`   | No        |                      |
| `appName`          | `string`   | No        |                      |
| `appIdentifier`    | `string`   | No        |                      |
| `parseVersion`     | `string`   | No        |                      |
| `timeZone`         | `string`   | No        |                      |
| `localeIdentifier` | `string`   | No        |                      |
| `channels`         | `string[]` | No        |                      |
| `badge`            | `integer`  | No        |                      |
| `user`             | `object`   | No        | Un puntero a \\_User |

**Respuestas**

- `200`: correcto. El dispositivo. Campos: `objectId`, `installationId`, `deviceType`, `deviceToken`, `pushType`, `channels`, `appVersion`, `badge`, `user`, `createdAt`, `updatedAt`, `ACL`.
- `201`: creado. El dispositivo. Campos: `objectId`, `installationId`, `deviceType`, `deviceToken`, `pushType`, `channels`, `appVersion`, `badge`, `user`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/classes/_Installation" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lee la instalación de este dispositivo {#get-classes-installation-objectid}

`GET /classes/_Installation/{objectId}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. El dispositivo. Campos: `objectId`, `installationId`, `deviceType`, `deviceToken`, `pushType`, `channels`, `appVersion`, `badge`, `user`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/classes/_Installation/<objectId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Actualiza la instalación de este dispositivo {#put-classes-installation-objectid}

`PUT /classes/_Installation/{objectId}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre             | Tipo       | Requerido | Descripción          |
| ------------------ | ---------- | --------- | -------------------- |
| `installationId`   | `string`   | No        |                      |
| `deviceType`       | `string`   | No        |                      |
| `deviceToken`      | `string`   | No        |                      |
| `pushType`         | `string`   | No        |                      |
| `GCMSenderId`      | `string`   | No        |                      |
| `appVersion`       | `string`   | No        |                      |
| `appName`          | `string`   | No        |                      |
| `appIdentifier`    | `string`   | No        |                      |
| `parseVersion`     | `string`   | No        |                      |
| `timeZone`         | `string`   | No        |                      |
| `localeIdentifier` | `string`   | No        |                      |
| `channels`         | `string[]` | No        |                      |
| `badge`            | `integer`  | No        |                      |
| `user`             | `object`   | No        | Un puntero a \\_User |

**Respuestas**

- `200`: correcto. El dispositivo. Campos: `objectId`, `installationId`, `deviceType`, `deviceToken`, `pushType`, `channels`, `appVersion`, `badge`, `user`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/classes/_Installation/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista los objetos de una clase {#get-classes-classname}

`GET /classes/{className}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre           | En       | Tipo     | Requerido |
| ---------------- | -------- | -------- | --------- |
| `className`      | ruta     | `string` | Sí        |
| `where`          | consulta | `string` | No        |
| `limit`          | consulta | `string` | No        |
| `skip`           | consulta | `string` | No        |
| `order`          | consulta | `string` | No        |
| `include`        | consulta | `string` | No        |
| `includeAll`     | consulta | `string` | No        |
| `keys`           | consulta | `string` | No        |
| `excludeKeys`    | consulta | `string` | No        |
| `count`          | consulta | `string` | No        |
| `hint`           | consulta | `string` | No        |
| `explain`        | consulta | `string` | No        |
| `readPreference` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/classes/<className>" \
  -H "X-Parse-Application-Id: miapp"
```

## Crea un objeto {#post-classes-classname}

`POST /classes/{className}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Los campos del objeto; ACL pone sus permisos.

**Respuestas**

- `201`: creado. El objeto, con los campos de su clase. Campos: `objectId`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/classes/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lee un objeto {#get-classes-classname-objectid}

`GET /classes/{className}/{objectId}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre        | En       | Tipo     | Requerido |
| ------------- | -------- | -------- | --------- |
| `className`   | ruta     | `string` | Sí        |
| `objectId`    | ruta     | `string` | Sí        |
| `include`     | consulta | `string` | No        |
| `includeAll`  | consulta | `string` | No        |
| `keys`        | consulta | `string` | No        |
| `excludeKeys` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. El objeto, con los campos de su clase. Campos: `objectId`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/classes/<className>/<objectId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Actualiza un objeto {#put-classes-classname-objectid}

`PUT /classes/{className}/{objectId}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |
| `objectId`  | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Los campos del objeto; ACL pone sus permisos.

**Respuestas**

- `200`: correcto. El objeto, con los campos de su clase. Campos: `objectId`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/classes/<className>/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un objeto {#delete-classes-classname-objectid}

`DELETE /classes/{className}/{objectId}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |
| `objectId`  | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/classes/<className>/<objectId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Incrementa un campo numérico de forma atómica {#post-classes-classname-objectid-increment}

`POST /classes/{className}/{objectId}/Increment`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |
| `objectId`  | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un solo campo, con lo que se le suma.

**Respuestas**

- `200`: correcto. El campo, con su valor nuevo.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/classes/<className>/<objectId>/Increment" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra todos los objetos de una clase {#delete-purge-classname}

`DELETE /purge/{className}`

**Acceso:** master key.

La clase, su esquema y sus índices se quedan. No corren triggers. Solo con la master key; las clases del servidor (`_User`, `_Role`…) no se vacían.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/purge/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
