---
title: "Orquestador de agentes (API)"
sidebar_label: "Orquestador de agentes"
description: "Registrar agentes y lanzar ejecuciones."
tipo: referencia
sidebar_position: 44
generado: zen generate docs
---

# Orquestador de agentes

Registrar agentes y lanzar ejecuciones.

:::note
Pieza opcional: estas rutas se montan con `features.agents: true` en `zen.config.ts`.
:::

| Operación                                     | Ruta                      | Acceso |
| --------------------------------------------- | ------------------------- | ------ |
| [List registered agents](#get-agents)         | `GET /agents`             | Master |
| [Register a new agent](#post-agents)          | `POST /agents`            | Master |
| [Execute an agent run](#post-agents-name-run) | `POST /agents/{name}/run` | Master |

## List registered agents {#get-agents}

`GET /agents`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/agents" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Register a new agent {#post-agents}

`POST /agents`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/agents" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Execute an agent run {#post-agents-name-run}

`POST /agents/{name}/run`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre          | Tipo      | Requerido |
| --------------- | --------- | --------- |
| `input`         | `string`  | Sí        |
| `maxIterations` | `integer` | No        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/agents/<name>/run" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"input":"<input>"}'
```

:::info
La master key solo se acepta desde localhost.
:::
