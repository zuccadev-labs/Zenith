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

| Operación                                                      | Ruta                    | Acceso |
| -------------------------------------------------------------- | ----------------------- | ------ |
| [Consulta el registro de auditoría](#get-compliance-audit)     | `GET /compliance/audit` | Master |
| [Registra un campo con datos personales](#post-compliance-pii) | `POST /compliance/pii`  | Master |

## Consulta el registro de auditoría {#get-compliance-audit}

`GET /compliance/audit`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/compliance/audit" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/compliance/pii" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
