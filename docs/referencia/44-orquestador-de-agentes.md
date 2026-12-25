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

| Operación                                  | Ruta                      | Acceso |
| ------------------------------------------ | ------------------------- | ------ |
| [Lista los agentes guardados](#get-agents) | `GET /agents`             | Master |
| [Guarda un agente](#post-agents)           | `POST /agents`            | Master |
| [Borra un agente](#delete-agents-name)     | `DELETE /agents/{name}`   | Master |
| [Ejecuta un agente](#post-agents-name-run) | `POST /agents/{name}/run` | Master |

## Lista los agentes guardados {#get-agents}

`GET /agents`

**Acceso:** master key.

Con acceso de solo lectura, sin `systemPrompt`.

**Respuestas**

- `200`: correcto. Campos: `agents`, `definitions`, `definitions[].name`, `definitions[].description`, `definitions[].systemPrompt`, `definitions[].tools`, `definitions[].provider`, `definitions[].model`, `definitions[].temperature`, `definitions[].maxTokens`, `definitions[].timeoutMs`, `definitions[].maxRunTokens`, `definitions[].maxIterations`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/agents" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Guarda un agente {#post-agents}

`POST /agents`

**Acceso:** master key.

Sustituye al que tenga el mismo nombre.

**Cuerpo** (`application/json`)

| Nombre          | Tipo       | Requerido |
| --------------- | ---------- | --------- |
| `name`          | `string`   | Sí        |
| `description`   | `string`   | No        |
| `systemPrompt`  | `string`   | Sí        |
| `tools`         | `string[]` | No        |
| `provider`      | `string`   | No        |
| `model`         | `string`   | No        |
| `temperature`   | `number`   | No        |
| `maxTokens`     | `integer`  | No        |
| `timeoutMs`     | `integer`  | No        |
| `maxRunTokens`  | `integer`  | No        |
| `maxIterations` | `integer`  | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `registered`, `name`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/agents" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","systemPrompt":"<systemPrompt>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un agente {#delete-agents-name}

`DELETE /agents/{name}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Vacío.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/agents/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Ejecuta un agente {#post-agents-name-run}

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

- `200`: correcto. Campos: `agentName`, `iterations`, `iterations[].thought`, `iterations[].action`, `iterations[].action.tool`, `iterations[].action.input`, `iterations[].observation`, `finalAnswer`, `durationMs`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/agents/<name>/run" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"input":"<input>"}'
```

:::info
La master key solo se acepta desde localhost.
:::
