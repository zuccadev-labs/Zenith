---
description: "Los secretos de Zenith se guardan en HashiCorp Vault OSS, al que el motor habla por su API HTTP."
tipo: adr
estado: aceptada
fecha: 2026-06-06
---

# ADR-008 — HashiCorp Vault como gestor centralizado de secretos

Guardo los secretos de Zenith en HashiCorp Vault OSS y el motor le habla por su API HTTP, sin CLI ni librería de
terceros. Cierra el hallazgo H-4 de la auditoría de seguridad de microservicios.

## Contexto

Zenith maneja siete categorías de secretos: claves JWT, credenciales de bases de datos, tokens de proveedores,
certificados mTLS, secretos de clientes OAuth, claves de cifrado y secretos del CI. Hasta esta decisión vivían en
variables de entorno o en archivos de configuración, y eso traía:

- **Rotación manual**, propensa a errores.
- **Sin auditoría:** no quedaba registro de quién leía qué.
- **Secretos del CI sin cifrar en reposo** (en GitHub Actions, en texto plano).
- **Sin PKI dinámica** para mTLS.
- **Una incorporación difícil** para quien tuviera que operar el sistema.

El stack previsto en la [introducción previa](../previas/00-intro.md) ya contaba con Vault para secretos y PKI.

## Decisión

Uso **HashiCorp Vault OSS** como gestor centralizado de secretos y lo integro por su **API HTTP**: no dependo de
su CLI ni de una librería de terceros.

Lo elegí por estos motivos:

- La API HTTP evita dependencias externas y problemas con el sandbox de Deno.
- KV v2 cubre los secretos estáticos, que son la mayoría.
- El motor PKI emite certificados mTLS de corta duración sin cert-manager.
- El motor Transit saca fuera el cifrado por sobres (campos con datos personales en MongoDB).
- El audit log encadena HMAC: queda registro de cada acceso.
- La renovación automática de tokens hace que la rotación no la note la aplicación.

### Implementación

| Componente             | Ruta                                   | Líneas                          |
| ---------------------- | -------------------------------------- | ------------------------------- |
| `VaultClient`          | `src/security/secrets/vault-client.ts` | 442                             |
| Barrel                 | `src/security/secrets/mod.ts`          | 8                               |
| Adaptador              | `src/adapters/vault.adapter.ts`        | refactor                        |
| Arranque               | `src/mod.ts`                           | +60                             |
| Pruebas unitarias      | `tests/unit/vault-client.test.ts`      | 280                             |
| Pruebas de integración | (el mismo archivo)                     | se saltan sin `VAULT_TEST_ADDR` |

Las líneas son las de 2026-06-06; hoy `vault-client.ts` tiene 489 y el archivo de pruebas 483.

Operaciones que cubre el cliente:

- **KV v2:** `kvGet`, `kvPut`, `kvList`, `kvDelete`, con versión fija opcional.
- **Auth:** `loginAppRole`, `loginUserpass`, `lookupSelf`, `renewSelf`. Hoy también `loginKubernetes`.
- **PKI:** `pkiIssue`, con `altNames`, `ipSans` y TTL.
- **Transit:** `transitEncrypt`, `transitDecrypt` (con base64 automático).

### Convención de rutas

```
secret/zenith/jwt-keys       # Par RSA/EdDSA para JWT
secret/zenith/api-keys       # Mapa de API keys hasheadas
secret/zenith/vendor/*       # Stripe, Twilio, etc.
pki_int/zenith-mtls/         # CA + roles para mTLS
transit/zenith-encryption    # KEK para envelope encryption
auth/approle/login           # AppRole auth
auth/kubernetes/login        # k8s (futuro)
```

En el código actual, el arranque lee y escribe las claves JWT en `zenith/<appId>/jwt-keys` (`src/mod.ts`), una por
app, no en `secret/zenith/jwt-keys`.

### Activación

- Con `VAULT_ADDR` en el entorno, el arranque carga las claves JWT desde Vault; si no las encuentra, las genera y
  las guarda allí. Si `VAULT_ADDR` está puesto y el plugin de Vault no está activo, el arranque se detiene.
- Sin `VAULT_ADDR`, las claves se guardan en MongoDB (`_GlobalConfig`), pensado solo para desarrollo y CI. En
  producción sin Vault, `Zen-Internal-Token` queda apagado salvo `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo`.

## Opciones consideradas

| Opción                                                   | A favor                                                                            | En contra                                                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Variables de entorno (lo que había)                      | Ninguna dependencia, simple                                                        | Rotación manual, sin auditoría, sin cifrado en reposo, riesgo de que acaben en logs. Insuficiente |
| AWS Secrets Manager, GCP Secret Manager, Azure Key Vault | Integración nativa con su nube                                                     | Atan a un proveedor, no sirven para varias nubes, sin PKI dinámica                                |
| SOPS con KMS                                             | Encaja con GitOps, cifrado en reposo                                               | Sin lectura en tiempo de ejecución, sin rotación automática, sin PKI. Complementa, no sustituye   |
| **Vault OSS (elegida)**                                  | KV v2, PKI dinámica, Transit, audit log, renovación automática, auth de Kubernetes | Complejidad de operación: clúster HA, unseal, políticas                                           |
| Vault Enterprise                                         | HSM, namespaces, MFA, replicación para DR                                          | Licencia de pago. La aplazo hasta que se justifique                                               |
| Infisical, Doppler, Akeyless                             | Servicio gestionado                                                                | Comunidad más pequeña, atan a un proveedor, precio por secreto                                    |

## Consecuencias

- Rotación automática de credenciales y registro de quién leyó qué y cuándo.
- Certificados mTLS dinámicos, con TTL de 4 a 72 h.
- El CI no necesita secretos en texto plano.
- Vault corre en cualquier nube o en local.
- H-4 queda cerrado en la auditoría.
- Vault pasa a ser una dependencia crítica: si cae, los pods nuevos no arrancan.
- Hay que operarlo: unseal, políticas, auditoría, monitorización. Y aprenderlo.
- Leer un secreto con la caché fría añade latencia.

Las mitigaciones previstas:

- Clúster HA de al menos 3 nodos con almacenamiento Raft.
- Auto-unseal con el KMS de la nube.
- Caché local con TTL de 5 min.
- Monitorización con Prometheus (métricas `vault.core.*`).
- Un runbook de operación.

Lo que dejé para después, con el calendario que tenía entonces: auth de Kubernetes y Transit para datos personales
(T3 2026), secretos dinámicos de MongoDB con credenciales temporales (T4 2026), una caché distribuida en Redis para
bajar la latencia (T1 2027) y replicación entre regiones (T2 2027).

## Verificación

| Tipo                       | Cantidad | Estado (2026-06-06)              |
| -------------------------- | -------- | -------------------------------- |
| Unitarias (fetch simulado) | 17       | Pasan                            |
| Integración (Vault real)   | 3        | Se ignoran sin `VAULT_TEST_ADDR` |

Para correr las de integración contra un Vault de desarrollo:

```bash
docker run -d --name zenith-vault-test -p 8200:8200 \
  -e VAULT_DEV_ROOT_TOKEN_ID=root -e VAULT_DEV_LISTEN_ADDRESS=0.0.0.0:8200 \
  hashicorp/vault:1.16

VAULT_TEST_ADDR=https://localhost:8200 VAULT_TEST_TOKEN=root \
  deno test --no-check --allow-all tests/unit/vault-client.test.ts
```

En 2026-12 comprobé en el código los métodos del cliente y la carga de claves JWT del arranque. Hoy el archivo de
pruebas tiene 24 `Deno.test`, no 20.

## Lo que no he comprobado

- La latencia añadida con caché fría (el original daba 5-15 ms por secreto): no la he medido.
- Que el audit log de Vault cumpla SOC 2 o ISO 27001: es una afirmación del original sin fuente.
- Qué partes del calendario de después se hicieron, salvo `loginKubernetes`, que existe.
- Que la caché local de 5 min, el auto-unseal y el clúster HA estén montados en algún despliegue.

## Referencias

- [Investigación previa: HashiCorp Vault como gestor de secretos](../previas/11-hashicorp-vault-secrets.md)
- [Auditoría de seguridad de microservicios (H-4)](../previas/06-security-microservices-audit.md)
- [Introducción previa: el stack previsto](../previas/00-intro.md)
- `stack.txt`: integraciones confirmadas; eran notas locales y no están en el repositorio.
- https://developer.hashicorp.com/vault/docs
