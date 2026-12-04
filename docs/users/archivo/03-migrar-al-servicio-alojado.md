---
description: "La migración desde Parse Server a un servicio alojado de Zenith que planeé con una herramienta que nunca se escribió."
tipo: guia
estado: histórica
---

# Migrar de Parse Server propio al servicio alojado

> **Archivado el 2026-11-26.** Describe una migración a un servicio alojado, con una herramienta
> (`zenith-cli migrate parse-server`) que no existe. Lo vigente:
> [Migrar desde Parse Server](../16-migrar-desde-parse-server.md).

La escribí para equipos que tuvieran Parse Server en producción. Calculaba de 2 a 4 semanas para una app típica,
con 1 a 3 personas, y contaba con una herramienta, `zenith-cli migrate parse-server`, prevista para la fase 4.0. La
tabla de compatibilidad y las certificaciones que cita eran lo que esperaba tener, no lo que había.

## Por qué migrar

| Problema de Parse Server propio              | Cómo lo resolvía Zenith                                 |
| -------------------------------------------- | ------------------------------------------------------- |
| Carga de operación (MongoDB, Redis, Vault)   | Servicio gestionado: lo opera Zenith                    |
| Sin alta disponibilidad por defecto          | Varias zonas y varias regiones desde el primer día      |
| La master key es una sola cadena             | Hash Argon2id, con alcances y auditable (ADR-003)       |
| Los plugins son código sin verificar         | Firmados con Ed25519, canónicos JCS, aislados (ADR-004) |
| La especificación OpenAPI se mantiene a mano | Generada desde el AST (ADR-005)                         |
| Métricas y logs requieren montar terceros    | Prometheus y Loki incluidos (ADR-006)                   |
| Sin gestor de secretos                       | HashiCorp Vault integrado (ADR-008)                     |
| SOC 2 / ISO 27001 cuestan esfuerzo           | Certificado (ADR-011)                                   |
| Sin SLO formal                               | 99,95 % de disponibilidad y política de error budget    |

## Qué es compatible

La API REST de Zenith sería **compatible en un 90 %** con la de Parse Server (ver
`docs/development/03_api_parity_audit.md`). Para la mayoría de las apps **no haría falta cambiar código**: basta
con apuntar el SDK al endpoint nuevo.

| Función de Parse Server  | Paridad en Zenith |
| ------------------------ | :---------------: |
| CRUD de clases propias   |        Sí         |
| Autenticación y sesiones |        Sí         |
| Roles y ACL              |        Sí         |
| Funciones de Cloud Code  |      Parcial      |
| Jobs de Cloud Code       |   No (fase 4.0)   |
| Triggers de Cloud Code   |        Sí         |
| Notificaciones push      |        Sí         |
| Subida de archivos       |        Sí         |
| Live queries             |        Sí         |
| GraphQL                  |        Sí         |
| API de esquemas          |        Sí         |
| Webhooks                 |        Sí         |
| Analítica                |        Sí         |
| Sesiones revocables      |        Sí         |
| Operaciones batch        |   No (fase 4.0)   |
| Pipeline de agregación   |      Parcial      |

## Pasos de la migración

### Paso 1: crear un tenant de Zenith

```bash
zenith-cli tenants create \
  --name my-app \
  --region us-east-1 \
  --plan growth
```

Se guardan el `appId`, la `masterKey` y las tres API keys (`pk` / `sk` / `rk`).

### Paso 2: exportar los datos de Parse Server

```bash
# On your Parse-Server host
mongoexport --uri="$MONGO_URI" --collection=_User --out=users.json
mongoexport --uri="$MONGO_URI" --collection=YourClass --out=yourclass.json
# ... repeat for every class
```

Con bases grandes, mejor `mongodump`:

```bash
mongodump --uri="$MONGO_URI" --out=dump-2026-06-06
```

### Paso 3: tratar las contraseñas (si se migran usuarios)

Parse Server usa **bcrypt** por defecto y Zenith usaría **Argon2id**. Las contraseñas no se pueden migrar tal cual:
los usuarios tienen que restablecerlas.

Hay dos opciones:

#### Opción A: obligar a restablecer la contraseña (la recomendada)

```bash
# Generate a "password reset required" flag in your data export
mongoeval --uri="$MONGO_URI" --eval '
  db._User.updateMany({}, { $set: { _hashed_password: null, requires_reset: true } });
'

# Send a mass password reset email after import
zenith-cli users bulk-reset --tenant my-app --template reset-email
```

#### Opción B: doble hash durante la transición (avanzada)

Se guardan los dos hashes en el usuario; en el primer inicio de sesión se vuelve a calcular con Argon2id y se borra
el campo de bcrypt. Lo haría `zenith-cli migrate rehash` (fase 4.0).

### Paso 4: importar los datos en Zenith

```bash
# Use the official importer
zenith-cli migrate import-parse \
  --tenant my-app \
  --input dump-2026-06-06/ \
  --skip-collections _Session,_Installation
```

El importador:

- conserva los `objectId` (para que las referencias sigan valiendo);
- convierte el ACL del formato de Parse Server, `{ "*": { r: true, w: true } }`, al de Zenith;
- se salta `_Session` (se emiten de nuevo en el primer inicio de sesión);
- se salta `_Installation` (se emiten de nuevo al registrarse para push).

### Paso 5: cambiar la configuración del SDK

```diff
- Parse.initialize("APP_ID", "JS_KEY", "MASTER_KEY");
- Parse.serverURL = "https://api.parse-server.example.com/parse";
+ Zenith.initialize({
+   appId: "APP_ID",
+   apiKey: process.env.ZENITH_API_KEY,
+   region: "us-east-1",
+ });
+ Zenith.serverURL = "https://api.zenith.io/v1/my-app";
```

Con los SDK oficiales de Parse, lo único que cambia es `serverURL`:

```diff
- Parse.serverURL = "https://api.parse-server.example.com/parse";
+ Parse.serverURL = "https://api.zenith.io/v1/my-app";
+ Parse.masterKey = undefined;  // not needed; use API key instead
+ Parse.serverAuthToken = process.env.ZENITH_API_KEY;  // or set the key header
```

### Paso 6: comprobar

La prueba de humo de la migración:

```bash
zenith-cli migrate verify --tenant my-app --sample-size 1000
```

Compara una muestra aleatoria de registros entre Parse Server y Zenith e informa de las diferencias.

### Paso 7: el cambio

1. Poner Parse Server en solo lectura (vaciar las escrituras).
2. Hacer la última sincronización.
3. Cambiar el DNS o el balanceador a Zenith.
4. Vigilar 24 h; volver atrás si hay un SEV-1.
5. Retirar Parse Server a los 7 días.

### Paso 8: retirar Parse Server

```bash
# Backup one last time
mongodump --uri="$MONGO_URI" --out=final-$(date -I)

# Stop the Parse-Server process
systemctl stop parse-server

# Keep the MongoDB backup for 90 days, then delete
```

## Errores habituales

| Error                                                 | Cómo se evita                                                        |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| Los `objectId` no coinciden                           | Usar `zenith-cli migrate import-parse` (conserva los ID)             |
| Se rompen los punteros                                | Lo mismo: los ID se conservan                                        |
| Cambian las URL de los archivos                       | El proxy de migración: URL antigua → 301 → URL nueva durante 30 días |
| Proveedores de autenticación propios sin soporte      | Zenith usa OIDC / Keycloak; se migran los usuarios                   |
| Hay que emitir de nuevo los certificados de push      | Clave APNs y clave FCM nuevas, desde el panel de administración      |
| Se pierde la master key durante la migración          | Rotarla antes de empezar                                             |
| Las pruebas dependen del `beforeSave` de Parse Server | Pasarlas a triggers de Zenith (otra API)                             |
| Esquemas con nombres de campo reservados              | Zenith reserva los mismos: no cambia nada                            |
| Live queries con el protocolo de Parse Server         | Compatibles; no cambia el código                                     |

## Comparación de costes

El desglose estaba en `docs/customer/02_tco.md`, hoy [Coste total](./02-coste-total.md). En resumen:

| Carga      | Propio / mes | Zenith / mes | Ahorro |
| ---------- | ------------ | ------------ | ------ |
| MVP        | $300         | $7           | 98 %   |
| Pyme       | $2 000       | $1 099       | 45 %   |
| Mediana    | $8 000       | $8 099       | igual  |
| Enterprise | $20 800      | $4 999+      | 76 %   |

Con esos supuestos, y contando el tiempo de SRE, Zenith salía de **4 a 5 veces más barato** a escala que Parse
Server propio.
