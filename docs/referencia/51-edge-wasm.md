---
title: "Edge (WASM) (API)"
sidebar_label: "Edge (WASM)"
description: "Desplegar módulos WASM e invocar sus funciones."
tipo: referencia
sidebar_position: 51
generado: zen generate docs
---

# Edge (WASM)

Desplegar módulos WASM e invocar sus funciones.

:::note
Pieza opcional: estas rutas se montan con `features.edge: true` en `zen.config.ts`.
:::

| Operación                                                            | Ruta                                            | Acceso |
| -------------------------------------------------------------------- | ----------------------------------------------- | ------ |
| [Despliega un módulo WASM en el edge](#post-edge-deploy)             | `POST /edge/deploy`                             | Master |
| [Invoca una función WASM](#post-edge-invoke-modulename-functionname) | `POST /edge/invoke/{moduleName}/{functionName}` | Master |

## Despliega un módulo WASM en el edge {#post-edge-deploy}

`POST /edge/deploy`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/edge/deploy" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Invoca una función WASM {#post-edge-invoke-modulename-functionname}

`POST /edge/invoke/{moduleName}/{functionName}`

**Acceso:** master key.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido |
| -------------- | ---- | -------- | --------- |
| `moduleName`   | ruta | `string` | Sí        |
| `functionName` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/edge/invoke/<moduleName>/<functionName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::
