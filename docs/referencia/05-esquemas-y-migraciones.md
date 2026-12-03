---
title: "Esquemas y migraciones (API)"
sidebar_label: "Esquemas y migraciones"
description: "Clases, campos y CLP de cada clase; aplicar y revertir migraciones."
tipo: referencia
sidebar_position: 5
generado: zen generate docs
---

# Esquemas y migraciones

Clases, campos y CLP de cada clase; aplicar y revertir migraciones.

| Operación                                                                           | Ruta                            | Acceso |
| ----------------------------------------------------------------------------------- | ------------------------------- | ------ |
| [List all registered schemas](#get-schemas)                                         | `GET /schemas`                  | Master |
| [Get the schema for a class](#get-schemas-classname)                                | `GET /schemas/{className}`      | Master |
| [Create or replace the schema of a class](#post-schemas-classname)                  | `POST /schemas/{className}`     | Master |
| [Update a schema](#put-schemas-classname)                                           | `PUT /schemas/{className}`      | Master |
| [Delete an empty class](#delete-schemas-classname)                                  | `DELETE /schemas/{className}`   | Master |
| [Revert the last applied migrations](#post-zen-migrations-rollback)                 | `POST /zen/migrations/rollback` | Master |
| [Apply the pending migrations, in name order](#post-zen-migrations-run)             | `POST /zen/migrations/run`      | Master |
| [Registered migrations and whether each one is applied](#get-zen-migrations-status) | `GET /zen/migrations/status`    | Master |

## List all registered schemas {#get-schemas}

`GET /schemas`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/schemas" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Get the schema for a class {#get-schemas-classname}

`GET /schemas/{className}`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/schemas/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Create or replace the schema of a class {#post-schemas-classname}

`POST /schemas/{className}`

**Acceso:** master key.

Create or replace the schema of a class (fields, classLevelPermissions, indexes)

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre                  | Tipo     | Requerido |
| ----------------------- | -------- | --------- |
| `fields`                | `object` | No        |
| `classLevelPermissions` | `object` | No        |
| `clp`                   | `object` | No        |
| `indexes`               | `object` | No        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/schemas/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Update a schema {#put-schemas-classname}

`PUT /schemas/{className}`

**Acceso:** master key.

Update a schema: add fields (or remove them with `{"__op": "Delete"}`), classLevelPermissions, indexes

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre                  | Tipo     | Requerido |
| ----------------------- | -------- | --------- |
| `fields`                | `object` | No        |
| `classLevelPermissions` | `object` | No        |
| `clp`                   | `object` | No        |
| `indexes`               | `object` | No        |

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/schemas/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Delete an empty class {#delete-schemas-classname}

`DELETE /schemas/{className}`

**Acceso:** master key.

Delete an empty class: its schema and its collection (255 if it has objects)

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/schemas/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Revert the last applied migrations {#post-zen-migrations-rollback}

`POST /zen/migrations/rollback`

**Acceso:** master key.

Revert the last applied migrations (body: `{ steps }`, 1 by default)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/migrations/rollback" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Apply the pending migrations, in name order {#post-zen-migrations-run}

`POST /zen/migrations/run`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/migrations/run" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Registered migrations and whether each one is applied {#get-zen-migrations-status}

`GET /zen/migrations/status`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/migrations/status" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
