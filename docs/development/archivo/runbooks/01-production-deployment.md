---
description: "Procedimiento de despliegue en producción que planeé para el servicio alojado: comprobaciones previas, canary, despliegue completo y rollback."
tipo: guia
estado: histórica
---

# 01 — Despliegue en producción

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

El plan era desplegar todos los martes a las 14:00 UTC, después de la reunión diaria. El riesgo se consideraba
bajo en la fase canary y medio en el despliegue completo, y el rollback debía tardar menos de 5 minutos.

## Comprobaciones previas

- [ ] Todas las comprobaciones de CI en verde en la rama `main` (lint, tipos, pruebas unitarias, de integración
      y de carga).
- [ ] `CHANGELOG.md` actualizado con la versión.
- [ ] Ningún incidente SEV-1 o SEV-2 abierto en las últimas 24 h.
- [ ] SRE de guardia presente y avisado.
- [ ] Ticket de gestión de cambios aprobado (`CHG-XXXX`).
- [ ] Notas de versión para clientes redactadas (programadas en Statuspage).

## Procedimiento

### 1. Etiquetar la versión

```bash
git tag -s v0.X.Y -m "Release v0.X.Y"
git push origin v0.X.Y
```

### 2. Construir y subir el contenedor

```bash
docker build -t ghcr.io/zuccadev-labs/zenith-backend:v0.X.Y ./zenith-backend
docker push ghcr.io/zuccadev-labs/zenith-backend:v0.X.Y
```

### 3. Canary (10 % de los pods, 10 min)

```bash
kubectl -n zenith set image deployment/zenith-backend \
  zenith=ghcr.io/zuccadev-labs/zenith-backend:v0.X.Y
kubectl -n zenith rollout pause deployment/zenith-backend
kubectl -n zenith get pods -l app=zenith-backend -o name | \
  xargs -I{} sh -c 'echo {}; kubectl -n zenith label {} zenith.rollout=canary --overwrite'
```

Durante 10 minutos se vigilan las métricas del canary:

- latencia p95 por debajo del SLO;
- tasa de errores por debajo del 0,5 %;
- ningún crash-loop en los logs.

### 4. Despliegue completo

```bash
kubectl -n zenith rollout resume deployment/zenith-backend
kubectl -n zenith rollout status deployment/zenith-backend --timeout=10m
```

### 5. Verificar

```bash
# Smoke tests
k6 run -e ZENITH_URL=https://api.zenith.io \
       tests/load/scenarios/smoke.js

# Health check
curl -fsS https://api.zenith.io/health | jq .
```

### 6. Después del despliegue

- [ ] Actualizar Statuspage (`All systems operational`).
- [ ] Publicarlo en el canal de Slack `#releases`.
- [ ] Cerrar el ticket CHG.
- [ ] Vigilar el panel de SLO durante 1 h.

## Rollback

```bash
kubectl -n zenith rollout undo deployment/zenith-backend
kubectl -n zenith rollout status deployment/zenith-backend --timeout=5m
```

El rollback es automático y abre un incidente SEV-2.
