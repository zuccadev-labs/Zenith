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

| Operación                                                                                      | Ruta                             | Acceso  |
| ---------------------------------------------------------------------------------------------- | -------------------------------- | ------- |
| [Lista tus archivos](#get-zen-files)                                                           | `GET /zen/files`                 | Usuario |
| [Borra un archivo que puedes escribir](#delete-zen-files-filename)                             | `DELETE /zen/files/{filename}`   | Usuario |
| [Sustituye la ACL de un archivo](#put-zen-files-filename-acl)                                  | `PUT /zen/files/{filename}/acl`  | Usuario |
| [Crea una URL de descarga firmada](#get-zen-files-filename-url)                                | `GET /zen/files/{filename}/url`  | Usuario |
| [Empieza una subida reanudable](#post-zen-uploads)                                             | `POST /zen/uploads`              | Pública |
| [Dice por dónde va una subida reanudable](#head-zen-uploads-uploadid)                          | `HEAD /zen/uploads/{uploadId}`   | Pública |
| [PATCH, HEAD o DELETE de una subida para quien no puede mandarlos](#post-zen-uploads-uploadid) | `POST /zen/uploads/{uploadId}`   | Pública |
| [Añade bytes a una subida reanudable](#patch-zen-uploads-uploadid)                             | `PATCH /zen/uploads/{uploadId}`  | Pública |
| [Cancela una subida reanudable](#delete-zen-uploads-uploadid)                                  | `DELETE /zen/uploads/{uploadId}` | Pública |

## Lista tus archivos {#get-zen-files}

`GET /zen/files`

**Acceso:** usuario con sesión o API key con el scope `files:read`.

Los que subió quien pregunta (un usuario o una API key), del más nuevo al más antiguo; con la master key, todos. `limit` de 1 a 1000 (100 por defecto) y `skip`. Las URL son firmadas y caducan.

**Parámetros**

| Nombre  | En       | Tipo      | Requerido |
| ------- | -------- | --------- | --------- |
| `limit` | consulta | `integer` | No        |
| `skip`  | consulta | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].__type`, `results[].name`, `results[].url`, `results[].originalName`, `results[].contentType`, `results[].size`, `results[].createdAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/files" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Borra un archivo que puedes escribir {#delete-zen-files-filename}

`DELETE /zen/files/{filename}`

**Acceso:** usuario con sesión o API key con el scope `files:write`.

Según su ACL: por defecto, quien lo subió. 404 si no lo puedes leer y 403 si solo lo puedes leer.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/files/<filename>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Sustituye la ACL de un archivo {#put-zen-files-filename-acl}

`PUT /zen/files/{filename}/acl`

**Acceso:** usuario con sesión o API key con el scope `files:write`.

Cuerpo `{"ACL": {...}}`, con la forma de Parse. Comparte el archivo quien puede escribirlo según la ACL actual (por defecto, quien lo subió); los lectores renuevan luego su propia URL firmada.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre | Tipo     | Requerido |
| ------ | -------- | --------- |
| `ACL`  | `object` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `name`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/files/<filename>/acl" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ACL":{}}'
```

## Crea una URL de descarga firmada {#get-zen-files-filename-url}

`GET /zen/files/{filename}/url`

**Acceso:** usuario con sesión o API key con el scope `files:read`.

?expiresIn en segundos: 3600 por defecto, 7 días como máximo. La master key, para cualquier archivo; un usuario, para los que su ACL le deja leer.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `filename` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `url`, `expiresIn`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/files/<filename>/url" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Empieza una subida reanudable {#post-zen-uploads}

`POST /zen/uploads`

**Acceso:** pública, sin credenciales.

Protocolo tus 1.0.0. Quien puede subir archivos puede empezar una. Upload-Length es el tamaño total y Upload-Metadata lleva filename y filetype en base64. Responde 201 con la URL de la subida en Location.

**Parámetros**

| Nombre            | En       | Tipo     | Requerido |
| ----------------- | -------- | -------- | --------- |
| `Tus-Resumable`   | cabecera | `string` | Sí        |
| `Upload-Length`   | cabecera | `string` | Sí        |
| `Upload-Metadata` | cabecera | `string` | No        |

No lee cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/uploads" \
  -H "X-Parse-Application-Id: miapp"
```

## Dice por dónde va una subida reanudable {#head-zen-uploads-uploadid}

`HEAD /zen/uploads/{uploadId}`

**Acceso:** pública, sin credenciales.

Responde Upload-Offset y Upload-Length, y el archivo si ya terminó. Solo para quien la empezó; para los demás no existe (404).

**Parámetros**

| Nombre          | En       | Tipo     | Requerido |
| --------------- | -------- | -------- | --------- |
| `uploadId`      | ruta     | `string` | Sí        |
| `Tus-Resumable` | cabecera | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X HEAD "http://localhost:1409/zen/uploads/<uploadId>" \
  -H "X-Parse-Application-Id: miapp"
```

## PATCH, HEAD o DELETE de una subida para quien no puede mandarlos {#post-zen-uploads-uploadid}

`POST /zen/uploads/{uploadId}`

**Acceso:** pública, sin credenciales.

El método va en X-HTTP-Method-Override, como permite el protocolo tus.

**Parámetros**

| Nombre                   | En       | Tipo     | Requerido |
| ------------------------ | -------- | -------- | --------- |
| `uploadId`               | ruta     | `string` | Sí        |
| `Tus-Resumable`          | cabecera | `string` | Sí        |
| `X-HTTP-Method-Override` | cabecera | `string` | Sí        |

**Cuerpo** (`application/offset+octet-stream`)

El contenido del archivo, tal cual.

**Respuestas**

- `200`: correcto.
- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/uploads/<uploadId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Añade bytes a una subida reanudable {#patch-zen-uploads-uploadid}

`PATCH /zen/uploads/{uploadId}`

**Acceso:** pública, sin credenciales.

Protocolo tus 1.0.0. El cuerpo va desde Upload-Offset, que tiene que ser el de la subida (409 si no). Al llegar el último byte crea el archivo y responde su nombre en Zen-File-Name y su URL en Zen-File-Url.

**Parámetros**

| Nombre          | En       | Tipo     | Requerido |
| --------------- | -------- | -------- | --------- |
| `uploadId`      | ruta     | `string` | Sí        |
| `Tus-Resumable` | cabecera | `string` | Sí        |
| `Upload-Offset` | cabecera | `string` | Sí        |

**Cuerpo** (`application/offset+octet-stream`)

El contenido del archivo, tal cual.

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PATCH "http://localhost:1409/zen/uploads/<uploadId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Cancela una subida reanudable {#delete-zen-uploads-uploadid}

`DELETE /zen/uploads/{uploadId}`

**Acceso:** pública, sin credenciales.

Borra lo que haya llegado. Si ya terminó, borra el archivo, si la ACL deja a quien la empezó.

**Parámetros**

| Nombre          | En       | Tipo     | Requerido |
| --------------- | -------- | -------- | --------- |
| `uploadId`      | ruta     | `string` | Sí        |
| `Tus-Resumable` | cabecera | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/uploads/<uploadId>" \
  -H "X-Parse-Application-Id: miapp"
```
