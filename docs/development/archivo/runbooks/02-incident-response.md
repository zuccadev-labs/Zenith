---
description: "Procedimiento de respuesta a incidentes que planeé para el servicio alojado: primeros minutos, roles, investigación, comunicación y post-mortem."
tipo: guia
estado: histórica
---

# 02 — Respuesta a incidentes

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Se activaba con un aviso de PagerDuty o cuando cualquier ingeniero lo pedía en `#zenith-incidents`. El objetivo era
devolver el servicio a los clientes afectados dentro del SLO.

## Primeros 5 minutos

1. **Confirmar** el aviso en PagerDuty.
2. **Abrir el canal de Slack `#zenith-incidents`** (o unirse si ya existe).
3. **Declarar la severidad** en el tema del canal: `SEV-X — <resumen en una línea>`.
4. **Avisar al responsable del incidente** (por defecto, el SRE de guardia; rota cada semana).
5. **Poner en marcha el reloj:** `Incident started at HH:MM UTC`.

## Roles (se asignan de inmediato)

| Rol                         | Por defecto                 | Responsabilidad                                          |
| --------------------------- | --------------------------- | -------------------------------------------------------- |
| Responsable del incidente   | Quien responde primero      | Decisiones, comunicación, escalado                       |
| Responsable técnico         | Ingeniero sénior de guardia | Investigación y mitigaciones                             |
| Responsable de comunicación | Responsable de ingeniería   | Página de estado, soporte a clientes, avisos a dirección |
| Secretario                  | Cualquier voluntario        | Cronología en vivo en el documento del incidente         |

## Investigación

### 1. Panel de triaje

Se abre el panel de Grafana de SRE de Zenith:

- **Salud de la API:** RPS, tasa de errores, latencia p95/p99 (por ruta).
- **Saturación:** CPU, memoria, pools de conexiones.
- **Dependencias:** MongoDB, Vault, Postal, S3, Keycloak.
- **Despliegues recientes:** ¿hubo alguno en las últimas 4 h?
- **Impacto en clientes:** qué tenants, qué endpoints, qué regiones.

### 2. Hipótesis (por orden de prioridad)

1. **Despliegue reciente**: ver `kubectl rollout history`.
2. **Caída de una dependencia**: MongoDB, Vault, S3, etc.
3. **Saturación de recursos**: CPU, memoria, descriptores de archivo, pool de conexiones.
4. **Configuración errónea**: cambio de una variable de entorno, rotación de un secreto, DNS.
5. **Ataque externo**: DDoS, credential stuffing.
6. **Fallo en cascada**: una feature flag cambiada, un trabajo programado.

### 3. Mitigaciones

- **Rollback** si el despliegue fue en las últimas 4 h.
- **Sacar tráfico** de los pods saturados: `kubectl cordon && kubectl drain`.
- **Limitar** en el ingress (regla del WAF de Cloudflare).
- **Failover** de la réplica de MongoDB (ver [Failover de MongoDB](./03-mongodb-failover.md)).
- **Desactivar la feature flag** si la culpa es de una funcionalidad concreta.

## Comunicación

### Página de estado

Se actualiza cada 30 min (SEV-1) o cada hora (SEV-2) con:

- los componentes afectados;
- el estado actual (`Investigating`, `Identified`, `Monitoring`, `Resolved`);
- el impacto que ven los clientes.

### Interna

- Slack: un resumen de 5 líneas cada 30 min.
- Correo: actualización opcional a `leadership@`, solo en SEV-1.

### Soporte a clientes

- Macros breves de Zendesk en `#zenith-support`.
- Enlace a la página de estado en las respuestas automáticas.

## Resolución

- [ ] Terminó el impacto en clientes.
- [ ] La tasa de errores y la latencia vuelven a su nivel habitual.
- [ ] El panel de SLO lleva 15 min en verde.
- [ ] Página de estado en `Resolved`.
- [ ] Documento del incidente compartido en `#zenith-incidents`.

## Después del incidente (en 5 días laborables)

- [ ] **Post-mortem** escrito (plantilla en `docs/templates/postmortem.md`, que no llegó a existir).
- [ ] **Revisión sin culpables** convocada (60 min, con todo el equipo).
- [ ] **Acciones** registradas en el gestor de incidencias con responsable y fecha.
- [ ] **Runbooks actualizados** si el runbook estaba mal o faltaba.
- [ ] **Mejoras de detección** si el incidente pasó más de 15 min sin detectarse.
