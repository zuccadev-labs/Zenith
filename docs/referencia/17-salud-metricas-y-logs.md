---
title: "Salud, métricas y logs (API)"
sidebar_label: "Salud, métricas y logs"
description: "Sondas de salud y disponibilidad, versión, métricas de Prometheus y el log del motor."
tipo: referencia
sidebar_position: 17
generado: zen generate docs
---

# Salud, métricas y logs

Sondas de salud y disponibilidad, versión, métricas de Prometheus y el log del motor.

| Operación                                         | Ruta                   | Acceso  |
| ------------------------------------------------- | ---------------------- | ------- |
| [Sonda de vida](#get-health)                      | `GET /health`          | Pública |
| [Métricas para Prometheus](#get-metrics)          | `GET /metrics`         | Master  |
| [Sonda de disponibilidad](#get-ready)             | `GET /ready`           | Pública |
| [Log del servidor, como en Parse](#get-scriptlog) | `GET /scriptlog`       | Master  |
| [Versión del servicio](#get-version)              | `GET /version`         | Pública |
| [Últimas entradas del log](#get-zen-logs)         | `GET /zen/logs`        | Master  |
| [Log del motor en directo](#get-zen-logs-stream)  | `GET /zen/logs/stream` | Master  |

## Sonda de vida {#get-health}

`GET /health`

**Acceso:** pública, sin credenciales.

Sonda de vida (liveness)

**Respuestas**

- `200`: correcto. Campos: `status`, `uptime`, `timestamp`, `metrics`, `metrics.counters`, `metrics.gauges`, `metrics.histograms`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/health" \
  -H "X-Parse-Application-Id: miapp"
```

## Métricas para Prometheus {#get-metrics}

`GET /metrics`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. `text/plain`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/metrics" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Sonda de disponibilidad {#get-ready}

`GET /ready`

**Acceso:** pública, sin credenciales.

Sonda de disponibilidad (readiness)

**Respuestas**

- `200`: correcto. Campos: `status`, `checks`.
- `503`: Service Unavailable. Campos: `status`, `checks`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/ready" \
  -H "X-Parse-Application-Id: miapp"
```

## Log del servidor, como en Parse {#get-scriptlog}

`GET /scriptlog`

**Acceso:** master key.

Un array de `{ level, message, timestamp }`. level es el nivel mínimo. search es de Zenith.

**Parámetros**

| Nombre   | En       | Tipo                                     | Requerido | Descripción            |
| -------- | -------- | ---------------------------------------- | --------- | ---------------------- |
| `level`  | consulta | `"debug" \| "info" \| "warn" \| "error"` | No        | Por defecto: `"info"`. |
| `from`   | consulta | `string (date-time)`                     | No        |                        |
| `until`  | consulta | `string (date-time)`                     | No        |                        |
| `size`   | consulta | `integer`                                | No        | Por defecto: `100`.    |
| `order`  | consulta | `"desc" \| "asc"`                        | No        | Por defecto: `"desc"`. |
| `search` | consulta | `string`                                 | No        |                        |

**Respuestas**

- `200`: correcto. Lista de `level`, `message`, `timestamp`, `service`, `host`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/scriptlog" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Versión del servicio {#get-version}

`GET /version`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto. Campos: `name`, `version`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/version" \
  -H "X-Parse-Application-Id: miapp"
```

## Últimas entradas del log {#get-zen-logs}

`GET /zen/logs`

**Acceso:** master key.

Lo que escriben el motor y Cloud Code. En memoria y de este proceso, o de todas las réplicas con logs.store.

**Parámetros**

| Nombre    | En       | Tipo                                     | Requerido |
| --------- | -------- | ---------------------------------------- | --------- |
| `level`   | consulta | `"debug" \| "info" \| "warn" \| "error"` | No        |
| `service` | consulta | `string`                                 | No        |
| `since`   | consulta | `string (date-time)`                     | No        |
| `until`   | consulta | `string (date-time)`                     | No        |
| `search`  | consulta | `string`                                 | No        |
| `limit`   | consulta | `integer`                                | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].seq`, `results[].level`, `results[].message`, `results[].timestamp`, `results[].service`, `results[].host`, `results[].args`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/logs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Log del motor en directo {#get-zen-logs-stream}

`GET /zen/logs/stream`

**Acceso:** master key.

Log del motor en directo (SSE)

Primero las entradas guardadas que cumplen el filtro y luego cada entrada nueva.

**Parámetros**

| Nombre    | En       | Tipo                                     | Requerido |
| --------- | -------- | ---------------------------------------- | --------- |
| `level`   | consulta | `"debug" \| "info" \| "warn" \| "error"` | No        |
| `service` | consulta | `string`                                 | No        |
| `limit`   | consulta | `integer`                                | No        |

**Respuestas**

- `200`: correcto. `text/event-stream`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/logs/stream" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
