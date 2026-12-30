---
title: "Licencias (API)"
sidebar_label: "Licencias"
description: "Las micro-apps declaradas, las licencias de cada cliente y las que ve un cliente."
tipo: referencia
sidebar_position: 55
generado: zen generate docs
---

# Licencias

Las micro-apps declaradas, las licencias de cada cliente y las que ve un cliente.

:::note
Pieza opcional: estas rutas se montan con `features.licenses: true` en `zen.config.ts`.
:::

| Operación                                                          | Ruta                         | Acceso  |
| ------------------------------------------------------------------ | ---------------------------- | ------- |
| [Lista las licencias](#get-licenses)                               | `GET /licenses`              | Master  |
| [Crea una licencia](#post-licenses)                                | `POST /licenses`             | Master  |
| [Cambia una licencia](#put-licenses-id)                            | `PUT /licenses/{id}`         | Master  |
| [Lista las micro-apps declaradas y sus planes](#get-licenses-apps) | `GET /licenses/apps`         | Master  |
| [Lee un plan](#get-plans-app-plan)                                 | `GET /plans/{app}/{plan}`    | Master  |
| [Cambia los límites de un plan](#put-plans-app-plan)               | `PUT /plans/{app}/{plan}`    | Master  |
| [Devuelve un plan a lo declarado](#delete-plans-app-plan)          | `DELETE /plans/{app}/{plan}` | Master  |
| [Licencias de un cliente](#get-t-tenantid-licenses)                | `GET /t/{tenantId}/licenses` | Pública |

## Lista las licencias {#get-licenses}

`GET /licenses`

**Acceso:** master key.

**Parámetros**

| Nombre     | En       | Tipo      | Requerido | Descripción          |
| ---------- | -------- | --------- | --------- | -------------------- |
| `tenantId` | consulta | `string`  | No        |                      |
| `app`      | consulta | `string`  | No        |                      |
| `status`   | consulta | `string`  | No        |                      |
| `limit`    | consulta | `integer` | No        | Por defecto: `1000`. |
| `skip`     | consulta | `integer` | No        | Por defecto: `0`.    |
| `count`    | consulta | `"1"`     | No        |                      |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].tenantId`, `results[].app`, `results[].plan`, `results[].limits`, `results[].unlimited`, `results[].status`, `results[].startsAt`, `results[].expiresAt`, `results[].graceDays`, `results[].subscriptionId`, `results[].createdAt`, `names`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/licenses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea una licencia {#post-licenses}

`POST /licenses`

**Acceso:** master key.

tenantId, app, plan, y opcionalmente limits (un número o null por límite), unlimited, status, startsAt, expiresAt, graceDays (días que sigue valiendo después de caducar) y subscriptionId (la suscripción que la paga: expiresAt sigue lo cobrado). Una por cliente y aplicación: si ya tiene una sin revocar, 409.

**Cuerpo** (`application/json`)

| Nombre           | Tipo                                   | Requerido | Descripción                                                               |
| ---------------- | -------------------------------------- | --------- | ------------------------------------------------------------------------- |
| `tenantId`       | `string`                               | Sí        |                                                                           |
| `app`            | `string`                               | Sí        |                                                                           |
| `plan`           | `string`                               | Sí        |                                                                           |
| `limits`         | `object`                               | No        | Cada límite con su número (null lo quita) y los ajustes propios de la app |
| `unlimited`      | `boolean`                              | No        |                                                                           |
| `status`         | `"active" \| "suspended" \| "revoked"` | No        |                                                                           |
| `startsAt`       | `string \| null (date-time)`           | No        | null la quita                                                             |
| `expiresAt`      | `string \| null (date-time)`           | No        | null la quita                                                             |
| `graceDays`      | `integer \| null`                      | No        | Días que sigue valiendo después de expiresAt (90 como mucho)              |
| `subscriptionId` | `string \| null`                       | No        | La suscripción que la paga; null deja de seguirla                         |

**Respuestas**

- `201`: creado. Campos: `objectId`, `tenantId`, `app`, `plan`, `limits`, `unlimited`, `status`, `startsAt`, `expiresAt`, `graceDays`, `subscriptionId`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/licenses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"<tenantId>","app":"<app>","plan":"<plan>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia una licencia {#put-licenses-id}

`PUT /licenses/{id}`

**Acceso:** master key.

plan, limits, unlimited, status (active, suspended, revoked), startsAt, expiresAt, graceDays y subscriptionId. Con una suscripción, expiresAt no se cambia a mano. Suspender o revocar alcanza a todas las del cliente para esa aplicación. Efecto en 30 s como mucho.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre           | Tipo                                   | Requerido | Descripción                                                               |
| ---------------- | -------------------------------------- | --------- | ------------------------------------------------------------------------- |
| `plan`           | `string`                               | No        |                                                                           |
| `limits`         | `object`                               | No        | Cada límite con su número (null lo quita) y los ajustes propios de la app |
| `unlimited`      | `boolean`                              | No        |                                                                           |
| `status`         | `"active" \| "suspended" \| "revoked"` | No        |                                                                           |
| `startsAt`       | `string \| null (date-time)`           | No        | null la quita                                                             |
| `expiresAt`      | `string \| null (date-time)`           | No        | null la quita                                                             |
| `graceDays`      | `integer \| null`                      | No        | Días que sigue valiendo después de expiresAt (90 como mucho)              |
| `subscriptionId` | `string \| null`                       | No        | La suscripción que la paga; null deja de seguirla                         |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `tenantId`, `app`, `plan`, `limits`, `unlimited`, `status`, `startsAt`, `expiresAt`, `graceDays`, `subscriptionId`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/licenses/<id>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista las micro-apps declaradas y sus planes {#get-licenses-apps}

`GET /licenses/apps`

**Acceso:** master key.

Con limitsSchema (los límites que se pueden fijar), plans (con los cambios del operador), declaredPlans y overrides.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].functions`, `results[].limitsSchema`, `results[].plans`, `results[].declaredPlans`, `results[].overrides`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/licenses/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un plan {#get-plans-app-plan}

`GET /plans/{app}/{plan}`

**Acceso:** master key.

Lee un plan: declarado, cambio del operador, efectivo y clientes afectados

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia los límites de un plan {#put-plans-app-plan}

`PUT /plans/{app}/{plan}`

**Acceso:** master key.

`{ limits }`: por límite, un número o null (sin límite); el que falta hereda lo declarado. Sustituye el cambio anterior entero y alcanza a todos los clientes del plan en 30 s como mucho.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido | Descripción                                                               |
| -------- | -------- | --------- | ------------------------------------------------------------------------- |
| `limits` | `object` | Sí        | Cada límite con su número (null lo quita) y los ajustes propios de la app |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`, `before`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"limits":{}}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Devuelve un plan a lo declarado {#delete-plans-app-plan}

`DELETE /plans/{app}/{plan}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`, `before`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Licencias de un cliente {#get-t-tenantid-licenses}

`GET /t/{tenantId}/licenses`

**Acceso:** pública, sin credenciales.

Las suyas, con el plan y los límites efectivos. Con una key, un miembro o un token del cliente.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].app`, `results[].plan`, `results[].status`, `results[].limits`, `results[].unlimited`, `results[].expiresAt`, `results[].graceUntil`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/t/<tenantId>/licenses" \
  -H "X-Parse-Application-Id: miapp"
```
