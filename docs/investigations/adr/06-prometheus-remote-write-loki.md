---
description: "Zenith empuja sus métricas a Prometheus con remote_write y sus logs a Loki, sin sidecar, además de exponer /metrics."
tipo: adr
estado: aceptada
fecha: 2026-06-06
---

# ADR-006 — Enviar las métricas con Prometheus remote_write y los logs a Loki

> **Nota del 2026-12-01.** No conectada. `src/observability/prometheus-remote-write.ts` y `loki-shipper.ts` existen,
> pero nada los importa ni los arranca. Lo que funciona hoy es el listener de `/metrics` de `ZENITH_METRICS_PORT`, que
> Prometheus raspa ([Métricas](../../development/04-metricas.md)), y los logs en la salida del proceso.
>
> **Nota del 2026-12-01, más tarde.** Conectada. La pieza `observability` lee `PROMETHEUS_REMOTE_WRITE_URL` y
> `LOKI_URL` al arrancar (`src/observability/shipping.ts`), empieza a enviar con el resto del trabajo en segundo plano
> y, con `SIGTERM` o `SIGINT`, hace un último envío antes de que el proceso salga. No es la API de este ADR
> (`telemetry.setupRemoteExport`, `withSpan` duplicando contadores): envío lo que ya cuenta la pieza, una instantánea
> por intervalo con la etiqueta `app`. Las peticiones salen por `safeFetch`, con `https` obligatorio en producción y
> sin seguir redirecciones. Las variables de autenticación son `*_BEARER_TOKEN`, `*_BASIC_AUTH` y `*_TENANT_ID`;
> `ZENITH_ENV` no se lee. El formato ya no es JSON: ningún receptor lo acepta, y desde el 2026-12-01 se manda
> protobuf con snappy, probado contra Prometheus ([Métricas](../../development/04-metricas.md#cómo-se-envían-las-métricas-y-los-logs)).
> La sección «Decisión» de abajo es la decisión de entonces.

## Contexto

`ZenithObservability` (v0.1) solo publicaba métricas y logs en local:

- **Métricas:** agregados en memoria en un `Map` plano (`metricsRegistry.requestsTotal`, `requestDurations`, etc.),
  expuestos en `GET /metrics` en el formato de texto de Prometheus. Es un modelo pull: cada instancia expone su
  endpoint y Prometheus o VictoriaMetrics lo raspa cada N segundos.
- **Logs:** exportador de OTel a stdout, en JSON ECS. Sin almacenamiento central.

Con varias instancias eso trae problemas:

1. **Sin agregación entre instancias:** diez instancias son diez targets de scrape, y agregar entre ellas pide
   federation o recording rules.
2. **Sin outbox:** si Prometheus está caído o no llega, las métricas de ese tiempo se pierden.
3. **Los logs centralizados piden un sidecar:** llevarlos a ELK o Loki exige otro proceso (Fluent Bit, Promtail)
   que lea `docker logs`. Es otro punto de fallo y consume CPU y memoria.
4. **Sin reintentos ni contrapresión:** el pull supone que Prometheus siempre puede raspar; si Kubernetes reinicia
   un pod, esa ventana de scrape se pierde.

Me puse cinco objetivos:

- **M-1:** enviar a un endpoint central (Prometheus, Cortex, Mimir, Thanos, VictoriaMetrics) sin configurar service
  discovery.
- **M-2:** que los logs estructurados lleguen a Grafana/Loki en menos de 30 s, sin sidecar.
- **M-3:** si el endpoint remoto no responde, guardar métricas y logs en un buffer y mandarlos en el siguiente envío.
- **M-4:** evitar la explosión de cardinalidad (una etiqueta `userId` genera millones de series).
- **M-5:** no usar nunca `userId`, `requestId` ni `traceId` como etiqueta de stream (Loki cobra por series activas).

## Decisión

Implemento dos clientes que empujan por HTTP, uno de Prometheus remote_write y otro de Loki, con estas propiedades.

### Registro de métricas en memoria con límite de cardinalidad

`src/observability/metric-registry.ts` sustituye el `metricsRegistry.requestsTotal++` plano del trait anterior:

- `register(name, type, help, options?)`: cada métrica se declara antes de usarla, con su tipo; `incCounter` sobre una
  `gauge` lanza un error.
- Counter, gauge e histogram, los tipos estándar de Prometheus.
- Límite de cardinalidad que falla en voz alta (10 000 series por métrica por defecto). Evita el caso de `userId`
  como etiqueta.
- Dos salidas: `toPrometheusText()` (el `/metrics` de siempre) y `toTimeSeries()` (para remote_write).
- Sin dependencias externas.

### Prometheus remote_write (formato JSON)

`src/observability/prometheus-remote-write.ts`:

- **Formato:** JSON con `Content-Type: application/json`. Lo elegí creyendo que Cortex, Mimir, Thanos,
  VictoriaMetrics y Grafana Cloud lo aceptaban como alternativa al protobuf con snappy de la especificación. No era
  así (ver la nota de arriba).
- **Endpoint:** `POST <endpoint>/api/v1/push`.
- **Autenticación:** token Bearer, Basic Auth o tenant ID con `X-Scope-OrgID` (multi-tenancy de Cortex y Mimir).
- **Reintentos:** backoff exponencial con jitter (tope de 60 s) ante HTTP 429 y 5xx. Un 4xx se descarta: es un error
  de configuración y no se reintenta.
- **Contrapresión:** buffer en memoria con `maxBufferSize` (10 000 por defecto). Si se llena, se descarta lo más
  antiguo.
- **HTTPS obligatorio:** el constructor rechaza `http://` (CWE-319).
- **Determinismo:** `serializeToJson()` agrupa por conjunto de etiquetas y produce siempre la misma salida, para que
  las pruebas sean reproducibles.

**JSON o protobuf con snappy.** La especificación oficial
(https://prometheus.io/docs/concepts/remote_write_spec/) usa protobuf con snappy. Elegí JSON porque:

- creía que los cinco receptores principales lo aceptaban;
- codificar protobuf y el formato de bloque de snappy bien exige código defensivo (varint, length-delimited, la tabla
  hash de snappy);
- con un envío cada 15 s y unas 100 series, el cuerpo es pequeño y la diferencia de ancho de banda no importa.

Dejé para una v2 el protobuf con `Content-Encoding: snappy` como opción.

### Envío a Loki (formato JSON)

`src/observability/loki-shipper.ts`:

- **Formato:** JSON con `Content-Type: application/json`, el nativo de Loki.
- **Endpoint:** `POST <endpoint>/loki/api/v1/push`.
- **Buffer:** agrupa por las etiquetas del stream (conjunto canónico).
- **Reintentos:** el mismo algoritmo que remote_write.
- **Datos personales:** rechaza las etiquetas `userId`, `requestId`, `traceId`, `spanId`, `user_id`, etc. (lista por
  defecto, configurable en `forbiddenLabelNames`). Loki cobra por series activas, y un `requestId` distinto por
  petición son millones de series.
- **Streams:** 1000 como máximo en el buffer por defecto; lo que pase se descarta.
- **Líneas:** cada línea se trunca a `maxLineBytes` (4 KB por defecto), para que un log enorme no tumbe el envío.
- **Tenant ID:** cabecera `X-Scope-OrgID`.

### Integración en `ZenithObservability`

- `GET /metrics` sigue funcionando y expone los dos formatos: el registro con límite de cardinalidad y los agregados
  anteriores con el sufijo `_legacy`.
- Métodos nuevos en `telemetry`:
  - `metricRegistry`: acceso al registro, para que otros traits registren sus métricas.
  - `setupRemoteExport(prometheusConfig?, lokiConfig?)`: configura uno o los dos envíos. Se llama una vez, al
    arrancar.
  - `getPrometheusText()`: instantánea del registro.
- `withSpan()` duplica sus contadores en el registro, para que estén a la vez en `getPrometheusText()` y en
  remote_write.
- `shutdown()` cierra también los envíos remotos.

### Configuración

```typescript
// En el bootstrap del engine:
const telemetry = engine.traits.Observability.telemetry;

telemetry.setupRemoteExport(
  {
    endpoint: Deno.env.get("PROMETHEUS_REMOTE_WRITE_URL")!, // https://cortex.example.com
    bearerToken: Deno.env.get("PROMETHEUS_BEARER_TOKEN"),
    tenantId: Deno.env.get("PROMETHEUS_TENANT_ID"),
    flushIntervalMs: 15_000,
    maxBufferSize: 10_000,
    globalLabels: [
      { name: "service", value: "zenith" },
      { name: "env", value: Deno.env.get("ZENITH_ENV")! },
    ],
  },
  {
    endpoint: Deno.env.get("LOKI_URL")!, // https://loki.example.com
    bearerToken: Deno.env.get("LOKI_BEARER_TOKEN"),
    baseLabels: {
      service: "zenith",
      env: Deno.env.get("ZENITH_ENV")!,
    },
    flushIntervalMs: 5_000,
  },
);
```

### Fallos

- Un endpoint que no es HTTPS da `Error: HTTPS required` al arrancar. No hay vuelta a HTTP.
- Si no se llama a `setupRemoteExport()`, métricas y logs solo se exponen en `/metrics`. No se pierden, pero no se
  envían: el sistema sigue funcionando.
- Un 4xx persistente en remote_write deja un error en el log y descarta el lote, sin reintentar en bucle: la
  configuración está mal y alguien tiene que corregirla.
- Un 5xx activa el backoff exponencial. El buffer puede llenarse; al desbordar se descarta lo más antiguo, con un
  aviso.

## Opciones consideradas

| Opción                                                       | A favor                                                       | En contra                                                                                                                                   |
| ------------------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Empujar con remote_write y a Loki desde el proceso (elegida) | Sin service discovery ni sidecar; reintentos y buffer propios | Más código propio; formato JSON (que resultó no servir)                                                                                     |
| Seguir solo con pull (`/metrics`)                            | Simple; Prometheus está pensado para raspar                   | Pide service discovery (anotaciones de Kubernetes, Consul…), va mal con autoescalado agresivo y la ventana de scrape se pierde al reiniciar |
| protobuf con snappy completo                                 | Cumple la especificación; más eficiente                       | Código defensivo y fácil de equivocar en el formato de bloque de snappy. Lo dejé para más adelante                                          |
| OpenTelemetry Collector como sidecar                         | Es el estándar de la CNCF para esto                           | Otro proceso en el despliegue; Zenith se despliega como un solo binario sin configuración                                                   |
| `prom-client` de npm                                         | Mantenido por el equipo de Prometheus                         | Solo hace pull, no remote_write: habría que envolverlo igual                                                                                |

Descarté el pull porque, con varias instancias y autoescalado en Kubernetes, exige service discovery, y espero que
Zenith funcione sin montar nada alrededor.

## Consecuencias

A favor:

- Se configura en pocas líneas, con el mismo código para Grafana Cloud, Cortex, Mimir, Thanos y VictoriaMetrics.
- `forbiddenLabelNames` evita por defecto pagar en Loki por series creadas con datos personales.
- Si Prometheus o Loki se reinician, los envíos se reintentan con backoff en vez de perderse.
- Cada instancia envía con sus etiquetas (`instance`, `cluster`) y la agregación entre instancias la hace el receptor.
- `/metrics` sigue ahí para lo que lo necesite (el agente de Datadog, sondas de Kubernetes…).
- `metricsRegistry.requestsTotal` se conserva, con el sufijo `_legacy`, para no romper dashboards.

En contra:

- JSON ocupa más que protobuf.
- Los logs llegan a Loki con un retraso de hasta un intervalo de envío (5 s por defecto, configurable).
- No hay `prometheus_sd`: con muchas instancias el service discovery sigue siendo útil, aunque el envío funciona sin
  él.

### Plan de entonces

1. v0.2.0: disponible con `telemetry.setupRemoteExport()`; sin efecto si no se llama.
2. v0.3.0: configuración por defecto desde `PROMETHEUS_REMOTE_WRITE_URL` y `LOKI_URL`.
3. v0.4.0: protobuf con snappy opcional (`wireFormat: "protobuf-snappy"`).
4. v0.5.0: OpenTelemetry Collector (métricas OTel por OTLP) como alternativa a remote_write.

A 2026-12-01 los pasos 2 y 3 están hechos de otra manera: las variables se leen al arrancar desde `shipping.ts`, y
protobuf con snappy no es opcional sino el único formato. El paso 4 no está hecho.

### Archivos

- Nuevo `src/observability/metric-registry.ts`: el registro con límite de cardinalidad.
- Nuevo `src/observability/prometheus-remote-write.ts`: el cliente de remote_write.
- Nuevo `src/observability/loki-shipper.ts`: el envío de logs.
- Nuevo `src/observability/mod.ts`: reexportaciones.
- Cambiado `src/traits/observability/observability.trait.ts`: registro, `setupRemoteExport` y `getPrometheusText`.
- Nuevas pruebas en `tests/unit/`: `metric-registry.test.ts` (14), `prometheus-remote-write.test.ts` (15),
  `loki-shipper.test.ts` (16) y `observability-mod.test.ts` (1).
- La investigación previa, hoy en [previas/10-observability-remote-write.md](../previas/10-observability-remote-write.md).

## Verificación

- Las pruebas unitarias de `tests/unit/`: `metric-registry.test.ts`, `prometheus-remote-write.test.ts`,
  `loki-shipper.test.ts`, `observability-mod.test.ts` y, desde la conexión, `telemetry-shipping.test.ts`, contra un
  receptor falso local.
- El formato protobuf con snappy se probó contra el receptor de Prometheus el 2026-12-01 (ver
  [Métricas](../../development/04-metricas.md#cómo-se-envían-las-métricas-y-los-logs)).

## Lo que no he comprobado

- Las cifras de entonces: que JSON ocupe entre 2 y 3 veces lo que protobuf, unos 50 KB por minuto e instancia con
  100 series cada 15 s, y que el código de protobuf y snappy llevara unas 500 líneas.
- Que se cumplan M-1 a M-5 en un despliegue real con varias instancias.
- Que `setupRemoteExport`, `metricRegistry`, `getPrometheusText` y el sufijo `_legacy` llegaran a existir en el
  trait: hoy no están en `zenith-backend/src`, y la conexión real es la de la nota de arriba.

## Referencias

- https://prometheus.io/docs/concepts/remote_write_spec/
- https://grafana.com/docs/loki/latest/reference/api/#push-log-entries-to-loki
- https://grafana.com/docs/loki/latest/best-practices/
- `zenith-backend/src/observability/shipping.ts`, `prometheus-remote-write.ts`, `remote-write-wire.ts`,
  `loki-shipper.ts`
- [ADR-002](./02-mtls.md): defensa en profundidad en el transporte.
- [ADR-003](./03-api-keys.md): nada en claro por la red.
- [ADR-004](./04-plugin-signing.md): fallar cerrado al arrancar.
- [ADR-005](./05-openapi-ast-generation.md): una sola fuente para el contrato de la API.
- H-7 en [previas/06-security-microservices-audit.md](../previas/06-security-microservices-audit.md).
