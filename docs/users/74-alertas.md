---
description: "Qué significa cada alerta de Prometheus que trae Zenith, dónde mirar y qué hacer, una por una."
tipo: guia
---

# ¿Qué hago cuando salta una alerta?

Busca su nombre aquí: cada alerta enlaza a su sección. Las reglas están en `observability/prometheus/zenith-alerts.yaml` y
el chart las instala con `prometheusRule.enabled=true`. Qué mide cada una está en
[Métricas](../development/04-metricas.md).

## Lo primero, sea cual sea

Con el chart, en el namespace `zenith`:

```bash
kubectl -n zenith get pods -l app.kubernetes.io/name=zenith     # ¿están Ready? ¿cuántos reinicios?
kubectl -n zenith logs deployment/zenith --tail=200             # el log de un pod
kubectl -n zenith logs <pod> --previous                         # el del proceso anterior, si se reinició
kubectl -n zenith describe pod <pod>                            # por qué no arranca o quién lo mató
helm -n zenith history zenith                                   # ¿hubo un despliegue justo antes?
```

Las dos preguntas al propio servidor, desde tu máquina:

```bash
kubectl -n zenith port-forward deployment/zenith 1409:http &
curl -s http://127.0.0.1:1409/health   # ¿vive el proceso?
curl -s http://127.0.0.1:1409/ready    # ¿llega a su base de datos y a su caché? 503 dice cuál falla
```

Con un binario de `zen compile` son `/healthz` y `/readyz`, y el log, `journalctl -u <servicio>` o
`docker logs <contenedor>`.

Si todo empezó con un despliegue, [vuelve a la versión anterior](./75-actualizar-y-soporte.md#volver-atrás) y busca la
causa después.

Para saber qué ruta falla o tarda, en Prometheus:

```text
topk(10, sum by (route, code) (rate(http_requests_total{job="zenith",code=~"5.."}[5m])))
topk(10, histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket{job="zenith"}[5m]))))
```

:::note

Las reglas leen `job="zenith"`, y las de Kubernetes, pods `zenith-…`. Las de MongoDB, Redis, Vault, CPU, memoria y HPA
necesitan sus propios exportadores (mongodb_exporter, redis_exporter, cAdvisor, kube-state-metrics): sin ellos no saltan
nunca.

:::

## Disponibilidad

### ZenithDown

Prometheus no puede leer las métricas de un pod desde hace 2 minutos.

- **Mira** si el pod está Ready y si `/health` responde. Si responde, el problema es la lectura: el puerto de métricas
  (9090) o la `NetworkPolicy`, que solo deja entrar al namespace de `networkPolicy.monitoringNamespace`.
- **Haz:** si el proceso no contesta, bórralo con `kubectl -n zenith delete pod <pod>`; el Deployment pone otro. Si no
  arranca, sigue en [ZenithCrashLooping](#zenithcrashlooping).

### ZenithAllInstancesDown

No responde ningún pod: la API está caída.

- **Mira** primero lo común a todos: el último despliegue, la base de datos y el Secret `zenith-secrets`.
- **Haz:** si hubo un despliegue, vuelve atrás. Si no, el log de cualquier pod dice qué le falta.

### ZenithHighErrorRate

Más del 5 % de las respuestas son 5xx desde hace 5 minutos.

- **Mira** qué rutas fallan (la primera consulta de arriba) y `/ready`. Un fallo en todas suele ser la base de datos; en
  una sola, tu Cloud Code o el servicio al que llama.
- **Haz:** busca el error en el log de esa hora. Si vino con un despliegue, vuelve atrás.

### ZenithSLOBurnRateFast

En la última hora ha fallado más del 0,72 % de las peticiones. El objetivo es contestar bien el 99,95 % en 30 días; a ese
ritmo, el margen de errores de todo el mes (0,05 %) se acaba en dos días. Se atiende como [ZenithHighErrorRate](#zenithhigherrorrate), ya.

### ZenithSLOBurnRateSlow

En las últimas 6 horas ha fallado más del 0,3 %: un goteo que no llega a caída y acaba con el margen del mes en cinco días. Busca qué ruta lo causa con la primera
consulta y `[6h]` en vez de `[5m]`. Puede esperar a la mañana.

## Latencia

### ZenithHighLatencyP95

Una de cada veinte peticiones a la ruta de la alerta tarda más de 400 ms.

- **Mira** si es una ruta o todas. Todas: CPU, o la base de datos. Una de `/classes`: suele faltar un índice.
- **Haz:** en el [panel de desarrollo](./42-panel-de-desarrollo.md), «Índices» de la clase enseña los que hay y crea el que
  falta. Con la CPU alta, sube las réplicas.

### ZenithHighLatencyP99

Una de cada cien pasa de 1 segundo. Lo mismo que [ZenithHighLatencyP95](#zenithhighlatencyp95), con más prisa. Una función
de Cloud Code que espera a otro servicio también la dispara: ponle un tope de tiempo o pásala a la
[cola](./70-cola-y-cache.md).

### ZenithLoginLatency

Entrar tarda más de 150 ms para uno de cada veinte. La contraseña la comprueba engine-auth, así que mira ahí: su CPU y su
base de datos, y la red entre los dos.

## Capacidad

### ZenithHighCPU

Un pod usa más del 90 % de su CPU desde hace 10 minutos.

- **Mira** si le pasa a todos (falta capacidad) o a uno (algo que solo corre ahí, como un job).
- **Haz:** sube `replicaCount` o `autoscaling.maxReplicas`, o `resources.limits.cpu`. Más de una réplica necesita
  [archivos compartidos](./13-produccion.md#varias-réplicas).

### ZenithHighMemory

Un pod usa más del 90 % de su memoria. Si sigue subiendo, acabará en [ZenithOOMKilled](#zenithoomkilled).

- **Mira** si crece sin parar o se queda ahí.
- **Haz:** sube `resources.limits.memory`. Si crece sin parar, reinicia sin corte con
  `kubectl -n zenith rollout restart deployment/zenith` y busca qué lo llena: una caché en memoria de tu Cloud Code, por
  ejemplo.

### ZenithOOMKilled

Kubernetes mató un pod por pasar de su memoria. Lo que hacía se cortó; los trabajos de la cola los repite otro a los 5
minutos. Sube `resources.limits.memory` y mira en el log anterior (`--previous`) qué hacía.

### ZenithHpaAtMax

El autoescalado lleva 15 minutos en su tope: si llega más carga, no crecerá.

- **Mira** `kubectl -n zenith get hpa` y si el tráfico es de verdad o es abuso
  ([ZenithRateLimitedSpike](#zenithratelimitedspike)).
- **Haz:** sube `autoscaling.maxReplicas`, si MongoDB aguanta las conexiones de más.

## Dependencias

### ZenithMongoDBDown

El exportador de MongoDB no responde. Si MongoDB está caído, `/ready` da 503, los pods salen del Service y la API no
contesta. No se reinician: vuelven solos cuando vuelve la base.

- **Mira** `/ready` y, en MongoDB, `mongosh --eval 'rs.status()'`: tiene que haber un `PRIMARY`.
- **Haz:** levanta el nodo caído. Con tres nodos y uno fuera, los otros eligen primario solos y no hay que tocar nada.

### ZenithMongoDBReplicationLag

Un secundario va más de 30 segundos por detrás. Si el primario cae ahora, puedes perder esas escrituras.

- **Mira** `mongosh --eval 'rs.printSecondaryReplicationInfo()'` y el disco y la red de ese nodo.
- **Haz:** quítale carga (lecturas, una copia en marcha) o dale más disco.

### ZenithMongoDBConnectionsHigh

MongoDB tiene más de 800 conexiones. Cada réplica de Zenith abre las suyas por cada app y cada base.

- **Mira** quién las abre: `mongosh --eval 'db.serverStatus().connections'` y cuántas réplicas hay.
- **Haz:** baja `autoscaling.maxReplicas`, o pon `maxPoolSize` en la URI de MongoDB. Si tu MongoDB admite muchas más, sube el
  umbral de la regla.

### ZenithVaultSealed

Vault está sellado y no entrega secretos. Los procesos de Zenith en marcha siguen con la clave que leyeron al arrancar; uno
nuevo no arranca, y falla lo que cifre con Vault en cada llamada.

- **Mira** `vault status`.
- **Haz:** quien guarde las claves de Vault ejecuta `vault operator unseal`. No reinicies Zenith hasta entonces.

### ZenithVaultUnhealthy

Vault no responde o está sellado. Como [ZenithVaultSealed](#zenithvaultsealed); si `vault status` no contesta, el problema es
el servidor de Vault o la red hasta él.

### ZenithCircuitOpen

Un circuit breaker está abierto: un servicio al que llama Zenith o tu Cloud Code falló varias veces seguidas y Zenith ha dejado de
llamarlo un rato ([Cola y caché](./70-cola-y-cache.md#el-circuit-breaker)). El nombre viene en la alerta.

- **Mira** si ese servicio funciona.
- **Haz:** nada en Zenith. Prueba solo cada 30 segundos y se cierra cuando el servicio vuelve.

### ZenithRedisDown

Redis no responde. La API sigue: una lectura que falla cuenta como que no estaba en la caché, y todo va más lento. Pero
`/ready` da 503, así que Kubernetes saca los pods del Service, y un proceso que arranque sin Redis se detiene en producción.

- **Mira** `/ready`: dice si es `cache`.
- **Haz:** levanta Redis. Si va para largo, quita `REDIS_URI` y despliega: la caché pasa a la memoria de cada proceso.

## Seguridad

### ZenithAuthFailuresSpike

Más de 100 respuestas 401 por segundo: alguien prueba contraseñas o claves, o una app tuya repite con una sesión caducada.

- **Mira** qué rutas son, con la primera consulta y `code="401"`. En `/login` son contraseñas; repartidas, una credencial
  que dejó de valer.
- **Haz:** corta las direcciones en tu proxy o cortafuegos. Zenith ya limita cada IP a 10 intentos por minuto
  ([Límites](./05-seguridad.md#límites-de-peticiones)); un [CAPTCHA](./51-captcha.md) frena un ataque repartido.

### ZenithRateLimitedSpike

Más de 1000 respuestas 429 por segundo.

- **Mira** si `trustedProxies` tiene la dirección de tu proxy: sin ella, todos los clientes cuentan como una sola IP y se
  bloquean unos a otros ([Detrás de un proxy](./05-seguridad.md#detrás-de-un-proxy)).
- **Haz:** corrígelo, o corta en el proxy a quien abusa. Si es tráfico bueno desde una misma dirección, sube
  `ZENITH_RATE_LIMIT_PER_MINUTE`.

### ZenithMasterKeyUsed

Alguien usa la master key por HTTP. En producción viene apagada, así que alguien la encendió.

- **Mira** qué hizo: `kubectl -n zenith logs <pod> | grep zenith.master`
  ([Comprobar quién usó el acceso master](./05-seguridad.md#comprobar-quién-usó-el-acceso-master)).
- **Haz:** si no eres tú, cambia la master key y quita `ZENITH_MASTER_KEY_HTTP=on`. Si es un servicio tuyo, pásalo a una API
  key o a un [`Zen-Internal-Token`](./05-seguridad.md#acceso-master-por-red).

### ZenithInternalTokenRejected

En los últimos 15 minutos llegó algún token interno que no vale.

- **Mira** el motivo en el log: `kubectl -n zenith logs <pod> | grep zenith.internal_token`.
- **Haz:** si es un servicio tuyo, suele ser el reloj (más de 30 segundos de diferencia), otra `appId` o una clave que ya se
  rotó. Si no lo reconoces, alguien está probando: [rota la clave](./05-seguridad.md#rotar-la-clave) si pudo salir.

### ZenithCrashLooping

Un pod no consigue arrancar. Zenith se detiene a propósito cuando le falta algo que en producción es obligatorio, y lo dice en
la última línea del log.

- **Mira** `kubectl -n zenith logs <pod> --previous`.
- **Haz** según lo que diga:

| En el log                                        | Qué hacer                                                                                                        |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Falta una variable                               | Añádela al Secret `zenith-secrets` o a `env`                                                                     |
| No conecta con MongoDB, Vault o Redis            | Su dirección, y que la `NetworkPolicy` la abra (`networkPolicy.egress`)                                          |
| `Plugin signature verification FAILED`           | Un plugin cambió después de firmarse. Trátalo como un ataque hasta saber quién fue; despliega la imagen anterior |
| `[SecOps] ABORT`, un hash que no está en el lock | Lo mismo. Si el cambio es tuyo, `zen plugins-lock` y compila otra vez                                            |

## Segundo plano

Los comandos `zen` de esta parte piden acceso master. En producción, una API key con scope `*` en `ZENITH_API_KEY`
([API keys](./05-seguridad.md#api-keys)).

### ZenithWebhookEndpointDisabled

Un endpoint se desactivó: contestó 410, o cinco mensajes seguidos agotaron sus reintentos. Su dueño no recibe nada.

```bash
zen webhook list
zen webhook messages <id> --status failed
zen webhook resume <id>                              # cuando el receptor esté arreglado
zen webhook recover <id> --since 2026-12-30T00:00:00Z   # vuelve a mandar lo que falló
```

### ZenithWebhookFailuresHigh

Más de la mitad de las entregas fallan desde hace 15 minutos. Si es un endpoint, el receptor está caído
(`zen webhook attempts <id> <mensaje>` dice qué contestó). Si son todos, es tu salida a Internet: el DNS, el cortafuegos o la
`NetworkPolicy`. Los mensajes se reintentan durante unas 75 horas, así que un corte corto no pierde nada.

### ZenithWebhookBacklogGrowing

Más de 1000 mensajes por entregar, y subiendo. Mira si hay entregas en marcha
(`rate(zenith_webhook_attempts_total[5m])`): si no hay ninguna, los pods no están Ready o no llegan a la base; si las hay, los
receptores son lentos o faltan réplicas.

### ZenithJobsDeadLettered

Un trabajo de la cola agotó sus reintentos. La alerta dice el tipo.

- **Mira** el motivo: en el [panel del negocio](./73-el-servidor-en-el-panel.md#trabajos-en-segundo-plano), o en
  `GET /queue/jobs?status=failed`, campo `lastError`.
- **Haz:** arregla la causa y dale a «Reintentar», o `POST /queue/jobs/<jobId>/retry`.

### ZenithJobBacklogGrowing

Más de 5000 trabajos esperando, y subiendo. O llegan más de los que da tiempo a hacer (sube réplicas), o hay un tipo que
ningún proceso sabe hacer: `GET /queue/jobs?status=pending` enseña cuál. Un tipo sin `worker` se queda en `pending` sin error
([La cola](./70-cola-y-cache.md#la-cola)).

## Lo que no he comprobado

- Las reglas pasan `promtool` y las consultas se probaron con Prometheus el 2026-11-11. No he provocado cada alerta en un
  clúster, ni las de MongoDB, Redis y Vault con sus exportadores.

## Relacionado

- [Producción](./13-produccion.md), [Copias y restauración](./48-copias-y-restauracion.md) y
  [Actualizar y soporte](./75-actualizar-y-soporte.md).
