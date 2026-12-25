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

| Operación                                                         | Ruta                             | Acceso  |
| ----------------------------------------------------------------- | -------------------------------- | ------- |
| [Lista las funciones de Cloud Code registradas](#get-functions)   | `GET /functions`                 | Master  |
| [Ejecuta una función de Cloud Code](#post-functions-functionname) | `POST /functions/{functionName}` | Pública |
| [Lanza un job de Cloud Code](#post-jobs-jobname)                  | `POST /jobs/{jobName}`           | Usuario |
| [Lista lo que hay en Cloud Code](#get-zen-cloud-code)             | `GET /zen/cloud-code`            | Master  |
| [Lee un archivo de Cloud Code](#get-zen-cloud-code-file)          | `GET /zen/cloud-code/file`       | Master  |
| [Lista los archivos de Cloud Code](#get-zen-cloud-code-files)     | `GET /zen/cloud-code/files`      | Master  |

## Lista las funciones de Cloud Code registradas {#get-functions}

`GET /functions`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `functions`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/functions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Ejecuta una función de Cloud Code {#post-functions-functionname}

`POST /functions/{functionName}`

**Acceso:** pública, sin credenciales.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido |
| -------------- | ---- | -------- | --------- |
| `functionName` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Los parámetros de la función.

**Respuestas**

- `200`: correcto. Campos: `result`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/functions/<functionName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lanza un job de Cloud Code {#post-jobs-jobname}

`POST /jobs/{jobName}`

**Acceso:** usuario con sesión o API key con el scope `jobs:invoke:{jobName}`.

Un job de Zen.Cloud.job. El id de su \_JobStatus llega en las cabeceras Zen-Job-Status-Id y X-Parse-Job-Status-Id. Con la master key o con una API key con jobs:invoke (todos los jobs) o jobs:invoke:&lt;job> (solo ese); una sesión de usuario o una key de un cliente responden 403 (119).

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `jobName` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Los parámetros del job.

**Respuestas**

- `200`: correcto. Campos: `jobStatusId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/jobs/<jobName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista lo que hay en Cloud Code {#get-zen-cloud-code}

`GET /zen/cloud-code`

**Acceso:** master key.

Funciones con su acceso, triggers, jobs, horarios y rutas, y si se puede leer el código.

**Respuestas**

- `200`: correcto. Campos: `functions`, `functions[].name`, `functions[].access`, `functions[].roles`, `functions[].app`, `functions[].mcp`, `functions[].params`, `functions[].params[].name`, `functions[].params[].type`, `functions[].params[].required`, `triggers`, `triggers[].type`, `triggers[].className`, `jobs`, `jobs[].name`, `schedules`, `schedules[].name`, `schedules[].job`, `schedules[].every`, `schedules[].at`, `schedules[].cron`, `schedules[].timezone`, `schedules[].tenant`, `schedules[].app`, `routes`, `routes[].method`, `routes[].path`, `routes[].access`, `source`, `source.available`, `source.reason`, `source.message`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cloud-code" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un archivo de Cloud Code {#get-zen-cloud-code-file}

`GET /zen/cloud-code/file`

**Acceso:** master key.

path, como lo da la lista. Solo lectura, hasta 1 MiB.

**Parámetros**

| Nombre | En       | Tipo     | Requerido |
| ------ | -------- | -------- | --------- |
| `path` | consulta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `path`, `size`, `content`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cloud-code/file?path=<path>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los archivos de Cloud Code {#get-zen-cloud-code-files}

`GET /zen/cloud-code/files`

**Acceso:** master key.

Necesita cloudCodeSource. Un binario compilado no los lleva.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].path`, `results[].size`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cloud-code/files" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
