---
description: "El listener de métricas de Zenith, el catálogo de métricas y etiquetas, las alertas, el dashboard y las sondas de salud y disponibilidad."
tipo: referencia
---

# ¿Qué métricas expone el motor y qué alertas hay?

Un listener de Prometheus aparte del tráfico de la API, un catálogo de métricas con etiquetas acotadas, reglas de
alerta canónicas y un dashboard de Grafana. Lo probé de punta a punta el 2026-11-11: la imagen de Zenith con
MongoDB y ScyllaDB, Prometheus 3.16 raspando el puerto de métricas con las reglas canónicas y Grafana 13.3 con el
dashboard (ver «Cómo se probó»).

## Cómo se raspa

Cada app tiene su ruta `/metrics` bajo su montaje (`/parse/metrics`), pero detrás del pipeline: pide Application ID y
una clave. Prometheus no la puede leer, y no debe: esa ruta pasa por el Ingress.

Por eso el proceso abre **un listener aparte** cuando existe `ZENITH_METRICS_PORT`
(`src/observability/metrics-server.ts`):

- Responde `GET /metrics` y nada más: cualquier otra ruta da 404 y cualquier otro método, 405.
- No pide credenciales. Lo protege la red, no una clave:
  - el chart no lo publica en el Ingress;
  - la NetworkPolicy solo deja entrar al namespace de monitorización.
- Junta las series de todas las apps del proceso en una sola exposición. Cada serie lleva la etiqueta `app` y cada
  familia tiene una sola línea `# TYPE` (Prometheus rechaza una familia declarada dos veces).
- `ZENITH_METRICS_HOST` fija la interfaz. Por defecto escucha en todas, que dentro de un pod es la red del pod.

En el chart, `service.metricsPort` (9090 por defecto) es el puerto que usan:

- la variable `ZENITH_METRICS_PORT` del contenedor;
- el puerto `metrics` del Service;
- el ServiceMonitor;
- las anotaciones `prometheus.io/*`;
- la regla de la NetworkPolicy.

**Antes de este listener, el ServiceMonitor apuntaba a un puerto 9090 que nadie servía**, así que en Kubernetes no
se raspaba nada.

## Cómo se envían las métricas y los logs

Si no se puede raspar, el proceso empuja ([ADR-006](../investigations/adr/06-prometheus-remote-write-loki.md)). Con
`PROMETHEUS_REMOTE_WRITE_URL`, cada app manda una instantánea de sus métricas cada 15 s
(`PROMETHEUS_PUSH_INTERVAL_MS`), con la etiqueta `app`; con `LOKI_URL`, cada entrada del log estructurado va a Loki
con las etiquetas `job=zenith`, `app`, `level` y, si la hay, `service`. Autenticación con `*_BEARER_TOKEN` o
`*_BASIC_AUTH` (`usuario:contraseña`), y `*_TENANT_ID` para `X-Scope-OrgID`. El código está en
`src/observability/shipping.ts`.

- Se configura al arrancar: una URL que las reglas de salida (`security/outbound-http.ts`) rechazan detiene el
  arranque. En producción solo `https:`; las direcciones privadas se aceptan, porque estos receptores suelen estar
  dentro del clúster. Las redirecciones no se siguen.
- Arranca con el resto del trabajo en segundo plano y se para con `SIGTERM` o `SIGINT`: el proceso empuja una última
  instantánea y vacía el búfer de logs antes de salir (como mucho 5 s por pieza).
- El formato de remote_write es el de la spec 1.0: un `WriteRequest` en protobuf comprimido con snappy
  (`src/observability/remote-write-wire.ts`), que es lo único que aceptan Prometheus, Mimir, Cortex, Thanos y
  VictoriaMetrics. Lo probé contra Prometheus con `--web.enable-remote-write-receiver`: la serie llega con su valor
  y sus etiquetas. La ruta por defecto es `/api/v1/push` (Mimir y Cortex); para Prometheus pon la URL entera,
  `PROMETHEUS_REMOTE_WRITE_URL=https://prometheus.example/api/v1/write`. Loki recibe JSON en `/loki/api/v1/push`.

- Con `OTLP_URL`, cada petición manda un span a un colector de OpenTelemetry (`src/observability/otlp-traces.ts`),
  con las mismas reglas de salida ([Producción](../users/13-produccion.md#métricas-logs-y-trazas)). Lo probé contra un
  receptor simulado, no contra un colector real.

## Catálogo

| Métrica                                                                           | Tipo                                           | Etiquetas                                                          | Dónde                                                                                                                                                |
| --------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http_requests_total`                                                             | counter                                        | `method`, `route`, `code`                                          | middleware HTTP (`observability.trait.ts`)                                                                                                           |
| `http_request_duration_seconds`                                                   | histogram (buckets de Prometheus, 5 ms – 10 s) | `method`, `route`                                                  | ídem                                                                                                                                                 |
| `zenith_master_key_usage_total`                                                   | counter                                        | —                                                                  | `core/pipeline.ts` (`onMasterKey`), solo la master key estática                                                                                      |
| `zenith_api_key_requests_total`                                                   | counter                                        | `env` (`live`/`test`)                                              | `core/pipeline.ts` (`onApiKey`)                                                                                                                      |
| `zenith_internal_token_total`                                                     | counter                                        | `outcome` (`accepted`/`rejected`)                                  | `core/pipeline.ts` (`onInternalToken`), cada `Zen-Internal-Token` recibido. La alerta `ZenithInternalTokenRejected` salta con rechazos durante 5 min |
| `zenith_circuit_breaker_state`                                                    | gauge (1 el estado actual, 0 los demás)        | `circuit`, `state` (`CLOSED`/`OPEN`/`HALF_OPEN`)                   | `resilience/circuit.breaker.trait.ts`                                                                                                                |
| `zenith_jobs_total`                                                               | counter                                        | `type`, `result`                                                   | cola duradera ([ADR-017](../investigations/adr/17-webhooks-hooks-event-bus.md))                                                                      |
| `zenith_job_duration_ms`                                                          | summary (count y sum)                          | `type`, `result`                                                   | ídem                                                                                                                                                 |
| `zenith_jobs`                                                                     | gauge                                          | `status` (`pending`, `failed`)                                     | ídem, `reportBacklog()`                                                                                                                              |
| `zenith_webhook_attempts_total`                                                   | counter                                        | `result`                                                           | webhooks                                                                                                                                             |
| `zenith_webhook_attempt_duration_ms`                                              | summary                                        | `result`                                                           | ídem                                                                                                                                                 |
| `zenith_webhook_messages_failed_total`, `zenith_webhook_endpoints_disabled_total` | counter                                        | —                                                                  | ídem                                                                                                                                                 |
| `zenith_cells_requests_total`                                                     | counter                                        | `class`, `kind` (`rpc`/`fetch`), `result` (`ok`/`error`/`limited`) | celdas (`cells/meter.ts`); nunca el nombre de una celda                                                                                              |
| `zenith_cells_request_duration_seconds`                                           | histogram (los mismos buckets)                 | `class`                                                            | ídem; tiempo de reloj, no CPU                                                                                                                        |
| `zenith_webhook_messages`, `zenith_webhook_endpoints_disabled`                    | gauge                                          | `status`                                                           | ídem                                                                                                                                                 |

Además, en el listener todas las series llevan `app`, y Prometheus añade `job` e `instance`.

### La etiqueta `route`

`route` es **la plantilla de la ruta que sirve la petición**, tal como la resuelve el router
(`ZenithRouter.routeOf`): `/classes/:className/:objectId`, `/queue/enqueue`, `/login`. Si ninguna ruta coincide, vale
`unmatched`, aunque la respuesta sea un 401 o un 429. Así:

- un escáner que prueba mil rutas suma a una sola serie;
- un id de objeto nunca llega a una etiqueta.

La ruta no lleva el prefijo de montaje (`/parse`): el servidor lo quita antes de pasar la petición a la app.

Sin router, en los tests o fuera del servidor, `routeLabel()` cambia los ids por `:id`, y un 404 fuera de las rutas
de objetos da `unmatched`.

## Alertas

Qué hacer cuando salta cada una está en [Alertas](../users/74-alertas.md); su `runbook_url` lleva a su sección.

La fuente es `observability/prometheus/zenith-alerts.yaml` (29 reglas). El chart incluye una copia en
`k8s/helm/zenith/files/` y el CI comprueba con `cmp` que sea idéntica. `prometheusRule.groups` solo sirve para grupos
extra, y está vacío en `values.yaml` y en `values-prod.yaml`. Antes, producción repetía 7 reglas, con etiquetas que el
código no emite, y promtool las rechazaba por duplicadas.

Lo que cambió al dejar un solo archivo de reglas:

- **`ZenithCircuitOpen`** pasa al archivo canónico, ahora que el circuit breaker publica su estado.
- **`ZenithCrashLooping`** reemplaza a `ZenithPluginSignatureInvalid`. Cuando la firma de un plugin no verifica, el
  arranque se aborta (`[PluginLoader] Plugin '<nombre>' failed: [SecOps] Plugin signature verification FAILED …`) y el proceso nunca sirve `/metrics`, así que un contador de fallos no se
  podía raspar. Lo que se ve es un pod que no arranca, y eso es lo que vigila la alerta. La descripción indica qué
  línea buscar en el log.
- **`ZenithHpaAtMax`** usaba una etiqueta `deployment` que kube-state-metrics no pone. Ahora usa
  `horizontalpodautoscaler`.
- Las alertas de errores usan `code` (no `status`) y la de latencia de login usa `route="/login"`.

## Dashboard

`observability/grafana/zenith-sre-overview.json` tiene 21 paneles y una fila (22 entradas en `panels`).
La fila «Background work, resilience and security» agrupa:

- jobs por tipo y resultado, su backlog y su duración media;
- intentos y mensajes de webhooks;
- circuit breakers abiertos;
- usos de la master key;
- 401 y 429 por segundo.

La disponibilidad, la tasa de error y el burn rate usan `(… code=~"5.." …) or vector(0)` en el numerador. Sin errores
muestran 100 % y 0, en lugar de quedarse sin datos.

## Salud y disponibilidad

Son dos preguntas distintas y cada una tiene su ruta pública:

| Ruta                     | Pregunta                   | Qué comprueba                                            | Sonda del chart                  |
| ------------------------ | -------------------------- | -------------------------------------------------------- | -------------------------------- |
| `/health` (y `/healthz`) | ¿El proceso está vivo?     | Nada fuera del proceso                                   | `livenessProbe` y `startupProbe` |
| `/ready` (y `/readyz`)   | ¿Puede atender peticiones? | La base de datos de cada app y, si hay, la caché externa | `readinessProbe`                 |

`/ready` hace un viaje de ida y vuelta real a cada dependencia, en paralelo y con 1,5 s como máximo por cada una:

- **Base de datos:** el `ping` del adaptador (el comando `ping` en MongoDB, `system.local` en ScyllaDB) o, si el
  adaptador no tiene, una lectura de una fila de `_SCHEMA`.
- **Caché:** solo si tiene un adaptador externo (Redis, LuxDB). La caché en memoria no tiene nada que consultar.

Si algo falla responde 503 con el estado de cada componente:

```json
{
  "status": "unavailable",
  "apps": {
    "crm": {
      "status": "unavailable",
      "checks": {
        "database": { "status": "fail", "latencyMs": 1501, "error": "timeout" }
      }
    }
  }
}
```

`error` solo dice `timeout` o `error`: la ruta es pública y el texto del error (hosts, puertos) se queda en el log
del servidor. En la raíz del proceso `/ready` junta todas las apps; dentro de un montaje (`/parse/ready`) responde la
app de ese montaje, con `checks` en la raíz del cuerpo.

Antes, `/ready` ponía `database` y `cache` a `"ok"` sin consultar nada, y el chart usaba `/health` también para la
readiness. Decidí que la liveness no mire la base: si MongoDB cae, Kubernetes saca los pods del Service, pero no los
reinicia todos en bucle, que no arreglaría nada. La `readinessProbe` del chart tiene `timeoutSeconds: 3`, por encima
del límite de cada comprobación. Lo probé con pruebas unitarias (`tests/unit/observability-ready.test.ts`) y, el
2026-12-24, con el chart en kind: con MongoDB parado 20 segundos, los pods salen del servicio y vuelven sin reiniciarse
([Rendimiento](./09-rendimiento.md#en-kubernetes)).

## Cómo se probó

```bash
docker build -t zenith-backend:local zenith-backend/
# MongoDB y ScyllaDB como en docs/development/02-pruebas.md; luego:
docker run -d --name zenith-smoke --network host ... -e ZENITH_METRICS_PORT=29090 zenith-backend:local
# Prometheus 3.16.0 con job "zenith" -> 127.0.0.1:29090 y rule_files con zenith-alerts.yaml
# Grafana 13.3.1 con el dashboard provisionado (${DS_PROMETHEUS} -> uid del datasource)
```

Con tráfico real (CRUD con master key, 404 de objeto, rutas inexistentes, peticiones sin credenciales, una API key
`test`, jobs sin worker), comprobé:

- el target sale `up` y las 28 reglas que había entonces cargan sin error (`ZenithInternalTokenRejected` llegó
  el 2026-11-30);
- `ZenithMasterKeyUsed` pasa a `firing` al minuto;
- todas las consultas del dashboard se ejecutaron a través de la API de Grafana (`/api/ds/query`):
  - devuelven datos las de HTTP, SLO, burn rate, API keys, master key, 401/429 y el backlog de jobs y webhooks;
  - quedan vacías, como se espera, las de exporters que el laboratorio no tiene (cAdvisor, MongoDB, Vault) y las de
    actividad que no hubo (jobs ejecutados, entregas de webhooks, circuit breakers).

Dos fallos que esta prueba encontró y que ningún test veía:

- El middleware de métricas HTTP **no se llamaba en el servidor**: el SLO, los paneles de latencia y las alertas de
  errores no tenían datos.
- Las peticiones sin credenciales a rutas inventadas creaban una serie por ruta: recibían 401 y no 404, que era lo
  único que se agrupaba.

El CI comprueba en cada ejecución (job `chart`):

- que la copia de las reglas en el chart sea idéntica a la canónica;
- `helm lint` y `helm template` con los valores por defecto y los de producción;
- kubeconform `-strict`, incluidos los CRD con el catálogo de datree;
- `promtool check rules` sobre el archivo canónico y sobre lo renderizado.
