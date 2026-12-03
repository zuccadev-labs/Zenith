---
title: "Cloud Code (API)"
sidebar_label: "Cloud Code"
description: "Ejecutar funciones de Cloud Code y encolar jobs."
tipo: referencia
sidebar_position: 8
generado: zen generate docs
---

# Cloud Code

Ejecutar funciones de Cloud Code y encolar jobs.

| Operación                                                                | Ruta                             | Acceso  |
| ------------------------------------------------------------------------ | -------------------------------- | ------- |
| [List all registered Cloud Code functions](#get-functions)               | `GET /functions`                 | Master  |
| [Execute a registered Cloud Code function](#post-functions-functionname) | `POST /functions/{functionName}` | Pública |
| [Start a Cloud Code job](#post-jobs-jobname)                             | `POST /jobs/{jobName}`           | Master  |

## List all registered Cloud Code functions {#get-functions}

`GET /functions`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/functions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Execute a registered Cloud Code function {#post-functions-functionname}

`POST /functions/{functionName}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido |
| -------------- | ---- | -------- | --------- |
| `functionName` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/functions/<functionName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Start a Cloud Code job {#post-jobs-jobname}

`POST /jobs/{jobName}`

**Acceso:** master key.

Start a Cloud Code job (Zen.Cloud.job); its \_JobStatus id comes in X-Parse-Job-Status-Id

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `jobName` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/jobs/<jobName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::
