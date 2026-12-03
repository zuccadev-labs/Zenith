---
description: "Investigación previa al código actual: por qué elegí HashiCorp Vault para los secretos y por qué hablo con su API HTTP en lugar de con su CLI o una librería."
tipo: investigacion
estado: histórica
fecha: 2026-06-06
---

# ¿Por qué HashiCorp Vault para los secretos?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).

Porque rota secretos sin redesplegar, registra quién lee qué, emite certificados de vida corta y cifra sin que yo
toque las claves, sin atarme a una nube. Hablo con su API HTTP con un cliente propio, sin la CLI de Vault ni una
librería de npm. Si Vault no está configurado, Zenith arranca igual. Cerraba el hallazgo H-4 de la
[revisión de seguridad](./06-security-microservices-audit.md); la decisión quedó en el
[ADR 008](../adr/08-hashicorp-vault.md).

## Lo que me planteé

Zenith maneja secretos de siete orígenes:

| Categoría             | Secretos                                                                 |
| --------------------- | ------------------------------------------------------------------------ |
| Identidad             | Claves de firma JWT (RS256/EdDSA), tokens de refresco, cookies de sesión |
| Base de datos         | Cadena de conexión de MongoDB, URL de Redis, PostgreSQL o Lux-DB         |
| Almacenamiento        | Claves de AWS S3, cuenta de servicio de GCS, token de la API de Postal   |
| mTLS                  | CA raíz, certificados de servidor y de cliente                           |
| Autenticación externa | Secreto de cliente de Keycloak o Zitadel, `client_secret` de OAuth       |
| Cifrado en reposo     | Claves de cifrado de datos (DEK) para campos con datos personales        |
| Proveedores           | Stripe, Twilio, SendGrid, Mapbox…                                        |

Todos vivían en variables de entorno o archivos de configuración, con cuatro problemas:

1. **Rotación manual:** cambiar una clave exige redesplegar y cortar el servicio.
2. **Sin auditoría:** no se sabe quién leyó qué.
3. **Sin cifrado en el CI:** los secretos están en claro en los secretos de GitHub Actions.
4. **Sin PKI dinámica:** los certificados de mTLS tienen una vida fija.

## Qué comparé

Lo que me hacía falta de Vault:

- un registro de auditoría de cada acceso;
- PKI dinámica, con certificados de vida corta (de 4 a 72 horas) y revocación;
- el motor Transit, para cifrado de sobre sin manejar un HSM;
- tokens con vida limitada y renovación automática, sin que los pods se enteren de las rotaciones;
- replicación entre regiones;
- políticas como código, en HCL;
- autenticación con Kubernetes (tokens de ServiceAccount), AWS IAM, GCP IAM, LDAP u OIDC.

| Opción              | Por qué no o por qué sí                     |
| ------------------- | ------------------------------------------- |
| HashiCorp Vault     | La elegí                                    |
| AWS Secrets Manager | Me ata a AWS y no tiene PKI dinámica        |
| GCP Secret Manager  | Me ata a GCP                                |
| Azure Key Vault     | Me ata a Azure                              |
| Infisical           | Más joven, con una comunidad más pequeña    |
| SOPS con KMS        | No lee los secretos al ejecutar ni los rota |

Y tres formas de hablar con Vault:

| Opción                                  | A favor                                                                                                     | En contra                                                                                                        |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **API HTTP**                            | Sin dependencias nativas, en paralelo, fácil de simular en pruebas, control fino de TLS y de los reintentos | Hay que escribir la autenticación, la renovación y los reintentos                                                |
| CLI `vault` como subproceso             | Probada, fácil de depurar                                                                                   | Lanzar un proceso cuesta (unos 50 ms), hay que leer su salida, gestionar procesos en Deno y choca con el sandbox |
| Una librería de terceros (`node-vault`) | Ya hecha                                                                                                    | Una dependencia de npm, con problemas de tipos en Deno                                                           |

## Qué decidí

Un cliente propio de la API HTTP, en `src/security/secrets/vault-client.ts`.

### Lo que cubre

KV v2, para secretos genéricos (claves JWT, secretos de OAuth, tokens de proveedores):

- `GET /v1/{mount}/data/{path}` → `kvGet(path, version?)`
- `POST /v1/{mount}/data/{path}` → `kvPut(path, data)`
- `DELETE /v1/{mount}/data/{path}` → `kvDelete(path, versions?)`
- `LIST /v1/{mount}/metadata/{path}` → `kvList(path)`

Autenticación:

- `POST /v1/auth/approle/login` → `loginAppRole(roleId, secretId)`
- `PUT /v1/auth/userpass/login/:user` → `loginUserpass(user, pass)`
- `POST /v1/auth/kubernetes/login` → `loginKubernetes(role, jwt)`
- `GET /v1/token/self` → `lookupSelf()`
- `POST /v1/token/renew-self` → `renewSelf()`

PKI, para certificados de mTLS de vida corta (de 4 a 72 horas), con menos dependencia de cert-manager:

- `POST /v1/pki/issue/{role}` → `pkiIssue(role, commonName, opts)`

Transit, para cifrar datos personales en MongoDB sin manejar las claves de cifrado:

- `POST /v1/transit/encrypt/{key}` → `transitEncrypt(key, plaintext)`
- `POST /v1/transit/decrypt/{key}` → `transitDecrypt(key, ciphertext)`

### Seguridad del cliente

**TLS obligatorio.** El constructor rechaza una dirección `http://`, para que una configuración insegura no abra la
puerta a un ataque de intermediario:

```ts
function validateHttpsUrl(url: string, field: string) {
  if (!url.startsWith("https://")) {
    throw new Error(`[vault] ${field} must use HTTPS (CWE-319)`);
  }
}
```

**Una CA propia** para instalaciones on-premises, con `Deno.createHttpClient({ caCertificates: [...] })` y pinning
opcional por SPKI:

```ts
new VaultClient({
  address: "https://vault.internal:8200",
  caCert: readFileSync("/etc/zenith/vault-ca.pem"),
  token: "...",
});
```

**Sin tokens en los logs.** Solo se registra el _accessor_, un identificador opaco que no sirve para autenticarse.

**Reintentos con backoff exponencial**, solo para 429 y 5xx:

```ts
async rawRequest(method, url, body, auth = true, attempt = 0) {
  const res = await fetch(...);
  if (res.ok) return await res.json();
  if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
    if (attempt < this.cfg.maxRetries) {
      const delay = this.cfg.retryBaseMs * 2 ** attempt;
      await sleep(delay + jitter);
      return this.rawRequest(method, url, body, auth, attempt + 1);
    }
  }
  // 4xx (no 429) o retries agotados: error inmediato
  throw new VaultError(...);
}
```

Un 4xx (salvo el 429) es un error de quien llama (ruta equivocada, permisos) y reintentar no lo arregla.

**Idempotencia.** `kvGet` y `lookupSelf` se pueden reintentar sin riesgo. `kvPut` y `kvDelete` no, si la red falla a
mitad: quien llama deduplica con `metadata.version`. `pkiIssue` tampoco: reintentar emite certificados duplicados.

### Arranque

```ts
// src/mod.ts
const VAULT_ADDR = Deno.env.get("VAULT_ADDR");
if (VAULT_ADDR) {
  const vault = new VaultClient({
    address: VAULT_ADDR,
    roleId: Deno.env.get("VAULT_ROLE_ID"),
    secretId: Deno.env.get("VAULT_SECRET_ID"),
  });
  await vault.loginAppRole(...);
  // Cargar JWT keys desde Vault con auto-generación si no existen
  const { publicKey, privateKey } = await loadOrGenerateJwtKeys(vault, "zenith/jwt-keys");
  config.jwt.publicKey = publicKey;
  config.jwt.privateKey = privateKey;
} else {
  // Fallback a MongoDB (_GlobalConfig collection)
  ...
}
```

Si Vault no está, Zenith arranca con las claves en MongoDB, así que se puede desarrollar sin Vault. En producción
pensaba exigir `VAULT_ADDR` desde `config-loader.ts`.

### Cómo desplegarlo

```
┌──────────────────┐
│ Zenith Pod (k8s) │
│                  │
│  VaultClient     │──── HTTPS ────▶ Vault HA Cluster
│  + AppRole auth  │                  (3 nodos mínimo)
│  + token renew   │◀──── audit ────▶  + S3 backend
└──────────────────┘
```

Lo mínimo para producción:

- tres instancias de Vault en alta disponibilidad (almacenamiento Raft);
- un backend S3 (o Azure Blob, GCS, Consul…);
- desellado automático con AWS KMS, Azure Key Vault o GCP KMS;
- políticas de red de Kubernetes: solo los pods con `app=zenith` hablan con Vault;
- el registro de auditoría hacia Splunk, Datadog o Loki;
- monitorización con Prometheus y alertas.

Las rutas que propuse:

- `secret/zenith/jwt-keys` (KV v2, par RSA/EdDSA)
- `secret/zenith/api-keys` (mapa de IDs)
- `secret/zenith/vendor/{stripe,twilio,...}` (tokens)
- `pki/zenith-mtls/` (CA y roles para mTLS)
- `transit/zenith-encryption` (KEK para datos personales)
- `auth/approle/login` (AppRole)
- `auth/kubernetes/login` (Kubernetes)

Y la rotación de las claves JWT:

```ts
async function rotateJwtKeys(vault: VaultClient, newKeyPair: KeyPair) {
  // 1. Escribir nueva key
  await vault.kvPut("zenith/jwt-keys", {
    publicKey: newKeyPair.publicKey,
    privateKey: newKeyPair.privateKey,
    kid: newKeyPair.kid,
    createdAt: new Date().toISOString(),
  });
  // 2. Los pods subsiguientes cargan la nueva key (vía auto-renewal)
  // 3. Cache local de kid → publicKey se invalida vía metadata
}
```

### Lo que acepté

1. **Vault como dependencia crítica.** Si cae, los pods que ya corren siguen (no revalidan en cada petición); los
   nuevos no arrancan. Contra eso, un clúster en alta disponibilidad y monitorización.
2. **Latencia.** Estimé entre 5 y 15 ms por `kvGet` con la caché fría; contra eso, una caché local de cinco minutos.
3. **Complejidad de operación:** clúster, desellado, políticas y auditoría. Lo razonable es describirlo con
   Terraform u OpenTofu, que no está en este repositorio.

## Qué medí

| Pruebas                            | Qué cubren                                                                      | Cuántas |
| ---------------------------------- | ------------------------------------------------------------------------------- | ------- |
| Unitarias (con `fetch` simulado)   | Constructor, KV v2, autenticación, PKI, Transit, reintentos, cabeceras, errores | 17      |
| Integración (Vault real en Docker) | Ida y vuelta, `lookupSelf`, `kvList`                                            | 3       |
| Omitidas sin `VAULT_TEST_ADDR`     | Integración                                                                     | 1       |

En total, 20 en verde y una omitida. Las de integración se lanzan así:

```bash
docker run -d --name zenith-vault-test -p 8200:8200 \
  -e VAULT_DEV_ROOT_TOKEN_ID=root \
  -e VAULT_DEV_LISTEN_ADDRESS=0.0.0.0:8200 \
  hashicorp/vault:1.16

VAULT_TEST_ADDR=https://localhost:8200 VAULT_TEST_TOKEN=root \
  deno test --no-check --allow-all tests/unit/vault-client.test.ts
```

## Qué descarté

- **Los gestores de cada nube** (AWS, GCP, Azure), por atarme a un proveedor.
- **Infisical**, por madurez.
- **SOPS con KMS**, porque no lee ni rota en tiempo de ejecución.
- **La CLI de Vault** y **`node-vault`**, por lo dicho en la comparación.

Lo que dejé para después: la autenticación con Kubernetes y Transit para datos personales, secretos dinámicos para
MongoDB (credenciales temporales de una hora), una caché distribuida en Redis y la replicación entre regiones.

## Lo que no he comprobado

- Hoy `VaultConfig` (`zenith-backend/src/security/secrets/vault-client.ts`) no tiene la opción `caCert` del
  ejemplo, ni pinning por SPKI.
- El arranque de hoy no es el del ejemplo: el adaptador (`zenith-backend/src/adapters/vault.adapter.ts`) se activa
  con `VAULT_ADDR` y usa `VAULT_TOKEN` y `VAULT_NAMESPACE`, sin AppRole.
- Producción no exige `VAULT_ADDR`. Sin Vault, el `Zen-Internal-Token` está apagado salvo con
  `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo` (ver [acceso y API keys](../../users/04-acceso-y-api-keys.md)).
- No he vuelto a contar las pruebas ni a ejecutar las de integración contra un Vault real.
- Los 5-15 ms por `kvGet` y los 50 ms por lanzar la CLI son estimaciones de entonces.
