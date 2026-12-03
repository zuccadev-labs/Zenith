---
description: "Investigación previa al código actual: por qué elegí OpenTelemetry para trazas y métricas, y OpenAPI 3.1 generada desde los traits como contrato de la API."
tipo: investigacion
estado: histórica
fecha: 2026-05-22
---

# ¿Por qué OpenTelemetry y una OpenAPI generada?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).

Dos decisiones de la misma semana. Para observar el sistema, OpenTelemetry en lugar del logger de Parse Server,
porque no ata a ningún proveedor y propaga la traza entre servicios. Para describir la API, OpenAPI 3.1 generada a
partir de los traits, porque una especificación escrita a mano acaba desincronizada del código. Sigue a
[la arquitectura del núcleo](./03-zenith-architecture.md).

## Lo que me planteé

Con un sistema repartido entre MongoDB y ScyllaDB, streaming de medios y WebRTC, depurar con `console.log` no
servía: necesitaba seguir una petición desde que entra por el gateway, pasa la validación criptográfica y llega a la
base de datos.

Y Parse Server no tiene una especificación OpenAPI propia: su API REST está descrita en documentación escrita a
mano, que se desincroniza del código y de los SDK.

## Qué comparé

| Opción                                                | A favor                                                                                                                                                                                  | En contra                                                                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| El logger estático de Parse Server                    | Ya existe                                                                                                                                                                                | Monolítico; no sigue una petición entre servicios                                 |
| OpenTelemetry                                         | Estándar de la CNCF, sin atarse a un proveedor; exporta métricas, logs y trazas a Jaeger, Datadog, Prometheus o Grafana sin cambiar el código; propaga el contexto con W3C Trace Context | Una dependencia más                                                               |
| Un router escrito a mano con su especificación aparte | Explícito                                                                                                                                                                                | Cientos de líneas `router.get(...)` repetidas, y la especificación se queda atrás |
| OpenAPI 3.1 generada desde los traits                 | La especificación sale del código desplegado                                                                                                                                             | Depende de que cada trait describa sus rutas                                      |

## Qué decidí

**OpenTelemetry.** Con `@opentelemetry/sdk-trace-base`, un `TracerProvider` y un `OTLPTraceExporter`. Cada trait
(como `SchemaTrait` o `MongoAdapter`) añade eventos al span activo.

**OpenAPI 3.1 como fuente de verdad de las rutas HTTP**, generada a partir del AST con
`@zuccadev-labs/barrits/schema`:

- Barrits lee las etiquetas de JSDoc (`@barrits-trait http-endpoint`) y genera el JSON de la especificación, así
  que la documentación refleja el código desplegado.
- Cada trait es dueño de sus rutas: el de usuarios, de `/users`; el de streaming, de `/media`. Desaparece el
  acoplamiento de un router central.

## Qué descarté

- **El logger de Parse Server**, por lo dicho arriba.
- **Mantener a mano un `router.ts` y su especificación.**

## Lo que no he comprobado

- La generación desde JSDoc con `@zuccadev-labs/barrits/schema` no fue lo que hice al final: la especificación
  sale de las rutas que declara cada trait, como cuento en
  [OpenAPI desde los traits compuestos](./09-openapi-ast-generation.md).
- OpenTelemetry sigue en `zenith-backend/src/traits/observability/observability.trait.ts`; no he revisado qué
  traits añaden eventos al span hoy.
