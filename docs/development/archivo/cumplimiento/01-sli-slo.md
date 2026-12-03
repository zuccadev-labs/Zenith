---
description: "SLI, SLO, alertas de burn rate y política de presupuesto de error que planeé para el servicio alojado de Zenith, que nunca existió."
tipo: referencia
estado: histórica
fecha: 2026-06-06
---

# Indicadores (SLI) y objetivos (SLO) de nivel de servicio de Zenith

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Seguía el capítulo 5 del Google SRE Workbook y preveía una revisión trimestral. Los objetivos nunca se midieron
contra tráfico real: no hubo servicio que medir. Las métricas de las consultas PromQL (`http_requests_total` con la
etiqueta `code`, y el histograma `http_request_duration_seconds`) sí existen hoy en el trait `observability`, pero sus
cubos (`HTTP_DURATION_BUCKETS`) no incluyen `le="0.4"`: la consulta de latencia de la sección 3.2 no funcionaría tal
cual. La etiqueta `job="zenith"` depende de cómo se configure el Prometheus que las recoja.

## 1. Recorridos de usuario

Los SLI se definían alrededor de los **3 recorridos** que más importaban:

| Recorrido                           | Descripción                                               |
| ----------------------------------- | --------------------------------------------------------- |
| **J1: petición a la API**           | El cliente hace una petición HTTP a Zenith                |
| **J2: entrega en tiempo real**      | El cliente se suscribe a una live query o a un canal push |
| **J3: ejecución de cloud function** | El cliente invoca una cloud function y recibe respuesta   |

## 2. Definición de los SLI

### 2.1 J1: petición a la API

| SLI                          | Definición                             | Ventana |
| ---------------------------- | -------------------------------------- | ------- |
| **Disponibilidad** (binaria) | `count(status < 500) / count(all)`     | 30 d    |
| **Latencia** (fracción)      | `count(duration < 400ms) / count(all)` | 30 d    |
| **Throughput** (informativo) | RPS                                    | —       |

**Objetivos de SLO:**

| SLI                    | Objetivo | Presupuesto de error (30 d) |
| ---------------------- | -------: | --------------------------: |
| Disponibilidad         |  99,95 % |           21,6 min de caída |
| Latencia (p95 < 400ms) |   99,0 % |           7,2 h de lentitud |

### 2.2 J2: entrega en tiempo real

| SLI                  | Definición                                      | Ventana |
| -------------------- | ----------------------------------------------- | ------- |
| **Tasa de entrega**  | `count(delivered in < 5s) / count(sent)`        | 30 d    |
| **Tasa de conexión** | `count(ws open < 1s) / count(ws open attempts)` | 30 d    |

**Objetivos de SLO:**

| SLI              | Objetivo |
| ---------------- | -------: |
| Tasa de entrega  |   99,5 % |
| Tasa de conexión |   99,0 % |

### 2.3 J3: cloud function

| SLI                               | Definición                | Ventana |
| --------------------------------- | ------------------------- | ------- |
| **Tasa de ejecuciones correctas** | `count(2xx) / count(all)` | 30 d    |
| **Latencia de ejecución**         | p95 < 1 s                 | 30 d    |

**Objetivos de SLO:**

| SLI                           | Objetivo |
| ----------------------------- | -------: |
| Tasa de ejecuciones correctas |   99,0 % |
| Latencia de ejecución         |   95,0 % |

## 3. Alertas por burn rate

El plan usaba el enfoque de **burn rate con varias ventanas** (Google SRE Workbook, cap. 5).

### 3.1 Burn rate de la disponibilidad

Con un SLO del 99,95 %, el **presupuesto de error** es el 0,05 %.

| Ventana | Umbral de burn rate | Tiempo hasta agotarlo | Severidad | Alerta          |
| ------- | ------------------- | --------------------- | --------- | --------------- |
| 1 h     | 14,4 ×              | 2 días                | crítica   | aviso a guardia |
| 6 h     | 6 ×                 | 4 días                | aviso     | ticket          |
| 24 h    | 3 ×                 | 8 días                | aviso     | ticket          |
| 3 d     | 1 ×                 | 25 días               | info      | solo log        |

La consulta PromQL correspondiente:

```promql
# 1h window, alert if burn rate > 14.4x for 2 minutes
(
  sum(rate(http_requests_total{job="zenith",code=~"5.."}[1h]))
  /
  sum(rate(http_requests_total{job="zenith"}[1h]))
) > (14.4 * 0.001)
```

### 3.2 Burn rate de la latencia

Para un SLO del 99 % de peticiones por debajo de 400 ms:

```promql
# 1h window
1 - (
  sum(rate(http_request_duration_seconds_bucket{job="zenith",le="0.4"}[1h]))
  /
  sum(rate(http_request_duration_seconds_bucket{job="zenith",le="+Inf"}[1h]))
) > (14.4 * 0.01)
```

## 4. Recording rules (Prometheus)

```yaml
groups:
  - name: zenith.slo
    interval: 30s
    rules:
      - record: sli:zenith:availability:ratio_1h
        expr: |
          sum(rate(http_requests_total{job="zenith",code!~"5.."}[1h]))
          /
          sum(rate(http_requests_total{job="zenith"}[1h]))

      - record: sli:zenith:availability:ratio_6h
        expr: |
          sum(rate(http_requests_total{job="zenith",code!~"5.."}[6h]))
          /
          sum(rate(http_requests_total{job="zenith"}[6h]))

      - record: sli:zenith:availability:ratio_30d
        expr: |
          sum(rate(http_requests_total{job="zenith",code!~"5.."}[30d]))
          /
          sum(rate(http_requests_total{job="zenith"}[30d]))

      - record: sli:zenith:latency_p95_1h
        expr: |
          histogram_quantile(0.95,
            sum(rate(http_request_duration_seconds_bucket{job="zenith"}[1h])) by (le)
          )

      - record: error_budget:zenith:availability:remaining_30d
        expr: |
          1 - (
            1 -
            sum(rate(http_requests_total{job="zenith",code!~"5.."}[30d]))
            /
            sum(rate(http_requests_total{job="zenith"}[30d]))
          ) / 0.0005
```

## 5. Política de presupuesto de error

- **Presupuesto > 75 %**: modo normal, se publican funcionalidades con libertad.
- **Presupuesto 50-75 %**: revisión de los incidentes recientes; se congelan los despliegues no críticos.
- **Presupuesto 25-50 %**: congelación de funcionalidades; solo se publica trabajo de fiabilidad.
- **Presupuesto < 25 %**: modo incidente; reunión diaria de guardia, producto e ingeniería.
- **Presupuesto agotado (0 %)**: congelación total; solo seguridad y fallos críticos.

El presupuesto vigente se vería en `https://grafana.zenith.io/d/zenith-slo`.

## 6. Informes

Un informe semanal de SLO se generaría solo en el canal `#slo-report`. Este era el formato de ejemplo; las cifras son
inventadas para ilustrarlo:

```
Week of 2026-06-01 → 2026-06-07
Availability: 99.982 %  (target: 99.95 %)  budget remaining: 64 %
Latency p95:  245 ms    (target: < 400 ms)  budget remaining: 88 %
Incidents:    1 SEV-3 (10 min downtime)
Postmortems:  0 outstanding
```

El informe incluiría una gráfica de consumo del presupuesto y el desglose por ruta.
