---
description: "Chuleta de SRE que preparé para el servicio alojado: endpoints, comandos de kubectl, MongoDB, Vault y PromQL, y pasos de un incidente."
tipo: guia
estado: histórica
---

# Chuleta de SRE de Zenith

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Estaba pensada para tenerla a mano durante una guardia y revisarla cada trimestre.

## Endpoints

| Servicio                | URL                                  | Autenticación    |
| ----------------------- | ------------------------------------ | ---------------- |
| API de producción       | `https://api.zenith.io`              | API key + App ID |
| API de staging          | `https://staging-api.zenith.io`      | la misma         |
| Panel de administración | `https://admin.zenith.io`            | OIDC             |
| Página de estado        | `https://status.zenith.io`           | pública          |
| Grafana                 | `https://grafana.zenith.io`          | OIDC             |
| Prometheus              | `https://prometheus.zenith.internal` | mTLS             |
| Vault                   | `https://vault.zenith.internal:8200` | AppRole          |
| PagerDuty               | `https://zenith.pagerduty.com`       | SSO              |
| Slack                   | `#zenith-incidents`                  | bot de Zenith    |

## Comandos de kubectl habituales

```bash
# Get all zenith pods and their status
kubectl -n zenith get pods -l app.kubernetes.io/name=zenith

# Tail logs from the oldest pod
kubectl -n zenith logs -l app.kubernetes.io/name=zenith --tail=100 -f

# Exec into a pod
kubectl -n zenith exec -it deploy/zenith -- /bin/sh

# Port-forward to local debugging
kubectl -n zenith port-forward svc/zenith 8080:8080

# Top by memory
kubectl -n zenith top pods -l app.kubernetes.io/name=zenith --sort-by=memory

# Force a restart (all pods)
kubectl -n zenith rollout restart deployment/zenith

# Roll back to previous version
kubectl -n zenith rollout undo deployment/zenith

# Check the current rollout status
kubectl -n zenith rollout status deployment/zenith

# Cordon a node (drain before maintenance)
kubectl cordon <node-name>
kubectl drain <node-name> --ignore-daemonsets --delete-emptydir-data
```

## Comprobaciones rápidas de MongoDB

```bash
# Connect via Vault-issued dynamic creds
VAULT_TOKEN=$(vault login -method=oidc -token-only)
MONGO_PASS=$(vault read -field=password database/creds/zenith-app)
mongosh "mongodb://zenith:${MONGO_PASS}@mongodb.zenith-prod.svc.cluster.local:27017/zenith?tls=true"

# Replica set status
mongosh --eval 'rs.status()' | jq '.members[] | {name, stateStr, health}'

# Current connections
mongosh --eval 'db.serverStatus().connections'

# Slow queries (> 100ms)
mongosh --eval 'db.system.profile.find({millis: {$gt: 100}}).sort({ts: -1}).limit(10)'

# Index usage
mongosh --eval 'db.aggregate_info.aggregate([{$indexStats: {}}])'
```

## Comprobaciones rápidas de Vault

```bash
# Status
vault status

# Health
vault operator diagnose

# List secret paths
vault kv list secret/tenants/

# Rotate the JWT signing key (planned maintenance)
vault write -f transit/keys/zenith-jwt/rotate

# Unseal (emergency)
vault operator unseal <unseal-key-1>
vault operator unseal <unseal-key-2>
vault operator unseal <unseal-key-3>
```

## Comprobaciones rápidas de Prometheus y Grafana

```promql
# Current availability SLO
1 - (sum(rate(http_requests_total{job="zenith",code=~"5.."}[30d])) / sum(rate(http_requests_total{job="zenith"}[30d])))

# Current p95
histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket{job="zenith"}[5m])) by (le))

# Top 10 slowest routes
topk(10,
  histogram_quantile(0.95,
    sum(rate(http_request_duration_seconds_bucket{job="zenith"}[1h])) by (le, route)
  )
)

# Top 10 routes by error rate
topk(10,
  sum(rate(http_requests_total{job="zenith",code=~"5.."}[5m])) by (route)
  / sum(rate(http_requests_total{job="zenith"}[5m])) by (route)
)
```

## Respuesta a incidentes

| Paso                                | Comando o URL                                      |
| ----------------------------------- | -------------------------------------------------- |
| Confirmar el aviso                  | App móvil de PagerDuty                             |
| Abrir la sala de crisis             | Slack: `#zenith-incidents`                         |
| Declarar la severidad               | `!severity SEV-1 <summary>` en el canal            |
| Avisar al responsable del incidente | `@oncall-ic` en el canal                           |
| Actualizar la página de estado      | `https://status.zenith.io/admin`                   |
| Logs                                | `kubectl -n zenith logs -l app=zenith -f`          |
| Métricas                            | `https://grafana.zenith.io/d/zenith-sre`           |
| Trazas                              | `https://grafana.zenith.io/explore?datasource=...` |
| Rollback                            | `kubectl -n zenith rollout undo deployment/zenith` |
| Avisar al DBA                       | `@dba-oncall` en el canal                          |
| Avisar a seguridad                  | `@security-oncall` en el canal                     |
| Avisar al VP de Ingeniería          | `@vp-eng` en el canal                              |
| Documento de post-mortem            | `https://zenith.atlassian.net/wiki/postmortem`     |

## Enlaces útiles

Ninguno de estos sitios llegó a existir.

- Runbooks: <https://docs.zenith.io/runbooks/>
- Arquitectura: <https://docs.zenith.io/architecture/01_c4_model.md>
- Registro de ADR: <https://docs.zenith.io/architecture-decisions/>
- Calendario de guardias: <https://zenith.pagerduty.com/schedules>
- Escalado: <https://zenith.pagerduty.com/escalation_policies>
- Canal de Slack: <https://zenith.slack.com/archives/zenith-incidents>
