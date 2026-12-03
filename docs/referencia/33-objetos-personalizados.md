---
title: "Objetos personalizados (API)"
sidebar_label: "Objetos personalizados"
description: "Objetos y campos personalizados, sin escribir código."
tipo: referencia
sidebar_position: 33
generado: zen generate docs
---

# Objetos personalizados

Objetos y campos personalizados, sin escribir código.

| Operación                                                                              | Ruta                                                     | Acceso |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------ |
| [Tipos de campo disponibles con descripción](#get-zen-metadata-field-types)            | `GET /zen/metadata/field-types`                          | Master |
| [Listar todos los Custom Objects](#get-zen-metadata-objects)                           | `GET /zen/metadata/objects`                              | Master |
| [Crear Custom Object](#post-zen-metadata-objects)                                      | `POST /zen/metadata/objects`                             | Master |
| [Obtener Custom Object con sus fields](#get-zen-metadata-objects-name)                 | `GET /zen/metadata/objects/{name}`                       | Master |
| [Actualizar metadata del Custom Object](#put-zen-metadata-objects-name)                | `PUT /zen/metadata/objects/{name}`                       | Master |
| [Eliminar Custom Object](#delete-zen-metadata-objects-name)                            | `DELETE /zen/metadata/objects/{name}`                    | Master |
| [Añadir campo al Custom Object](#post-zen-metadata-objects-name-fields)                | `POST /zen/metadata/objects/{name}/fields`               | Master |
| [Actualizar campo del Custom Object](#put-zen-metadata-objects-name-fields-fieldname)  | `PUT /zen/metadata/objects/{name}/fields/{fieldName}`    | Master |
| [Eliminar campo del Custom Object](#delete-zen-metadata-objects-name-fields-fieldname) | `DELETE /zen/metadata/objects/{name}/fields/{fieldName}` | Master |

## Tipos de campo disponibles con descripción {#get-zen-metadata-field-types}

`GET /zen/metadata/field-types`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/metadata/field-types" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Listar todos los Custom Objects {#get-zen-metadata-objects}

`GET /zen/metadata/objects`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/metadata/objects" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crear Custom Object {#post-zen-metadata-objects}

`POST /zen/metadata/objects`

**Acceso:** master key.

Crear Custom Object (genera clase y schema)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/metadata/objects" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Obtener Custom Object con sus fields {#get-zen-metadata-objects-name}

`GET /zen/metadata/objects/{name}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/metadata/objects/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualizar metadata del Custom Object {#put-zen-metadata-objects-name}

`PUT /zen/metadata/objects/{name}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/metadata/objects/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Eliminar Custom Object {#delete-zen-metadata-objects-name}

`DELETE /zen/metadata/objects/{name}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/metadata/objects/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Añadir campo al Custom Object {#post-zen-metadata-objects-name-fields}

`POST /zen/metadata/objects/{name}/fields`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/metadata/objects/<name>/fields" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualizar campo del Custom Object {#put-zen-metadata-objects-name-fields-fieldname}

`PUT /zen/metadata/objects/{name}/fields/{fieldName}`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `name`      | ruta | `string` | Sí        |
| `fieldName` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/metadata/objects/<name>/fields/<fieldName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Eliminar campo del Custom Object {#delete-zen-metadata-objects-name-fields-fieldname}

`DELETE /zen/metadata/objects/{name}/fields/{fieldName}`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `name`      | ruta | `string` | Sí        |
| `fieldName` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/metadata/objects/<name>/fields/<fieldName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
