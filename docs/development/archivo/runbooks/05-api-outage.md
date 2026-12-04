---
description: "Procedimiento que planeé para una caída de la API del servicio alojado: triaje, causas frecuentes, mitigaciones y escalado."
tipo: guia
estado: histórica
---

# 05 — Caída de la API (backend de Zenith)

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Se aplica cuando `GET /health` devuelve 5xx durante más de 1 min o la tasa de errores pasa del 5 % en cualquier
ruta. Lo atiende el SRE de guardia.

## Triaje (primeros 5 min)

1. Abrir el panel de Grafana de SRE: `https://grafana.zenith.io/d/zenith-api`.
2. Comprobar:
   - el estado de los pods (`kubectl -n zenith get pods`);
   - los despliegues recientes (`kubectl -n zenith rollout history`);
   - el primario de MongoDB (`mongo --eval 'rs.status()'`);
   - la salud de Vault (`vault status`).

## Causas frecuentes

| Síntoma                                | Causa probable                    | Mitigación                                            |
| -------------------------------------- | --------------------------------- | ----------------------------------------------------- |
| Todos los pods en crash-loop           | Despliegue defectuoso             | `kubectl rollout undo`                                |
| 502 desde el ingress con los pods bien | Configuración del ingress errónea | Volver a aplicar Cloudflare y el YAML del ingress     |
| Todas las peticiones agotan el tiempo  | MongoDB caído                     | Ver [Failover de MongoDB](./03-mongodb-failover.md)   |
| 401 en todas partes                    | Vault caído o JWKS desactualizado | Ver el runbook de desellado de Vault (no se escribió) |
| 429 en todas partes                    | Rate limit mal configurado        | Subir el rate limit por clave                         |
| Pico de latencia sin pico de errores   | Pausa de GC o E/S de disco        | Revisar métricas de JVM/Deno y `dmesg`                |

## Mitigaciones

### Deshacer el despliegue

```bash
kubectl -n zenith rollout undo deployment/zenith-backend
kubectl -n zenith rollout status deployment/zenith-backend --timeout=5m
```

### Retirar un pod defectuoso

```bash
kubectl -n zenith delete pod -l app=zenith-backend,zenith.rollout=canary
```

### Limitar en el ingress

En el panel de Cloudflare:

- Security → WAF → Custom rules → Rate limit: `1000 req / 10 s / IP`.
- Activar «Under Attack Mode» si se sospecha un DDoS.

### Reiniciar un solo pod

```bash
kubectl -n zenith delete pod <pod-name>
```

## Escalado

Si la caída no se resuelve en 15 min, se escala a:

- responsable de plataforma;
- VP de Ingeniería;
- responsable de atención al cliente (página de estado y comunicación con clientes).

La política de escalado completa está en [Respuesta a incidentes](./02-incident-response.md).
