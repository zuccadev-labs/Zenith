---
description: "Investigación previa al código actual: por qué Zenith empuja métricas a Prometheus remote_write y logs a Loki, con reintentos, búfer acotado y límites de cardinalidad."
tipo: investigacion
estado: histórica
fecha: 2026-06-06
---

# ¿Cómo envío las métricas y los logs a Prometheus y Loki?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).
>
> En esta, además, una decisión resultó equivocada. Elegí enviar `remote_write` en JSON creyendo que los receptores
> lo aceptaban; ninguno lo hacía. Desde el 2026-12-01 Zenith envía lo que pide el estándar: un `WriteRequest` en
> protobuf comprimido con el formato de bloque de Snappy, probado contra el receptor de Prometheus
> (`zenith-backend/src/observability/remote-write-wire.ts`). Lo cuento abajo, en «Qué medí». La decisión vigente
> es el [ADR 006](../adr/06-prometheus-remote-write-loki.md).

Empujando: un cliente de Prometheus `remote_write` para las métricas y otro de Loki para los logs, los dos por HTTPS,
con reintentos con backoff exponencial y jitter, un búfer en memoria que descarta lo más antiguo cuando se llena, un
límite de 10 000 series por métrica y una lista de etiquetas prohibidas en Loki (`userId`, `requestId`…) para no
disparar la cardinalidad. `GET /metrics` se queda para quien prefiera el modelo pull. Cerraba el hallazgo H-7 de la
revisión de seguridad.

## Lo que me planteé

La primera versión de Zenith exponía métricas y logs en local: `GET /metrics` y la salida estándar. Eso no llega a
producción cuando:

1. Hay varias instancias (diez pods o más): hace falta descubrimiento de servicios y las consultas entre instancias
   son más lentas.
2. Prometheus se cae: las métricas de ese rato se pierden.
3. Los logs centralizados necesitan un sidecar (Fluent Bit, Promtail), que es una pieza más que puede fallar.

## Qué comparé

### Pull frente a push

Prometheus nació en 2012 con un modelo **pull** inspirado en Borgmon, de Google:

```
┌──────────────┐  scrape   ┌──────────────┐
│   Pod 1     │ ◀────────│              │
│ /metrics    │           │              │
└──────────────┘           │  Prometheus  │
┌──────────────┐  scrape   │              │
│   Pod 2     │ ◀────────│              │
│ /metrics    │           │              │
└──────────────┘           └──────────────┘
```

A favor:

- El descubrimiento de servicios sale solo (DNS, la API de Kubernetes, Consul).
- Prometheus marca la cadencia (`scrape_interval`).
- Si una instancia muere, Prometheus se entera (alerta de target caído).

En contra, en un despliegue de hoy:

- **El coste del descubrimiento:** con más de 100 pods hay que configurar `kubernetes_sd_configs` o similar,
  mantener la lista al día y lidiar con pods efímeros (HPA).
- **Se pierde la ventana de scrape:** si un pod se reinicia en menos de 15 s (la ventana habitual), sus métricas de
  ese intervalo se pierden.
- **No sirve con serverless:** AWS Lambda o Cloudflare Workers no tienen un endpoint fijo que leer.
- **Agregar entre instancias exige federación:** para sumar `requests_total` de todos los pods hacen falta Thanos,
  Mimir o recording rules.

El modelo **push**, el del OpenTelemetry Collector o `remote_write`:

```
┌──────────────┐           ┌──────────────┐
│   Pod 1     │ ──push──▶ │              │
└──────────────┘           │              │
┌──────────────┐           │   Cortex /   │
│   Pod 2     │ ──push──▶ │   Mimir /    │
└──────────────┘           │   Thanos     │
┌──────────────┐           │              │
│   Pod 3     │ ──push──▶ │              │
└──────────────┘           └──────────────┘
```

A favor:

- Sin configuración: basta una variable de entorno con el endpoint.
- Funciona con serverless, con un HPA agresivo y con pods efímeros.
- La agregación entre instancias sale de serie.
- El cliente controla la contrapresión (descarta lo más antiguo si el búfer se llena).

En contra:

- Si el endpoint cae, hay que elegir: descartar, un búfer sin límite o contrapresión.
- Sin límite de cardinalidad en el cliente, el receptor puede quedarse sin memoria (explosión de etiquetas).

Quien despliega Zenith puede hacerlo en cuatro sitios:

| Dónde                                                                   | Pull             | Push                        |
| ----------------------------------------------------------------------- | ---------------- | --------------------------- |
| Desarrollo local (una instancia)                                        | Basta `/metrics` | Funciona                    |
| Vercel, Netlify, Cloudflare Workers (serverless, sin endpoint que leer) | No funciona      | Funciona                    |
| Kubernetes con HPA (de 10 a 100 pods efímeros)                          | No funciona bien | Funciona                    |
| Un VPS (una instancia)                                                  | Basta `/metrics` | Funciona, y es más sencillo |

Elegí push por defecto y dejé `/metrics` por compatibilidad.

### El formato de `remote_write`

El estándar: https://prometheus.io/docs/concepts/remote_write_spec/. Protocol Buffers comprimidos con Snappy:

```
POST /api/v1/push
Content-Type: application/x-protobuf
Content-Encoding: snappy
Body: <snappy-framed protobuf>
```

El esquema protobuf:

```protobuf
message WriteRequest {
  repeated TimeSeries timeseries = 1;
  // ... otras opciones para v2 (symbols, exemplars)
}

message TimeSeries {
  repeated Label labels = 1;
  repeated Sample samples = 2;
  repeated Exemplar exemplars = 3;
  repeated Histogram histograms = 4;
}

message Label {
  string name = 1;
  string value = 2;
}

message Sample {
  double value = 1;
  int64 timestamp = 2;
}
```

Entonces creí que hacía falta el formato de _framing_ de Snappy y calculé unas 230 líneas de compresor (varints,
tabla hash, cabeceras de bloque y casos límite), con riesgo de fallos sutiles. Y creí que casi todos los receptores
(Cortex, Mimir, Thanos, VictoriaMetrics, Grafana Cloud) aceptaban JSON como alternativa, y que solo el servidor de
Prometheus exigía protobuf.

Con eso decidí **JSON por defecto**: lo aceptaban, según yo, cinco de seis receptores; con un envío cada 15 segundos
y unas cien series el cuerpo ronda los 30-50 KB y el ancho de banda no importa; y mantener JSON es trivial frente a
un compresor propio. Dejé para más adelante una opción `wireFormat: "protobuf-snappy"`.

### Loki

La arquitectura: https://grafana.com/docs/loki/latest/get-started/architecture/

- **Stream**: las líneas de log con el mismo conjunto de etiquetas.
- **Etiquetas**: pares clave-valor que identifican el stream (en minúsculas, snake_case).
- **Entradas**: pares `[timestamp_ns, line]` dentro de un stream.
- **Chunks**: Loki agrupa las entradas en bloques comprimidos (por defecto, 1,5 MB o 24 h).

Grafana Cloud cobra Loki por **series activas**: cada combinación distinta de etiquetas es una serie. Con
`{service="zenith", level="info", userId="u-1"}` y un millón de usuarios hay un millón de series, y la factura se
dispara.

El fallo de cardinalidad es muy común: alguien añade `userId` como etiqueta «para depurar», cada usuario abre un
stream, Loki indexa todas las etiquetas en memoria y, con muchos usuarios, se queda sin memoria o sale carísimo.

El formato de envío:

```json
{
  "streams": [
    {
      "stream": {
        "service": "zenith",
        "level": "info",
        "env": "production"
      },
      "values": [
        ["1700000000000000000", "[Zenith] GET /classes/GameScore 200 12ms"],
        ["1700000000001000000", "[Zenith] GET /classes/GameScore 200 8ms"]
      ]
    }
  ]
}
```

- Las marcas de tiempo van en **nanosegundos como string**, no en milisegundos.
- `values` va en orden ascendente de tiempo dentro de cada stream.
- Varios streams en una petición agrupan el envío.

| Aspecto               | Prometheus          | Loki                     |
| --------------------- | ------------------- | ------------------------ |
| Endpoint              | `/api/v1/push`      | `/loki/api/v1/push`      |
| Identidad             | Etiqueta `__name__` | Las etiquetas del stream |
| Tiempo                | Unix en ms (número) | Unix en ns (string)      |
| Contenido             | `value: number`     | `line: string`           |
| Cabecera de inquilino | `X-Scope-OrgID`     | `X-Scope-OrgID`          |

### El búfer cuando el receptor no responde

| Estrategia                | Memoria         | Fiabilidad | Caso de uso                      |
| ------------------------- | --------------- | ---------- | -------------------------------- |
| **Descartar al llenarse** | O(1)            | Baja       | Lo que se pueda (logs)           |
| **Bloquear al llenarse**  | O(∞)            | Alta       | Métricas críticas (facturación)  |
| **Spool en disco**        | O(1) en RAM     | Alta       | Logs de auditoría (cumplimiento) |
| **Comprimir en memoria**  | O(n) comprimido | Media      | Volumen medio                    |

### Las métricas de OpenTelemetry

El trait `Observability` ya usaba OpenTelemetry para las **trazas**:

```typescript
import { SpanStatusCode, trace } from "npm:@opentelemetry/api";
import { BasicTracerProvider, BatchSpanProcessor } from "npm:@opentelemetry/sdk-trace-base";
import { OTLPTraceExporter } from "npm:@opentelemetry/exporter-trace-otlp-http";
```

El exportador apunta a `OTEL_EXPORTER_OTLP_ENDPOINT` (por defecto `http://localhost:4318/v1/traces`).

OpenTelemetry también tiene exportadores para Prometheus y Loki:

- `npm:@opentelemetry/exporter-prometheus`: expone `/metrics` en el formato de texto de Prometheus (pull).
- `npm:@opentelemetry/exporter-prometheus-remote-write`: empuja a `remote_write` (protobuf).
- Para Loki no hay exportador oficial en el SDK, pero el OpenTelemetry Collector tiene uno.

No lo pasé todo a OpenTelemetry porque:

1. La API de métricas de OpenTelemetry estaba en beta en junio de 2026, con cambios incompatibles frecuentes.
2. La de logs estaba aún más verde (alfa en muchas implementaciones).
3. Su exportador de Prometheus es pull, justo lo contrario de lo que buscaba.
4. Su exportador de `remote_write` solo envía protobuf, y yo había elegido JSON. Con lo que sé hoy, este motivo no
   vale.

Usé OpenTelemetry solo para las trazas, que es donde es fuerte.

## Qué decidí

### Dos clientes de push

- **HTTPS obligatorio** (CWE-319): una URL `http://` se rechaza al configurar el cliente, salvo que se permita a
  propósito para desarrollo y pruebas.
- **Reintentos con backoff exponencial y jitter.**
- **Búfer en memoria con contrapresión**: si se llena, se descarta lo más antiguo, con un aviso.
- **Etiquetas prohibidas en Loki**: `userId` y `requestId` no pueden ser etiquetas.
- **Límite de cardinalidad**: 10 000 series por métrica.

### La cardinalidad, en tres capas

```typescript
// Peligroso: userId es high-cardinality
metricRegistry.incCounter("requests_total", [
  { name: "userId", value: userId }, // 1M users = 1M series
  { name: "plan", value: "pro" }, // 1-3 series
]);

// Seguro: solo dimensiones bounded
metricRegistry.incCounter("requests_total", [
  { name: "plan", value: "pro" }, // 1-3 series
  { name: "method", value: "GET" }, // 3-7 series
  { name: "status", value: "200" }, // ~5 series
]);
```

La regla: cada etiqueta debería tener **menos de 100 valores distintos** en producción. Si tiene más, el dato va en
el contenido del log, no en una etiqueta.

1. **En el registro de métricas:** `MetricRegistry.maxCardinality = 10_000`. Si una métrica lo pasa, lanza
   `Error: exceeded max cardinality`; quien desarrolla lo ve enseguida.
2. **En Loki:** `forbiddenLabelNames` impide etiquetas de alta cardinalidad. Por defecto,
   `["userId", "requestId", "traceId", "spanId", "user_id", "request_id", "trace_id", "span_id"]`. Si alguien llama
   a `lokiShipper.push({ userId: "x", ... }, "line")`, `userId` se descarta con un aviso, sin romper la app. Para
   correlacionar un log con un usuario o una traza, el dato va dentro de la línea (`traceId=abc-123`).
3. **En la documentación:** el trait `Observability` iba a exportar las métricas registradas a la OpenAPI
   ([ADR 005](../adr/05-openapi-ast-generation.md)), para que cada etiqueta se viera en el contrato.

Los clientes oficiales de Prometheus (client_java, prom-client) no ponen límite: queda a cargo de quien instrumenta.
Zenith pone uno explícito, configurable, de 10 000 series por métrica y 1000 streams en Loki, contra el caso de «se
me olvidó una etiqueta `userId` y se quedó sin memoria».

### Reintentos con backoff y jitter

```
attempt 1: send batch → 503 Service Unavailable
  → wait 1000ms (2^1 * 1000)
attempt 2: send batch → 503 Service Unavailable
  → wait 2000ms (2^2 * 1000)
attempt 3: send batch → 429 Too Many Requests
  → wait 4000ms (2^3 * 1000)
attempt 4: send batch → 200 OK
  → success
```

Sin jitter, todos los clientes reintentan a la vez y saturan al receptor:

```
T=0:   1000 clientes envían batch
T=1s:  todos fallan, todos reintentan a T=2s
T=2s:  1000 clientes envían de nuevo → DDoS al backend
```

Con jitter aleatorio, el receptor recibe un flujo repartido en lugar de un pico:

```
T=0:   1000 clientes envían batch
T=1s:  todos fallan
T=2s:  cliente 1 reintenta (jitter 0-1000ms: real 2001-3001ms)
T=2.3s: cliente 2 reintenta
T=2.7s: cliente 3 reintenta
... (distribución uniforme)
```

```typescript
function computeBackoff(attempt: number): number {
  const base = Math.min(2 ** attempt * 1000, MAX_BACKOFF_MS); // cap 60s
  const jitter = Math.random() * Math.min(attempt * 1000, MAX_BACKOFF_MS);
  return Math.min(base + jitter, MAX_BACKOFF_MS);
}
```

Referencia: https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/

Cuándo no reintentar:

| Estado HTTP                            | ¿Reintentar?              | Motivo                                      |
| -------------------------------------- | ------------------------- | ------------------------------------------- |
| 200, 201, 204                          | —                         | Éxito                                       |
| 400 Bad Request                        | No                        | Error de configuración; reintentar no ayuda |
| 401 Unauthorized                       | No                        | Error de credenciales                       |
| 403 Forbidden                          | No                        | Error de permisos                           |
| 404 Not Found                          | No                        | Endpoint equivocado                         |
| 408 Request Timeout                    | Sí (2× la base)           | Fallo de red pasajero                       |
| 429 Too Many Requests                  | Sí (con backoff agresivo) | Receptor saturado                           |
| 500 Internal Server Error              | Sí                        | Fallo del receptor; puede recuperarse       |
| 502 Bad Gateway                        | Sí                        | Fallo aguas arriba                          |
| 503 Service Unavailable                | Sí (3× la base)           | Receptor sobrecargado                       |
| 504 Gateway Timeout                    | Sí (2× la base)           | Aguas arriba lento                          |
| Error de red (DNS, conexión rechazada) | Sí                        | Pasajero                                    |

En el código:

```typescript
err.retryable = res.status === 429 || res.status >= 500;
```

Los 4xx (salvo el 429) no se reintentan, para no entrar en bucle cuando la configuración está mal (un endpoint
equivocado que devuelve 404).

### El búfer: descartar lo más antiguo

```typescript
if (this.buffer.length + series.length > this.config.maxBufferSize) {
  const dropCount = (this.buffer.length + series.length) - this.config.maxBufferSize;
  this.buffer.splice(0, dropCount); // drop oldest
  this.config.logger.warn("buffer overflow, dropped oldest", { dropped: dropCount });
}
```

Descarto lo más antiguo y no lo más nuevo porque:

- Lo más reciente es lo más útil para entender qué está pasando ahora.
- Lo antiguo suele estar agregado (contadores) o ya no importa (gauges efímeros).
- En un panel de Grafana, `rate(zenith_http_requests_total[5m])` usa los últimos cinco minutos, no la última hora.

No bloqueo porque bloquear en `push()` mete latencia en la petición HTTP: si Prometheus cae cinco minutos, todas las
peticiones de Zenith se quedan colgadas. Mejor que la petición use el registro local, que siempre funciona, y que
el envío se recupere cuando pueda.

No uso un spool en disco porque la E/S de disco en el camino caliente es prohibitiva. Quien necesite no perder nada,
que use una cola (Kafka, NATS); queda fuera de Zenith.

El búfer admite 10 000 series por defecto. Cada `TimeSeries` ocupa unos 200 bytes, así que son unos 2 MB. Con 10
peticiones por segundo por instancia y unas 5 series por petición salen 50 series por segundo, y el búfer tarda
unos tres minutos en llenarse: cinco veces de margen sobre la cadencia de envío. Por encima de 1000 peticiones por
segundo, `maxBufferSize: 100_000` (unos 20 MB).

### Los logs: formato y datos personales

La línea va en texto plano, no en JSON, porque ocupa menos y se comprime mejor (Snappy y zstd rinden más con
texto repetitivo):

```typescript
// JSON en la línea: más bytes, se comprime peor
`{"ts":"2026-06-06T12:00:00Z","level":"info","msg":"Request completed","duration_ms":12}`

  // Texto plano: menos bytes, mejor compresión
  `[2026-06-06T12:00:00Z] info  Request completed duration_ms=12 traceId=abc-123`;
```

A cambio, el texto plano necesita expresiones regulares o Grok para consultar en Loki, y el JSON se consulta
directamente. Recomiendo un formato al estilo de ECS: https://www.elastic.co/guide/en/ecs/current/ecs-reference.html.

Loki no filtra por nivel de forma nativa; se hace con LogQL:

```logql
{service="zenith"} |= "level=error"
```

Eso busca la subcadena en la línea: funciona, pero es caro. Para filtrar mucho se puede poner una etiqueta aparte:

```typescript
lokiShipper.push({ service: "zenith", level: "info", component: "auth" }, line);
```

Pero eso multiplica las series (una por cada combinación de nivel y componente). Me quedé con **logfmt** en la
línea, por ejemplo `level=info component=auth msg="..."`, que Loki sabe leer con `| logfmt`:

```logql
{service="zenith"} | logfmt | level="error"
```

Los datos personales, en tres capas:

1. **Etiquetas prohibidas** por defecto: `userId` y `requestId` no pueden ser etiquetas de stream.
2. **Líneas truncadas** (4 KB por defecto), contra logs enormes con secretos dentro.
3. **Sin registrar cuerpos por defecto**: Zenith no registra `req.body`; quien lo haga, que lo limpie.

Más adelante, un filtro configurable con expresiones regulares que sustituya los datos personales antes de enviar:

```typescript
lokiShipper.addScrubber(/\b\d{16}\b/, "[REDACTED-CARD]"); // credit cards
lokiShipper.addScrubber(/Bearer\s+[A-Za-z0-9-_]+/, "Bearer [REDACTED]"); // tokens
```

### Trazas, métricas y logs, correlacionados

Para investigar una alerta como «p99 por encima de 1 s» hay que unir:

- **Trace ID** (OTel): `abc-123`
- **Métrica** (Prometheus): `histogram_quantile(0.99, rate(zenith_http_request_duration_ms_bucket[5m]))`
- **Log** (Loki): `{service="zenith"} |= "traceId=abc-123"`

El log lleva `traceId` como campo logfmt. La métrica `zenith_http_request_duration_ms` solo puede llevar `traceId`
si se muestrea (por ejemplo, un 1 % de las trazas como exemplars):

```promql
zenith_http_request_duration_ms_bucket{le="1000", ...} exemplar{traceId="abc-123"} 1.2
```

Eso necesita Prometheus 2.26 o posterior con `--enable-feature=exemplar-storage`. Lo dejé para después.

### Las decisiones, en una tabla

| Decisión                                                 | Alternativa                      | Motivo                                                                       |
| -------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------- |
| **Push por defecto**                                     | Pull                             | Serverless, HPA, sin configuración                                           |
| **JSON como formato**                                    | Protobuf con Snappy              | Mantenimiento; creía que lo aceptaban casi todos (era falso; ver «Qué medí») |
| **Búfer en memoria**                                     | Spool en disco, Kafka            | Sencillez, poca memoria                                                      |
| **Descartar lo más antiguo**                             | Bloquear, descartar lo nuevo     | Latencia en el camino caliente; lo reciente es más útil                      |
| **Límite de 10 000 series**                              | Sin límite                       | Equilibrio entre métricas propias y quedarse sin memoria                     |
| **Etiquetas personales prohibidas**                      | Permitir y avisar                | Evitar facturas disparadas; seguro por defecto                               |
| **Implementación propia, sin métricas de OpenTelemetry** | API de métricas de OpenTelemetry | En beta; exportador pull                                                     |
| **Líneas truncadas a 4 KB**                              | Sin límite                       | Contra logs enormes                                                          |
| **Reintentos exponenciales con jitter**                  | Lineales, sin jitter             | Evitar que todos reintenten a la vez                                         |
| **HTTPS obligatorio**                                    | Permitir HTTP                    | CWE-319: texto plano en producción, no                                       |

### Riesgos

| Riesgo                                    | Probabilidad | Impacto                                 | Mitigación                                                                                 |
| ----------------------------------------- | ------------ | --------------------------------------- | ------------------------------------------------------------------------------------------ |
| El receptor cae durante horas             | Media        | El búfer se llena y se pierden métricas | Aviso al llenarse y alerta si `getConsecutiveFailures() > 10`                              |
| Un fallo de cardinalidad en código propio | Alta         | El receptor se queda sin memoria        | El registro falla en alto, y la documentación                                              |
| Datos personales en etiquetas             | Media        | Incumplir el RGPD                       | Etiquetas prohibidas por defecto y, más adelante, el filtro                                |
| Formato incompatible con el receptor      | Baja         | Se pierde todo                          | Comprobar en `setup()` que el endpoint responde 200. Fue justo lo que pasó: ver «Qué medí» |
| Carrera en el envío (varios hilos)        | Baja         | Envíos dobles o pérdidas                | Deno tiene un solo hilo; en Node.js haría falta un mutex                                   |
| Coste de Loki en Grafana Cloud            | Media        | Factura disparada                       | Etiquetas prohibidas y como mucho 1000 streams                                             |

## Qué medí

Las pruebas unitarias sustituían `globalThis.fetch` para comprobar el cuerpo enviado sin red. El problema es que
comprobaban que el cuerpo era el JSON que yo esperaba, no que un receptor lo aceptara:

```typescript
Deno.test("remote_write: send POSTs JSON to /api/v1/push", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url, init) => {
    requests.push({ url: String(url), init });
    return new Response("", { status: 200 });
  }) as typeof fetch;
  try {
    const w = new PrometheusRemoteWriter({...});
    w.push([makeTs("requests_total", 5)]);
    await w.flush();
    assertEquals(requests.length, 1);
    assertEquals(requests[0].url, "https://prom:9090/api/v1/push");
    const headers = requests[0].init.headers as Record<string, string>;
    assertEquals(headers["Content-Type"], "application/json");
    const body = JSON.parse(requests[0].init.body as string);
    assertEquals(body.timeseries[0].samples[0].value, 5);
  } finally {
    globalThis.fetch = origFetch;
  }
});
```

Eran 46 pruebas nuevas, 163 en total en verde (sin contar una previa de `Deno.openKv` que necesita
`--unstable-kv`). La prueba de integración que lo habría detectado, con Prometheus, Loki y Grafana en
docker-compose en el CI, quedó como plan:

```yaml
# docker-compose.test.yml
services:
  prometheus:
    image: prom/prometheus:v2.51.0
    command: --config.file=/etc/prometheus/prometheus.yml
  loki:
    image: grafana/loki:3.0.0
  grafana:
    image: grafana/grafana:11.0.0
```

1. Levantar el stack.
2. Arrancar Zenith con `PROMETHEUS_REMOTE_WRITE_URL=http://prometheus:9090`.
3. Hacer 100 peticiones a `/health`.
4. Comprobar que Prometheus tiene `zenith_http_requests_total > 100`.
5. Comprobar que Loki tiene el log de arranque con `service=zenith`.

Tampoco hice la prueba de carga (un receptor que siempre responde 503, un millón de series en un minuto, comprobar
que el búfer descarta, que avisa y que la memoria se queda por debajo de 100 MB).

El 2026-12-01 conecté `remote_write` de verdad contra el receptor de Prometheus y el JSON no lo aceptaba. Además:

- `remote_write` no usa el formato de _framing_ de Snappy, sino el **formato de bloque**
  (https://github.com/google/snappy/blob/main/format_description.txt).
- El formato de bloque no obliga a comprimir: un flujo hecho solo de literales es válido y lo lee cualquier
  decodificador. El codificador actual hace eso, en pocas líneas, y las cargas de métricas son pequeñas.

Así que los dos motivos para elegir JSON eran falsos, y hoy Zenith envía protobuf con Snappy.

## Qué descarté

- **Pull como único modelo**, por serverless y los pods efímeros.
- **Bloquear o usar un spool en disco** cuando el búfer se llena.
- **Pasar métricas y logs a OpenTelemetry** mientras sus APIs no fueran estables.
- **Permitir etiquetas de alta cardinalidad con solo un aviso.**

Lo que dejé para después: configuración por variables de entorno (hoy `PROMETHEUS_REMOTE_WRITE_URL` y `LOKI_URL`
se leen al arrancar), el filtro de datos personales, exponer el estado del envío en la ruta de salud, exemplars con
`traceId`, compresión gzip, intervalo de envío adaptativo, OTLP hacia un OpenTelemetry Collector, conmutación entre
regiones y pruebas de compatibilidad contra Prometheus, Cortex, Mimir, Thanos y VictoriaMetrics.

## Lo que no he comprobado

- El protobuf contra Mimir, Cortex, Thanos y VictoriaMetrics: solo lo probé contra el receptor de Prometheus.
- Las cifras del búfer (200 bytes por serie, 2 MB, tres minutos) son un cálculo, no una medición.
- Que el trait `Observability` exporte las métricas registradas a la OpenAPI.

## Fuentes

- [Prometheus remote_write spec](https://prometheus.io/docs/concepts/remote_write_spec/)
- [Esquema protobuf de Prometheus](https://github.com/prometheus/prometheus/blob/main/prompb/remote.proto)
- [Formato de bloque de Snappy](https://github.com/google/snappy/blob/main/format_description.txt)
- [API de Grafana Loki](https://grafana.com/docs/loki/latest/reference/api/)
- [Buenas prácticas de Grafana Loki](https://grafana.com/docs/loki/latest/best-practices/)
- [AWS Builders Library: Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
- [Estado de la API de métricas de OpenTelemetry](https://opentelemetry.io/docs/specs/otel/metrics/)
- [Elastic Common Schema (ECS)](https://www.elastic.co/guide/en/ecs/current/ecs-reference.html)
- [CWE-319: Cleartext Transmission of Sensitive Information](https://cwe.mitre.org/data/definitions/319.html)
