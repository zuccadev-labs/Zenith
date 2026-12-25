---
description: "Conecta Claude, OpenAI, Gemini o un modelo en tu máquina: chat, respuestas por trozos, herramientas, respuestas con tus documentos y límites por usuario."
tipo: guia
---

# ¿Cómo uso un modelo de IA en mi app?

Con la pieza `ai`. Eliges el proveedor en `zen.config.ts`, pones su clave en el entorno y llamas a `Zen.AI` desde Cloud
Code. La clave nunca llega a tu web ni a tu app móvil.

## Configurar un proveedor

Con uno solo basta esto:

```ts
// zen.config.ts
features: { ai: true },
aiConfig: { defaultProvider: "anthropic", defaultModel: "claude-opus-5-6" },
// entorno: ANTHROPIC_API_KEY
```

Con varios, dales nombre:

```ts
aiConfig: {
  defaultProvider: "claude",
  providers: {
    claude: { kind: "anthropic", model: "claude-opus-5-6" },
    google: { kind: "gemini", model: "<modelo>", embeddingModel: "gemini-embedding-2" },
    local: { kind: "openai-compatible", baseURL: "http://ollama:11434/v1", model: "<modelo>" },
  },
},
```

| `kind`              | Qué es                                                           | Clave                             | Embeddings |
| ------------------- | ---------------------------------------------------------------- | --------------------------------- | ---------- |
| `anthropic`         | Claude                                                           | `ANTHROPIC_API_KEY`               | No tiene   |
| `openai`            | OpenAI                                                           | `OPENAI_API_KEY`                  | Sí         |
| `gemini`            | Google Gemini                                                    | `GEMINI_API_KEY`                  | Sí         |
| `openai-compatible` | Cualquier servidor con la API de OpenAI: Ollama, vLLM, LM Studio | Solo la suya, si pide: ver debajo | Si las da  |

`ZENITH_AI_<NOMBRE>_API_KEY` es la clave de un proveedor concreto (`ZENITH_AI_LOCAL_API_KEY`) y manda sobre la general.
A un servidor compatible nunca se le envía tu `OPENAI_API_KEY`. Si falta una clave, Zenith no arranca y dice cuál.

- **`model`** es el modelo por defecto; cada llamada puede pedir otro. Mira los nombres en la web del proveedor.
- **`params`** añade campos tal cual a cada petición, para opciones propias de esa API (`reasoning_effort`…).
- **`timeoutMs`** es lo que se espera a cada respuesta: 2 minutos por defecto.

## Preguntar

```ts
import { Zen } from "@zuccadev-labs/zenith";

Zen.Cloud.define("resumir", async (req) => {
  const { text } = await Zen.AI.chat([
    { role: "system", content: "Resume en una frase, en español." },
    { role: "user", content: req.params.texto },
  ], { maxTokens: 2000 });
  return text;
}, { requireUser: true });
```

La respuesta trae `text`, `stopReason`, `usage` (tokens de entrada y de salida) y `message`, que es lo que añades a la
lista para seguir la conversación. Mira `stopReason` antes de fiarte del texto: `length` es que se cortó y `refusal`,
que el modelo no quiso contestar.

`temperature` se envía a todos menos a Claude, cuya API ya no la admite.

**Por trozos**, mientras el modelo escribe:

```ts
for await (const e of Zen.AI.stream("Cuéntame un cuento")) {
  if (e.type === "text") enviar(e.text);
  else console.log(e.reply.usage); // "done": la respuesta entera
}
```

## Darle herramientas

`Zen.AI.run` deja que el modelo llame a funciones tuyas hasta que tiene la respuesta:

```ts
Zen.Cloud.define("asistente", async (req) => {
  const { reply } = await Zen.AI.run(req.params.pregunta, {
    tools: [{
      name: "mis_tareas",
      description: "Las tareas pendientes del usuario",
      parameters: { type: "object", properties: {} },
      run: () => Zen.DB.find("Task", { where: { status: "todo" } }),
    }],
  });
  return reply.text;
}, { requireUser: true });
```

- La función corre en la petición del usuario: `Zen.DB` aplica sus permisos. No uses `useMasterKey` dentro de una
  herramienta sin comprobar antes qué pide: los argumentos los escribe el modelo.
- Solo se ejecutan las herramientas de esa llamada. Si una falla, el modelo recibe el error y decide.
- Tras 10 respuestas pidiendo herramientas (`maxIterations`) la llamada falla con un error.

## Responder con tus documentos

Con la pieza `vectordb` también encendida, `Zen.AI.rag` busca los textos más parecidos a la pregunta y se los da al
modelo, solo los que el usuario puede leer:

```ts
const { text, sources } = await Zen.AI.rag("¿Cuánto tengo para devolverlo?", { collection: "faq" });
```

Guarda antes los textos como en [Vectores](./29-vectores.md). Si un proveedor tiene `embeddingModel`, `vectordb` lo usa
para convertir textos, salvo que tenga su propio embedder.

## Límites por usuario

Cada usuario puede provocar 20 llamadas al modelo por minuto. Cámbialo, o añade un tope por día:

```ts
aiConfig: { /* … */ limits: { perUserPerMinute: 10, perUserPerDay: 200 } },
```

Al pasarse, responde 429 con el código 155. Las réplicas comparten la cuenta si el límite de peticiones se guarda en
MongoDB ([Seguridad](./05-seguridad.md)).

- Cuentan las llamadas al modelo: una de `Zen.AI.run` con tres vueltas son tres. Los embeddings no cuentan.
- Las peticiones sin sesión ni API key comparten una sola cuenta.
- `useMasterKey: true` es para el trabajo del servidor: no cuenta. Los jobs tampoco.

## Por HTTP

`POST /ai/chat`, `POST /ai/rag` y `GET /ai/providers` son de la master key
([rutas](../referencia/README.md)). Con `stream: true`, `/ai/chat` responde con eventos (`text/event-stream`).

## Errores

| Estado y código | Qué pasa                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------ |
| 501, 502        | No hay ningún proveedor configurado, o ninguno con embeddings                                    |
| 502, 100        | El proveedor no contesta, rechaza la clave o da un error. El detalle está en el log del servidor |
| 503, 155        | El proveedor ha llegado a su límite de peticiones                                                |
| 504, 124        | El proveedor tardó más que `timeoutMs`                                                           |
| 429, 155        | El usuario pasó su límite                                                                        |

## Lo que no he comprobado

- **Los proveedores de verdad.** Las pruebas comparan cada petición, campo a campo, con la documentación oficial del
  25 de diciembre de 2026, contra un servidor falso. No he llamado a Anthropic, OpenAI, Google ni a un Ollama real.
- **Imágenes, audio y salida con esquema:** no están. Los mensajes son texto.

## Relacionado

- [Agentes](./45-agentes.md), [Vectores](./29-vectores.md) y [Cloud Code](./07-cloud-code.md).
- [Piezas](./10-piezas.md): `ai`.
- Código: `zenith-backend/src/traits/ai/` y `zenith-backend/src/adapters/ai/`.
