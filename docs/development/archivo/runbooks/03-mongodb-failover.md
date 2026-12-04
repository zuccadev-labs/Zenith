---
description: "Procedimiento de failover de MongoDB que planeé para el servicio alojado: detección, failover automático y manual, y comprobaciones posteriores."
tipo: guia
estado: histórica
---

# 03 — Failover de MongoDB

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Se aplica cuando el primario de MongoDB no responde, falla el health check de `mongo` o el retraso de replicación
pasa de 30 s de forma sostenida.

## Punto de partida

- Replica set de 3 nodos (1 primario y 2 secundarios) repartidos en 3 zonas de disponibilidad.
- Failover automático activado (`replSetFailoverTimeoutMillis` = 10 s).
- Driver oficial de MongoDB con `retryWrites=true` y `retryReads=true`.

## Detección

Síntomas en alertas y paneles:

- `mongodb_up{node="primary"} == 0` durante más de 30 s.
- `mongodb_replset_member_health != 1`.
- Logs de la aplicación: `MongoServerSelectionError`, `No primary found`.

## Failover automático (replica set)

El replica set elige un primario nuevo en 10–30 s y el driver de la aplicación reintenta solo. **Si los secundarios
están sanos, perder un único primario no requiere intervención.**

## Failover manual (cuando falla el automático)

```bash
# 1. SSH to one of the healthy secondaries
ssh mongo-2.zenith.internal

# 2. Confirm current state
mongo --eval 'rs.status()'

# 3. Force a new primary
mongo --eval 'rs.stepDown(60, 30)'   # on the current primary, if reachable

# 4. If primary is unreachable, freeze it and elect a new one
mongo --host mongo-2 --eval '
  cfg = rs.conf();
  cfg.members.forEach(m => { if (m.host == "mongo-1:27017") m.priority = 0 });
  rs.reconfig(cfg, { force: true });
'

# 5. Confirm
mongo --eval 'rs.status()' | jq '.members[] | {name, stateStr}'
```

## Después del failover

- [ ] `mongodb_up{node="primary"} == 1`.
- [ ] La tasa de errores de la aplicación vuelve a su nivel habitual en 5 min.
- [ ] Retraso de replicación (`mongodb_replset_member_replication_lag`) por debajo de 5 s.
- [ ] Los logs del nuevo primario dicen `election succeeded`.
- [ ] Post-mortem si el failover tardó más de 1 min.

## Errores frecuentes

- **Split-brain:** nunca se reconfigura un replica set con dos miembros que se creen primarios. Primero, siempre,
  `rs.stepDown`.
- **Caché de DNS:** los drivers pueden guardar el nombre del primario antiguo. Con `mongo+srv://` el descubrimiento
  va por registros SRV.
- **Write concern:** todas las escrituras deben usar `w:"majority"` para que sean durables.
- **Copias de seguridad:** pueden pausarse durante el failover (flush de WiredTiger). Se reanudan solas.
