---
title: "Cloud Code (API)"
sidebar_label: "Cloud Code"
description: "Cloud Functions (Zen.Cloud.define) y Background Jobs"
tipo: referencia
sidebar_position: 64
generado: zen generate docs
---

# Cloud Code

Cloud Functions (Zen.Cloud.define) y Background Jobs

| Operación                                                     | Ruta                        | Acceso |
| ------------------------------------------------------------- | --------------------------- | ------ |
| [Lista lo que hay en Cloud Code](#get-zen-cloud-code)         | `GET /zen/cloud-code`       | Master |
| [Lee un archivo de Cloud Code](#get-zen-cloud-code-file)      | `GET /zen/cloud-code/file`  | Master |
| [Lista los archivos de Cloud Code](#get-zen-cloud-code-files) | `GET /zen/cloud-code/files` | Master |

## Lista lo que hay en Cloud Code {#get-zen-cloud-code}

`GET /zen/cloud-code`

**Acceso:** master key.

Funciones con su acceso, triggers, jobs, horarios y rutas, y si se puede leer el código.

**Respuestas**

- `200`: correcto.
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

- `200`: correcto.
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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cloud-code/files" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
