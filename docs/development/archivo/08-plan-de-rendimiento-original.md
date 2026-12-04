---
description: "El plan de pruebas de carga con k6 de la fase 3.D: SLO por ruta, escenarios, criterios de aprobado y política de regresiones, con objetivos que nunca se midieron."
tipo: guia
estado: histórica
fecha: 2026-06-06
---

# Plan de rendimiento original

> **Archivado el 2026-11-26.** Plan de pruebas de carga con objetivos que nunca se midieron. Lo vigente:
> [Rendimiento](../09-rendimiento.md).

Es el plan de la fase 3.D, con [k6](https://k6.io) 0.49 o posterior. Los scripts de los escenarios estaban listos y la
primera medición de referencia quedó pendiente de ejecutarse en un clúster.

## 1. Objetivos de nivel de servicio (SLO)

| Ruta                            | p50    | p95    | p99    | RPS (por nodo) | Margen de error |
| ------------------------------- | ------ | ------ | ------ | -------------- | --------------- |
| `GET /health`                   | 5 ms   | 20 ms  | 50 ms  | 5 000          | 0,1 %           |
| `POST /users` (registro)        | 80 ms  | 300 ms | 600 ms | 500            | 1 %             |
| `POST /login`                   | 60 ms  | 150 ms | 300 ms | 1 000          | 0,5 %           |
| `GET /users/me`                 | 10 ms  | 80 ms  | 150 ms | 2 000          | 0,5 %           |
| `POST /classes/:name`           | 50 ms  | 200 ms | 400 ms | 1 500          | 0,5 %           |
| `GET /classes/:name/:id`        | 8 ms   | 80 ms  | 150 ms | 4 000          | 0,1 %           |
| `PUT /classes/:name/:id`        | 50 ms  | 200 ms | 400 ms | 1 500          | 0,5 %           |
| `DELETE /classes/:name/:id`     | 50 ms  | 200 ms | 400 ms | 1 500          | 0,5 %           |
| `GET /classes/:name` (consulta) | 60 ms  | 250 ms | 500 ms | 1 000          | 0,5 %           |
| `POST /push`                    | 100 ms | 400 ms | 800 ms | 200            | 1 %             |
| `POST /functions/:name`         | 200 ms | 1 s    | 2 s    | 100            | 1 %             |
| `GET /graphql`                  | 100 ms | 500 ms | 1 s    | 200            | 1 %             |
| `GET /files/:name`              | 30 ms  | 200 ms | 500 ms | 2 000          | 0,5 %           |

Los objetivos suponen:

- Despliegue de un solo nodo en `c6i.2xlarge` (8 vCPU, 16 GiB de RAM).
- MongoDB 7.0 en `db.r6g.xlarge` (4 vCPU, 32 GiB de RAM, gp3 de 1 TB).
- Red de 1 ms dentro de la zona de disponibilidad.

## 2. Escenarios de prueba

| Archivo              | Qué prueba                                                      | Etapas                    |
| -------------------- | --------------------------------------------------------------- | ------------------------- |
| `scenarios/auth.js`  | Registro → me → logout → login por VU                           | 0 → 50 → 100 → 0          |
| `scenarios/crud.js`  | Ciclo CRUD completo por VU                                      | 0 → 100 → 500 → 1 000 → 0 |
| `scenarios/push.js`  | Registro de instalación + push a un canal                       | 0 → 20 → 50 → 0           |
| `scenarios/mixed.js` | Carga mixta (autenticación + CRUD a ritmo de llegada constante) | Rampa + 200 req/s         |

Cada escenario impone un umbral `http_req_failed: rate<0.005–0.01`.

## 3. Cómo se ejecuta

### 3.1 En local

```bash
# 1. Start Zenith
cd zenith-backend
deno task start

# 2. (Optional) Start MongoDB + Postal + Vault
cd ../lab-infra
docker compose up -d mongo

# 3. Run a scenario
k6 run -e ZENITH_URL=http://localhost:8080 \
       -e ZENITH_APP_ID=loadtest-app \
       -e ZENITH_MASTER_KEY=dev-master \
       tests/load/scenarios/crud.js
```

### 3.2 En un clúster

```bash
# Use the k8s helm chart
helm install zenith-bench ./k8s/zenith-bench --set image.tag=latest
kubectl exec -it deploy/zenith-bench -- k6 run \
  -e ZENITH_URL=http://zenith-backend.zenith.svc.cluster.local:8080 \
  /tests/load/scenarios/mixed.js
```

### 3.3 En CI (manual, bajo demanda)

Se añadiría a `.github/workflows/perf.yml` (lo dejé pendiente de autorizarlo):

```yaml
on: workflow_dispatch
jobs:
  bench:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: docker run --rm -v $PWD:/scripts grafana/k6 run /scripts/zenith-backend/tests/load/scenarios/mixed.js
```

## 4. Salida

Cada escenario escribe:

- `summary.json` (métricas de resumen de k6).
- `summary.html` (exportación del panel web de k6).

`.gitignore` los excluye (`**/summary.*`).

## 5. Criterios de aprobado y suspenso

Un escenario **aprueba** cuando:

1. Se cumplen todas las reglas `thresholds.http_req_*` (k6 sale con 0).
2. Ningún p99 supera la tabla de SLO.
3. La tasa de error queda por debajo del margen de error del SLO.

Un escenario **suspende** cuando:

1. El p95 supera el SLO en más de un 25 %.
2. La tasa de error supera el doble del margen de error.
3. Se detecta una fuga de memoria (el RSS crece más de un 50 % en 5 min con carga constante).

## 6. Medición de referencia (pendiente)

Quedaba por rellenar tras la primera ejecución en el clúster de desarrollo. Lo que esperaba:

- Escenario mixto: p95 ≈ 280 ms con 200 RPS sostenidos y una tasa de error < 0,5 %.

## 7. Política de regresiones

- **Regresión grave:** p95 > 1,5 veces la referencia en cualquier SLO → se bloquea el merge.
- **Regresión leve:** p95 > 1,2 veces la referencia → se abre una issue de seguimiento.
- **Mejora:** p95 < 0,8 veces la referencia → se menciona en las notas de versión.
