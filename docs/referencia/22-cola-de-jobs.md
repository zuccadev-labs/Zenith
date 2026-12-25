---
title: "Cola de jobs (API)"
sidebar_label: "Cola de jobs"
description: "Encolar jobs, listarlos por estado y reintentar los fallidos."
tipo: referencia
sidebar_position: 22
generado: zen generate docs
---

# Cola de jobs

Encolar jobs, listarlos por estado y reintentar los fallidos.

| Operación                                                           | Ruta                             | Acceso |
| ------------------------------------------------------------------- | -------------------------------- | ------ |
| [Encola un trabajo en segundo plano](#post-queue-enqueue)           | `POST /queue/enqueue`            | Master |
| [Lista los trabajos de la cola](#get-queue-jobs)                    | `GET /queue/jobs`                | Master |
| [Vuelve a encolar un trabajo fallido](#post-queue-jobs-jobid-retry) | `POST /queue/jobs/{jobId}/retry` | Master |

## Encola un trabajo en segundo plano {#post-queue-enqueue}

`POST /queue/enqueue`

**Acceso:** master key.

Cuerpo: `{ type, data, priority?, maxAttempts?, delayMs?, idempotencyKey? }`.

**Cuerpo** (`application/json`)

| Nombre           | Tipo      | Requerido |
| ---------------- | --------- | --------- |
| `type`           | `string`  | Sí        |
| `data`           |           | No        |
| `priority`       | `integer` | No        |
| `maxAttempts`    | `integer` | No        |
| `delayMs`        | `integer` | No        |
| `idempotencyKey` | `string`  | No        |

**Respuestas**

- `201`: creado. Campos: `objectId`, `jobId`, `type`, `data`, `status`, `priority`, `attempts`, `maxAttempts`, `nextAttemptAt`, `leaseUntil`, `idempotencyKey`, `lastError`, `result`, `finishedAt`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/queue/enqueue" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"type":"<type>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los trabajos de la cola {#get-queue-jobs}

`GET /queue/jobs`

**Acceso:** master key.

Filtro opcional ?status=pending|running|completed|failed.

**Respuestas**

- `200`: correcto. Campos: `jobs`, `jobs[].objectId`, `jobs[].jobId`, `jobs[].type`, `jobs[].data`, `jobs[].status`, `jobs[].priority`, `jobs[].attempts`, `jobs[].maxAttempts`, `jobs[].nextAttemptAt`, `jobs[].leaseUntil`, `jobs[].idempotencyKey`, `jobs[].lastError`, `jobs[].result`, `jobs[].finishedAt`, `jobs[].createdAt`, `jobs[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/queue/jobs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Vuelve a encolar un trabajo fallido {#post-queue-jobs-jobid-retry}

`POST /queue/jobs/{jobId}/retry`

**Acceso:** master key.

Lo saca de la cola de fallidos (dead-letter).

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `jobId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `jobId`, `type`, `data`, `status`, `priority`, `attempts`, `maxAttempts`, `nextAttemptAt`, `leaseUntil`, `idempotencyKey`, `lastError`, `result`, `finishedAt`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/queue/jobs/<jobId>/retry" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
