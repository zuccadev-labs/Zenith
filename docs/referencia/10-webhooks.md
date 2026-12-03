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

| Operación                                                                                | Ruta                                                           | Acceso |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------ |
| [List webhook endpoints](#get-zen-webhooks)                                              | `GET /zen/webhooks`                                            | Master |
| [Create an endpoint](#post-zen-webhooks)                                                 | `POST /zen/webhooks`                                           | Master |
| [Get an endpoint](#get-zen-webhooks-objectid)                                            | `GET /zen/webhooks/{objectId}`                                 | Master |
| [Update name, url, events, description or headers](#put-zen-webhooks-objectid)           | `PUT /zen/webhooks/{objectId}`                                 | Master |
| [Delete an endpoint](#delete-zen-webhooks-objectid)                                      | `DELETE /zen/webhooks/{objectId}`                              | Master |
| [Latest messages of an endpoint](#get-zen-webhooks-objectid-messages)                    | `GET /zen/webhooks/{objectId}/messages`                        | Master |
| [Delivery attempts of a message](#get-zen-webhooks-objectid-messages-messageid-attempts) | `GET /zen/webhooks/{objectId}/messages/{messageId}/attempts`   | Master |
| [Deliver a message again](#post-zen-webhooks-objectid-messages-messageid-redeliver)      | `POST /zen/webhooks/{objectId}/messages/{messageId}/redeliver` | Master |
| [Pause deliveries](#post-zen-webhooks-objectid-pause)                                    | `POST /zen/webhooks/{objectId}/pause`                          | Master |
| [Requeue the failed messages created since a date](#post-zen-webhooks-objectid-recover)  | `POST /zen/webhooks/{objectId}/recover`                        | Master |
| [Resume, or re-enable a disabled endpoint](#post-zen-webhooks-objectid-resume)           | `POST /zen/webhooks/{objectId}/resume`                         | Master |
| [New secret, returned once](#post-zen-webhooks-objectid-rotate-secret)                   | `POST /zen/webhooks/{objectId}/rotate-secret`                  | Master |
| [Send a webhook.test message](#post-zen-webhooks-objectid-test)                          | `POST /zen/webhooks/{objectId}/test`                           | Master |
| [Endpoint verification](#post-zen-webhooks-objectid-verify)                              | `POST /zen/webhooks/{objectId}/verify`                         | Master |

## List webhook endpoints {#get-zen-webhooks}

`GET /zen/webhooks`

**Acceso:** master key.

List webhook endpoints (secrets are never returned)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/webhooks" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Create an endpoint {#post-zen-webhooks}

`POST /zen/webhooks`

**Acceso:** master key.

Create an endpoint. The signing secret is returned once

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/webhooks" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Get an endpoint {#get-zen-webhooks-objectid}

`GET /zen/webhooks/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/webhooks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Update name, url, events, description or headers {#put-zen-webhooks-objectid}

`PUT /zen/webhooks/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/webhooks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Delete an endpoint {#delete-zen-webhooks-objectid}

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
curl -X DELETE "http://localhost:1337/zen/webhooks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Latest messages of an endpoint {#get-zen-webhooks-objectid-messages}

`GET /zen/webhooks/{objectId}/messages`

**Acceso:** master key.

Latest messages of an endpoint (?status=pending|succeeded|failed)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/messages" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Delivery attempts of a message {#get-zen-webhooks-objectid-messages-messageid-attempts}

`GET /zen/webhooks/{objectId}/messages/{messageId}/attempts`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido | Descripción            |
| ----------- | ---- | -------- | --------- | ---------------------- |
| `objectId`  | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `messageId` | ruta | `string` | Sí        |                        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/messages/<messageId>/attempts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Deliver a message again {#post-zen-webhooks-objectid-messages-messageid-redeliver}

`POST /zen/webhooks/{objectId}/messages/{messageId}/redeliver`

**Acceso:** master key.

Deliver a message again (same webhook-id)

**Parámetros**

| Nombre      | En   | Tipo     | Requerido | Descripción            |
| ----------- | ---- | -------- | --------- | ---------------------- |
| `objectId`  | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `messageId` | ruta | `string` | Sí        |                        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/messages/<messageId>/redeliver" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Pause deliveries {#post-zen-webhooks-objectid-pause}

`POST /zen/webhooks/{objectId}/pause`

**Acceso:** master key.

Pause deliveries (messages wait until resume)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/pause" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Requeue the failed messages created since a date {#post-zen-webhooks-objectid-recover}

`POST /zen/webhooks/{objectId}/recover`

**Acceso:** master key.

Requeue the failed messages created since a date (`{ since }`)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/recover" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Resume, or re-enable a disabled endpoint {#post-zen-webhooks-objectid-resume}

`POST /zen/webhooks/{objectId}/resume`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/resume" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## New secret, returned once {#post-zen-webhooks-objectid-rotate-secret}

`POST /zen/webhooks/{objectId}/rotate-secret`

**Acceso:** master key.

New secret, returned once. The previous one keeps signing for graceHours (default 24)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/rotate-secret" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Send a webhook.test message {#post-zen-webhooks-objectid-test}

`POST /zen/webhooks/{objectId}/test`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/test" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Endpoint verification {#post-zen-webhooks-objectid-verify}

`POST /zen/webhooks/{objectId}/verify`

**Acceso:** master key.

Endpoint verification (Standard Webhooks): send a challenge; a correct answer activates an unverified endpoint

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/webhooks/xWMyZ4YYGX/verify" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
