---
title: "Salud, métricas y logs (API)"
sidebar_label: "Salud, métricas y logs"
description: "Sondas de salud y disponibilidad, versión, métricas de Prometheus y el log del motor."
tipo: referencia
sidebar_position: 18
generado: zen generate docs
---

# Salud, métricas y logs

Sondas de salud y disponibilidad, versión, métricas de Prometheus y el log del motor.

| Operación                                                    | Ruta                   | Acceso  |
| ------------------------------------------------------------ | ---------------------- | ------- |
| [Liveness probe](#get-health)                                | `GET /health`          | Pública |
| [Prometheus metrics scrape endpoint](#get-metrics)           | `GET /metrics`         | Master  |
| [Readiness probe](#get-ready)                                | `GET /ready`           | Pública |
| [Service version info](#get-version)                         | `GET /version`         | Pública |
| [Last entries of the engine's structured log](#get-zen-logs) | `GET /zen/logs`        | Master  |
| [Server-sent events](#get-zen-logs-stream)                   | `GET /zen/logs/stream` | Master  |

## Liveness probe {#get-health}

`GET /health`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/health" \
  -H "X-Parse-Application-Id: miapp"
```

## Prometheus metrics scrape endpoint {#get-metrics}

`GET /metrics`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/metrics" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Readiness probe {#get-ready}

`GET /ready`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/ready" \
  -H "X-Parse-Application-Id: miapp"
```

## Service version info {#get-version}

`GET /version`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/version" \
  -H "X-Parse-Application-Id: miapp"
```

## Last entries of the engine's structured log {#get-zen-logs}

`GET /zen/logs`

**Acceso:** master key.

Last entries of the engine's structured log (this process, in memory)

**Parámetros**

| Nombre    | En       | Tipo                                     | Requerido |
| --------- | -------- | ---------------------------------------- | --------- |
| `level`   | consulta | `"debug" \| "info" \| "warn" \| "error"` | No        |
| `service` | consulta | `string`                                 | No        |
| `since`   | consulta | `string (date-time)`                     | No        |
| `limit`   | consulta | `integer`                                | No        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/logs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Server-sent events {#get-zen-logs-stream}

`GET /zen/logs/stream`

**Acceso:** master key.

Server-sent events: the matching backlog, then every new log entry

**Parámetros**

| Nombre    | En       | Tipo                                     | Requerido |
| --------- | -------- | ---------------------------------------- | --------- |
| `level`   | consulta | `"debug" \| "info" \| "warn" \| "error"` | No        |
| `service` | consulta | `string`                                 | No        |
| `limit`   | consulta | `integer`                                | No        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/logs/stream" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
