---
title: "Webhooks (API)"
sidebar_label: "Webhooks"
description: "Endpoints de webhook firmados: alta, pausa, reenvío, rotación del secreto e historial de entregas."
tipo: referencia
sidebar_position: 10
generado: zen generate docs
---

# Webhooks

Endpoints de webhook firmados: alta, pausa, reenvío, rotación del secreto e historial de entregas.

| Operación                                                                                   | Ruta                                                           | Acceso |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------ |
| [Lista los endpoints de webhook](#get-zen-webhooks)                                         | `GET /zen/webhooks`                                            | Master |
| [Crea un endpoint](#post-zen-webhooks)                                                      | `POST /zen/webhooks`                                           | Master |
| [Lee un endpoint](#get-zen-webhooks-objectid)                                               | `GET /zen/webhooks/{objectId}`                                 | Master |
| [Actualiza un endpoint](#put-zen-webhooks-objectid)                                         | `PUT /zen/webhooks/{objectId}`                                 | Master |
| [Borra un endpoint](#delete-zen-webhooks-objectid)                                          | `DELETE /zen/webhooks/{objectId}`                              | Master |
| [Últimos mensajes de un endpoint](#get-zen-webhooks-objectid-messages)                      | `GET /zen/webhooks/{objectId}/messages`                        | Master |
| [Intentos de entrega de un mensaje](#get-zen-webhooks-objectid-messages-messageid-attempts) | `GET /zen/webhooks/{objectId}/messages/{messageId}/attempts`   | Master |
| [Entrega de nuevo un mensaje](#post-zen-webhooks-objectid-messages-messageid-redeliver)     | `POST /zen/webhooks/{objectId}/messages/{messageId}/redeliver` | Master |
| [Pausa las entregas](#post-zen-webhooks-objectid-pause)                                     | `POST /zen/webhooks/{objectId}/pause`                          | Master |
| [Vuelve a encolar los mensajes fallidos](#post-zen-webhooks-objectid-recover)               | `POST /zen/webhooks/{objectId}/recover`                        | Master |
| [Reanuda un endpoint](#post-zen-webhooks-objectid-resume)                                   | `POST /zen/webhooks/{objectId}/resume`                         | Master |
| [Rota el secreto de un endpoint](#post-zen-webhooks-objectid-rotate-secret)                 | `POST /zen/webhooks/{objectId}/rotate-secret`                  | Master |
| [Envía un mensaje webhook.test](#post-zen-webhooks-objectid-test)                           | `POST /zen/webhooks/{objectId}/test`                           | Master |
| [Verifica un endpoint](#post-zen-webhooks-objectid-verify)                                  | `POST /zen/webhooks/{objectId}/verify`                         | Master |

## Lista los endpoints de webhook {#get-zen-webhooks}

`GET /zen/webhooks`

**Acceso:** master key.

Lista los endpoints de webhook. Nunca devuelve los secretos

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].url`, `results[].description`, `results[].events`, `results[].status`, `results[].verifiedAt`, `results[].headers`, `results[].exhaustedCount`, `results[].lastError`, `results[].disabledReason`, `results[].disabledAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].secretCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/webhooks" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea un endpoint {#post-zen-webhooks}

`POST /zen/webhooks`

**Acceso:** master key.

Crea un endpoint. El secreto de firma se devuelve una sola vez

**Cuerpo** (`application/json`)

| Nombre        | Tipo       | Requerido | Descripción                                                  |
| ------------- | ---------- | --------- | ------------------------------------------------------------ |
| `description` | `string`   | No        |                                                              |
| `headers`     | `object`   | No        |                                                              |
| `name`        | `string`   | Sí        |                                                              |
| `url`         | `string`   | Sí        |                                                              |
| `events`      | `string[]` | Sí        | Tipos de evento o patrones: `Contact.created`, `Deal.*`, `*` |

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `url`, `description`, `events`, `status`, `verifiedAt`, `headers`, `exhaustedCount`, `lastError`, `disabledReason`, `disabledAt`, `createdAt`, `updatedAt`, `ACL`, `secretCount`, `secret`, `_secretWarning`, `_verification`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/webhooks" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","url":"<url>","events":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un endpoint {#get-zen-webhooks-objectid}

`GET /zen/webhooks/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `url`, `description`, `events`, `status`, `verifiedAt`, `headers`, `exhaustedCount`, `lastError`, `disabledReason`, `disabledAt`, `createdAt`, `updatedAt`, `ACL`, `secretCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/webhooks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza un endpoint {#put-zen-webhooks-objectid}

`PUT /zen/webhooks/{objectId}`

**Acceso:** master key.

Actualiza un endpoint. Su name, url, events, description o headers

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo       | Requerido | Descripción                                                  |
| ------------- | ---------- | --------- | ------------------------------------------------------------ |
| `name`        | `string`   | No        |                                                              |
| `url`         | `string`   | No        |                                                              |
| `events`      | `string[]` | No        | Tipos de evento o patrones: `Contact.created`, `Deal.*`, `*` |
| `description` | `string`   | No        |                                                              |
| `headers`     | `object`   | No        |                                                              |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `url`, `description`, `events`, `status`, `verifiedAt`, `headers`, `exhaustedCount`, `lastError`, `disabledReason`, `disabledAt`, `createdAt`, `updatedAt`, `ACL`, `secretCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/webhooks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un endpoint {#delete-zen-webhooks-objectid}

`DELETE /zen/webhooks/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/webhooks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Últimos mensajes de un endpoint {#get-zen-webhooks-objectid-messages}

`GET /zen/webhooks/{objectId}/messages`

**Acceso:** master key.

Últimos mensajes de un endpoint. Filtro opcional ?status=pending|succeeded|failed

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].messageId`, `results[].endpointId`, `results[].type`, `results[].status`, `results[].attempts`, `results[].nextAttemptAt`, `results[].lastStatusCode`, `results[].lastError`, `results[].deliveredAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/messages" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Intentos de entrega de un mensaje {#get-zen-webhooks-objectid-messages-messageid-attempts}

`GET /zen/webhooks/{objectId}/messages/{messageId}/attempts`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido | Descripción            |
| ----------- | ---- | -------- | --------- | ---------------------- |
| `objectId`  | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `messageId` | ruta | `string` | Sí        |                        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].messageId`, `results[].endpointId`, `results[].attempt`, `results[].statusCode`, `results[].durationMs`, `results[].error`, `results[].response`, `results[].at`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/messages/<messageId>/attempts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Entrega de nuevo un mensaje {#post-zen-webhooks-objectid-messages-messageid-redeliver}

`POST /zen/webhooks/{objectId}/messages/{messageId}/redeliver`

**Acceso:** master key.

Entrega de nuevo un mensaje. Con el mismo webhook-id

**Parámetros**

| Nombre      | En   | Tipo     | Requerido | Descripción            |
| ----------- | ---- | -------- | --------- | ---------------------- |
| `objectId`  | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `messageId` | ruta | `string` | Sí        |                        |

No lee cuerpo.

**Respuestas**

- `202`: aceptado. Campos: `messageId`, `status`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/messages/<messageId>/redeliver" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Pausa las entregas {#post-zen-webhooks-objectid-pause}

`POST /zen/webhooks/{objectId}/pause`

**Acceso:** master key.

Pausa las entregas. Los mensajes esperan hasta que se reanudan

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `url`, `description`, `events`, `status`, `verifiedAt`, `headers`, `exhaustedCount`, `lastError`, `disabledReason`, `disabledAt`, `createdAt`, `updatedAt`, `ACL`, `secretCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/pause" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Vuelve a encolar los mensajes fallidos {#post-zen-webhooks-objectid-recover}

`POST /zen/webhooks/{objectId}/recover`

**Acceso:** master key.

Vuelve a encolar los mensajes fallidos. Los creados desde una fecha: `{ since }`

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre  | Tipo                 | Requerido |
| ------- | -------------------- | --------- |
| `since` | `string (date-time)` | Sí        |

**Respuestas**

- `202`: aceptado. Campos: `requeued`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/recover" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"since":"<since>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Reanuda un endpoint {#post-zen-webhooks-objectid-resume}

`POST /zen/webhooks/{objectId}/resume`

**Acceso:** master key.

Reanuda un endpoint. O vuelve a activar uno desactivado

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `url`, `description`, `events`, `status`, `verifiedAt`, `headers`, `exhaustedCount`, `lastError`, `disabledReason`, `disabledAt`, `createdAt`, `updatedAt`, `ACL`, `secretCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/resume" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Rota el secreto de un endpoint {#post-zen-webhooks-objectid-rotate-secret}

`POST /zen/webhooks/{objectId}/rotate-secret`

**Acceso:** master key.

Rota el secreto de un endpoint. El nuevo se devuelve una sola vez. El anterior sigue firmando durante graceHours (24 por defecto)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre       | Tipo     | Requerido | Descripción                                                         |
| ------------ | -------- | --------- | ------------------------------------------------------------------- |
| `graceHours` | `number` | No        | Horas en las que el secreto anterior sigue firmando; 24 por defecto |

**Respuestas**

- `200`: correcto. Campos: `id`, `secret`, `previousValidUntil`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/rotate-secret" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Envía un mensaje webhook.test {#post-zen-webhooks-objectid-test}

`POST /zen/webhooks/{objectId}/test`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `202`: aceptado. Campos: `messageId`, `status`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/test" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Verifica un endpoint {#post-zen-webhooks-objectid-verify}

`POST /zen/webhooks/{objectId}/verify`

**Acceso:** master key.

Verifica un endpoint (Standard Webhooks). Envía un challenge; una respuesta correcta activa un endpoint sin verificar

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `id`, `verified`, `status`, `reason`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/webhooks/xWMyZ4YYGX/verify" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
