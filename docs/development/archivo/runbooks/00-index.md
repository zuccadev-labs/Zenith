---
description: "Índice de los runbooks que planeé para operar un servicio alojado de Zenith: severidades, escalado, canales y accesos."
tipo: guia
estado: histórica
---

# Runbooks de operación de Zenith

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Los runbooks estaban pensados para quien hiciera guardia en ese servicio. El modelo de severidad era: SEV-1
(caída completa con impacto en clientes), SEV-2 (servicio degradado), SEV-3 (problema de un solo tenant o no
crítico) y SEV-4 (informativo).

## Índice

| #  | Runbook                                                      | SEV-1 | SEV-2 | SEV-3 |
| -- | ------------------------------------------------------------ | :---: | :---: | :---: |
| 01 | [Despliegue en producción](./01-production-deployment.md)    |       |       |  Sí   |
| 02 | [Respuesta a incidentes](./02-incident-response.md)          |  Sí   |  Sí   |  Sí   |
| 03 | [Failover de MongoDB](./03-mongodb-failover.md)              |  Sí   |  Sí   |       |
| 04 | Desellado de Vault (no se escribió)                          |  Sí   |  Sí   |       |
| 05 | [Caída de la API del backend](./05-api-outage.md)            |  Sí   |       |       |
| 06 | [API key comprometida](./06-api-key-compromise.md)           |       |  Sí   |       |
| 07 | Incidente de seguridad en un plugin (no se escribió)         |       |  Sí   |       |
| 08 | [Recuperación ante desastres](./08-disaster-recovery.md)     |  Sí   |       |       |
| 09 | [Copias de seguridad y restauración](./09-backup-restore.md) |       |  Sí   |  Sí   |
| 10 | Escalado y capacidad (no se escribió)                        |       |       |  Sí   |
| 11 | Rotación de certificados (no se escribió)                    |       |       |  Sí   |
| 99 | [Chuleta de SRE](./99-sre-cheatsheet.md)                     |  Sí   |  Sí   |  Sí   |

## Escalado por severidad

| SEV | Tiempo de respuesta | Ruta de escalado                                              |
| --- | ------------------- | ------------------------------------------------------------- |
| 1   | 5 min               | SRE de guardia → responsable de plataforma → VP de Ingeniería |
| 2   | 15 min              | SRE de guardia → responsable de plataforma                    |
| 3   | 1 h                 | SRE de guardia (en horario laboral)                           |
| 4   | 24 h                | Asíncrono (gestor de incidencias)                             |

## Canales de comunicación

- **Interno:** canal de Slack `#zenith-incidents`.
- **Página de estado:** `status.zenith.io` (Statuspage.io).
- **Soporte a clientes:** integración con Zendesk a través de `webhook.trait.ts`.
- **Sala de crisis:** Zoom (enlace en el tema del canal de Slack, rota cada semana).

## Accesos necesarios

| Recurso                     | Herramienta               | Autenticación                   |
| --------------------------- | ------------------------- | ------------------------------- |
| K8s de producción           | kubectl + oidc            | Grupo SRE de Okta               |
| Base de datos de producción | mongo-shell + Vault       | Credenciales dinámicas de Vault |
| Vault de producción         | vault-cli                 | Grupo SRE de Okta               |
| Cuenta de AWS               | aws-vault                 | Rol `zenith-prod-admin`         |
| Página de estado            | Interfaz de Statuspage.io | Grupo SRE de Okta               |
| PagerDuty                   | Web de PD                 | Calendario de guardias          |
