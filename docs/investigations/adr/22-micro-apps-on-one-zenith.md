---
description: "Micro-apps vendibles sobre un solo Zenith: compuertas por petición en el núcleo y cinco piezas opcionales (clientes, licencias, medición, MCP y almacenes externos), apagadas por defecto."
tipo: adr
estado: aceptada
fecha: 2026-12-04
---

# ADR-022 — Micro-apps vendibles sobre un solo Zenith

## Contexto

Todo el ecosistema corre sobre **un solo Zenith compartido**. Cada producto es una micro-app que se vende con licencia
a clientes: la memoria para agentes, un CRM, una tienda. Ninguno tiene su propio backend.

El primero en chocar con eso es la memoria como servicio (`agent-memory-engine`). Funciona, pero con un servidor
Deno propio que repite lo que Zenith ya tiene: clientes, claves de API, cuotas, consumo, OAuth y MCP. Portarla como
plugin de Cloud Code exige cosas que hoy faltan:

| Necesidad                                     | Zenith hoy                                                                                                                               |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Saber de qué cliente es una petición          | `Zen-Tenant-Id` es una cabecera que cualquiera puede poner, y nada la usa. Una API key no pertenece a ningún cliente                     |
| «El cliente X tiene licencia de Memoria»      | No existe. `featureFlags` tiene planes fijos en el código y nadie lo consulta                                                            |
| Cobrar a los agentes                          | `billing` solo cuenta peticiones con sesión de usuario; las de API key pasan sin contar                                                  |
| Herramientas para agentes                     | No hay MCP                                                                                                                               |
| Embeddings autoalojados (TEI, `bge-m3`)       | El proveedor OpenAI tiene la URL fija; el de Ollama no sirve (no se usa Ollama)                                                          |
| Un almacén propio de la micro-app (SurrealDB) | Los plugins solo reciben `Zen`. No hay forma soportada de darles un almacén externo con credenciales de mínimo privilegio                |
| Enganchar algo antes o después de cada ruta   | La cadena de la petición está escrita a mano en `server.trait.ts`; la medición de `billing` es un caso especial puesto ahí con su nombre |

## Decisión

Zenith es modular: cada capacidad es una pieza del catálogo que cada proyecto enciende o apaga. Por eso esto no
entra en el núcleo como funcionalidad. Entra como **un punto de extensión genérico en el núcleo** y **cinco piezas
apagadas por defecto**. Un proyecto que no vende micro-apps no carga nada de esto.

### 1. Núcleo: compuertas por petición

Una pieza puede publicar una capacidad cuyo nombre acaba en `-gate`, como hoy publica rutas con un nombre que acaba
en `routes`. El servidor las reúne todas, las ordena por `order` y las ejecuta alrededor de cada ruta:

```ts
interface RequestGate {
  order: number; // menor primero
  before?(ctx: GateContext): Promise<Response | void>; // una respuesta corta la petición
  after?(ctx: GateContext, outcome: GateOutcome): void; // nunca lanza ni retrasa la respuesta
}
// GateContext: la petición, ctx (identidad, tenantId), la ruta (método, path, access, app) y la función de
// Cloud Code si la hay. GateOutcome: estado HTTP, "ok" | "error" | "denied", duración y bytes.
```

Las compuertas corren después de la autenticación y del control de acceso de la ruta, así que nunca abren nada: solo
pueden rechazar o anotar. Un error en `after` se registra y se descarta, sin tocar la respuesta.

### 2. Identidad del cliente (en `multiTenant`)

- **Una API key puede pertenecer a un cliente:** `ApiKeyRecord.tenantId`, fijado al crearla y que no cambia después.
  Con esa key, `ctx.tenantId` sale de la key, y la cabecera `Zen-Tenant-Id` se ignora; si no coincide, la petición
  se rechaza con 403.
- **La cabecera `Zen-Tenant-Id` solo vale con acceso master.** Sin la pieza activa, la cabecera no tiene ningún
  efecto, igual que hoy.
- **Un usuario con sesión** pertenece a los clientes donde tiene una entrada en `_TenantMember`. Elige uno con la
  cabecera, y la pieza comprueba que es miembro.
- **OAuth por cliente.** Cada `_Tenant` puede declarar el emisor de su IdP (`oauth: { issuer, audience, scopes,
  claims }`). Un token de ese emisor se acepta solo en las rutas del cliente (`/t/:tenantId/...`). Se verifican firma
  (JWKS descubierto desde el emisor), `iss`, `aud`, caducidad y scopes, y se convierte en
  `ctx.principal = { kind: "oauth", tenantId, sub, groups, roles, scopes }`. Un token nunca da acceso master ni de
  administración.
- **Keys de autoservicio:** `GET/POST/DELETE /t/:tenantId/keys`, con una key del cliente que tenga el scope
  `tenant:admin`. La key nueva es siempre del mismo cliente, con scopes dentro de los de quien la crea y nunca `*`.
  El tope es el mayor `maxKeys` de las licencias activas del cliente (403, código 119); sin licencias no hay tope.
  La última key con `tenant:admin` no se puede revocar (409). La micro-app valida la `metadata` con
  `keyPolicy(creator, requested)` en `Zen.Apps.define`: si devuelve un texto, se rechaza con ese motivo.
- **`ctx.principal`** describe quién llama, sea cual sea el medio: `{ kind: "user" | "apiKey" | "oauth", ... }`. Una
  key lleva sus `metadata` (por ejemplo, el agente fijo de una key de agente). Cloud Code lo recibe en
  `request.principal`.

### 3. `licenses`: licencias por micro-app

- **Una micro-app se declara** con `Zen.Apps.define({ id, name, functions, routes, plans })`. `functions` es un
  prefijo o una lista de nombres de Cloud Code, `routes` son prefijos de ruta y `plans` define los límites de cada
  plan.
- **Una licencia** es un objeto `_License { tenantId, app, plan, limits, status: "active" | "suspended" | "revoked",
  startsAt, expiresAt }`. `limits` sobrescribe el plan campo a campo. Se administra con rutas master
  (`/licenses`) y con `zen licenses`.
- **La compuerta** (`order` 100) mira si la ruta o la función pertenecen a una micro-app. Si es así, exige un
  `ctx.tenantId` con una licencia activa y vigente de esa app. Si no la hay, responde 403 con el código 119 y el
  texto `license required: <app>`. El acceso master no pasa por la compuerta.
- **Los límites de la licencia se leen como cuotas de `metering`.** Cloud Code los consulta con
  `request.license`, para límites que solo la app sabe medir, como memorias guardadas o bytes.
- No necesita `multiTenant`: el cliente de una petición también sale de una key que pertenece a un cliente, que es
  del núcleo. Con `multiTenant` encendida, además se comprueba que el cliente existe y no está suspendido.

### 4. `metering`: medición de todo el tráfico

Una pieza propia, separada de `billing`:

- **Cuenta cada petición que llega a una ruta**, sea de sesión, de API key o de OAuth. Las dimensiones son app de
  Zenith, cliente, micro-app, sujeto (`user:<id>`, `key:<id>` u `oauth:<sub>`), operación (`METHOD path`
  normalizada o `fn:<nombre>`), día y resultado (`ok` / `error` / `denied`). No cuenta las peticiones con master.
- **Qué es `denied`:** un 401, 403 o 429, y una función de Cloud Code que lanza un error con los códigos 119, 101 o
  209. Cloud Code se lo pasa a la medición por dentro (`ctx.outcome`), sin cambiar la respuesta. Cualquier otro
  fallo es `error`.
- **Guarda en `_UsageWindow`** con el mismo búfer e incrementos atómicos de hoy. La ventana pasa a ser el día, y el
  total del mes se mantiene en memoria para no consultar la base en la ruta caliente.
- **`setQuotaPolicy`** recibe `{ appId, tenantId, microApp, subject, metric, period }` y devuelve un límite o nada.
  `licenses` instala una política con `requestsPerMonth` y `requestsPerMinute` de cada licencia. Al superarla
  responde 429 con el código 155 y `Retry-After`.
- **Rutas master** `GET /metering/usage?month=YYYY-MM[&tenantId=]` (JSON, con desglose por clave, operación y día)
  y `GET /metering/usage.csv?month=` (CSV para facturar). Un cliente ve su propio consumo con una key de su cliente
  con scope `analytics:read`.
- **Stripe sigue en `billing`**, con su medición por usuario (`_UsageWindow`) sin cambios. `metering` es el consumo
  por cliente para cuotas y facturas propias. Las dos pueden ir encendidas a la vez.

### 5. `mcp`: funciones de Cloud Code como herramientas MCP

- **Rutas:** `POST /mcp` y `POST /t/:tenantId/mcp`, con Streamable HTTP sin estado (respuestas JSON, sin SSE ni
  sesiones). Implementa `initialize`, `ping`, `tools/list` y `tools/call`, y negocia la versión del protocolo con la
  que pida el cliente entre las soportadas. Un `GET` responde 405.
- **Herramientas:** una función de Cloud Code es herramienta solo si lo declara:

  ```ts
  Zen.Cloud.define("memory_search", handler, {
    requireUser: true,
    mcp: {
      description: "Busca en la memoria del agente",
      inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      annotations: { readOnlyHint: true },
    },
  });
  ```

  `tools/list` solo enseña las herramientas que el que llama puede ejecutar: las que permite el acceso de la
  función, las de las micro-apps con licencia de su cliente y las del scope de la key.
- **`tools/call`** pasa por el mismo camino que `POST /functions/:name`: el acceso de la función, el validador, la
  compuerta de licencias y la medición (`fn:<nombre>`). Un rechazo de permisos no es un error de protocolo: vuelve
  como resultado con `isError: true` y el texto `forbidden: …`, para que el agente lo entienda y siga.
- **Autenticación:** una API key con scope `functions:invoke` (o `mcp:*`), o, en `/t/:tenantId/mcp`, un token OAuth
  del IdP del cliente. Sin credencial responde 401 con
  `WWW-Authenticate: Bearer resource_metadata="<url>/.well-known/oauth-protected-resource/t/<tenantId>/mcp"`, y
  ese documento (RFC 9728, ruta pública) nombra el emisor del cliente.
- **Origin:** si la petición trae `Origin`, tiene que estar en `mcp.allowedOrigins`. Si no está, responde 403 (evita
  el _DNS rebinding_ desde un navegador). Sin `Origin` (un cliente de escritorio o un servidor) se acepta.

### 6. `vectordb`: proveedor compatible con OpenAI

- **Una sola factoría para los servidores compatibles con OpenAI:** `createOpenAICompatibleEmbedProvider({ baseURL,
  model, apiKey?, dimensions? })` hace `POST {baseURL}/v1/embeddings`. Sirve para TEI, vLLM u OpenAI.
  `createOpenAIEmbedProvider` pasa a ser ese mismo proveedor con la URL de OpenAI.
- **Configuración:** `vectordb.embedder` en `zen.config.ts`, o `ZENITH_EMBEDDINGS_URL`, `ZENITH_EMBEDDINGS_MODEL`
  y `ZENITH_EMBEDDINGS_API_KEY`. La pieza lo instala al arrancar. La clave nunca se escribe en un log.

### 7. `externalStores`: almacenes externos para micro-apps

- **Una micro-app declara los almacenes que usa** en `zen.config.ts`:
  `stores: { memory: { kind: "surrealdb", url, namespace } }`. Las credenciales salen del entorno:
  `ZENITH_STORE_MEMORY_USER` y `ZENITH_STORE_MEMORY_PASS`, con mínimo privilegio y nunca root.
- **El plugin recibe un cliente ya autenticado** con `Zen.Stores.get("memory")`. Para SurrealDB, el cliente hace
  `signin` de namespace, renueva el JWT antes de que caduque o ante un 401 y ejecuta consultas con parámetros por
  la API HTTP (`/sql`).
- **La base se elige en cada llamada:** `store.query(sql, vars, { db: "t_" + tenantId })`. El namespace y la base
  viajan como cabeceras de esa petición, así que dos clientes a la vez nunca comparten un `USE`. Sin `db`, la
  consulta corre en el namespace (para `DEFINE DATABASE IF NOT EXISTS`). El namespace es el de la configuración y no
  se cambia por llamada.
- **Al arrancar falla en vez de seguir** si falta la credencial o el `signin` no funciona.
- **El primer tipo es `surrealdb`.** Los siguientes se añaden como adaptadores de la misma pieza.

## Opciones consideradas

| Opción                                           | Por qué no                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Que cada micro-app tenga su servidor (lo de hoy) | Repite claves, cuotas, consumo y OAuth en cada producto, y rompe la regla de un solo backend              |
| Licencias como flags de `featureFlags`           | Los flags son globales y fijos en el código; una licencia es un dato por cliente, con fechas y límites    |
| Medir API keys dentro de `billing`               | Ata la medición a Stripe; un proyecto que mide para cuotas sin cobrar tendría que encender la facturación |
| Meter la licencia y la medición en el núcleo     | Va contra la composición por piezas: un proyecto sin micro-apps cargaría y ejecutaría código que no usa   |
| Usar el SDK oficial de MCP                       | El servidor sin estado son cuatro métodos JSON-RPC; el SDK añade dependencias y un transporte con estado  |
| Exponer todas las funciones como herramientas    | Publicaría funciones internas; cada herramienta tiene que declararse y describirse                        |

## Consecuencias

- **La memoria como servicio cabe en un plugin.** Declara su app con `Zen.Apps.define`, sus funciones con `mcp`,
  y su almacén SurrealDB con `stores`. Las claves, las cuotas, el consumo, el CSV, OAuth y MCP los pone Zenith.
- **Cada pieza se enciende sola:** `multiTenant`, `licenses`, `metering`, `mcp`, `externalStores`, y el embedder de
  `vectordb`. Ninguna exige otra. Un proyecto que no vende micro-apps no cambia.
- **`billing` no cambia.**
- **Cierra un agujero:** `Zen-Tenant-Id` deja de poder elegirse libremente con la pieza activa. Hoy no hace daño
  solo porque nada lo usa.
- **Pendiente:**
  - el panel del cliente (consumo, claves, permisos), que se hará como página de zuix sobre estas rutas, en otro
    cambio;
  - la cuota por minuto cuenta en el almacén del límite de peticiones (compartido entre réplicas con MongoDB); el
    total del mes se lee una vez por proceso y se mantiene en memoria, así que entre réplicas puede pasarse hasta
    lo que cuenten las otras en ese intervalo.

## Verificación

- `tests/unit/micro-apps.test.ts`, sobre el router y Cloud Code reales:
  - orden y corte de las compuertas;
  - el cliente de la key frente a la cabecera, miembros y clientes suspendidos;
  - licencia ausente, suspendida, caducada y válida, y `request.license` con el plan y sus cambios;
  - medición `ok`/`error`/`denied` (también el 119 de una función), cuota del mes con 429, el consumo que ve un
    cliente y el CSV;
  - keys de autoservicio: scopes, `keyPolicy`, `maxKeys` y la última admin;
  - MCP: `initialize`, `tools/list` filtrado por acceso y licencia, `tools/call` con el rechazo como resultado,
    Origin, 401 con `resource_metadata` y la medición por herramienta.
- `tests/unit/micro-apps-adapters.test.ts`:
  - tokens OIDC firmados con claves generadas, rechazados por audiencia, emisor, firma, caducidad, scope y `alg`;
  - OAuth de punta a punta en `/t/:tenantId/mcp`;
  - el embedder contra un servidor HTTP falso;
  - el cliente de SurrealDB contra un `fetch` falso: base por petición y nuevo `signin` tras un 401;
  - las credenciales de los almacenes.
- `tests/integration/micro-apps-mongo.test.ts`: réplicas que suman en el mismo contador, la cuota del mes leída por
  una réplica nueva, dos clientes separados y los índices.
- `tools/docs-coverage.ts --write` regenera la referencia con las rutas nuevas.

## Lo que no he comprobado

- **SurrealDB, TEI y los proveedores de identidad reales.** Solo los he probado con servidores falsos. La memoria de
  `agent-memory-engine` los probará de punta a punta contra un Zenith local.
- **Un cliente MCP real** (Claude Code u otro) contra `/mcp`.
- **La negociación con la revisión de MCP de 2026.** Solo anuncio las de 2025 (`MCP_PROTOCOL_VERSIONS`); un cliente
  que pida otra recibe la más reciente de esa lista.

## Referencias

- [ADR-013](./13-composition-and-access.md) (composición y acceso), [ADR-015](./15-api-key-access-policy.md)
  (política de API keys), [Facturación](../../users/14-facturacion.md) y [Piezas](../../users/10-piezas.md).
- Especificación de MCP (transporte Streamable HTTP y autorización) y RFC 9728 (_OAuth 2.0 Protected Resource
  Metadata_).
