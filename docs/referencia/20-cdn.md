---
title: "CDN (API)"
sidebar_label: "CDN"
description: "Archivos públicos detrás de la CDN del cliente y su purga (pieza cdn)."
tipo: referencia
sidebar_position: 20
generado: zen generate docs
---

# CDN

Archivos públicos detrás de la CDN del cliente y su purga (pieza cdn).

:::note
Pieza opcional: estas rutas se montan con `features.cdn: true` en `zen.config.ts`.
:::

| Operación                                                                                | Ruta                                              | Acceso  |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------- | ------- |
| [Sirve un archivo público para la CDN](#get-cdn-files-objectid-version-filename)         | `GET /cdn/files/{objectId}/{version}/{filename}`  | Pública |
| [Cabeceras de un archivo público para la CDN](#head-cdn-files-objectid-version-filename) | `HEAD /cdn/files/{objectId}/{version}/{filename}` | Pública |
| [Purga URL o etiquetas de la CDN](#post-zen-cdn-purge)                                   | `POST /zen/cdn/purge`                             | Master  |

## Sirve un archivo público para la CDN {#get-cdn-files-objectid-version-filename}

`GET /cdn/files/{objectId}/{version}/{filename}`

**Acceso:** pública, sin credenciales.

Solo archivos cuyo ACL deja leer a cualquiera; los demás responden 404. Admite If-None-Match, If-Modified-Since y Range.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `version`  | ruta | `string` | Sí        |                        |
| `filename` | ruta | `string` | Sí        |                        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/cdn/files/xWMyZ4YYGX/<version>/<filename>" \
  -H "X-Parse-Application-Id: miapp"
```

## Cabeceras de un archivo público para la CDN {#head-cdn-files-objectid-version-filename}

`HEAD /cdn/files/{objectId}/{version}/{filename}`

**Acceso:** pública, sin credenciales.

Solo archivos cuyo ACL deja leer a cualquiera; los demás responden 404. Admite If-None-Match, If-Modified-Since y Range.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `version`  | ruta | `string` | Sí        |                        |
| `filename` | ruta | `string` | Sí        |                        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X HEAD "http://localhost:1409/cdn/files/xWMyZ4YYGX/<version>/<filename>" \
  -H "X-Parse-Application-Id: miapp"
```

## Purga URL o etiquetas de la CDN {#post-zen-cdn-purge}

`POST /zen/cdn/purge`

**Acceso:** master key.

Cuerpo `{urls?, tags?}`. Responde 202 con los trabajos encolados; su resultado se ve en /queue/jobs.

**Cuerpo** (`application/json`)

| Nombre | Tipo       | Requerido |
| ------ | ---------- | --------- |
| `urls` | `string[]` | No        |
| `tags` | `string[]` | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cdn/purge" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::
