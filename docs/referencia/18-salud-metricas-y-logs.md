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

| Operación                                           | Ruta                   | Acceso  |
| --------------------------------------------------- | ---------------------- | ------- |
| [Sonda de vida](#get-health)                        | `GET /health`          | Pública |
| [Métricas para Prometheus](#get-metrics)            | `GET /metrics`         | Master  |
| [Sonda de disponibilidad](#get-ready)               | `GET /ready`           | Pública |
| [Versión del servicio](#get-version)                | `GET /version`         | Pública |
| [Últimas entradas del log del motor](#get-zen-logs) | `GET /zen/logs`        | Master  |
| [Log del motor en directo](#get-zen-logs-stream)    | `GET /zen/logs/stream` | Master  |

## Sonda de vida {#get-health}

`GET /health`

**Acceso:** pública, sin credenciales.

Sonda de vida (liveness)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/health" \
  -H "X-Parse-Application-Id: miapp"
```

## Métricas para Prometheus {#get-metrics}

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

## Sonda de disponibilidad {#get-ready}

`GET /ready`

**Acceso:** pública, sin credenciales.

Sonda de disponibilidad (readiness)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/ready" \
  -H "X-Parse-Application-Id: miapp"
```

## Versión del servicio {#get-version}

`GET /version`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/version" \
  -H "X-Parse-Application-Id: miapp"
```

## Últimas entradas del log del motor {#get-zen-logs}

`GET /zen/logs`

**Acceso:** master key.

El log estructurado de este proceso, en memoria.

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
