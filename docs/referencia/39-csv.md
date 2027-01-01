---
title: "CSV (API)"
sidebar_label: "CSV"
description: "Importar y exportar registros en CSV."
tipo: referencia
sidebar_position: 39
generado: zen generate docs
---

# CSV

Importar y exportar registros en CSV.

| Operación                                                                          | Ruta                               | Acceso  |
| ---------------------------------------------------------------------------------- | ---------------------------------- | ------- |
| [Exporta a CSV](#get-zen-csv-export-classname)                                     | `GET /zen/csv/export/{className}`  | Usuario |
| [Importa registros desde un CSV](#post-zen-csv-import-classname)                   | `POST /zen/csv/import/{className}` | Master  |
| [Clases y campos que admite el CSV](#get-zen-csv-schema)                           | `GET /zen/csv/schema`              | Usuario |
| [Exporta una clase entera](#get-zen-export-classname)                              | `GET /zen/export/{className}`      | Master  |
| [Importa objetos conservando su objectId y sus fechas](#post-zen-import-classname) | `POST /zen/import/{className}`     | Master  |

## Exporta a CSV {#get-zen-csv-export-classname}

`GET /zen/csv/export/{className}`

**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).

Descarga los registros que quien llama puede leer.

**Parámetros**

| Nombre      | En       | Tipo     | Requerido | Descripción                               |
| ----------- | -------- | -------- | --------- | ----------------------------------------- |
| `className` | ruta     | `string` | Sí        |                                           |
| `where`     | consulta | `string` | No        | Parse query (JSON), checked like /classes |
| `filter`    | consulta | `string` | No        | FilterGroup JSON                          |
| `fields`    | consulta | `string` | No        | Columnas a incluir (comma-separated)      |

**Respuestas**

- `200`: correcto. `text/csv`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/csv/export/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Importa registros desde un CSV {#post-zen-csv-import-classname}

`POST /zen/csv/import/{className}`

**Acceso:** master key.

Por multipart/form-data.

**Parámetros**

| Nombre      | En       | Tipo                                                                                 | Requerido | Descripción                                  |
| ----------- | -------- | ------------------------------------------------------------------------------------ | --------- | -------------------------------------------- |
| `className` | ruta     | `"Contact" \| "Lead" \| "Deal" \| "Account" \| "Product" \| "Employee" \| "Invoice"` | Sí        |                                              |
| `dryRun`    | consulta | `boolean`                                                                            | No        | Validar sin insertar                         |
| `batchSize` | consulta | `integer`                                                                            | No        | Registros por lote, de 1 a 1000 (default 50) |

**Cuerpo** (`multipart/form-data`, `text/csv`)

| Nombre | Tipo     | Requerido |
| ------ | -------- | --------- |
| `file` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `totalRows`, `inserted`, `skipped`, `errors`, `errors[].row`, `errors[].field`, `errors[].message` o `dryRun`, `totalRows`, `valid`, `errors`, `errors[].row`, `errors[].field`, `errors[].message`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/csv/import/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Clases y campos que admite el CSV {#get-zen-csv-schema}

`GET /zen/csv/schema`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `classes`, `classes[].name`, `classes[].fields`, `classes[].required`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/csv/schema" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Exporta una clase entera {#get-zen-export-classname}

`GET /zen/export/{className}`

**Acceso:** master key.

En streaming, sin límite de filas: NDJSON, CSV o JSON.

**Parámetros**

| Nombre      | En       | Tipo                          | Requerido | Descripción                 |
| ----------- | -------- | ----------------------------- | --------- | --------------------------- |
| `className` | ruta     | `string`                      | Sí        |                             |
| `format`    | consulta | `"ndjson" \| "csv" \| "json"` | No        | ndjson por defecto          |
| `where`     | consulta | `string`                      | No        | Consulta de Parse, en JSON  |
| `keys`      | consulta | `string`                      | No        | Campos, separados por comas |

**Respuestas**

- `200`: correcto. Campos: `results`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/export/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Importa objetos conservando su objectId y sus fechas {#post-zen-import-classname}

`POST /zen/import/{className}`

**Acceso:** master key.

Hasta 1000 filas en JSON, NDJSON o CSV. Responde un resultado por fila, en el mismo orden.

**Parámetros**

| Nombre      | En       | Tipo                      | Requerido | Descripción                                                |
| ----------- | -------- | ------------------------- | --------- | ---------------------------------------------------------- |
| `className` | ruta     | `string`                  | Sí        |                                                            |
| `mode`      | consulta | `"insert" \| "overwrite"` | No        | Qué hacer con un objectId que ya existe: error o cambiarlo |
| `triggers`  | consulta | `boolean`                 | No        | Correr triggers, eventos y LiveQuery (no por defecto)      |
| `dryRun`    | consulta | `boolean`                 | No        | Comprobar sin guardar                                      |

**Cuerpo** (`application/json`, `application/x-ndjson`, `text/csv`)

Una lista de objetos JSON.

**Respuestas**

- `200`: correcto. Campos: `className`, `dryRun`, `total`, `created`, `updated`, `failed`, `results`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/import/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '[]'
```

:::info
La master key solo se acepta desde localhost.
:::
