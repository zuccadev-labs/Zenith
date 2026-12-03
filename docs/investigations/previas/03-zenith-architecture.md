---
description: "Investigación previa al código actual: la arquitectura del núcleo de Zenith tal como la pensé en junio de 2026, con su seguridad, federación, plugins y observabilidad."
tipo: investigacion
estado: histórica
fecha: 2026-06-05
---

# ¿Cómo pensaba la arquitectura del núcleo?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).

Un motor hexagonal compuesto con traits de barrits: un pipeline corto (seguridad, rate limit, enrutado) delante de
adaptadores intercambiables de base de datos, almacenamiento y caché, en un binario de Deno. Encima, tres ideas de
seguridad que siguen en el código: la master key solo desde localhost, un token interno firmado para hablar entre
nodos y plugins comprobados por hash antes de cargarlos. Sigue a
[la integración con barrits](./02-barrits-integration-design.md).

## Lo que me planteé

Zenith partía de la sencillez de Parse Server y del escalado de Back4App y Supabase, pero en Deno y orquestado por
barrits. Para entonces había crecido hacia un orquestador de infraestructura pensado para empresas: confianza cero,
gRPC, telemetría OTLP y ejecución de binarios del sistema. Los objetivos eran cuatro:

1. **Un solo binario**: todo el backend compilado con `deno compile`.
2. **Determinismo para la IA**: traits y contratos de barrits, para que un agente no se invente conexiones.
3. **Escalado horizontal**: como en la arquitectura multitenant de Back4App, cada capa sin estado global salvo las
   especializadas (caché y base de datos).
4. **Panel separado**: el panel de administración es otro binario y otro proyecto, que habla con la API REST o
   GraphQL de Zenith.

## Qué decidí

### Arquitectura hexagonal con traits

Dejé el pipeline de middleware sin fin de Express por una arquitectura hexagonal gestionada con composición de
traits:

```mermaid
graph TD
    %% Capa de Transporte Externo
    Client[Client SDK / REST / GraphQL / gRPC] --> LoadBalancer[Edge / Load Balancer]
    LoadBalancer --> ZenithServer[Zenith Server - Deno Binary]

    %% Motor Interno de Zenith (Core Engine)
    subgraph Zenith_Core_Engine [Motor Central de Zenith - Pipeline Funcional]
        direction TB
        SecurityTrait[Auth & Security Trait]
        RateLimitTrait[Rate Limiting Trait]
        RouterTrait[Routing & Dispatch Trait]
        
        SecurityTrait --> RateLimitTrait --> RouterTrait
    end

    %% Capa de Adaptadores (Hexagonal)
    subgraph Zenith_Adapters [Capa de Adaptadores]
        direction LR
        DB[Database Adapter - MongoDB/Postgres]
        Storage[File Storage Adapter - S3/Local]
        Cache[Cache Adapter - Deno.Kv/Lux-DB]
    end

    ZenithServer --> Zenith_Core_Engine
    Zenith_Core_Engine --> Zenith_Adapters
```

### Composición con barrits

`@zuccadev-labs/barrits` inyecta las capacidades al arrancar, de forma estática:

1. Cada módulo (REST, GraphQL, LiveQuery) es un trait independiente.
2. Cada trait declara qué consume (`consumes`) y qué expone (`provides`).
3. `composeTraitDescriptors`, en `mod.ts`, monta el pipeline comprobando que todas las dependencias se cumplen. Si
   falta el adaptador de base de datos, el trait REST no se inicia y el sistema falla de inmediato.

### Confianza cero y certificados RSA

No quería la `masterKey` de Parse Server viajando en claro en `X-Parse-Master-Key`. El modelo era:

1. Al arrancar una app, el backend genera un par de claves RSA y las guarda en MongoDB (`_GlobalConfig`).
2. Para hablar entre binarios (microservicios) o con webhooks, el nodo emisor firma un JWT con su clave privada
   (`Zen-Internal-Token`).
3. El receptor lo valida con la clave pública.
4. El pipeline (`extractContext`) rechaza la master key estática si la petición llega de internet, y solo la acepta
   desde la red interna (localhost).

### Webhooks firmados

Los webhooks no son rutas abiertas. Para Stripe, GitHub u otro servicio, la petición a `/webhooks/:hookName` debe
traer la cabecera `Zen-Signature`; `WebhookTrait` comprueba la firma con `crypto.verify` y, si no vale, responde 403.

### Federación con gRPC

Entre servicios, gRPC (preparado para mTLS), con el contrato en `zenith.proto`, como transporte de
`Zen.Federation.rpcCall()`. La seguridad no va en el payload sino en los metadatos de gRPC (`grpc.Metadata`), para
que el mensaje de dominio no dependa del transporte.

```typescript
// Ejemplo de llamada remota gRPC desde Cloud Code
const targetAppId = "APP_DOS";
const result = await Zen.Federation.rpcCall({
  targetAppId,
  action: "shell.exec",
  payload: { command: "kubectl", args: ["get", "pods"] },
});
```

### Plugins comprobados antes de cargarlos

Para evitar la ejecución de código arbitrario, la carga dinámica de `plugins/` exige un lockfile: al arrancar,
Zenith lee `plugins.lock.json` y calcula el SHA-256 de cada archivo. Si un plugin cambió sin actualizar el lockfile,
el servidor no arranca.

### `Zen.Shell` con lista de permitidos

`Zen.Shell.exec()` ejecuta comandos en el sistema anfitrión, para hablar con binarios como `vault` o `lux-db`. Solo
los de la lista: por defecto `allowedShellCommands: ["git", "vault", "kubectl", "lux-db"]`. Cualquier otro lo
bloquea el motor.

### Observabilidad

Para integrarse con Datadog, Elasticsearch y Grafana:

1. **Prometheus**: la ruta `/metrics`, con contadores y duraciones.
2. **OpenTelemetry (OTLP)**: spans automáticos para peticiones HTTP, consultas a la base de datos y RPC.
3. **Logs estructurados (ECS)**: `console.log` interceptado de forma global; toda salida sale en JSON (Elastic
   Common Schema) con el `trace.id` actual, para correlacionar trazas entre servicios sin trabajo del desarrollador.

## Qué descarté

- **La cadena de middleware de Express**, por el pipeline corto de traits.
- **La master key de Parse Server aceptada desde cualquier origen**, por la master key solo local y el token
  interno firmado.

## Lo que no he comprobado

- Hoy el `Zen-Internal-Token` es un JWT RS256 de cinco minutos como máximo, y en producción sin Vault está apagado
  salvo con `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo` (ver [acceso y API keys](../../users/04-acceso-y-api-keys.md)).
  La generación de claves en `_GlobalConfig` que cuento arriba es la de entonces.
- La cabecera `Zen-Signature` de los webhooks: el núcleo pasó después a Standard Webhooks
  ([ADR 017](../adr/17-webhooks-hooks-event-bus.md)). No he revisado qué queda de la ruta `/webhooks/:hookName`.
- La lista por defecto de `allowedShellCommands` sigue en `zenith-backend/src/mod.ts`; `Zen.Federation.rpcCall()`
  y la interceptación global de `console.log` no las he vuelto a comprobar.
