---
description: "Guarda embeddings y busca por significado: qué base usar (MongoDB, Qdrant o SurrealDB), quién encuentra cada vector y con qué límites."
tipo: guia
---

# ¿Cómo busco por significado y no por palabras?

Con la pieza `vectordb`. Un servidor de embeddings convierte cada texto en una lista de números, y la pieza encuentra
los más parecidos a tu pregunta. Los vectores se guardan en la base de tu proyecto, así que no tienes que montar nada
más para empezar.

## Encenderla

```ts
// zen.config.ts
features: { vectordb: true },
vectordb: { embedder: { baseURL: "https://api.openai.com", model: "text-embedding-3-small" } },
// entorno: ZENITH_EMBEDDINGS_API_KEY, si el servidor pide clave
```

Vale cualquier servidor con la API de embeddings de OpenAI: OpenAI, Hugging Face Text Embeddings Inference, vLLM u
Ollama en tu propia máquina. También puedes ponerlo en el entorno, con `ZENITH_EMBEDDINGS_URL`,
`ZENITH_EMBEDDINGS_MODEL` y `ZENITH_EMBEDDINGS_DIMENSIONS`.

Si la pieza [`ai`](./41-modelos-de-ia.md) tiene un proveedor con `embeddingModel`, se usa ese y no hace falta `embedder`.
Sin ninguno la pieza funciona igual con tus propios vectores; si le das un texto, responde 501 (código 502, «No
embedder is configured»).

## Guardar y buscar

```ts
import { Zen } from "@zuccadev-labs/zenith";

// Una vez: la dimensión es la del modelo (1536 en text-embedding-3-small).
await Zen.VectorDB.createCollection("faq", 1536);

await Zen.VectorDB.upsert("faq", "devoluciones", "Tienes 30 días para devolverlo", { idioma: "es" }, {
  acl: { "*": { read: true } },
});

Zen.Cloud.define("preguntar", async (req) => {
  return await Zen.VectorDB.search("faq", String(req.params.texto), { topK: 3, filter: { idioma: "es" } });
}, { requireUser: true });
```

Cada resultado trae `id`, `score` y `metadata`; el texto que guardaste está en `metadata.text`.
`Zen.VectorDB.embed(texto)` da solo el vector.

- **`filter`** compara campos de `metadata`: `campo: valor`, `campo: [a, b]` (cualquiera) o
  `campo: { $gte, $gt, $lte, $lt }` con números. Cualquier otra cosa es un error 102.
- **`score`** es más alto cuanto más parecido. Con `distance: "euclidean"` es la distancia: más bajo, más cerca.

Con la master key tienes lo mismo por HTTP: [rutas de la base vectorial](../referencia/59-base-vectorial.md).

## Quién encuentra cada vector

La búsqueda se hace como el usuario de la petición: solo ve los vectores de su cliente cuyo ACL le deja leer. Ese
filtro lo aplica la base antes de elegir los más parecidos.

- **Sin `acl`**, lo que guardas en la petición de un usuario es solo suyo; lo que guarda el servidor, solo del servidor.
- **`tenantId`** es el cliente de la petición, si no dices otro. El mismo `id` en dos clientes son dos vectores.
- **`useMasterKey: true`** salta el ACL, pero dentro de la petición de un cliente sigue en ese cliente.
- El ACL del vector es una copia: si cambia el del objeto original, guarda el vector otra vez.

Al borrar un cliente con `eraseData=true` se borran también sus vectores.

## Dónde viven

| `vectordb.store`                           | Cuándo                                       | Credenciales                                    |
| ------------------------------------------ | -------------------------------------------- | ----------------------------------------------- |
| Sin poner, o `{ kind: "mongodb" }`         | Hasta unos miles de vectores por búsqueda    | Las de tu base                                  |
| `{ kind: "qdrant", url }`                  | Muchos vectores, o muchas búsquedas a la vez | `ZENITH_VECTORDB_API_KEY`                       |
| `{ kind: "surrealdb", url, namespace, … }` | Ya usas SurrealDB 3. `database` es `vectors` | `ZENITH_VECTORDB_USER` y `ZENITH_VECTORDB_PASS` |

En **MongoDB** la búsqueda es exacta: compara tu pregunta con todos los vectores que pasan el filtro. Si son más de
20.000, la rechaza con un error en lugar de devolverte los mejores de una parte. Puedes subirlo con
`vectordb.maxScan`, estrechar el filtro o pasar a Qdrant.

En **Qdrant** cada colección se llama `zenith_<appId>_<nombre>`, así que varios proyectos pueden compartir servidor.
El usuario de **SurrealDB** es uno del namespace con el rol `EDITOR`, nunca `root`.

Cambiar de base no mueve los vectores: hay que guardarlos otra vez.

## Lo que no he comprobado

- **Embeddings:** las pruebas usan un servidor falso con el formato de cada API, no OpenAI ni Ollama de verdad.
- **Rendimiento:** no he medido ninguna de las tres bases con colecciones grandes.
- **Atlas Vector Search:** no está. En Atlas la búsqueda es la misma, exacta, que en cualquier MongoDB.
- **Qdrant 1.21 y SurrealDB 3.3** sí están probados contra el servicio real, en un contenedor. SurrealDB 2 no funciona.

## Relacionado

- [Micro-apps](./20-micro-apps.md): embeddings en tu propia máquina.
- [Piezas](./10-piezas.md): `vectordb`.
- Código: `zenith-backend/src/traits/vectordb/` y `zenith-backend/src/adapters/vectordb/`.
