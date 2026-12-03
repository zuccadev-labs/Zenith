---
title: "Workflows (API)"
sidebar_label: "Workflows"
description: "Definir workflows y lanzarlos a mano."
tipo: referencia
sidebar_position: 60
generado: zen generate docs
---

# Workflows

Definir workflows y lanzarlos a mano.

:::note
Pieza opcional: estas rutas se montan con `features.workflow: true` en `zen.config.ts`.
:::

| Operación                                                   | Ruta                             | Acceso |
| ----------------------------------------------------------- | -------------------------------- | ------ |
| [Define a new workflow](#post-workflows)                    | `POST /workflows`                | Master |
| [Manually trigger a workflow](#post-workflows-name-execute) | `POST /workflows/{name}/execute` | Master |

## Define a new workflow {#post-workflows}

`POST /workflows`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/workflows" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Manually trigger a workflow {#post-workflows-name-execute}

`POST /workflows/{name}/execute`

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
curl -X POST "http://localhost:1337/workflows/<name>/execute" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
