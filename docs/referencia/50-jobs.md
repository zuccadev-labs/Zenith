---
title: "Jobs (API)"
sidebar_label: "Jobs"
description: "Los horarios de los jobs, lanzarlos ya y sus ejecuciones."
tipo: referencia
sidebar_position: 50
generado: zen generate docs
---

# Jobs

Los horarios de los jobs, lanzarlos ya y sus ejecuciones.

| Operación                                                                        | Ruta                                     | Acceso |
| -------------------------------------------------------------------------------- | ---------------------------------------- | ------ |
| [Lista los horarios de jobs](#get-cloud-code-jobs)                               | `GET /cloud_code/jobs`                   | Master |
| [Programa un job](#post-cloud-code-jobs)                                         | `POST /cloud_code/jobs`                  | Master |
| [Cambia un horario guardado](#put-cloud-code-jobs-objectid)                      | `PUT /cloud_code/jobs/{objectId}`        | Master |
| [Borra un horario guardado](#delete-cloud-code-jobs-objectid)                    | `DELETE /cloud_code/jobs/{objectId}`     | Master |
| [Lanza ya el job de un horario](#post-cloud-code-jobs-objectid-run)              | `POST /cloud_code/jobs/{objectId}/run`   | Master |
| [Lista los jobs desplegados y los que tienen horario](#get-cloud-code-jobs-data) | `GET /cloud_code/jobs/data`              | Master |
| [Lista las ejecuciones de los jobs](#get-cloud-code-jobs-status)                 | `GET /cloud_code/jobs/status`            | Master |
| [Lee una ejecución de un job](#get-cloud-code-jobs-status-objectid)              | `GET /cloud_code/jobs/status/{objectId}` | Master |

## Lista los horarios de jobs {#get-cloud-code-jobs}

`GET /cloud_code/jobs`

**Acceso:** master key.

Los guardados (source: api) y los que declara Cloud Code (source: code, de solo lectura), con su próxima ejecución y la última.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].jobName`, `results[].description`, `results[].params`, `results[].startAfter`, `results[].repeatMinutes`, `results[].daysOfWeek`, `results[].timeOfDay`, `results[].cron`, `results[].timezone`, `results[].source`, `results[].schedule`, `results[].enabled`, `results[].nextRunAt`, `results[].lastRunAt`, `results[].lastError`, `results[].createdAt`, `results[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/cloud_code/jobs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Programa un job {#post-cloud-code-jobs}

`POST /cloud_code/jobs`

**Acceso:** master key.

Cuerpo: `{ job_schedule: { jobName, description?, params?, startAfter?, repeatMinutes?, daysOfWeek?, timeOfDay?, cron?, timezone?, enabled? } }`. Con cron, a esas horas (en timezone, UTC por defecto). Si no, desde startAfter (ahora por defecto): una vez, o cada repeatMinutes, solo los días de daysOfWeek (siete marcas, domingo primero) y desde la hora UTC de timeOfDay.

**Cuerpo** (`application/json`)

| Nombre                       | Tipo                 | Requerido | Descripción                                 |
| ---------------------------- | -------------------- | --------- | ------------------------------------------- |
| `job_schedule`               | `object`             | No        | También valen sus campos sin envolver       |
| `job_schedule.jobName`       | `string`             | Sí        |                                             |
| `job_schedule.description`   | `string`             | No        |                                             |
| `job_schedule.startAfter`    | `string (date-time)` | No        |                                             |
| `job_schedule.cron`          | `string \| null`     | No        |                                             |
| `job_schedule.timezone`      | `string \| null`     | No        |                                             |
| `job_schedule.timeOfDay`     | `string \| null`     | No        |                                             |
| `job_schedule.enabled`       | `boolean`            | No        |                                             |
| `job_schedule.params`        | `object`             | No        |                                             |
| `job_schedule.repeatMinutes` | `integer \| null`    | No        |                                             |
| `job_schedule.daysOfWeek`    | `array \| null`      | No        | Siete marcas (0 o 1), la primera el domingo |

**Respuestas**

- `201`: creado. Campos: `objectId`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/cloud_code/jobs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia un horario guardado {#put-cloud-code-jobs-objectid}

`PUT /cloud_code/jobs/{objectId}`

**Acceso:** master key.

Cuerpo: `{ job_schedule: { jobName, description?, params?, startAfter?, repeatMinutes?, daysOfWeek?, timeOfDay?, cron?, timezone?, enabled? } }`. Cambia solo los campos que llegan; null quita uno opcional y enabled: false lo pausa. Un horario de Cloud Code responde 119.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre                       | Tipo                 | Requerido | Descripción                                 |
| ---------------------------- | -------------------- | --------- | ------------------------------------------- |
| `job_schedule`               | `object`             | No        |                                             |
| `job_schedule.jobName`       | `string`             | No        |                                             |
| `job_schedule.description`   | `string`             | No        |                                             |
| `job_schedule.startAfter`    | `string (date-time)` | No        |                                             |
| `job_schedule.cron`          | `string \| null`     | No        |                                             |
| `job_schedule.timezone`      | `string \| null`     | No        |                                             |
| `job_schedule.timeOfDay`     | `string \| null`     | No        |                                             |
| `job_schedule.enabled`       | `boolean`            | No        |                                             |
| `job_schedule.params`        | `object`             | No        |                                             |
| `job_schedule.repeatMinutes` | `integer \| null`    | No        |                                             |
| `job_schedule.daysOfWeek`    | `array \| null`      | No        | Siete marcas (0 o 1), la primera el domingo |

**Respuestas**

- `200`: correcto. Campos: `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/cloud_code/jobs/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un horario guardado {#delete-cloud-code-jobs-objectid}

`DELETE /cloud_code/jobs/{objectId}`

**Acceso:** master key.

La ejecución en curso, si la hay, acaba. Un horario de Cloud Code responde 119.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/cloud_code/jobs/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lanza ya el job de un horario {#post-cloud-code-jobs-objectid-run}

`POST /cloud_code/jobs/{objectId}/run`

**Acceso:** master key.

Con los params del horario, sin mover su próxima ejecución. Responde `{ jobStatusId }`. Un horario por cliente (tenant) no se lanza así: 142.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `jobStatusId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/cloud_code/jobs/xWMyZ4YYGX/run" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los jobs desplegados y los que tienen horario {#get-cloud-code-jobs-data}

`GET /cloud_code/jobs/data`

**Acceso:** master key.

Como en Parse Server: `{ in_use, jobs }`.

**Respuestas**

- `200`: correcto. Campos: `in_use`, `jobs`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/cloud_code/jobs/data" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista las ejecuciones de los jobs {#get-cloud-code-jobs-status}

`GET /cloud_code/jobs/status`

**Acceso:** master key.

De la más nueva a la más antigua. Filtros: jobName, status (running, succeeded, failed), source (api, schedule), schedule; limit (100, máximo 1000) y skip. Responde `{ results, count }`.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].jobName`, `results[].status`, `results[].source`, `results[].message`, `results[].params`, `results[].schedule`, `results[].scheduleId`, `results[].startedAt`, `results[].finishedAt`, `results[].createdAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/cloud_code/jobs/status" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee una ejecución de un job {#get-cloud-code-jobs-status-objectid}

`GET /cloud_code/jobs/status/{objectId}`

**Acceso:** master key.

Su \_JobStatus: status, params (sin secretos), message, startedAt y finishedAt.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `jobName`, `status`, `source`, `message`, `params`, `schedule`, `scheduleId`, `startedAt`, `finishedAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/cloud_code/jobs/status/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
