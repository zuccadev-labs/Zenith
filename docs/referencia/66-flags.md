---
title: "Flags (API)"
sidebar_label: "Flags"
description: "Rutas de Flags."
tipo: referencia
sidebar_position: 66
generado: zen generate docs
---

# Flags

Rutas de Flags.

| Operación                                                             | Ruta                             | Acceso  |
| --------------------------------------------------------------------- | -------------------------------- | ------- |
| [Los interruptores de función de quien llama](#get-flags)             | `GET /flags`                     | Pública |
| [Lista los interruptores de función](#get-zen-flags)                  | `GET /zen/flags`                 | Master  |
| [Crea un interruptor de función](#post-zen-flags)                     | `POST /zen/flags`                | Master  |
| [Lee un interruptor de función](#get-zen-flags-name)                  | `GET /zen/flags/{name}`          | Master  |
| [Cambia un interruptor de función](#put-zen-flags-name)               | `PUT /zen/flags/{name}`          | Master  |
| [Borra un interruptor de función](#delete-zen-flags-name)             | `DELETE /zen/flags/{name}`       | Master  |
| [Prueba un interruptor con una persona](#get-zen-flags-name-evaluate) | `GET /zen/flags/{name}/evaluate` | Master  |

## Los interruptores de función de quien llama {#get-flags}

`GET /flags`

**Acceso:** pública, sin credenciales.

`{ flags: { nombre: true | false } }`, según la sesión o, sin ella, la instalación (X-Parse-Installation-Id). Solo los marcados con clientVisible; nunca sus reglas.

**Respuestas**

- `200`: correcto. Campos: `flags`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/flags" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista los interruptores de función {#get-zen-flags}

`GET /zen/flags`

**Acceso:** master key.

`{ results }`, por nombre, con sus reglas.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].description`, `results[].enabled`, `results[].rolloutPercentage`, `results[].targeting`, `results[].targeting.users`, `results[].targeting.roles`, `results[].targeting.segments`, `results[].targeting.beta`, `results[].clientVisible`, `results[].createdAt`, `results[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/flags" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea un interruptor de función {#post-zen-flags}

`POST /zen/flags`

**Acceso:** master key.

Cuerpo: name y, opcionales, description, enabled, rolloutPercentage (0 a 100), targeting `{ users, roles, segments, beta }` y clientVisible. Nace apagado si no dices otra cosa. Un nombre que ya existe responde 409 (137).

**Cuerpo** (`application/json`)

| Nombre               | Tipo       | Requerido |
| -------------------- | ---------- | --------- |
| `description`        | `string`   | No        |
| `enabled`            | `boolean`  | No        |
| `rolloutPercentage`  | `number`   | No        |
| `targeting`          | `object`   | No        |
| `targeting.users`    | `string[]` | No        |
| `targeting.roles`    | `string[]` | No        |
| `targeting.segments` | `string[]` | No        |
| `targeting.beta`     | `boolean`  | No        |
| `clientVisible`      | `boolean`  | No        |
| `name`               | `string`   | Sí        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `description`, `enabled`, `rolloutPercentage`, `targeting`, `targeting.users`, `targeting.roles`, `targeting.segments`, `targeting.beta`, `clientVisible`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/flags" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un interruptor de función {#get-zen-flags-name}

`GET /zen/flags/{name}`

**Acceso:** master key.

Con sus reglas.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `enabled`, `rolloutPercentage`, `targeting`, `targeting.users`, `targeting.roles`, `targeting.segments`, `targeting.beta`, `clientVisible`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/flags/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia un interruptor de función {#put-zen-flags-name}

`PUT /zen/flags/{name}`

**Acceso:** master key.

Solo los campos que llegan: description, enabled, rolloutPercentage (0 a 100), targeting `{ users, roles, segments, beta }` y clientVisible. targeting se sustituye entero.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre               | Tipo       | Requerido |
| -------------------- | ---------- | --------- |
| `description`        | `string`   | No        |
| `enabled`            | `boolean`  | No        |
| `rolloutPercentage`  | `number`   | No        |
| `targeting`          | `object`   | No        |
| `targeting.users`    | `string[]` | No        |
| `targeting.roles`    | `string[]` | No        |
| `targeting.segments` | `string[]` | No        |
| `targeting.beta`     | `boolean`  | No        |
| `clientVisible`      | `boolean`  | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `enabled`, `rolloutPercentage`, `targeting`, `targeting.users`, `targeting.roles`, `targeting.segments`, `targeting.beta`, `clientVisible`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/flags/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un interruptor de función {#delete-zen-flags-name}

`DELETE /zen/flags/{name}`

**Acceso:** master key.

Uno que no existe está apagado para todos.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/flags/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Prueba un interruptor con una persona {#get-zen-flags-name-evaluate}

`GET /zen/flags/{name}/evaluate`

**Acceso:** master key.

Con ?userId= o ?installationId=. Responde `{ name, enabled, reason }`: off, everyone, target, rollout o not-included.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `name`, `enabled`, `reason`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/flags/<name>/evaluate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
