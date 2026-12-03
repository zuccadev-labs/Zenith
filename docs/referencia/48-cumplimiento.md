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

| Operación                                    | Ruta                    | Acceso |
| -------------------------------------------- | ----------------------- | ------ |
| [Query audit log](#get-compliance-audit)     | `GET /compliance/audit` | Master |
| [Register a PII field](#post-compliance-pii) | `POST /compliance/pii`  | Master |

## Query audit log {#get-compliance-audit}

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

## Register a PII field {#post-compliance-pii}

`POST /compliance/pii`

**Acceso:** master key.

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
