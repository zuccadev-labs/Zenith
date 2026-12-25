---
title: "API keys (API)"
sidebar_label: "API keys"
description: "Crear, listar, revocar y rotar las API keys de la app."
tipo: referencia
sidebar_position: 3
generado: zen generate docs
---

# API keys

Crear, listar, revocar y rotar las API keys de la app.

| Operación                                                                 | Ruta                             | Acceso  |
| ------------------------------------------------------------------------- | -------------------------------- | ------- |
| [Lista las API keys de la app](#get-zen-api-keys)                         | `GET /zen/api-keys`              | Usuario |
| [Crea una API key](#post-zen-api-keys)                                    | `POST /zen/api-keys`             | Usuario |
| [Revoca una API key](#post-zen-api-keys-id-revoke)                        | `POST /zen/api-keys/{id}/revoke` | Usuario |
| [Rota una API key con un periodo de gracia](#post-zen-api-keys-id-rotate) | `POST /zen/api-keys/{id}/rotate` | Usuario |

## Lista las API keys de la app {#get-zen-api-keys}

`GET /zen/api-keys`

**Acceso:** usuario con sesión o API key con el scope `keys:manage`.

Solo sus hashes. Con la master key, todas; con una key con keys:manage, ella misma y las que creó.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].prefix`, `results[].env`, `results[].appId`, `results[].scopes`, `results[].name`, `results[].createdAt`, `results[].createdBy`, `results[].lastUsedAt`, `results[].expiresAt`, `results[].revokedAt`, `results[].revokedBy`, `results[].revokedReason`, `results[].rotatedFrom`, `results[].rotationExpiresAt`, `results[].allowedIps`, `results[].rateLimit`, `results[].rateLimit.requestsPerMinute`, `results[].metadata`, `results[].tenantId`, `results[].kind`, `results[].ownerId`, `results[].device`, `results[].device.name`, `results[].device.platform`, `results[].app`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/api-keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una API key {#post-zen-api-keys}

`POST /zen/api-keys`

**Acceso:** usuario con sesión o API key con el scope `keys:manage`.

La clave en claro se devuelve una sola vez. Los scopes \* y keys:manage piden allowedIps y un expiresIn de 90 días como máximo (ADR-015, ADR-024). Con tenantId, la key es de ese cliente y no admite \* (ADR-022). Una key con keys:manage crea keys dentro de sus scopes, de su lista de IP y de su caducidad, nunca \*, keys:\* ni keys:manage.

**Cuerpo** (`application/json`)

| Nombre              | Tipo                   | Requerido | Descripción                                        |
| ------------------- | ---------------------- | --------- | -------------------------------------------------- |
| `name`              | `string`               | Sí        |                                                    |
| `prefix`            | `"sk" \| "pk" \| "rk"` | No        |                                                    |
| `env`               | `"live" \| "test"`     | No        |                                                    |
| `scopes`            | `string[]`             | No        | Sin ellos, los de su prefix                        |
| `tenantId`          | `string`               | No        | El cliente dueño de la key; solo con la master key |
| `metadata`          | `object`               | No        |                                                    |
| `expiresIn`         | `string`               | No        | 90d, 24h… o una fecha ISO                          |
| `requestsPerMinute` | `integer`              | No        |                                                    |
| `allowedIps`        | `string[]`             | No        | Direcciones IP o rangos CIDR                       |

**Respuestas**

- `201`: creado. Campos: `key`, `record`, `record.id`, `record.prefix`, `record.env`, `record.appId`, `record.scopes`, `record.name`, `record.createdAt`, `record.createdBy`, `record.lastUsedAt`, `record.expiresAt`, `record.revokedAt`, `record.revokedBy`, `record.revokedReason`, `record.rotatedFrom`, `record.rotationExpiresAt`, `record.allowedIps`, `record.rateLimit`, `record.rateLimit.requestsPerMinute`, `record.metadata`, `record.tenantId`, `record.kind`, `record.ownerId`, `record.device`, `record.device.name`, `record.device.platform`, `record.app`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/api-keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Revoca una API key {#post-zen-api-keys-id-revoke}

`POST /zen/api-keys/{id}/revoke`

**Acceso:** usuario con sesión o API key con el scope `keys:manage`.

Revoca también las keys que ella creó con keys:manage. Una key con keys:manage revoca solo las suyas o a sí misma.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `reason` | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `id`, `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/api-keys/<id>/revoke" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Rota una API key con un periodo de gracia {#post-zen-api-keys-id-rotate}

`POST /zen/api-keys/{id}/rotate`

**Acceso:** usuario con sesión o API key con el scope `keys:manage`.

Una key con keys:manage rota solo las que creó, nunca a sí misma, y la nueva no caduca después que ella.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre       | Tipo     | Requerido | Descripción                                     |
| ------------ | -------- | --------- | ----------------------------------------------- |
| `graceHours` | `number` | No        | Horas en las que la key anterior sigue valiendo |

**Respuestas**

- `201`: creado. Campos: `key`, `record`, `record.id`, `record.prefix`, `record.env`, `record.appId`, `record.scopes`, `record.name`, `record.createdAt`, `record.createdBy`, `record.lastUsedAt`, `record.expiresAt`, `record.revokedAt`, `record.revokedBy`, `record.revokedReason`, `record.rotatedFrom`, `record.rotationExpiresAt`, `record.allowedIps`, `record.rateLimit`, `record.rateLimit.requestsPerMinute`, `record.metadata`, `record.tenantId`, `record.kind`, `record.ownerId`, `record.device`, `record.device.name`, `record.device.platform`, `record.app`, `previous`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/api-keys/<id>/rotate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```
