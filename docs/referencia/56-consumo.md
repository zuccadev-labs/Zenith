---
title: "Consumo (API)"
sidebar_label: "Consumo"
description: "El consumo de un mes por cliente, micro-app, credencial y operación, y el CSV para facturar."
tipo: referencia
sidebar_position: 56
generado: zen generate docs
---

# Consumo

El consumo de un mes por cliente, micro-app, credencial y operación, y el CSV para facturar.

:::note
Pieza opcional: estas rutas se montan con `features.metering: true` en `zen.config.ts`.
:::

| Operación                                                          | Ruta                      | Acceso  |
| ------------------------------------------------------------------ | ------------------------- | ------- |
| [Consumo de un mes](#get-metering-usage)                           | `GET /metering/usage`     | Usuario |
| [Consumo de un mes en CSV, para facturar](#get-metering-usage-csv) | `GET /metering/usage.csv` | Master  |

## Consumo de un mes {#get-metering-usage}

`GET /metering/usage`

**Acceso:** usuario con sesión o API key con el scope `analytics:read`.

Totales y desglose por cliente, micro-app, sujeto, operación y día. Una key de un cliente con analytics:read solo ve su cliente; el acceso master, cualquiera (tenantId).

**Parámetros**

| Nombre     | En       | Tipo     | Requerido | Descripción                                                       |
| ---------- | -------- | -------- | --------- | ----------------------------------------------------------------- |
| `month`    | consulta | `string` | No        |                                                                   |
| `tenantId` | consulta | `string` | No        |                                                                   |
| `by`       | consulta | `string` | No        | Solo estos desgloses: tenantId, microApp, subject, operation, day |

**Respuestas**

- `200`: correcto. Campos: `month`, `tenantId`, `totals`, `totals.ok`, `totals.error`, `totals.denied`, `totals.billable`, `totals.operator`, `byTenant`, `names`, `byMicroApp`, `bySubject`, `byOperation`, `byDay`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/metering/usage" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Consumo de un mes en CSV, para facturar {#get-metering-usage-csv}

`GET /metering/usage.csv`

**Acceso:** master key.

**Parámetros**

| Nombre     | En       | Tipo     | Requerido |
| ---------- | -------- | -------- | --------- |
| `month`    | consulta | `string` | No        |
| `tenantId` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. `text/csv`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/metering/usage.csv" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
