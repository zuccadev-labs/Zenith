---
title: "Cumplimiento (API)"
sidebar_label: "Cumplimiento"
description: "Registro de auditoría y campos con datos personales."
tipo: referencia
sidebar_position: 48
generado: zen generate docs
---

# Cumplimiento

Registro de auditoría y campos con datos personales.

:::note
Pieza opcional: estas rutas se montan con `features.compliance: true` en `zen.config.ts`.
:::

| Operación                                                                                                 | Ruta                          | Acceso |
| --------------------------------------------------------------------------------------------------------- | ----------------------------- | ------ |
| [Consulta el registro de auditoría, de lo más reciente a lo más antiguo](#get-compliance-audit)           | `GET /compliance/audit`       | Master |
| [Recorre el registro de auditoría y dice qué entradas faltan o han cambiado](#get-compliance-audit-check) | `GET /compliance/audit/check` | Master |
| [Registra un campo con datos personales](#post-compliance-pii)                                            | `POST /compliance/pii`        | Master |

## Consulta el registro de auditoría, de lo más reciente a lo más antiguo {#get-compliance-audit}

`GET /compliance/audit`

**Acceso:** master key.

**Parámetros**

| Nombre     | En       | Tipo      | Requerido |
| ---------- | -------- | --------- | --------- |
| `actor`    | consulta | `string`  | No        |
| `resource` | consulta | `string`  | No        |
| `from`     | consulta | `string`  | No        |
| `to`       | consulta | `string`  | No        |
| `limit`    | consulta | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `entries`, `entries[].objectId`, `entries[].actor`, `entries[].action`, `entries[].resource`, `entries[].resourceId`, `entries[].timestamp`, `entries[].ipAddress`, `entries[].userAgent`, `entries[].metadata`, `entries[].seq`, `entries[].signature`, `entries[].createdAt`, `entries[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/compliance/audit" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Recorre el registro de auditoría y dice qué entradas faltan o han cambiado {#get-compliance-audit-check}

`GET /compliance/audit/check`

**Acceso:** master key.

Lee hasta 50 000 entradas por llamada; si quedan más, next es el from de la siguiente. missing y altered dan 100 como mucho. counter: valid, altered (alguien cambió el contador o lo borró), restarted (se rehízo con las entradas que quedaban) o unknown (sin AUDIT_SIGNING_KEY). Necesita MongoDB o FerretDB.

**Parámetros**

| Nombre | En       | Tipo      | Requerido |
| ------ | -------- | --------- | --------- |
| `from` | consulta | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `last`, `keptFrom`, `counter`, `checked`, `missing`, `missing[].from`, `missing[].to`, `altered`, `next`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/compliance/audit/check" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Registra un campo con datos personales {#post-compliance-pii}

`POST /compliance/pii`

**Acceso:** master key.

Registra un campo con datos personales (PII)

**Cuerpo** (`application/json`)

| Nombre               | Tipo      | Requerido |
| -------------------- | --------- | --------- |
| `className`          | `string`  | Sí        |
| `field`              | `string`  | Sí        |
| `classification`     | `string`  | Sí        |
| `encryptionRequired` | `boolean` | Sí        |
| `maskingPattern`     | `string`  | No        |

**Respuestas**

- `201`: creado. Campos: `registered`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/compliance/pii" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"className":"<className>","field":"<field>","classification":"<classification>","encryptionRequired":true}'
```

:::info
La master key solo se acepta desde localhost.
:::
