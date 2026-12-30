---
title: "Archivos (API)"
sidebar_label: "Archivos"
description: "Subir, descargar y borrar archivos, y descargarlos con una URL firmada."
tipo: referencia
sidebar_position: 6
generado: zen generate docs
---

# Archivos

Subir, descargar y borrar archivos, y descargarlos con una URL firmada.

| Operación                                                               | Ruta                               | Acceso  |
| ----------------------------------------------------------------------- | ---------------------------------- | ------- |
| [Descarga un archivo por su nombre](#get-files-filename)                | `GET /files/{filename}`            | Master  |
| [Sube un archivo](#post-files-filename)                                 | `POST /files/{filename}`           | Pública |
| [Borra un archivo por su nombre](#delete-files-filename)                | `DELETE /files/{filename}`         | Master  |
| [Descarga un archivo con una URL firmada](#get-files-objectid-filename) | `GET /files/{objectId}/{filename}` | Pública |

## Descarga un archivo por su nombre {#get-files-filename}

`GET /files/{filename}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. `*/*`.
- `206`: una parte, la que pide `Range`. `*/*`.
- `304`: no ha cambiado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/files/<filename>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Sube un archivo {#post-files-filename}

`POST /files/{filename}`

**Acceso:** pública, sin credenciales.

Lo puede subir un usuario con sesión, una API key con files:write o la master key (sin sesión, solo con files.allowAnonymous). La cabecera Zen-File-Data lleva metadatos y etiquetas propios: `{metadata, tags}`. Responde 413 si pasa de files.maxBytes y 415 si el tipo no está en files.allowedTypes o el contenido no coincide con él.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Cuerpo** (`application/octet-stream`)

El contenido del archivo, tal cual.

**Respuestas**

- `201`: creado. Campos: `name`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/files/<filename>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @archivo
```

## Borra un archivo por su nombre {#delete-files-filename}

`DELETE /files/{filename}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/files/<filename>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Descarga un archivo con una URL firmada {#get-files-objectid-filename}

`GET /files/{objectId}/{filename}`

**Acceso:** pública, sin credenciales.

La URL lleva expires y sig. Responde 403 si la firma no es válida o ha caducado.

**Parámetros**

| Nombre     | En       | Tipo     | Requerido | Descripción            |
| ---------- | -------- | -------- | --------- | ---------------------- |
| `objectId` | ruta     | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `filename` | ruta     | `string` | Sí        |                        |
| `expires`  | consulta | `string` | Sí        |                        |
| `sig`      | consulta | `string` | Sí        |                        |

**Respuestas**

- `200`: correcto. `*/*`.
- `206`: una parte, la que pide `Range`. `*/*`.
- `304`: no ha cambiado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/files/xWMyZ4YYGX/<filename>?expires=<expires>&sig=<sig>" \
  -H "X-Parse-Application-Id: miapp"
```
