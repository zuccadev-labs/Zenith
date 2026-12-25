---
title: "Agentes ADK (API)"
sidebar_label: "Agentes ADK"
description: "Agentes de IA disponibles, sus ejecuciones y sus sesiones de conversación."
tipo: referencia
sidebar_position: 43
generado: zen generate docs
---

# Agentes ADK

Agentes de IA disponibles, sus ejecuciones y sus sesiones de conversación.

| Operación                                                                                      | Ruta                                                       | Acceso  |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------- |
| [Lista los agentes ADK](#get-zen-agents)                                                       | `GET /zen/agents`                                          | Master  |
| [Lee la definición de un agente](#get-zen-agents-agentid)                                      | `GET /zen/agents/{agentId}`                                | Master  |
| [Ejecuta un agente con una entrada](#post-zen-agents-agentid-run)                              | `POST /zen/agents/{agentId}/run`                           | Master  |
| [Crea una sesión de conversación con un agente](#post-zen-agents-agentid-sessions)             | `POST /zen/agents/{agentId}/sessions`                      | Usuario |
| [Historial de una sesión de conversación](#get-zen-agents-agentid-sessions-sessionid-messages) | `GET /zen/agents/{agentId}/sessions/{sessionId}/messages`  | Usuario |
| [Un turno de la sesión](#post-zen-agents-agentid-sessions-sessionid-messages)                  | `POST /zen/agents/{agentId}/sessions/{sessionId}/messages` | Usuario |

## Lista los agentes ADK {#get-zen-agents}

`GET /zen/agents`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `agents`, `agents[].id`, `agents[].name`, `agents[].description`, `agents[].systemPrompt`, `agents[].model`, `agents[].provider`, `agents[].temperature`, `agents[].maxTokens`, `agents[].timeoutMs`, `agents[].maxRunTokens`, `agents[].isBuiltin`, `agents[].userAccess`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/agents" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee la definición de un agente {#get-zen-agents-agentid}

`GET /zen/agents/{agentId}`

**Acceso:** master key.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `agentId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `id`, `name`, `description`, `systemPrompt`, `model`, `provider`, `temperature`, `maxTokens`, `timeoutMs`, `maxRunTokens`, `isBuiltin`, `userAccess`, `tools`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/agents/<agentId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Ejecuta un agente con una entrada {#post-zen-agents-agentid-run}

`POST /zen/agents/{agentId}/run`

**Acceso:** master key.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `agentId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre      | Tipo     | Requerido | Descripción                          |
| ----------- | -------- | --------- | ------------------------------------ |
| `input`     | `string` | Sí        |                                      |
| `sessionId` | `string` | No        | Sigue una conversación que ya existe |

**Respuestas**

- `200`: correcto. Campos: `agentId`, `sessionId`, `finalAnswer`, `iterations`, `iterations[].thought`, `iterations[].action`, `iterations[].action.tool`, `iterations[].action.input`, `iterations[].observation`, `durationMs`, `turn`, `backend`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/agents/<agentId>/run" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"input":"<input>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea una sesión de conversación con un agente {#post-zen-agents-agentid-sessions}

`POST /zen/agents/{agentId}/sessions`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `agentId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `201`: creado. Campos: `objectId`, `agentId`, `createdAt`, `updatedAt`, `ACL`, `messages`, `messages[].role`, `messages[].content`, `messages[].timestamp`, `userId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/agents/<agentId>/sessions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Historial de una sesión de conversación {#get-zen-agents-agentid-sessions-sessionid-messages}

`GET /zen/agents/{agentId}/sessions/{sessionId}/messages`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `agentId`   | ruta | `string` | Sí        |
| `sessionId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `sessionId`, `agentId`, `history`, `history[].role`, `history[].content`, `history[].timestamp`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/agents/<agentId>/sessions/<sessionId>/messages" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Un turno de la sesión {#post-zen-agents-agentid-sessions-sessionid-messages}

`POST /zen/agents/{agentId}/sessions/{sessionId}/messages`

**Acceso:** usuario con sesión.

Uno a la vez por sesión, con su historial.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `agentId`   | ruta | `string` | Sí        |
| `sessionId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre  | Tipo     | Requerido |
| ------- | -------- | --------- |
| `input` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `agentId`, `sessionId`, `finalAnswer`, `iterations`, `iterations[].thought`, `iterations[].action`, `iterations[].action.tool`, `iterations[].action.input`, `iterations[].observation`, `durationMs`, `turn`, `backend`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/agents/<agentId>/sessions/<sessionId>/messages" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"input":"<input>"}'
```
