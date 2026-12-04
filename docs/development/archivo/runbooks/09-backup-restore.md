---
description: "Copias de seguridad y restauración que planeé para el servicio alojado: ventanas de copia, restauración de MongoDB y Vault, promoción de una región y validación."
tipo: guia
estado: histórica
---

# 09 — Copias de seguridad y restauración

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Las herramientas previstas eran `mongodump`/`mongorestore`, AWS S3, AWS Backup y los snapshots de Raft de HashiCorp
Vault.

## Ventanas de copia

| Tipo de copia             | Ventana (UTC)      | Duración       | Clase de almacenamiento |
| ------------------------- | ------------------ | -------------- | ----------------------- |
| MongoDB completa          | diaria a las 02:00 | ~30 min        | S3 Standard             |
| MongoDB incremental       | cada 15 min        | < 1 min        | S3 Standard             |
| MongoDB oplog PITR        | continua           | en tiempo real | S3 Standard             |
| Snapshot de Raft de Vault | cada hora          | < 10 s         | S3 + Glacier            |
| Buckets de S3             | CRR en tiempo real | en tiempo real | S3 CRR                  |
| Metadatos de API keys     | en cada cambio     | < 1 s          | Vault + S3              |

Todas las copias se cifran con `AES-256-GCM` con una clave KMS gestionada por el cliente.

## Procedimientos de restauración

### Restaurar MongoDB a un instante

```bash
# 1. Identify the target timestamp (UTC)
TARGET="2026-06-06T14:30:00Z"

# 2. Stop the application (or enable maintenance mode)
kubectl -n zenith scale deployment/zenith-backend --replicas=0

# 3. Restore full backup closest to the target
LATEST=$(aws s3api list-objects-v2 \
  --bucket zenith-mongo-backups \
  --prefix daily/ \
  --query 'Contents[?LastModified<=`'"$TARGET"'`] | sort_by(@, &LastModified) | [-1].Key' \
  --output text)
aws s3 cp "s3://zenith-mongo-backups/$LATEST" /tmp/full.dump
mongorestore --drop --gzip /tmp/full.dump

# 4. Apply oplog up to the target timestamp
LATEST_OPLOG=$(aws s3api list-objects-v2 \
  --bucket zenith-mongo-backups \
  --prefix oplog/ \
  --query 'Contents[?LastModified<=`'"$TARGET"'`] | sort_by(@, &LastModified) | [-1].Key' \
  --output text)
aws s3 cp "s3://zenith-mongo-backups/$LATEST_OPLOG" /tmp/oplog.bson
mongorestore --oplogReplay --oplogLimit="$TARGET" /tmp/oplog.bson

# 5. Validate
mongo --eval 'db.adminCommand({dbHash: 1})'

# 6. Restart the application
kubectl -n zenith scale deployment/zenith-backend --replicas=6
```

### Promover una región pasiva (multirregión)

```bash
# 1. Verify replica set health in passive region
ssh mongo-2.us-west-2.zenith.internal 'mongo --eval "rs.status()"'

# 2. Demote the old primary
ssh mongo-1.us-east-1.zenith.internal \
  'mongo --eval "rs.stepDown(120)"'

# 3. Reconfigure the application to point to the new region
kubectl -n zenith set env deployment/zenith-backend \
  ZENITH_MONGO_URI="mongodb://mongo.us-west-2.zenith.internal:27017/zenith?replicaSet=zenith-rs&w=majority"

# 4. Roll the backend
kubectl -n zenith rollout restart deployment/zenith-backend

# 5. Verify
curl -fsS https://api.zenith.io/health
```

### Restaurar Vault desde un snapshot de Raft

```bash
# 1. Stop Vault
kubectl -n zenith scale statefulset/vault --replicas=0

# 2. Restore the snapshot
kubectl -n zenith exec -it vault-0 -- \
  vault operator raft snapshot restore /backups/vault-2026-06-06T140000.snap

# 3. Restart Vault
kubectl -n zenith scale statefulset/vault --replicas=3
```

## Validación después de restaurar

- [ ] `dbHash` coincide con un hash conocido como bueno (se compara con el del panel).
- [ ] Están todos los shards y colecciones (`db.getCollectionInfos()`).
- [ ] Pasan los smoke tests de la aplicación.
- [ ] La firma de API keys funciona (prueba de unwrap en Vault).
- [ ] Push, subida de archivos y funciones de Cloud Code devuelven 200.
- [ ] Se abre un post-incidente si se perdieron datos más allá del RPO.

## Integridad de las copias

Un cron diario ejecuta `mongorestore --dryRun` contra un clúster de pruebas y comprueba que el número de documentos
de las 20 colecciones principales coincide con el de producción. Si falla, avisa al SRE de guardia.
