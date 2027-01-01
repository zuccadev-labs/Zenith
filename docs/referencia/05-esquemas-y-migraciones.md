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

| Operación                                                                                   | Ruta                               | Acceso |
| ------------------------------------------------------------------------------------------- | ---------------------------------- | ------ |
| [Lista los esquemas](#get-schemas)                                                          | `GET /schemas`                     | Master |
| [Crea el esquema de la clase que dice el cuerpo](#post-schemas)                             | `POST /schemas`                    | Master |
| [Lee el esquema de una clase](#get-schemas-classname)                                       | `GET /schemas/{className}`         | Master |
| [Crea el esquema de una clase](#post-schemas-classname)                                     | `POST /schemas/{className}`        | Master |
| [Actualiza un esquema](#put-schemas-classname)                                              | `PUT /schemas/{className}`         | Master |
| [Borra una clase vacía](#delete-schemas-classname)                                          | `DELETE /schemas/{className}`      | Master |
| [Lista los índices que una clase tiene en la base de datos](#get-schemas-classname-indexes) | `GET /schemas/{className}/indexes` | Master |
| [Revierte las últimas migraciones aplicadas](#post-zen-migrations-rollback)                 | `POST /zen/migrations/rollback`    | Master |
| [Aplica las migraciones pendientes](#post-zen-migrations-run)                               | `POST /zen/migrations/run`         | Master |
| [Migraciones registradas y si están aplicadas](#get-zen-migrations-status)                  | `GET /zen/migrations/status`       | Master |

## Lista los esquemas {#get-schemas}

`GET /schemas`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].className`, `results[].fields`, `results[].classLevelPermissions`, `results[].clp`, `results[].indexes`, `results[].systemClass`, `results[].definedBy`, `results[].createdAt`, `results[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/schemas" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea el esquema de la clase que dice el cuerpo {#post-schemas}

`POST /schemas`

**Acceso:** master key.

Como `POST /schemas/:className`, con el nombre en `className` del cuerpo.

**Cuerpo** (`application/json`)

| Nombre                  | Tipo     | Requerido |
| ----------------------- | -------- | --------- |
| `fields`                | `object` | No        |
| `classLevelPermissions` | `object` | No        |
| `clp`                   | `object` | No        |
| `indexes`               | `object` | No        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `className`, `fields`, `classLevelPermissions`, `clp`, `indexes`, `systemClass`, `definedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/schemas" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee el esquema de una clase {#get-schemas-classname}

`GET /schemas/{className}`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `className`, `fields`, `classLevelPermissions`, `clp`, `indexes`, `systemClass`, `definedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/schemas/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea el esquema de una clase {#post-schemas-classname}

`POST /schemas/{className}`

**Acceso:** master key.

Campos, classLevelPermissions e índices. Responde 103 si la clase ya tiene esquema: se cambia con PUT.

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

- `200`: correcto. Campos: `objectId`, `className`, `fields`, `classLevelPermissions`, `clp`, `indexes`, `systemClass`, `definedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/schemas/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza un esquema {#put-schemas-classname}

`PUT /schemas/{className}`

**Acceso:** master key.

Añade campos (o los quita con `{"__op": "Delete"}`), classLevelPermissions e índices.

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

- `200`: correcto. Campos: `objectId`, `className`, `fields`, `classLevelPermissions`, `clp`, `indexes`, `systemClass`, `definedBy`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/schemas/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra una clase vacía {#delete-schemas-classname}

`DELETE /schemas/{className}`

**Acceso:** master key.

Borra su esquema y su colección. Responde 255 si tiene objetos.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/schemas/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los índices que una clase tiene en la base de datos {#get-schemas-classname-indexes}

`GET /schemas/{className}/indexes`

**Acceso:** master key.

Los de verdad, también los que crea el motor o alguien a mano. `declared` dice si está en el esquema.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `className` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].name`, `results[].fields`, `results[].unique`, `results[].sparse`, `results[].expireAfterSeconds`, `results[].declared`, `missing`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/schemas/<className>/indexes" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Revierte las últimas migraciones aplicadas {#post-zen-migrations-rollback}

`POST /zen/migrations/rollback`

**Acceso:** master key.

Solo las del proyecto, de la última aplicada hacia atrás; nunca las del motor (`engine: true` en el estado). Cuerpo: `{ steps }`, 1 por defecto.

**Cuerpo** (`application/json`)

| Nombre  | Tipo      | Requerido |
| ------- | --------- | --------- |
| `steps` | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `reverted`, `migrations`, `migrations[].name`, `migrations[].status`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/migrations/rollback" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Aplica las migraciones pendientes {#post-zen-migrations-run}

`POST /zen/migrations/run`

**Acceso:** master key.

Por orden de nombre.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `applied`, `migrations`, `migrations[].name`, `migrations[].status`, `migrations[].durationMs`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/migrations/run" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Migraciones registradas y si están aplicadas {#get-zen-migrations-status}

`GET /zen/migrations/status`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `total`, `pending`, `migrations`, `migrations[].name`, `migrations[].status`, `migrations[].registered`, `migrations[].engine`, `migrations[].appliedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/migrations/status" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
