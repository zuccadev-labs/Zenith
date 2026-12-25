---
title: "Push (API)"
sidebar_label: "Push"
description: "Enviar notificaciones push."
tipo: referencia
sidebar_position: 53
generado: zen generate docs
---

# Push

Enviar notificaciones push.

:::note
Pieza opcional: estas rutas se montan con `features.push: true` en `zen.config.ts`.
:::

| Operación                                                     | Ruta                                | Acceso |
| ------------------------------------------------------------- | ----------------------------------- | ------ |
| [Envía o programa una notificación push](#post-push)          | `POST /push`                        | Master |
| [Lista las audiencias guardadas](#get-push-audiences)         | `GET /push_audiences`               | Master |
| [Guarda una audiencia](#post-push-audiences)                  | `POST /push_audiences`              | Master |
| [Lee una audiencia](#get-push-audiences-objectid)             | `GET /push_audiences/{objectId}`    | Master |
| [Cambia una audiencia](#put-push-audiences-objectid)          | `PUT /push_audiences/{objectId}`    | Master |
| [Borra una audiencia](#delete-push-audiences-objectid)        | `DELETE /push_audiences/{objectId}` | Master |
| [Lista los envíos](#get-push-statuses)                        | `GET /push_statuses`                | Master |
| [Lee un envío](#get-push-statuses-objectid)                   | `GET /push_statuses/{objectId}`     | Master |
| [Cancela un envío programado](#delete-push-statuses-objectid) | `DELETE /push_statuses/{objectId}`  | Master |

## Envía o programa una notificación push {#post-push}

`POST /push`

**Acceso:** master key.

Como en Parse: channels y/o where sobre \_Installation (o audience_id), data, push_time, y expiration_time o expiration_interval. Además, roles y segments (listas de 1 a 50 nombres) limitan el envío a las instalaciones cuyo user tiene uno de esos roles (también heredados) o está en uno de esos segmentos. Responde `{ result, pushStatusId, status, targets, sent, failed, deliveryLog }` y la cabecera X-Parse-Push-Status-Id. Sin engine-push, 503 (115).

**Cuerpo** (`application/json`)

| Nombre                | Tipo               | Requerido | Descripción                                          |
| --------------------- | ------------------ | --------- | ---------------------------------------------------- |
| `data`                | `object`           | Sí        | Lo que se envía                                      |
| `data.alert`          | `string`           | No        |                                                      |
| `data.title`          | `string`           | No        |                                                      |
| `data.badge`          |                    | No        |                                                      |
| `channels`            | `string[]`         | No        | Los dispositivos suscritos a alguno de estos canales |
| `where`               | `object`           | No        | Una consulta sobre \\_Installation                   |
| `roles`               | `string[]`         | No        |                                                      |
| `segments`            | `string[]`         | No        |                                                      |
| `audience_id`         | `string`           | No        |                                                      |
| `push_time`           | `string \| number` | No        | Cuándo sale: fecha ISO o segundos desde 1970         |
| `expiration_time`     | `string \| number` | No        |                                                      |
| `expiration_interval` | `integer`          | No        | Segundos desde push_time                             |

**Respuestas**

- `200`: correcto. Campos: `result`, `pushStatusId`, `status`, `targets`, `sent`, `delivered`, `failed`, `via`, `deliveryLog`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/push" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"data":{}}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista las audiencias guardadas {#get-push-audiences}

`GET /push_audiences`

**Acceso:** master key.

Como en Parse: `{ results: [{ objectId, name, query, timesUsed, lastUsed? }] }`, por nombre. Con limit, skip y count=1.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].query`, `results[].timesUsed`, `results[].lastUsed`, `results[].lastUsed.__type`, `results[].lastUsed.iso`, `results[].createdAt`, `results[].updatedAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/push_audiences" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Guarda una audiencia {#post-push-audiences}

`POST /push_audiences`

**Acceso:** master key.

Cuerpo: `{ name, query }`, con query como objeto o como texto JSON: una consulta sobre \_Installation. Responde `{ objectId, createdAt }`.

**Cuerpo** (`application/json`)

| Nombre  | Tipo     | Requerido | Descripción                                         |
| ------- | -------- | --------- | --------------------------------------------------- |
| `name`  | `string` | Sí        |                                                     |
| `query` | `object` | Sí        | Una consulta sobre \\_Installation, o su texto JSON |

**Respuestas**

- `201`: creado. Campos: `objectId`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/push_audiences" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","query":{}}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee una audiencia {#get-push-audiences-objectid}

`GET /push_audiences/{objectId}`

**Acceso:** master key.

Con su query como objeto.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `query`, `timesUsed`, `lastUsed`, `lastUsed.__type`, `lastUsed.iso`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/push_audiences/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia una audiencia {#put-push-audiences-objectid}

`PUT /push_audiences/{objectId}`

**Acceso:** master key.

name y query, los que lleguen. Responde `{ updatedAt }`.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre  | Tipo     | Requerido | Descripción                                         |
| ------- | -------- | --------- | --------------------------------------------------- |
| `name`  | `string` | No        |                                                     |
| `query` | `object` | No        | Una consulta sobre \\_Installation, o su texto JSON |

**Respuestas**

- `200`: correcto. Campos: `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/push_audiences/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra una audiencia {#delete-push-audiences-objectid}

`DELETE /push_audiences/{objectId}`

**Acceso:** master key.

Los envíos programados que la usan ya tienen su consulta.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/push_audiences/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los envíos {#get-push-statuses}

`GET /push_statuses`

**Acceso:** master key.

`{ results, count }`: los \_PushStatus, el más nuevo primero. Con status (scheduled, running, succeeded o failed), limit y skip.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].status`, `results[].pushTime`, `results[].source`, `results[].query`, `results[].payload`, `results[].count`, `results[].numSent`, `results[].numFailed`, `results[].sentPerType`, `results[].failedPerType`, `results[].errors`, `results[].errorMessage`, `results[].createdAt`, `results[].updatedAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/push_statuses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un envío {#get-push-statuses-objectid}

`GET /push_statuses/{objectId}`

**Acceso:** master key.

Su \_PushStatus: a cuántos llegó, cuántos fallaron y por qué.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `status`, `pushTime`, `source`, `query`, `payload`, `count`, `numSent`, `numFailed`, `sentPerType`, `failedPerType`, `errors`, `errorMessage`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/push_statuses/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cancela un envío programado {#delete-push-statuses-objectid}

`DELETE /push_statuses/{objectId}`

**Acceso:** master key.

Solo si no ha empezado; si no, 409 (115).

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/push_statuses/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
