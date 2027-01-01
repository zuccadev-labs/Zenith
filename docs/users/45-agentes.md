---
description: "Agentes: un prompt con herramientas que consulta y actúa sobre tus datos con los permisos de quien pregunta."
tipo: guia
---

# ¿Cómo creo un agente?

Un agente es un prompt con una lista de herramientas: el modelo pide las que necesita, Zenith las ejecuta y el modelo
responde con lo que ha leído. Usa el modelo del proyecto, así que configura antes un
[proveedor](./41-modelos-de-ia.md):

```ts
// zen.config.ts
features: { ai: true, agents: true },
aiConfig: { defaultProvider: "anthropic", defaultModel: "claude-opus-5-6" },
```

Los agentes de negocio y los tuyos vienen encendidos. `agents: true` añade los que se guardan por la API.

## Un agente tuyo

Regístralo al cargar Cloud Code:

```ts
import { Zen } from "@zuccadev-labs/zenith";

Zen.Agents.registerAgent({
  id: "mis_tareas",
  name: "Mis tareas",
  description: "Responde sobre las tareas del usuario",
  systemPrompt: "Responde en una frase, en español.",
  isBuiltin: false,
  userAccess: true,
  tools: [{
    name: "tareas",
    description: "Las tareas del usuario con ese estado",
    parameters: { estado: { type: "string", description: "todo o done", required: true } },
    handler: ({ estado }) => Zen.DB.find("Task", { where: { status: estado } }),
  }],
});

Zen.Cloud.define("preguntar", async (req) => {
  const { finalAnswer } = await Zen.Agents.run("mis_tareas", String(req.params.pregunta));
  return finalAnswer;
}, { requireUser: true });
```

- **Permisos:** la herramienta corre en la petición del usuario: `Zen.DB` aplica sus permisos y `ctx.user` (el segundo
  argumento) dice quién es. Sin usuario (un job, un paso de un [workflow](./30-workflows.md)), solo lee lo público:
  para darle acceso total, `Zen.Agents.run(id, texto, { useMasterKey: true })`, y nunca con un texto que haya escrito
  otra persona, porque el modelo puede hacer lo que diga. En una herramienta, no uses `useMasterKey` sin comprobar antes qué pide: los argumentos los escribe el modelo.
- **Solo su lista:** un agente no puede usar una herramienta que no esté en `tools`. Para compartir una entre agentes,
  regístrala con `Zen.Agents.registerTool` y pon su nombre.
- **Modelo:** `provider` y `model` eligen otro de `aiConfig`; sin ellos, el del proyecto.
- **Límite:** cada llamada al modelo cuenta en el
  [límite del usuario](./41-modelos-de-ia.md#límites-por-usuario), salvo en un job o con `useMasterKey`.
- **Topes de cada turno:** 8 llamadas al modelo, 5 minutos (`timeoutMs`) y 200.000 tokens (`maxRunTokens`). Al llegar a
  uno, el turno falla con un error; no hay respuesta a medias.

Con `userAccess: true`, los usuarios pueden tener [sesiones](./11-celdas.md#sesiones-de-usuarios) con el agente: una
conversación que recuerda los turnos anteriores.

## Los que trae Zenith

| Agente             | Para qué                                | Herramientas                           |
| ------------------ | --------------------------------------- | -------------------------------------- |
| `crm_assistant`    | Consultar el CRM, crear tareas y avisar | Todas                                  |
| `lead_scorer`      | Puntuar leads                           | `search_contacts`, `get_deal_pipeline` |
| `marketing_writer` | Escribir correos y textos               | `search_contacts`, `segment_users`     |
| `segment_analyzer` | Proponer grupos de clientes             | `segment_users`, `search_contacts`     |
| `support_agent`    | Responder a clientes                    | `search_contacts`, `send_notification` |

Se usan con la master key (`POST /zen/agents/:agentId/run`) o desde la acción `run_agent` de una
[automatización](./28-automatizaciones.md#ejecutar-un-agente), que actúa como quien escribió el registro.
`create_task`, `send_notification` y `segment_users` necesitan las piezas `collaboration`, `notifications` y `search`,
esta con la [búsqueda por significado](./44-busqueda.md#buscar-por-significado) en `Contact` o `Lead`.

## Agentes guardados por la API

`POST /agents` guarda un agente en la base de datos; corre en cualquier réplica y sigue ahí tras un reinicio. Todo es
de la master key:

```bash
curl -X POST $Z/agents -H "X-Parse-Master-Key: …" -H "content-type: application/json" \
  -d '{"name":"saluda","systemPrompt":"Saluda en español.","tools":[]}'
curl -X POST $Z/agents/saluda/run -H "X-Parse-Master-Key: …" -H "content-type: application/json" \
  -d '{"input":"hola"}'
```

Un agente acepta también `maxIterations` (10 por defecto, 50 como mucho), `timeoutMs` y `maxRunTokens`.
`GET /agents` los lista con su definición y `DELETE /agents/:name` borra uno. Sus herramientas son código: las
registras con `registerTool` de la capacidad `agents`, en cada servidor.

## Errores

Si el modelo falla, el agente falla: nunca responde con tu propio texto. Sin la pieza `ai` o sin proveedor, 501
(código 502); los demás son los de [Modelos de IA](./41-modelos-de-ia.md#errores). Una herramienta que falla no corta el
turno: el modelo lee el error y decide.

## Lo que no he comprobado

- **Con un modelo de verdad.** Las pruebas usan un servidor falso con la API de OpenAI. No he medido lo bien que
  responden los agentes de Zenith.

## Relacionado

- [Modelos de IA](./41-modelos-de-ia.md), [Vectores](./29-vectores.md) y [Celdas](./11-celdas.md#agentes).
- [Piezas](./10-piezas.md): `agents.adk` y `agents.orchestrator`.
- Código: `zenith-backend/src/traits/agents/`.
