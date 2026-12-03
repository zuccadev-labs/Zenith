---
title: "Hooks de Parse Server (API)"
sidebar_label: "Hooks de Parse Server"
description: "Hooks de funciones y de triggers que llaman a una URL externa, como en Parse Server."
tipo: referencia
sidebar_position: 9
generado: zen generate docs
---

# Hooks de Parse Server

Hooks de funciones y de triggers que llaman a una URL externa, como en Parse Server.

| Operación                                                                                           | Ruta                                            | Acceso |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------ |
| [List function hooks](#get-hooks-functions)                                                         | `GET /hooks/functions`                          | Master |
| [Create a function hook](#post-hooks-functions)                                                     | `POST /hooks/functions`                         | Master |
| [Get a function hook](#get-hooks-functions-functionname)                                            | `GET /hooks/functions/{functionName}`           | Master |
| [Update its url, or delete it with `{ __op: "Delete" }`](#put-hooks-functions-functionname)         | `PUT /hooks/functions/{functionName}`           | Master |
| [List trigger hooks](#get-hooks-triggers)                                                           | `GET /hooks/triggers`                           | Master |
| [Create a trigger hook](#post-hooks-triggers)                                                       | `POST /hooks/triggers`                          | Master |
| [Get a trigger hook](#get-hooks-triggers-classname-triggername)                                     | `GET /hooks/triggers/{className}/{triggerName}` | Master |
| [Update its url, or delete it with `{ __op: "Delete" }`](#put-hooks-triggers-classname-triggername) | `PUT /hooks/triggers/{className}/{triggerName}` | Master |

## List function hooks {#get-hooks-functions}

`GET /hooks/functions`

**Acceso:** master key.

List function hooks (Parse Server)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/hooks/functions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Create a function hook {#post-hooks-functions}

`POST /hooks/functions`

**Acceso:** master key.

Create a function hook: `{ functionName, url }`

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/hooks/functions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Get a function hook {#get-hooks-functions-functionname}

`GET /hooks/functions/{functionName}`

**Acceso:** master key.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido | Descripción            |
| -------------- | ---- | -------- | --------- | ---------------------- |
| `functionName` | ruta | `string` | Sí        | Ejemplo: `helloWorld`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/hooks/functions/helloWorld" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Update its url, or delete it with `{ __op: "Delete" }` {#put-hooks-functions-functionname}

`PUT /hooks/functions/{functionName}`

**Acceso:** master key.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido | Descripción            |
| -------------- | ---- | -------- | --------- | ---------------------- |
| `functionName` | ruta | `string` | Sí        | Ejemplo: `helloWorld`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/hooks/functions/helloWorld" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## List trigger hooks {#get-hooks-triggers}

`GET /hooks/triggers`

**Acceso:** master key.

List trigger hooks (Parse Server)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/hooks/triggers" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Create a trigger hook {#post-hooks-triggers}

`POST /hooks/triggers`

**Acceso:** master key.

Create a trigger hook: `{ className, triggerName, url }`

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/hooks/triggers" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Get a trigger hook {#get-hooks-triggers-classname-triggername}

`GET /hooks/triggers/{className}/{triggerName}`

**Acceso:** master key.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido | Descripción           |
| ------------- | ---- | -------- | --------- | --------------------- |
| `className`   | ruta | `string` | Sí        | Ejemplo: `GameScore`. |
| `triggerName` | ruta | `string` | Sí        |                       |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/hooks/triggers/GameScore/<triggerName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Update its url, or delete it with `{ __op: "Delete" }` {#put-hooks-triggers-classname-triggername}

`PUT /hooks/triggers/{className}/{triggerName}`

**Acceso:** master key.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido | Descripción           |
| ------------- | ---- | -------- | --------- | --------------------- |
| `className`   | ruta | `string` | Sí        | Ejemplo: `GameScore`. |
| `triggerName` | ruta | `string` | Sí        |                       |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/hooks/triggers/GameScore/<triggerName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
