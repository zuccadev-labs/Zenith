---
description: "Copias de seguridad y recuperación ante desastres con RTO y RPO por sistema, para un servicio alojado."
tipo: adr
estado: no aplicada
fecha: 2026-06-06
---

# ADR-010 — Copias de seguridad y recuperación ante desastres con objetivos de RTO y RPO

> **Nota del 2026-11-26.** No aplicada: describe copias y recuperación para un servicio alojado que no existe.

Fijé cómo se copian y se recuperan los datos de un Zenith alojado, con objetivos de RTO y RPO por sistema. Lo
conservo como registro de lo que se planteó.

## Contexto

Un Zenith alojado guardaría datos de clientes en varios sistemas: MongoDB (el principal), S3/GCS (archivos), Vault
(secretos, API keys y claves JWT) y Loki (logs). Perder cualquiera de ellos sería un incidente SEV-1 o SEV-2. Hacía
falta una estrategia de copias y de recuperación documentada y probada, con objetivos explícitos de RTO y RPO.

## Decisión

Adopto esta estrategia.

### Objetivos de recuperación

| Sistema     | RTO    | RPO    | Método                                     |
| ----------- | ------ | ------ | ------------------------------------------ |
| MongoDB     | 1 h    | 15 min | Oplog continuo y copia completa cada 4 h   |
| S3 / GCS    | 4 h    | 0      | Replicación entre regiones                 |
| Vault       | 30 min | 1 h    | Snapshots de Raft y raíz en HSM            |
| Logs (Loki) | 24 h   | 0      | Replicación entre regiones de S3 y Glacier |
| API keys    | 15 min | 0      | Vault KV cifrado en reposo                 |

### Almacenamiento

- Todas las copias cifradas con una **CMK de AWS KMS** gestionada por el cliente.
- Replicación entre regiones de todos los buckets de S3 (`us-east-1` ↔ `us-west-2`).
- Paso a Glacier a los 30 días, por coste.
- Los tokens raíz de Vault, repartidos con **Shamir's Secret Sharing** (5 de 8) y guardados en cajas fuertes de
  tres oficinas en lugares distintos.

### Validación

- **Diaria:** `mongorestore --dryRun` contra un clúster de pruebas.
- **Mensual:** restauración completa de humo (RTO < 1 h, RPO < 15 min).
- **Trimestral:** simulacro completo (conmutación de región, restauración y validación).
- **Anual:** prueba de penetración externa del procedimiento de restauración.

### Retención

| Nivel    | Retención | Clase de almacenamiento |
| -------- | --------- | ----------------------- |
| Caliente | 30 días   | S3 Standard             |
| Templado | 90 días   | S3 IA                   |
| Frío     | 1 año     | S3 Glacier              |
| Archivo  | 7 años    | S3 Deep Archive         |

## Consecuencias

Las que preveía entonces:

- Hace alcanzable un SLA del 99,95 % para clientes.
- Es compatible con el derecho de supresión del RGPD (restauración selectiva).
- Se sobrevive a un ransomware (copias offline e inmutables).
- Coste adicional estimado de unos 4 800 $ al mes por la replicación entre regiones y Glacier.
- Los simulacros piden ventanas de parada programadas (como mucho 1 h por trimestre).
- Restaurar más de 100 GB lleva más de 30 min; los clientes grandes necesitan su propio runbook.
- Las herramientas (`mongodump`, `aws s3 sync`) son estándar; no hace falta código propio.

## Verificación

Nada de esto existe: no hay servicio alojado, ni copias, ni simulacros. Zenith es un motor que cada uno despliega,
y las copias de sus datos son cosa de quien lo opera.

## Lo que no he comprobado

- El SLA, el coste mensual y los tiempos de restauración eran estimaciones sin medición detrás.

## Referencias

- `docs/runbooks/08_disaster_recovery.md` y `docs/runbooks/09_backup_restore.md`: ya no existen.
