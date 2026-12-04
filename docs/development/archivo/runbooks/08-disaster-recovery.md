---
description: "Plan de recuperación ante desastres que diseñé para el servicio alojado: escenarios, copias, multirregión activo-pasivo, pérdida de una región y simulacros."
tipo: guia
estado: histórica
---

# 08 — Recuperación ante desastres

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Los objetivos del plan eran un RTO (tiempo de recuperación) de 4 horas y un RPO (punto de recuperación, la última
copia continua) de 15 minutos. Preveía un simulacro completo cada trimestre y una prueba rápida de restauración cada
mes. Lo dirigían el VP de Ingeniería y el responsable de plataforma.

## Modelo de amenazas

| Escenario                           | Probabilidad | Impacto | Plan                                |
| ----------------------------------- | ------------ | ------- | ----------------------------------- |
| Fallo de una zona de disponibilidad | media        | bajo    | Varias zonas                        |
| Fallo de una región                 | baja         | alto    | Multirregión (activo-pasivo)        |
| Borrado accidental de datos         | media        | alto    | Restauración a un instante          |
| Ransomware o corrupción de datos    | baja         | crítico | Restaurar desde una copia inmutable |
| Vault comprometido                  | muy baja     | crítico | Vault en HA y tokens raíz offline   |

## Estrategia de copias

| Componente | Método                     | Frecuencia          | Retención                       | Almacenamiento       |
| ---------- | -------------------------- | ------------------- | ------------------------------- | -------------------- |
| MongoDB    | `mongodump` + oplog PITR   | continua + cada 4 h | 30 d en caliente, 1 año en frío | S3 + Glacier         |
| Vault      | Snapshots de Raft          | cada hora           | 30 d                            | S3 + cifrado con HSM |
| S3 / GCS   | Replicación entre regiones | en tiempo real      | 30 d de CRR                     | Multirregión         |
| Logs       | Loki → S3                  | en tiempo real      | 90 d                            | S3                   |
| API keys   | Vault KV (cifrado)         | en cada cambio      | 30 d de copia                   | S3 + Glacier         |

Los procedimientos de restauración están en [Copias de seguridad y restauración](./09-backup-restore.md).

## Multirregión activo-pasivo

| Región    | Papel    | Replica set | Latencia al primario |
| --------- | -------- | ----------- | -------------------- |
| us-east-1 | primaria | 3 nodos     | —                    |
| us-west-2 | pasiva   | 3 nodos     | 70 ms RTT            |
| eu-west-1 | pasiva   | 3 nodos     | 90 ms RTT            |

Promoción: tras declarar el desastre, se sigue [Promover una región pasiva](./09-backup-restore.md#promover-una-región-pasiva-multirregión).

## Runbook: pérdida completa de una región

1. **Declarar el desastre** en `#zenith-incidents`: `DR-1 — <region> lost`.
2. **Avisar al equipo de recuperación:** VP de Ingeniería, responsable de plataforma, responsable de seguridad y
   responsable de atención al cliente.
3. **Promover la región pasiva** (ver [Copias de seguridad y restauración](./09-backup-restore.md)).
4. **Actualizar el DNS:** bajar el TTL a 60 s (ya preconfigurado) y apuntar `api.zenith.io` al balanceador de la
   región pasiva.
5. **Actualizar Vault:** rotar los tokens raíz y reinicializar los AppRole que dependieran de la región.
6. **Comunicación con clientes:** Statuspage, correo masivo y macros de Zendesk.
7. **Estado:** cuando esté estable, hacer la [validación posterior](./09-backup-restore.md#validación-después-de-restaurar).

## Validación (simulacro trimestral)

- [ ] Restaurar MongoDB desde la copia de S3 en un clúster de pruebas.
- [ ] Pasar las pruebas de integración contra el clúster restaurado.
- [ ] Cronometrar la restauración completa: debe tardar menos de RPO × 2.
- [ ] Cronometrar la promoción completa: debe tardar menos de RTO / 2.
- [ ] Firmar el informe del simulacro.

## Comunicación

- Interna: `#zenith-incidents` y `#leadership`.
- Externa: Statuspage (`Major outage`), correo a clientes en 1 h y post-mortem en 5 días laborables.
- Legal y comunicación: aviso si algún dato de cliente corre riesgo de exposición (RGPD, CCPA).
