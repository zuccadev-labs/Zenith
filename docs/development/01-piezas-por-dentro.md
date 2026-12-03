---
description: "Cómo se escribe una pieza nueva del motor y cómo se acopla un motor externo con un trait adaptador."
tipo: guia
---

# ¿Cómo añado una pieza al motor o acoplo un motor externo?

Una pieza es un trait de barrits con su entrada en el catálogo; un motor externo se acopla con un trait adaptador
que publica una capacidad. Qué piezas hay y cómo se encienden está en
[Piezas y motores](../users/05-piezas-y-motores.md).

## Añadir una pieza

1. **Escribe el trait** en `src/traits/<área>/<nombre>.trait.ts` con `createTraitDescriptor`. Reutiliza lo que ya
   existe:
   - `core/trait-utils.ts` (respuestas, paginación, parámetros);
   - `core/crypto.ts` (aleatorios, hashes, HMAC);
   - `security/outbound-http.ts` (peticiones salientes con protección SSRF);
   - `security/webhook-signature.ts` (Standard Webhooks);
   - `security/sanitize.ts` (quitar credenciales antes de enviar);
   - el bus de eventos (`events`, en el núcleo) para publicar y suscribirse;
   - la capa `db` y las capacidades de otros traits.
2. **Declara lo que necesita** con `consumes` y lo opcional con `uses:<capacidad>`. Lo opcional no debe romper la
   pieza si falta.
3. **Expón sus rutas** en una capacidad cuya clave contenga `routes` (`miarea_routes`), con `access` y `_openapi`.
   El router las monta, la OpenAPI las documenta y la prueba de paridad comprueba que coinciden.
4. **Añade una entrada** en `src/traits/catalog.ts` con su `id`, su `group` y su `default`.
5. Las pruebas del catálogo comprueban que la pieza no está repetida, que el motor compone sin ella y que su
   dependencia, si la tiene, está declarada.
6. **Descríbelo para barrits** en el JSDoc del `export const <Nombre>Trait`, no en el del módulo:
   `@barrits-trait <name>` (el mismo `name` del descriptor), `@barrits-provides`, `@barrits-consumes`,
   `@barrits-tags uses:…` y `@barrits-runtime deno`. `deno task barrits build .` (en `zenith-backend/`) escribe
   `.barrits/build-manifest.json` con todos los traits y avisa si algo no cuadra.

### `barrits build`

`deno task barrits build .` describe hoy 70 traits: los 62 de `src/traits/` y 8 de fuera (los adaptadores de
`src/adapters/` y `src/core/server.trait.ts`). barrits 0.3.1 solo lee los JSDoc bajo una carpeta `traits/`, así que
`barrits.config.ts` pasa esos 8 como `contracts.traits`, leídos de su mismo JSDoc. El CLI además exige una carpeta
`barrits/`; por eso existe `zenith-backend/barrits/`, vacía. El trait de las funciones de tiempo de ejecución
(`core/runtime-features.ts`) no aparece: se crea al arrancar, a partir de la configuración.

Quedan seis avisos, que no son errores: tres adaptadores de base de datos proveen `database-crud` (a propósito: se
elige uno), y `ZenithCloudHooks`, `ZenithJobQueue` y `ZenithWebhookManager` se crean con una función
(`createJobQueueTrait()`…) en lugar de llamar a `createTraitDescriptor` en el propio `export`.

Antes las etiquetas estaban en el JSDoc del módulo, que barrits no asocia a ningún `export`, y
`barrits.config.ts` usaba claves (`traitsDiscovery`, `conventions`) que barrits ya no lee: `barrits build` no
encontraba ningún trait.

## Acoplar motores externos

Un motor del ecosistema, como engine-auth o los motores de zutool, se acopla siempre igual: **un trait adaptador
que publica una capacidad**. Las demás piezas consumen la capacidad, sin saber si detrás hay un servicio HTTP,
una biblioteca nativa o una implementación en memoria.

| Cómo corre el motor                       | Cómo se acopla                                                                                                                      | Ejemplo en Zenith                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Servicio aparte (HTTP/gRPC)               | El trait llama a su API con `fetch` o el cliente gRPC, con la URL y las credenciales de `zen.config.ts`                             | engine-auth: login, refresco y revocación (`traits/auth/engine-auth.ts`) |
| Biblioteca nativa (`.so`/`.dll`/`.dylib`) | `openFeature("<feature>")` de `@zuccadev-labs/zutool-ffi` carga la biblioteca de esa feature por FFI; el trait expone sus funciones | Verificación local de JWT con `auth.verify` (`engine-auth.ts`)           |
| Dentro del proceso                        | El trait implementa la capacidad directamente                                                                                       | Caché LRU, cola de trabajos                                              |

Reglas:

- **Inyectable para pruebas.** El adaptador acepta su cliente o su biblioteca como opción (`fetch`, `feature`).
  Así se prueba sin el motor real: `tests/unit/engine-auth-facade.test.ts` inyecta `fetch` y la feature en la
  fachada de `engine-auth.ts`.
- **Una capacidad por responsabilidad** (`user-manager`, `storage`, `vectordb`…). Cambiar de motor es cambiar
  de adaptador, no de consumidores.
- **Opcional cuando se puede.** Si las demás piezas pueden vivir sin el motor, lo declaran con `uses:` y el
  adaptador es una pieza más del catálogo, que se enciende y se apaga como las otras.
- **Versionado independiente.** Cada motor publica su paquete (JSR, npm o la biblioteca nativa) y Zenith declara
  un rango compatible en `deno.json` (`@zuccadev-labs/barrits@^0.3.1`, `@zuccadev-labs/zutool-ffi@^0.1.0`); la
  versión exacta la fija `deno.lock`. Los dos están exentos de `minimumDependencyAge`, así que una versión nueva
  entra sin esperar las 24 h. Mejorar un motor no obliga a tocar las demás piezas.
