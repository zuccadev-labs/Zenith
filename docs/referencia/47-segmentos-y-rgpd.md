---
title: "Segmentos y RGPD (API)"
sidebar_label: "Segmentos y RGPD"
description: "Segmentos de usuarios, exportación de los datos de un usuario y derecho al olvido."
tipo: referencia
sidebar_position: 47
generado: zen generate docs
---

# Segmentos y RGPD

Segmentos de usuarios, exportación de los datos de un usuario y derecho al olvido.

:::note
Pieza opcional: estas rutas se montan con `features.gdpr: true` en `zen.config.ts`.
:::

| Operación                                                        | Ruta                            | Acceso |
| ---------------------------------------------------------------- | ------------------------------- | ------ |
| [Exporta todos los datos de un usuario](#get-gdpr-export-userid) | `GET /gdpr/export/{userId}`     | Master |
| [Borra todos los datos de un usuario](#delete-gdpr-user-userid)  | `DELETE /gdpr/user/{userId}`    | Master |
| [Lista los segmentos](#get-segments)                             | `GET /segments`                 | Master |
| [Define o actualiza un segmento](#post-segments)                 | `POST /segments`                | Master |
| [Borra un segmento](#delete-segments-name)                       | `DELETE /segments/{name}`       | Master |
| [Evalúa un segmento](#get-segments-name-evaluate)                | `GET /segments/{name}/evaluate` | Master |

## Exporta todos los datos de un usuario {#get-gdpr-export-userid}

`GET /gdpr/export/{userId}`

**Acceso:** master key.

Exporta todos los datos de un usuario (DSAR)

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `userId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `user`, `relatedObjects`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/gdpr/export/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra todos los datos de un usuario {#delete-gdpr-user-userid}

`DELETE /gdpr/user/{userId}`

**Acceso:** master key.

Derecho al olvido: su cuenta de acceso, sus archivos, sus objetos (userId o user) y su \_User. Repetirla termina lo que se quedó a medias.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `userId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `deletedFrom`, `files`, `keptFiles`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/gdpr/user/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los segmentos {#get-segments}

`GET /segments`

**Acceso:** master key.

Por nombre, 500 como mucho.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].name`, `results[].rules`, `results[].rules[].field`, `results[].rules[].op`, `results[].rules[].value`, `results[].description`, `results[].refreshInterval`, `results[].createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/segments" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Define o actualiza un segmento {#post-segments}

`POST /segments`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre            | Tipo        | Requerido | Descripción                             |
| ----------------- | ----------- | --------- | --------------------------------------- |
| `name`            | `string`    | Sí        |                                         |
| `rules`           | `unknown[]` | Sí        |                                         |
| `description`     | `string`    | No        |                                         |
| `refreshInterval` | `integer`   | No        | Segundos que vale una evaluación (3600) |

**Respuestas**

- `201`: creado. Campos: `name`, `rules`, `rules[].field`, `rules[].op`, `rules[].value`, `description`, `refreshInterval`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/segments" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","rules":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un segmento {#delete-segments-name}

`DELETE /segments/{name}`

**Acceso:** master key.

Borra la definición; sus usuarios no se tocan.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/segments/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Evalúa un segmento {#get-segments-name-evaluate}

`GET /segments/{name}/evaluate`

**Acceso:** master key.

Devuelve los ids de los usuarios que cumplen.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `name`, `count`, `userIds`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/segments/<name>/evaluate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
