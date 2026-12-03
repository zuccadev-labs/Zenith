---
title: "CSV (API)"
sidebar_label: "CSV"
description: "Importar y exportar registros en CSV."
tipo: referencia
sidebar_position: 38
generado: zen generate docs
---

# CSV

Importar y exportar registros en CSV.

| Operación                                                                      | Ruta                               | Acceso  |
| ------------------------------------------------------------------------------ | ---------------------------------- | ------- |
| [Export the records the caller can read as CSV](#get-zen-csv-export-classname) | `GET /zen/csv/export/{className}`  | Usuario |
| [Importar registros desde CSV](#post-zen-csv-import-classname)                 | `POST /zen/csv/import/{className}` | Master  |
| [Clases y campos disponibles para CSV Import/Export](#get-zen-csv-schema)      | `GET /zen/csv/schema`              | Usuario |

## Export the records the caller can read as CSV {#get-zen-csv-export-classname}

`GET /zen/csv/export/{className}`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

Export the records the caller can read as CSV (download)

**Parámetros**

| Nombre      | En       | Tipo     | Requerido | Descripción                               |
| ----------- | -------- | -------- | --------- | ----------------------------------------- |
| `className` | ruta     | `string` | Sí        |                                           |
| `where`     | consulta | `string` | No        | Parse query (JSON), checked like /classes |
| `filter`    | consulta | `string` | No        | FilterGroup JSON                          |
| `fields`    | consulta | `string` | No        | Columnas a incluir (comma-separated)      |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/csv/export/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Importar registros desde CSV {#post-zen-csv-import-classname}

`POST /zen/csv/import/{className}`

**Acceso:** master key.

Importar registros desde CSV (multipart/form-data)

**Parámetros**

| Nombre      | En       | Tipo                                                                                 | Requerido | Descripción                     |
| ----------- | -------- | ------------------------------------------------------------------------------------ | --------- | ------------------------------- |
| `className` | ruta     | `"Contact" \| "Lead" \| "Deal" \| "Account" \| "Product" \| "Employee" \| "Invoice"` | Sí        |                                 |
| `dryRun`    | consulta | `boolean`                                                                            | No        | Validar sin insertar            |
| `batchSize` | consulta | `integer`                                                                            | No        | Registros por lote (default 50) |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/csv/import/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Clases y campos disponibles para CSV Import/Export {#get-zen-csv-schema}

`GET /zen/csv/schema`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/csv/schema" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
