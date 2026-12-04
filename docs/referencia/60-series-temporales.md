---
title: "Series temporales (API)"
sidebar_label: "Series temporales"
description: "Escribir y consultar puntos, y la API de datasource de Grafana."
tipo: referencia
sidebar_position: 60
generado: zen generate docs
---

# Series temporales

Escribir y consultar puntos, y la API de datasource de Grafana.

:::note
Pieza opcional: estas rutas se montan con `features.timeseries: true` en `zen.config.ts`.
:::

| Operación                                                        | Ruta                       | Acceso |
| ---------------------------------------------------------------- | -------------------------- | ------ |
| [Fuente de datos para Grafana](#post-timeseries-grafana)         | `POST /timeseries/grafana` | Master |
| [Consulta series temporales](#post-timeseries-query)             | `POST /timeseries/query`   | Master |
| [Escribe un punto de una serie temporal](#post-timeseries-write) | `POST /timeseries/write`   | Master |

## Fuente de datos para Grafana {#post-timeseries-grafana}

`POST /timeseries/grafana`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/timeseries/grafana" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Consulta series temporales {#post-timeseries-query}

`POST /timeseries/query`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/timeseries/query" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Escribe un punto de una serie temporal {#post-timeseries-write}

`POST /timeseries/write`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/timeseries/write" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
