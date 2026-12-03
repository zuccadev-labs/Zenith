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

| Operación                                                                              | Ruta                                            | Acceso |
| -------------------------------------------------------------------------------------- | ----------------------------------------------- | ------ |
| [Cells provider, classes and counters](#get-zen-cells)                                 | `GET /zen/cells`                                | Master |
| [Cells of a class that exist](#get-zen-cells-binding)                                  | `GET /zen/cells/{binding}`                      | Master |
| [Hibernate the cell called :name now, if idle](#post-zen-cells-binding-name-hibernate) | `POST /zen/cells/{binding}/{name}/hibernate`    | Master |
| [Call a method of the cell called :name](#post-zen-cells-binding-name-rpc-method)      | `POST /zen/cells/{binding}/{name}/rpc/{method}` | Master |

## Cells provider, classes and counters {#get-zen-cells}

`GET /zen/cells`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/cells" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cells of a class that exist {#get-zen-cells-binding}

`GET /zen/cells/{binding}`

**Acceso:** master key.

Cells of a class that exist (local provider)

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `binding` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/cells/<binding>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Hibernate the cell called :name now, if idle {#post-zen-cells-binding-name-hibernate}

`POST /zen/cells/{binding}/{name}/hibernate`

**Acceso:** master key.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `binding` | ruta | `string` | Sí        |
| `name`    | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/cells/<binding>/<name>/hibernate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Call a method of the cell called :name {#post-zen-cells-binding-name-rpc-method}

`POST /zen/cells/{binding}/{name}/rpc/{method}`

**Acceso:** master key.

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

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/cells/<binding>/<name>/rpc/<method>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::
