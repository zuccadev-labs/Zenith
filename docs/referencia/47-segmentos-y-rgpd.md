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

| Operación                                                                      | Ruta                            | Acceso |
| ------------------------------------------------------------------------------ | ------------------------------- | ------ |
| [Export all user data](#get-gdpr-export-userid)                                | `GET /gdpr/export/{userId}`     | Master |
| [Delete all user data](#delete-gdpr-user-userid)                               | `DELETE /gdpr/user/{userId}`    | Master |
| [Define or update a segment](#post-segments)                                   | `POST /segments`                | Master |
| [Evaluate a segment and return matching user IDs](#get-segments-name-evaluate) | `GET /segments/{name}/evaluate` | Master |

## Export all user data {#get-gdpr-export-userid}

`GET /gdpr/export/{userId}`

**Acceso:** master key.

Export all user data (DSAR)

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `userId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/gdpr/export/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Delete all user data {#delete-gdpr-user-userid}

`DELETE /gdpr/user/{userId}`

**Acceso:** master key.

Delete all user data (right to be forgotten)

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `userId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/gdpr/user/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Define or update a segment {#post-segments}

`POST /segments`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre        | Tipo        | Requerido |
| ------------- | ----------- | --------- |
| `name`        | `string`    | Sí        |
| `rules`       | `unknown[]` | Sí        |
| `description` | `string`    | No        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/segments" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","rules":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Evaluate a segment and return matching user IDs {#get-segments-name-evaluate}

`GET /segments/{name}/evaluate`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/segments/<name>/evaluate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
