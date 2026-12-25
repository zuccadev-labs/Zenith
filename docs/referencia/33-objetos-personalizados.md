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

| Operación                                                                                 | Ruta                                                     | Acceso |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------ |
| [Tipos de campo disponibles](#get-zen-metadata-field-types)                               | `GET /zen/metadata/field-types`                          | Master |
| [Lista los Custom Objects](#get-zen-metadata-objects)                                     | `GET /zen/metadata/objects`                              | Master |
| [Crea un Custom Object](#post-zen-metadata-objects)                                       | `POST /zen/metadata/objects`                             | Master |
| [Lee un Custom Object con sus campos](#get-zen-metadata-objects-name)                     | `GET /zen/metadata/objects/{name}`                       | Master |
| [Actualiza los metadatos de un Custom Object](#put-zen-metadata-objects-name)             | `PUT /zen/metadata/objects/{name}`                       | Master |
| [Borra un Custom Object](#delete-zen-metadata-objects-name)                               | `DELETE /zen/metadata/objects/{name}`                    | Master |
| [Añade un campo a un Custom Object](#post-zen-metadata-objects-name-fields)               | `POST /zen/metadata/objects/{name}/fields`               | Master |
| [Actualiza un campo de un Custom Object](#put-zen-metadata-objects-name-fields-fieldname) | `PUT /zen/metadata/objects/{name}/fields/{fieldName}`    | Master |
| [Borra un campo de un Custom Object](#delete-zen-metadata-objects-name-fields-fieldname)  | `DELETE /zen/metadata/objects/{name}/fields/{fieldName}` | Master |

## Tipos de campo disponibles {#get-zen-metadata-field-types}

`GET /zen/metadata/field-types`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `types`, `descriptions`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/metadata/field-types" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los Custom Objects {#get-zen-metadata-objects}

`GET /zen/metadata/objects`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `objects`, `objects[].objectId`, `objects[].name`, `objects[].nameSingular`, `objects[].namePlural`, `objects[].icon`, `objects[].description`, `objects[].isCustom`, `objects[].fields`, `objects[].fields[].name`, `objects[].fields[].type`, `objects[].fields[].label`, `objects[].fields[].description`, `objects[].fields[].required`, `objects[].fields[].defaultValue`, `objects[].fields[].options`, `objects[].fields[].options[].value`, `objects[].fields[].options[].label`, `objects[].fields[].options[].color`, `objects[].fields[].targetClass`, `objects[].fields[].currency`, `objects[].fields[].maxRating`, `objects[].fields[].isSystem`, `objects[].createdAt`, `objects[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/metadata/objects" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea un Custom Object {#post-zen-metadata-objects}

`POST /zen/metadata/objects`

**Acceso:** master key.

Genera su clase y su esquema.

**Cuerpo** (`application/json`)

| Nombre                     | Tipo                                                                                                                                                                                                                                                               | Requerido | Descripción                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | -------------------------------------------- |
| `name`                     | `string`                                                                                                                                                                                                                                                           | Sí        | La clase, en PascalCase                      |
| `nameSingular`             | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `namePlural`               | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `icon`                     | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `description`              | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `fields`                   | `object[]`                                                                                                                                                                                                                                                         | No        |                                              |
| `fields[].name`            | `string`                                                                                                                                                                                                                                                           | Sí        |                                              |
| `fields[].type`            | `"String" \| "Text" \| "RichText" \| "Number" \| "Boolean" \| "Date" \| "DateTime" \| "Email" \| "Phone" \| "URL" \| "JSON" \| "Select" \| "MultiSelect" \| "Rating" \| "Currency" \| "Address" \| "FullName" \| "Pointer" \| "Relation" \| "Array" \| "Position"` | No        |                                              |
| `fields[].label`           | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `fields[].description`     | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `fields[].required`        | `boolean`                                                                                                                                                                                                                                                          | No        |                                              |
| `fields[].defaultValue`    |                                                                                                                                                                                                                                                                    | No        |                                              |
| `fields[].options`         | `object[]`                                                                                                                                                                                                                                                         | No        |                                              |
| `fields[].options[].value` | `string`                                                                                                                                                                                                                                                           | Sí        |                                              |
| `fields[].options[].label` | `string`                                                                                                                                                                                                                                                           | Sí        |                                              |
| `fields[].options[].color` | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `fields[].targetClass`     | `string`                                                                                                                                                                                                                                                           | No        | Pointer y Relation: la clase a la que apunta |
| `fields[].currency`        | `string`                                                                                                                                                                                                                                                           | No        | Currency: su código ISO 4217                 |
| `fields[].maxRating`       | `integer`                                                                                                                                                                                                                                                          | No        | Rating: el valor más alto                    |

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `nameSingular`, `namePlural`, `icon`, `description`, `isCustom`, `fields`, `fields[].name`, `fields[].type`, `fields[].label`, `fields[].description`, `fields[].required`, `fields[].defaultValue`, `fields[].options`, `fields[].options[].value`, `fields[].options[].label`, `fields[].options[].color`, `fields[].targetClass`, `fields[].currency`, `fields[].maxRating`, `fields[].isSystem`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/metadata/objects" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un Custom Object con sus campos {#get-zen-metadata-objects-name}

`GET /zen/metadata/objects/{name}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `nameSingular`, `namePlural`, `icon`, `description`, `isCustom`, `fields`, `fields[].name`, `fields[].type`, `fields[].label`, `fields[].description`, `fields[].required`, `fields[].defaultValue`, `fields[].options`, `fields[].options[].value`, `fields[].options[].label`, `fields[].options[].color`, `fields[].targetClass`, `fields[].currency`, `fields[].maxRating`, `fields[].isSystem`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/metadata/objects/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza los metadatos de un Custom Object {#put-zen-metadata-objects-name}

`PUT /zen/metadata/objects/{name}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre         | Tipo     | Requerido |
| -------------- | -------- | --------- |
| `nameSingular` | `string` | No        |
| `namePlural`   | `string` | No        |
| `icon`         | `string` | No        |
| `description`  | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `nameSingular`, `namePlural`, `icon`, `description`, `isCustom`, `fields`, `fields[].name`, `fields[].type`, `fields[].label`, `fields[].description`, `fields[].required`, `fields[].defaultValue`, `fields[].options`, `fields[].options[].value`, `fields[].options[].label`, `fields[].options[].color`, `fields[].targetClass`, `fields[].currency`, `fields[].maxRating`, `fields[].isSystem`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/metadata/objects/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un Custom Object {#delete-zen-metadata-objects-name}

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
curl -X DELETE "http://localhost:1409/zen/metadata/objects/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Añade un campo a un Custom Object {#post-zen-metadata-objects-name-fields}

`POST /zen/metadata/objects/{name}/fields`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre            | Tipo                                                                                                                                                                                                                                                               | Requerido | Descripción                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | -------------------------------------------- |
| `name`            | `string`                                                                                                                                                                                                                                                           | Sí        |                                              |
| `type`            | `"String" \| "Text" \| "RichText" \| "Number" \| "Boolean" \| "Date" \| "DateTime" \| "Email" \| "Phone" \| "URL" \| "JSON" \| "Select" \| "MultiSelect" \| "Rating" \| "Currency" \| "Address" \| "FullName" \| "Pointer" \| "Relation" \| "Array" \| "Position"` | Sí        |                                              |
| `label`           | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `description`     | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `required`        | `boolean`                                                                                                                                                                                                                                                          | No        |                                              |
| `defaultValue`    |                                                                                                                                                                                                                                                                    | No        |                                              |
| `options`         | `object[]`                                                                                                                                                                                                                                                         | No        |                                              |
| `options[].value` | `string`                                                                                                                                                                                                                                                           | Sí        |                                              |
| `options[].label` | `string`                                                                                                                                                                                                                                                           | Sí        |                                              |
| `options[].color` | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `targetClass`     | `string`                                                                                                                                                                                                                                                           | No        | Pointer y Relation: la clase a la que apunta |
| `currency`        | `string`                                                                                                                                                                                                                                                           | No        | Currency: su código ISO 4217                 |
| `maxRating`       | `integer`                                                                                                                                                                                                                                                          | No        | Rating: el valor más alto                    |

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `nameSingular`, `namePlural`, `icon`, `description`, `isCustom`, `fields`, `fields[].name`, `fields[].type`, `fields[].label`, `fields[].description`, `fields[].required`, `fields[].defaultValue`, `fields[].options`, `fields[].options[].value`, `fields[].options[].label`, `fields[].options[].color`, `fields[].targetClass`, `fields[].currency`, `fields[].maxRating`, `fields[].isSystem`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/metadata/objects/<name>/fields" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","type":"String"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza un campo de un Custom Object {#put-zen-metadata-objects-name-fields-fieldname}

`PUT /zen/metadata/objects/{name}/fields/{fieldName}`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `name`      | ruta | `string` | Sí        |
| `fieldName` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre            | Tipo                                                                                                                                                                                                                                                               | Requerido | Descripción                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | -------------------------------------------- |
| `name`            | `string`                                                                                                                                                                                                                                                           | No        | No cambia                                    |
| `type`            | `"String" \| "Text" \| "RichText" \| "Number" \| "Boolean" \| "Date" \| "DateTime" \| "Email" \| "Phone" \| "URL" \| "JSON" \| "Select" \| "MultiSelect" \| "Rating" \| "Currency" \| "Address" \| "FullName" \| "Pointer" \| "Relation" \| "Array" \| "Position"` | No        |                                              |
| `label`           | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `description`     | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `required`        | `boolean`                                                                                                                                                                                                                                                          | No        |                                              |
| `defaultValue`    |                                                                                                                                                                                                                                                                    | No        |                                              |
| `options`         | `object[]`                                                                                                                                                                                                                                                         | No        |                                              |
| `options[].value` | `string`                                                                                                                                                                                                                                                           | Sí        |                                              |
| `options[].label` | `string`                                                                                                                                                                                                                                                           | Sí        |                                              |
| `options[].color` | `string`                                                                                                                                                                                                                                                           | No        |                                              |
| `targetClass`     | `string`                                                                                                                                                                                                                                                           | No        | Pointer y Relation: la clase a la que apunta |
| `currency`        | `string`                                                                                                                                                                                                                                                           | No        | Currency: su código ISO 4217                 |
| `maxRating`       | `integer`                                                                                                                                                                                                                                                          | No        | Rating: el valor más alto                    |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `nameSingular`, `namePlural`, `icon`, `description`, `isCustom`, `fields`, `fields[].name`, `fields[].type`, `fields[].label`, `fields[].description`, `fields[].required`, `fields[].defaultValue`, `fields[].options`, `fields[].options[].value`, `fields[].options[].label`, `fields[].options[].color`, `fields[].targetClass`, `fields[].currency`, `fields[].maxRating`, `fields[].isSystem`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/metadata/objects/<name>/fields/<fieldName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un campo de un Custom Object {#delete-zen-metadata-objects-name-fields-fieldname}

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
curl -X DELETE "http://localhost:1409/zen/metadata/objects/<name>/fields/<fieldName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
