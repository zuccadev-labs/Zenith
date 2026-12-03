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

| Operación                                                            | Ruta                               | Acceso  |
| -------------------------------------------------------------------- | ---------------------------------- | ------- |
| [Download a file by name](#get-files-filename)                       | `GET /files/{filename}`            | Master  |
| [Upload a file](#post-files-filename)                                | `POST /files/{filename}`           | Pública |
| [Delete a file by name](#delete-files-filename)                      | `DELETE /files/{filename}`         | Master  |
| [Download a file through a signed URL](#get-files-objectid-filename) | `GET /files/{objectId}/{filename}` | Pública |

## Download a file by name {#get-files-filename}

`GET /files/{filename}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/files/<filename>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Upload a file {#post-files-filename}

`POST /files/{filename}`

**Acceso:** pública, sin credenciales.

Upload a file: a signed-in user, an API key with files:write or the master key (anonymous only with files.allowAnonymous). 413 past files.maxBytes; 415 for a type outside files.allowedTypes or content that does not match it

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Cuerpo** (`application/octet-stream`)

El contenido del archivo, tal cual.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/files/<filename>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @archivo
```

## Delete a file by name {#delete-files-filename}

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
curl -X DELETE "http://localhost:1337/files/<filename>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Download a file through a signed URL {#get-files-objectid-filename}

`GET /files/{objectId}/{filename}`

**Acceso:** pública, sin credenciales.

Download a file through a signed URL (expires, sig); 403 if the signature is invalid or expired

**Parámetros**

| Nombre     | En       | Tipo     | Requerido | Descripción            |
| ---------- | -------- | -------- | --------- | ---------------------- |
| `objectId` | ruta     | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `filename` | ruta     | `string` | Sí        |                        |
| `expires`  | consulta | `string` | Sí        |                        |
| `sig`      | consulta | `string` | Sí        |                        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/files/xWMyZ4YYGX/<filename>?expires=<expires>&sig=<sig>" \
  -H "X-Parse-Application-Id: miapp"
```
