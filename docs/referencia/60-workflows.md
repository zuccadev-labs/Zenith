---
title: "Workflows (API)"
sidebar_label: "Workflows"
description: "Definir workflows y lanzarlos a mano."
tipo: referencia
sidebar_position: 60
generado: zen generate docs
---

# Workflows

Definir workflows y lanzarlos a mano.

:::note
Pieza opcional: estas rutas se montan con `features.workflow: true` en `zen.config.ts`.
:::

| Operación                                                                            | Ruta                                                    | Acceso  |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------- | ------- |
| [Dispara un workflow por HTTP](#post-workflow-hooks-path)                            | `POST /workflow-hooks/{path}`                           | Pública |
| [Lista los workflows](#get-workflows)                                                | `GET /workflows`                                        | Master  |
| [Define un workflow](#post-workflows)                                                | `POST /workflows`                                       | Master  |
| [Lee un workflow](#get-workflows-name)                                               | `GET /workflows/{name}`                                 | Master  |
| [Cambia un workflow](#put-workflows-name)                                            | `PUT /workflows/{name}`                                 | Master  |
| [Borra un workflow](#delete-workflows-name)                                          | `DELETE /workflows/{name}`                              | Master  |
| [Lanza un workflow a mano](#post-workflows-name-execute)                             | `POST /workflows/{name}/execute`                        | Master  |
| [Historial de un workflow](#get-workflows-name-executions)                           | `GET /workflows/{name}/executions`                      | Master  |
| [Lee una ejecución](#get-workflows-name-executions-executionid)                      | `GET /workflows/{name}/executions/{executionId}`        | Master  |
| [Reintenta una ejecución fallida](#post-workflows-name-executions-executionid-retry) | `POST /workflows/{name}/executions/{executionId}/retry` | Master  |
| [Cambia el token de un disparador http](#post-workflows-name-rotate-token)           | `POST /workflows/{name}/rotate-token`                   | Master  |

## Dispara un workflow por HTTP {#post-workflow-hooks-path}

`POST /workflow-hooks/{path}`

**Acceso:** pública, sin credenciales.

Con el token del workflow en la cabecera Zen-Workflow-Token; sin él, 403 (119). El cuerpo, un objeto JSON, es su entrada. Con Idempotency-Key, dos llamadas con la misma clave son una ejecución. Responde 202 `{ executionId }`.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `path` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

La entrada del workflow.

**Respuestas**

- `202`: aceptado. Campos: `executionId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/workflow-hooks/<path>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista los workflows {#get-workflows}

`GET /workflows`

**Acceso:** master key.

`{ results }`, por nombre. El token de un disparador http no sale.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].description`, `results[].trigger`, `results[].trigger.type`, `results[].trigger.eventName`, `results[].trigger.schedule`, `results[].trigger.timezone`, `results[].trigger.path`, `results[].actions`, `results[].actions[].type`, `results[].actions[].config`, `results[].actions[].config.function`, `results[].actions[].config.params`, `results[].actions[].config.url`, `results[].actions[].config.method`, `results[].actions[].config.headers`, `results[].actions[].config.body`, `results[].actions[].config.payload`, `results[].actions[].config.className`, `results[].actions[].config.data`, `results[].actions[].when`, `results[].actions[].continueOnError`, `results[].enabled`, `results[].retry`, `results[].retry.maxAttempts`, `results[].url`, `results[].nextRunAt`, `results[].createdAt`, `results[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/workflows" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Define un workflow {#post-workflows}

`POST /workflows`

**Acceso:** master key.

Cuerpo: `{ name, trigger, actions, description?, enabled?, retry?: { maxAttempts } }`. Si ya existe uno con ese nombre, lo cambia. Con un disparador http responde además su token, una sola vez.

**Cuerpo** (`application/json`)

| Nombre                       | Tipo                                                         | Requerido | Descripción                                                                      |
| ---------------------------- | ------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------- |
| `name`                       | `string`                                                     | Sí        |                                                                                  |
| `description`                | `string`                                                     | No        |                                                                                  |
| `trigger`                    | `object`                                                     | Sí        |                                                                                  |
| `trigger.type`               | `"event" \| "schedule" \| "http" \| "manual"`                | Sí        |                                                                                  |
| `trigger.eventName`          | `string`                                                     | No        |                                                                                  |
| `trigger.schedule`           | `string`                                                     | No        |                                                                                  |
| `trigger.timezone`           | `string`                                                     | No        |                                                                                  |
| `trigger.path`               | `string`                                                     | No        |                                                                                  |
| `actions`                    | `object[]`                                                   | Sí        |                                                                                  |
| `actions[].type`             | `"cloud-function" \| "http" \| "db-write" \| "send-webhook"` | Sí        |                                                                                  |
| `actions[].config`           | `object`                                                     | No        | Lo que pide cada tipo                                                            |
| `actions[].config.function`  | `string`                                                     | No        |                                                                                  |
| `actions[].config.params`    | `object`                                                     | No        |                                                                                  |
| `actions[].config.url`       | `string`                                                     | No        |                                                                                  |
| `actions[].config.method`    | `string`                                                     | No        |                                                                                  |
| `actions[].config.headers`   | `object`                                                     | No        |                                                                                  |
| `actions[].config.body`      |                                                              | No        |                                                                                  |
| `actions[].config.payload`   | `object`                                                     | No        |                                                                                  |
| `actions[].config.className` | `string`                                                     | No        |                                                                                  |
| `actions[].config.data`      | `object`                                                     | No        |                                                                                  |
| `actions[].when`             | `object`                                                     | No        | Condiciones sobre `{ input, results }`, como las de las reglas de automatización |
| `actions[].continueOnError`  | `boolean`                                                    | No        |                                                                                  |
| `enabled`                    | `boolean`                                                    | No        |                                                                                  |
| `retry`                      | `object`                                                     | No        |                                                                                  |
| `retry.maxAttempts`          | `integer`                                                    | No        |                                                                                  |
| `token`                      | `string`                                                     | No        | Disparador http: un token tuyo                                                   |

**Respuestas**

- `201`: creado. Campos: `defined`, `objectId`, `name`, `description`, `trigger`, `trigger.type`, `trigger.eventName`, `trigger.schedule`, `trigger.timezone`, `trigger.path`, `actions`, `actions[].type`, `actions[].config`, `actions[].config.function`, `actions[].config.params`, `actions[].config.url`, `actions[].config.method`, `actions[].config.headers`, `actions[].config.body`, `actions[].config.payload`, `actions[].config.className`, `actions[].config.data`, `actions[].when`, `actions[].continueOnError`, `enabled`, `retry`, `retry.maxAttempts`, `url`, `nextRunAt`, `createdAt`, `updatedAt`, `token`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/workflows" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","trigger":{"type":"event"},"actions":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un workflow {#get-workflows-name}

`GET /workflows/{name}`

**Acceso:** master key.

Con nextRunAt, si tiene horario.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `trigger`, `trigger.type`, `trigger.eventName`, `trigger.schedule`, `trigger.timezone`, `trigger.path`, `actions`, `actions[].type`, `actions[].config`, `actions[].config.function`, `actions[].config.params`, `actions[].config.url`, `actions[].config.method`, `actions[].config.headers`, `actions[].config.body`, `actions[].config.payload`, `actions[].config.className`, `actions[].config.data`, `actions[].when`, `actions[].continueOnError`, `enabled`, `retry`, `retry.maxAttempts`, `url`, `nextRunAt`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/workflows/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia un workflow {#put-workflows-name}

`PUT /workflows/{name}`

**Acceso:** master key.

Solo los campos que llegan; enabled: false lo apaga. Las ejecuciones en curso siguen con los pasos que tenían.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre                       | Tipo                                                         | Requerido | Descripción                                                                      |
| ---------------------------- | ------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------- |
| `description`                | `string`                                                     | No        |                                                                                  |
| `trigger`                    | `object`                                                     | No        |                                                                                  |
| `trigger.type`               | `"event" \| "schedule" \| "http" \| "manual"`                | Sí        |                                                                                  |
| `trigger.eventName`          | `string`                                                     | No        |                                                                                  |
| `trigger.schedule`           | `string`                                                     | No        |                                                                                  |
| `trigger.timezone`           | `string`                                                     | No        |                                                                                  |
| `trigger.path`               | `string`                                                     | No        |                                                                                  |
| `actions`                    | `object[]`                                                   | No        |                                                                                  |
| `actions[].type`             | `"cloud-function" \| "http" \| "db-write" \| "send-webhook"` | Sí        |                                                                                  |
| `actions[].config`           | `object`                                                     | No        | Lo que pide cada tipo                                                            |
| `actions[].config.function`  | `string`                                                     | No        |                                                                                  |
| `actions[].config.params`    | `object`                                                     | No        |                                                                                  |
| `actions[].config.url`       | `string`                                                     | No        |                                                                                  |
| `actions[].config.method`    | `string`                                                     | No        |                                                                                  |
| `actions[].config.headers`   | `object`                                                     | No        |                                                                                  |
| `actions[].config.body`      |                                                              | No        |                                                                                  |
| `actions[].config.payload`   | `object`                                                     | No        |                                                                                  |
| `actions[].config.className` | `string`                                                     | No        |                                                                                  |
| `actions[].config.data`      | `object`                                                     | No        |                                                                                  |
| `actions[].when`             | `object`                                                     | No        | Condiciones sobre `{ input, results }`, como las de las reglas de automatización |
| `actions[].continueOnError`  | `boolean`                                                    | No        |                                                                                  |
| `enabled`                    | `boolean`                                                    | No        |                                                                                  |
| `retry`                      | `object`                                                     | No        |                                                                                  |
| `retry.maxAttempts`          | `integer`                                                    | No        |                                                                                  |
| `token`                      | `string`                                                     | No        | Disparador http: un token tuyo                                                   |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `trigger`, `trigger.type`, `trigger.eventName`, `trigger.schedule`, `trigger.timezone`, `trigger.path`, `actions`, `actions[].type`, `actions[].config`, `actions[].config.function`, `actions[].config.params`, `actions[].config.url`, `actions[].config.method`, `actions[].config.headers`, `actions[].config.body`, `actions[].config.payload`, `actions[].config.className`, `actions[].config.data`, `actions[].when`, `actions[].continueOnError`, `enabled`, `retry`, `retry.maxAttempts`, `url`, `nextRunAt`, `createdAt`, `updatedAt`, `token`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/workflows/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un workflow {#delete-workflows-name}

`DELETE /workflows/{name}`

**Acceso:** master key.

Su historial se queda hasta que caduca.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/workflows/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lanza un workflow a mano {#post-workflows-name-execute}

`POST /workflows/{name}/execute`

**Acceso:** master key.

El cuerpo es su entrada. Responde la ejecución tras su primer intento: si falla y le quedan, status sigue en pending.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

La entrada del workflow.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `workflow`, `trigger`, `trigger.type`, `trigger.event`, `trigger.scheduledFor`, `input`, `status`, `results`, `results[].action`, `results[].skipped`, `results[].result`, `results[].status`, `results[].id`, `results[].error`, `attempts`, `maxAttempts`, `error`, `nextAttemptAt`, `startedAt`, `completedAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/workflows/<name>/execute" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Historial de un workflow {#get-workflows-name-executions}

`GET /workflows/{name}/executions`

**Acceso:** master key.

`{ results, count }`, de la más nueva a la más antigua. Filtro status (pending, succeeded, failed); limit y skip.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].workflow`, `results[].trigger`, `results[].trigger.type`, `results[].trigger.event`, `results[].trigger.scheduledFor`, `results[].input`, `results[].status`, `results[].results`, `results[].results[].action`, `results[].results[].skipped`, `results[].results[].result`, `results[].results[].status`, `results[].results[].id`, `results[].results[].error`, `results[].attempts`, `results[].maxAttempts`, `results[].error`, `results[].nextAttemptAt`, `results[].startedAt`, `results[].completedAt`, `results[].createdAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/workflows/<name>/executions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee una ejecución {#get-workflows-name-executions-executionid}

`GET /workflows/{name}/executions/{executionId}`

**Acceso:** master key.

Con el resultado de cada paso.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido |
| ------------- | ---- | -------- | --------- |
| `name`        | ruta | `string` | Sí        |
| `executionId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `workflow`, `trigger`, `trigger.type`, `trigger.event`, `trigger.scheduledFor`, `input`, `status`, `results`, `results[].action`, `results[].skipped`, `results[].result`, `results[].status`, `results[].id`, `results[].error`, `attempts`, `maxAttempts`, `error`, `nextAttemptAt`, `startedAt`, `completedAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/workflows/<name>/executions/<executionId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Reintenta una ejecución fallida {#post-workflows-name-executions-executionid-retry}

`POST /workflows/{name}/executions/{executionId}/retry`

**Acceso:** master key.

Desde el paso que falló.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido |
| ------------- | ---- | -------- | --------- |
| `name`        | ruta | `string` | Sí        |
| `executionId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `workflow`, `trigger`, `trigger.type`, `trigger.event`, `trigger.scheduledFor`, `input`, `status`, `results`, `results[].action`, `results[].skipped`, `results[].result`, `results[].status`, `results[].id`, `results[].error`, `attempts`, `maxAttempts`, `error`, `nextAttemptAt`, `startedAt`, `completedAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/workflows/<name>/executions/<executionId>/retry" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia el token de un disparador http {#post-workflows-name-rotate-token}

`POST /workflows/{name}/rotate-token`

**Acceso:** master key.

Responde `{ token }`, una sola vez. El anterior deja de valer.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `token`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/workflows/<name>/rotate-token" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
