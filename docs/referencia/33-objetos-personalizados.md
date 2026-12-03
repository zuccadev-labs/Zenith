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

## Lista los Custom Objects {#get-zen-metadata-objects}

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

## Crea un Custom Object {#post-zen-metadata-objects}

`POST /zen/metadata/objects`

**Acceso:** master key.

Genera su clase y su esquema.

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

## Lee un Custom Object con sus campos {#get-zen-metadata-objects-name}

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

## Actualiza los metadatos de un Custom Object {#put-zen-metadata-objects-name}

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
curl -X DELETE "http://localhost:1337/zen/metadata/objects/<name>" \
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

## Actualiza un campo de un Custom Object {#put-zen-metadata-objects-name-fields-fieldname}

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
curl -X DELETE "http://localhost:1337/zen/metadata/objects/<name>/fields/<fieldName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
