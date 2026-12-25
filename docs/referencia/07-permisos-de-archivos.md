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

| Operación                                                       | Ruta                            | Acceso  |
| --------------------------------------------------------------- | ------------------------------- | ------- |
| [Sustituye la ACL de un archivo](#put-zen-files-filename-acl)   | `PUT /zen/files/{filename}/acl` | Usuario |
| [Crea una URL de descarga firmada](#get-zen-files-filename-url) | `GET /zen/files/{filename}/url` | Usuario |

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
