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

| Operación                                            | Ruta                             | Acceso |
| ---------------------------------------------------- | -------------------------------- | ------ |
| [Enqueue a background job](#post-queue-enqueue)      | `POST /queue/enqueue`            | Master |
| [List jobs](#get-queue-jobs)                         | `GET /queue/jobs`                | Master |
| [Requeue a failed job](#post-queue-jobs-jobid-retry) | `POST /queue/jobs/{jobId}/retry` | Master |

## Enqueue a background job {#post-queue-enqueue}

`POST /queue/enqueue`

**Acceso:** master key.

Enqueue a background job: `{ type, data, priority?, maxAttempts?, delayMs?, idempotencyKey? }`

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/queue/enqueue" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## List jobs {#get-queue-jobs}

`GET /queue/jobs`

**Acceso:** master key.

List jobs (?status=pending|running|completed|failed)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/queue/jobs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Requeue a failed job {#post-queue-jobs-jobid-retry}

`POST /queue/jobs/{jobId}/retry`

**Acceso:** master key.

Requeue a failed job (dead-letter)

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `jobId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/queue/jobs/<jobId>/retry" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
