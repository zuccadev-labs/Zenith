---
title: "Automatizaciones (API)"
sidebar_label: "Automatizaciones"
description: "Reglas IF-THEN, sus acciones, sus pruebas y su historial."
tipo: referencia
sidebar_position: 42
generado: zen generate docs
---

# Automatizaciones

Reglas IF-THEN, sus acciones, sus pruebas y su historial.

| Operación                                                                         | Ruta                                           | Acceso |
| --------------------------------------------------------------------------------- | ---------------------------------------------- | ------ |
| [Lista las acciones disponibles](#get-zen-automation-actions)                     | `GET /zen/automation/actions`                  | Master |
| [Lista las reglas de automatización](#get-zen-automation-rules)                   | `GET /zen/automation/rules`                    | Master |
| [Crea una regla IF-THEN](#post-zen-automation-rules)                              | `POST /zen/automation/rules`                   | Master |
| [Lee una regla](#get-zen-automation-rules-objectid)                               | `GET /zen/automation/rules/{objectId}`         | Master |
| [Actualiza una regla](#put-zen-automation-rules-objectid)                         | `PUT /zen/automation/rules/{objectId}`         | Master |
| [Borra una regla](#delete-zen-automation-rules-objectid)                          | `DELETE /zen/automation/rules/{objectId}`      | Master |
| [Historial de ejecuciones de una regla](#get-zen-automation-rules-objectid-logs)  | `GET /zen/automation/rules/{objectId}/logs`    | Master |
| [Prueba una regla con datos de muestra](#post-zen-automation-rules-objectid-test) | `POST /zen/automation/rules/{objectId}/test`   | Master |
| [Activa o desactiva una regla](#post-zen-automation-rules-objectid-toggle)        | `POST /zen/automation/rules/{objectId}/toggle` | Master |

## Lista las acciones disponibles {#get-zen-automation-actions}

`GET /zen/automation/actions`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `actions`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/automation/actions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista las reglas de automatización {#get-zen-automation-rules}

`GET /zen/automation/rules`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].description`, `results[].isActive`, `results[].runCount`, `results[].errorCount`, `results[].lastRunAt`, `results[].lastError`, `results[].createdBy`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].trigger`, `results[].trigger.event`, `results[].trigger.className`, `results[].trigger.conditions`, `results[].actions`, `results[].actions[].type`, `results[].actions[].params`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/automation/rules" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea una regla IF-THEN {#post-zen-automation-rules}

`POST /zen/automation/rules`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre               | Tipo       | Requerido | Descripción                                                                 |
| -------------------- | ---------- | --------- | --------------------------------------------------------------------------- |
| `name`               | `string`   | Sí        |                                                                             |
| `description`        | `string`   | No        |                                                                             |
| `isActive`           | `boolean`  | No        |                                                                             |
| `trigger`            | `object`   | Sí        |                                                                             |
| `trigger.event`      | `string`   | Sí        | El evento que la dispara: Contact.created                                   |
| `trigger.className`  | `string`   | No        |                                                                             |
| `trigger.conditions` | `object`   | No        | Un grupo `{ and: [...] }` u `{ or: [...] }` de `{ field, operator, value }` |
| `actions`            | `object[]` | Sí        | Los pasos, en orden                                                         |
| `actions[].type`     | `string`   | Sí        |                                                                             |
| `actions[].params`   | `object`   | No        |                                                                             |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `description`, `isActive`, `runCount`, `errorCount`, `lastRunAt`, `lastError`, `createdBy`, `createdAt`, `updatedAt`, `ACL`, `trigger`, `trigger.event`, `trigger.className`, `trigger.conditions`, `actions`, `actions[].type`, `actions[].params`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/automation/rules" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","trigger":{"event":"<event>"},"actions":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee una regla {#get-zen-automation-rules-objectid}

`GET /zen/automation/rules/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `isActive`, `runCount`, `errorCount`, `lastRunAt`, `lastError`, `createdBy`, `createdAt`, `updatedAt`, `ACL`, `trigger`, `trigger.event`, `trigger.className`, `trigger.conditions`, `actions`, `actions[].type`, `actions[].params`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/automation/rules/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza una regla {#put-zen-automation-rules-objectid}

`PUT /zen/automation/rules/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre               | Tipo       | Requerido | Descripción                                                                 |
| -------------------- | ---------- | --------- | --------------------------------------------------------------------------- |
| `name`               | `string`   | No        |                                                                             |
| `description`        | `string`   | No        |                                                                             |
| `isActive`           | `boolean`  | No        |                                                                             |
| `trigger`            | `object`   | No        |                                                                             |
| `trigger.event`      | `string`   | Sí        | El evento que la dispara: Contact.created                                   |
| `trigger.className`  | `string`   | No        |                                                                             |
| `trigger.conditions` | `object`   | No        | Un grupo `{ and: [...] }` u `{ or: [...] }` de `{ field, operator, value }` |
| `actions`            | `object[]` | No        | Los pasos, en orden                                                         |
| `actions[].type`     | `string`   | Sí        |                                                                             |
| `actions[].params`   | `object`   | No        |                                                                             |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `isActive`, `runCount`, `errorCount`, `lastRunAt`, `lastError`, `createdBy`, `createdAt`, `updatedAt`, `ACL`, `trigger`, `trigger.event`, `trigger.className`, `trigger.conditions`, `actions`, `actions[].type`, `actions[].params`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/automation/rules/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra una regla {#delete-zen-automation-rules-objectid}

`DELETE /zen/automation/rules/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/automation/rules/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Historial de ejecuciones de una regla {#get-zen-automation-rules-objectid-logs}

`GET /zen/automation/rules/{objectId}/logs`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].ruleId`, `results[].triggerEvent`, `results[].recordId`, `results[].actionsRun`, `results[].durationMs`, `results[].error`, `results[].attempts`, `results[].nextAttemptAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].status`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/automation/rules/xWMyZ4YYGX/logs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Prueba una regla con datos de muestra {#post-zen-automation-rules-objectid-test}

`POST /zen/automation/rules/{objectId}/test`

**Acceso:** master key.

El cuerpo hace de registro. No evalúa las condiciones y ejecuta de verdad las acciones: escribe, avisa y llama a webhooks.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

El registro de muestra: sus campos.

**Respuestas**

- `200`: correcto. Campos: `log`, `log.objectId`, `log.ruleId`, `log.triggerEvent`, `log.recordId`, `log.actionsRun`, `log.durationMs`, `log.error`, `log.attempts`, `log.nextAttemptAt`, `log.createdAt`, `log.updatedAt`, `log.ACL`, `log.status`, `message`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/automation/rules/xWMyZ4YYGX/test" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Activa o desactiva una regla {#post-zen-automation-rules-objectid-toggle}

`POST /zen/automation/rules/{objectId}/toggle`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `isActive`, `runCount`, `errorCount`, `lastRunAt`, `lastError`, `createdBy`, `createdAt`, `updatedAt`, `ACL`, `trigger`, `trigger.event`, `trigger.className`, `trigger.conditions`, `actions`, `actions[].type`, `actions[].params`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/automation/rules/xWMyZ4YYGX/toggle" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
