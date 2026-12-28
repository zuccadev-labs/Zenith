---
title: "Celdas (API)"
sidebar_label: "Celdas"
description: "El proveedor de celdas, las celdas de una clase, su hibernación y las llamadas a sus métodos."
tipo: referencia
sidebar_position: 23
generado: zen generate docs
---

# Celdas

El proveedor de celdas, las celdas de una clase, su hibernación y las llamadas a sus métodos.

| Operación                                                                           | Ruta                                            | Acceso  |
| ----------------------------------------------------------------------------------- | ----------------------------------------------- | ------- |
| [Proveedor, clases y contadores de las cells](#get-zen-cells)                       | `GET /zen/cells`                                | Master  |
| [Cells existentes de una clase](#get-zen-cells-binding)                             | `GET /zen/cells/{binding}`                      | Master  |
| [Hiberna una cell](#post-zen-cells-binding-name-hibernate)                          | `POST /zen/cells/{binding}/{name}/hibernate`    | Master  |
| [Llama a un método de una cell](#post-zen-cells-binding-name-rpc-method)            | `POST /zen/cells/{binding}/{name}/rpc/{method}` | Master  |
| [Llamada de una celda de workerd a Zenith](#post-zen-cells-bindings)                | `POST /zen/cells/bindings`                      | Pública |
| [Llamada de una celda de workerd con un contenido](#post-zen-cells-bindings-stream) | `POST /zen/cells/bindings/stream`               | Pública |

## Proveedor, clases y contadores de las cells {#get-zen-cells}

`GET /zen/cells`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `provider`, `classes`, `classes[].className`, `classes[].binding`, `resident`, `activations`, `hibernations`, `alarms` o `provider`, `url`, `classes`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cells" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cells existentes de una clase {#get-zen-cells-binding}

`GET /zen/cells/{binding}`

**Acceso:** master key.

Con el proveedor local.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `binding` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `className`, `cells`, `cells[].id`, `cells[].name`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/cells/<binding>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Hiberna una cell {#post-zen-cells-binding-name-hibernate}

`POST /zen/cells/{binding}/{name}/hibernate`

**Acceso:** master key.

Hiberna ya la cell :name, si está inactiva.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `binding` | ruta | `string` | Sí        |
| `name`    | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `hibernated`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cells/<binding>/<name>/hibernate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Llama a un método de una cell {#post-zen-cells-binding-name-rpc-method}

`POST /zen/cells/{binding}/{name}/rpc/{method}`

**Acceso:** master key.

La cell se llama :name.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `binding` | ruta | `string` | Sí        |
| `name`    | ruta | `string` | Sí        |
| `method`  | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre | Tipo        | Requerido |
| ------ | ----------- | --------- |
| `args` | `unknown[]` | No        |

**Respuestas**

- `200`: correcto. Campos: `value`.
- `400`: correcto. Campos: `code`, `reason`, `error`.
- `404`: correcto. Campos: `code`, `reason`, `error`.
- Errores: `401`, `403`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cells/<binding>/<name>/rpc/<method>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Llamada de una celda de workerd a Zenith {#post-zen-cells-bindings}

`POST /zen/cells/bindings`

**Acceso:** pública, sin credenciales.

La hace el proyecto generado, con la cabecera Zen-Cells-Grant que Zenith firmó para esa llamada, esa clase, esa app y ese cliente. Sin ella responde 401.

**Cuerpo** (`application/json`)

| Nombre | Tipo        | Requerido | Descripción                                                                        |
| ------ | ----------- | --------- | ---------------------------------------------------------------------------------- |
| `op`   | `string`    | Sí        | La operación: db.find, ai.chat, ai.stream, functions.run, agents.turn, queue.send… |
| `args` | `unknown[]` | Sí        | Sus argumentos                                                                     |
| `id`   | `string`    | No        | Id de la llamada: repetida con el mismo, una escritura no se hace dos veces        |

**Respuestas**

- `200`: correcto. Campos: `value`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cells/bindings" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"op":"<op>","args":[]}'
```

## Llamada de una celda de workerd con un contenido {#post-zen-cells-bindings-stream}

`POST /zen/cells/bindings/stream`

**Acceso:** pública, sin credenciales.

Llamada de una celda de workerd con un contenido (R2)

Como POST /zen/cells/bindings, con la misma cabecera. El cuerpo es una línea de JSON con op y args, y después el contenido en trozos, cada uno tras su longitud (4 bytes) y con uno de longitud 0 al final; la respuesta, igual, con value en la línea.

**Cuerpo** (`application/octet-stream`)

El contenido del archivo, tal cual.

**Respuestas**

- `200`: correcto. `application/octet-stream`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/cells/bindings/stream" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @archivo
```
