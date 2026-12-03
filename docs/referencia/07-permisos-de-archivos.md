---
title: "Permisos de archivos (API)"
sidebar_label: "Permisos de archivos"
description: "Cambiar la ACL de un archivo y crear una URL de descarga firmada."
tipo: referencia
sidebar_position: 7
generado: zen generate docs
---

# Permisos de archivos

Cambiar la ACL de un archivo y crear una URL de descarga firmada.

| Operación                                                   | Ruta                            | Acceso  |
| ----------------------------------------------------------- | ------------------------------- | ------- |
| [Replace a file's ACL](#put-zen-files-filename-acl)         | `PUT /zen/files/{filename}/acl` | Usuario |
| [Create a signed download URL](#get-zen-files-filename-url) | `GET /zen/files/{filename}/url` | Usuario |

## Replace a file's ACL {#put-zen-files-filename-acl}

`PUT /zen/files/{filename}/acl`

**Acceso:** usuario con sesión o API key con el scope `files:write`.

Replace a file's ACL (`{"ACL": {...}}`, Parse form): whoever the current ACL lets write (the uploader, by default) shares the file; readers then renew their own signed URL

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre | Tipo     | Requerido |
| ------ | -------- | --------- |
| `ACL`  | `object` | Sí        |

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/files/<filename>/acl" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ACL":{}}'
```

## Create a signed download URL {#get-zen-files-filename-url}

`GET /zen/files/{filename}/url`

**Acceso:** usuario con sesión o API key con el scope `files:read`.

Create a signed download URL (?expiresIn=seconds, default 3600, max 7 days): the master key for any file, a user for the files whose ACL lets them read

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/files/<filename>/url" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
