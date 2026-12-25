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

| Operación                                                                | Ruta                                            | Acceso |
| ------------------------------------------------------------------------ | ----------------------------------------------- | ------ |
| [Proveedor, clases y contadores de las cells](#get-zen-cells)            | `GET /zen/cells`                                | Master |
| [Cells existentes de una clase](#get-zen-cells-binding)                  | `GET /zen/cells/{binding}`                      | Master |
| [Hiberna una cell](#post-zen-cells-binding-name-hibernate)               | `POST /zen/cells/{binding}/{name}/hibernate`    | Master |
| [Llama a un método de una cell](#post-zen-cells-binding-name-rpc-method) | `POST /zen/cells/{binding}/{name}/rpc/{method}` | Master |

## Proveedor, clases y contadores de las cells {#get-zen-cells}

`GET /zen/cells`

**Acceso:** master key.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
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

- `2XX`: correcto. La especificación no describe lo que devuelve.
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

- `2XX`: correcto. La especificación no describe lo que devuelve.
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

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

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
