---
title: "Series temporales (API)"
sidebar_label: "Series temporales"
description: "Escribir y consultar puntos, y la API de datasource de Grafana."
tipo: referencia
sidebar_position: 58
generado: zen generate docs
---

# Series temporales

Escribir y consultar puntos, y la API de datasource de Grafana.

:::note
Pieza opcional: estas rutas se montan con `features.timeseries: true` en `zen.config.ts`.
:::

| Operación                                                       | Ruta                       | Acceso |
| --------------------------------------------------------------- | -------------------------- | ------ |
| [Fuente de datos para Grafana](#post-timeseries-grafana)        | `POST /timeseries/grafana` | Master |
| [Lista las métricas que tienen puntos](#get-timeseries-metrics) | `GET /timeseries/metrics`  | Master |
| [Consulta series temporales](#post-timeseries-query)            | `POST /timeseries/query`   | Master |
| [Escribe puntos de series temporales](#post-timeseries-write)   | `POST /timeseries/write`   | Master |

## Fuente de datos para Grafana {#post-timeseries-grafana}

`POST /timeseries/grafana`

**Acceso:** master key.

La consulta de las fuentes JSON de Grafana. Con `intervalMs` devuelve la media de cada intervalo, o el `aggregator` del target.

**Cuerpo** (`application/json`)

| Nombre                 | Tipo                                          | Requerido |
| ---------------------- | --------------------------------------------- | --------- |
| `range`                | `object`                                      | Sí        |
| `range.from`           | `string`                                      | No        |
| `range.to`             | `string`                                      | No        |
| `intervalMs`           | `integer`                                     | No        |
| `targets`              | `object[]`                                    | Sí        |
| `targets[].target`     | `string`                                      | No        |
| `targets[].aggregator` | `"avg" \| "sum" \| "min" \| "max" \| "count"` | No        |

**Respuestas**

- `200`: correcto. Lista de `target`, `datapoints`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/timeseries/grafana" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"targets":[],"range":{}}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista las métricas que tienen puntos {#get-timeseries-metrics}

`GET /timeseries/metrics`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `metrics`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/timeseries/metrics" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Consulta series temporales {#post-timeseries-query}

`POST /timeseries/query`

**Acceso:** master key.

Sin `aggregator`, los puntos en orden de tiempo. Con él, un valor para todo el rango, o uno por `interval` en `buckets`.

**Cuerpo** (`application/json`)

| Nombre       | Tipo                                          | Requerido | Descripción                             |
| ------------ | --------------------------------------------- | --------- | --------------------------------------- |
| `metric`     | `string`                                      | Sí        |                                         |
| `from`       | `integer`                                     | No        | Milisegundos Unix, o una fecha ISO 8601 |
| `to`         | `integer`                                     | No        | Milisegundos Unix, o una fecha ISO 8601 |
| `tags`       | `object`                                      | No        |                                         |
| `aggregator` | `"avg" \| "sum" \| "min" \| "max" \| "count"` | No        |                                         |
| `interval`   | `string`                                      | No        |                                         |
| `limit`      | `integer`                                     | No        |                                         |

**Respuestas**

- `200`: correcto. Campos: `metric`, `from`, `to`, `points`, `points[].timestamp`, `points[].value`, `points[].tags`, `truncated` o `metric`, `from`, `to`, `aggregator`, `value`, `count` o `metric`, `from`, `to`, `aggregator`, `interval`, `buckets`, `buckets[].timestamp`, `buckets[].value`, `buckets[].count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/timeseries/query" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"metric":"<metric>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Escribe puntos de series temporales {#post-timeseries-write}

`POST /timeseries/write`

**Acceso:** master key.

Un punto, o hasta 5000 en `points`. Responde cuando la base de datos los tiene.

**Cuerpo** (`application/json`)

| Nombre               | Tipo       | Requerido | Descripción                                                 |
| -------------------- | ---------- | --------- | ----------------------------------------------------------- |
| `metric`             | `string`   | No        |                                                             |
| `value`              | `number`   | No        |                                                             |
| `timestamp`          | `integer`  | No        | Milisegundos Unix, o una fecha ISO 8601; por defecto, ahora |
| `tags`               | `object`   | No        |                                                             |
| `points`             | `object[]` | No        |                                                             |
| `points[].metric`    | `string`   | No        |                                                             |
| `points[].value`     | `number`   | No        |                                                             |
| `points[].timestamp` | `integer`  | No        | Milisegundos Unix, o una fecha ISO 8601; por defecto, ahora |
| `points[].tags`      | `object`   | No        |                                                             |

**Respuestas**

- `201`: creado. Campos: `written`, `metric`, `timestamp` o `written`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/timeseries/write" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::
