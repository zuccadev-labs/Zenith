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

| Operación                                                                 | Ruta                                            | Acceso |
| ------------------------------------------------------------------------- | ----------------------------------------------- | ------ |
| [Lista los hooks de función](#get-hooks-functions)                        | `GET /hooks/functions`                          | Master |
| [Crea un hook de función](#post-hooks-functions)                          | `POST /hooks/functions`                         | Master |
| [Lee un hook de función](#get-hooks-functions-functionname)               | `GET /hooks/functions/{functionName}`           | Master |
| [Actualiza un hook de función](#put-hooks-functions-functionname)         | `PUT /hooks/functions/{functionName}`           | Master |
| [Lista los hooks de trigger](#get-hooks-triggers)                         | `GET /hooks/triggers`                           | Master |
| [Crea un hook de trigger](#post-hooks-triggers)                           | `POST /hooks/triggers`                          | Master |
| [Lee un hook de trigger](#get-hooks-triggers-classname-triggername)       | `GET /hooks/triggers/{className}/{triggerName}` | Master |
| [Actualiza un hook de trigger](#put-hooks-triggers-classname-triggername) | `PUT /hooks/triggers/{className}/{triggerName}` | Master |

## Lista los hooks de función {#get-hooks-functions}

`GET /hooks/functions`

**Acceso:** master key.

Lista los hooks de función (Parse Server)

**Respuestas**

- `200`: correcto. Lista de `functionName`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/hooks/functions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea un hook de función {#post-hooks-functions}

`POST /hooks/functions`

**Acceso:** master key.

Crea un hook de función: `{ functionName, url }`

**Cuerpo** (`application/json`)

| Nombre         | Tipo     | Requerido |
| -------------- | -------- | --------- |
| `functionName` | `string` | Sí        |
| `url`          | `string` | Sí        |

**Respuestas**

- `201`: creado. Campos: `functionName`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/hooks/functions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"functionName":"<functionName>","url":"<url>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un hook de función {#get-hooks-functions-functionname}

`GET /hooks/functions/{functionName}`

**Acceso:** master key.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido | Descripción            |
| -------------- | ---- | -------- | --------- | ---------------------- |
| `functionName` | ruta | `string` | Sí        | Ejemplo: `helloWorld`. |

**Respuestas**

- `200`: correcto. Campos: `functionName`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/hooks/functions/helloWorld" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza un hook de función {#put-hooks-functions-functionname}

`PUT /hooks/functions/{functionName}`

**Acceso:** master key.

Actualiza un hook de función: cambia su url, o lo borra con `{ __op: "Delete" }`

**Parámetros**

| Nombre         | En   | Tipo     | Requerido | Descripción            |
| -------------- | ---- | -------- | --------- | ---------------------- |
| `functionName` | ruta | `string` | Sí        | Ejemplo: `helloWorld`. |

**Cuerpo** (`application/json`)

| Nombre | Tipo       | Requerido | Descripción   |
| ------ | ---------- | --------- | ------------- |
| `url`  | `string`   | No        |               |
| `__op` | `"Delete"` | No        | Borra el hook |

**Respuestas**

- `200`: correcto. Campos: `functionName`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/hooks/functions/helloWorld" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los hooks de trigger {#get-hooks-triggers}

`GET /hooks/triggers`

**Acceso:** master key.

Lista los hooks de trigger (Parse Server)

**Respuestas**

- `200`: correcto. Lista de `className`, `triggerName`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/hooks/triggers" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea un hook de trigger {#post-hooks-triggers}

`POST /hooks/triggers`

**Acceso:** master key.

Crea un hook de trigger: `{ className, triggerName, url }`

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `className`   | `string` | Sí        |
| `triggerName` | `string` | Sí        |
| `url`         | `string` | Sí        |

**Respuestas**

- `201`: creado. Campos: `className`, `triggerName`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/hooks/triggers" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"className":"<className>","triggerName":"<triggerName>","url":"<url>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un hook de trigger {#get-hooks-triggers-classname-triggername}

`GET /hooks/triggers/{className}/{triggerName}`

**Acceso:** master key.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido | Descripción           |
| ------------- | ---- | -------- | --------- | --------------------- |
| `className`   | ruta | `string` | Sí        | Ejemplo: `GameScore`. |
| `triggerName` | ruta | `string` | Sí        |                       |

**Respuestas**

- `200`: correcto. Campos: `className`, `triggerName`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/hooks/triggers/GameScore/<triggerName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza un hook de trigger {#put-hooks-triggers-classname-triggername}

`PUT /hooks/triggers/{className}/{triggerName}`

**Acceso:** master key.

Actualiza un hook de trigger: cambia su url, o lo borra con `{ __op: "Delete" }`

**Parámetros**

| Nombre        | En   | Tipo     | Requerido | Descripción           |
| ------------- | ---- | -------- | --------- | --------------------- |
| `className`   | ruta | `string` | Sí        | Ejemplo: `GameScore`. |
| `triggerName` | ruta | `string` | Sí        |                       |

**Cuerpo** (`application/json`)

| Nombre | Tipo       | Requerido | Descripción   |
| ------ | ---------- | --------- | ------------- |
| `url`  | `string`   | No        |               |
| `__op` | `"Delete"` | No        | Borra el hook |

**Respuestas**

- `200`: correcto. Campos: `className`, `triggerName`, `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/hooks/triggers/GameScore/<triggerName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::
