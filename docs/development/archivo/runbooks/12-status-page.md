---
description: "Página de estado que planeé para el servicio alojado: componentes, estados, plantilla de incidente y reglas de comunicación."
tipo: guia
estado: histórica
---

# Página de estado de Zenith

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

La página iba a estar en https://status.zenith.io, con Statuspage.io o, como alternativa, Cachet alojado por mí.

## Componentes

| Componente                     | Descripción                                | Impacto si cae                           |
| ------------------------------ | ------------------------------------------ | ---------------------------------------- |
| **API — us-east-1**            | API de la región primaria                  | Clientes de EE. UU. afectados            |
| **API — us-west-2**            | API de la región secundaria                | Clientes del oeste de EE. UU.            |
| **API — eu-west-1**            | API de la región europea                   | Clientes de la UE afectados              |
| **API — ap-southeast-1**       | API de la región asiática                  | Clientes de Asia-Pacífico afectados      |
| **Panel**                      | Panel de administración en admin.zenith.io | Operaciones de administración más lentas |
| **WebSocket**                  | Consultas en tiempo real                   | Fallan las live queries                  |
| **Push — APNs**                | Apple Push Notification service            | Falla el push de iOS                     |
| **Push — FCM**                 | Firebase Cloud Messaging                   | Falla el push de Android                 |
| **Push — Web**                 | Web Push                                   | Falla el push web                        |
| **Almacenamiento de archivos** | Subidas y descargas a S3                   | Archivos no disponibles                  |
| **Copias de seguridad**        | MongoDB PITR + S3 entre regiones           | Restauración degradada                   |
| **Vault**                      | HashiCorp Vault (clúster HA)               | Falla la rotación de secretos            |
| **La propia página de estado** | https://status.zenith.io                   | Comunicación con clientes degradada      |

## Estados de un incidente

| Estado                   | Significado                                  |
| ------------------------ | -------------------------------------------- |
| **Operational**          | Sin problemas                                |
| **Degraded performance** | Más lento de lo habitual, sin errores        |
| **Partial outage**       | Algunos clientes afectados                   |
| **Major outage**         | Caída completa, todos los clientes afectados |
| **Maintenance**          | Ventana de mantenimiento programada          |
| **Under maintenance**    | Trabajo planificado en curso                 |

## Plantilla de la página por incidente

```markdown
## [SEV-1] Elevated error rates on API — us-east-1

**Status:** Investigating → Identified → Monitoring → Resolved
**Components affected:** API — us-east-1, Push — FCM
**Started:** 2026-06-06 12:00 UTC
**Resolved:** 2026-06-06 13:15 UTC
**Duration:** 1 h 15 min

### What happened

Between 12:00 and 12:45 UTC, customers in the us-east-1 region experienced
elevated 5xx error rates (≈8 %) on all API routes. Push notifications to
FCM were also affected. WebSocket and file storage were not affected.

### What we did

1. **12:02** — alert fired, on-call SRE paged.
2. **12:05** — incident declared SEV-1; war room opened.
3. **12:12** — root cause identified: a misconfigured MongoDB index
   caused connection pool exhaustion.
4. **12:25** — failover to a secondary replica.
5. **12:45** — primary recovered, connections drained.
6. **13:15** — full restoration confirmed.

### What's next

Post-mortem will be published within 5 business days at
<https://zenith.io/incidents/2026-06-06-sev1>.

We're adding two follow-up items:

- Auto-detect connection pool exhaustion (5 min → 1 min detection)
- Quorum-based failover with at least 2 healthy secondaries

### Subscribe

Subscribe to component updates at <https://status.zenith.io/subscribe>.
```

El incidente de la plantilla es un ejemplo inventado, no uno ocurrido.

## Reglas de comunicación

- **Primera actualización:** en los 15 min siguientes a la detección.
- **Actualizaciones:** cada 30 min en SEV-1 y cada hora en SEV-2.
- **Actualización de resolución:** en los 15 min siguientes al arreglo.
- **Post-mortem:** en 5 días laborables.
- **Aviso proactivo:** ante cualquier cambio que pueda afectar a los clientes (mantenimiento, seguridad,
  rendimiento).
- **Sin jerga:** los clientes son ingenieros, no SRE.
- **Con honestidad:** si no se sabe algo, se dice «aún no lo sabemos».
