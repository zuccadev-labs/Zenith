# Chart de Helm de Zenith

[English](./README.md) | **Español**

> El chart no está publicado en ningún repositorio de charts: se instala desde esta carpeta. Probado en kind con
> Calico el 2026-11-11 (`docs/development/02-pruebas.md`).

Chart de Helm para desplegar Zenith en Kubernetes. Todas las rutas de abajo son relativas a la raíz del
repositorio.

## Imagen

Por defecto el chart usa `ghcr.io/zuccadev-labs/zenith-backend:<appVersion>`. `appVersion` de `Chart.yaml` es la
versión del motor (`zenith-backend/deno.json`), y el trabajo `ghcr` de `.github/workflows/release.yml` construye la
imagen y la sube ahí con cada versión del motor: analizada con Trivy, firmada sin clave con cosign (Sigstore, la
identidad OIDC del workflow) y con la atestación de procedencia de GitHub. Las imágenes son públicas, desde la 0.3.0: no
hace falta `imagePullSecrets`.

En producción, fija el digest:

```bash
--set image.digest=sha256:<digest>
```

Para verificar una imagen de GHCR:

```bash
cosign verify ghcr.io/zuccadev-labs/zenith-backend@sha256:<digest> \
  --certificate-identity https://github.com/zuccadev-labs/Zenith/.github/workflows/release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/zuccadev-labs/zenith-backend@sha256:<digest> -R zuccadev-labs/Zenith
```

El CI también sube la imagen de cada commit de `main` al registro Zot como
`<registry>/zenith/zenith-backend:<commit sha>`, firmada con cosign (`docs/development/06-registro-de-imagenes.md`).
Para desplegar una de esas:

```bash
--set image.registry=<registry> \
--set image.repository=zenith/zenith-backend \
--set image.tag=<commit sha> \
--set image.digest=sha256:<digest>
```

Con `image.tag` vacío el chart usa `appVersion`, nunca `latest`.

## En resumen

```bash
helm install zenith k8s/helm/zenith \
  --namespace zenith --create-namespace \
  --values k8s/helm/zenith/values-prod.yaml \
  --set image.digest=sha256:<digest>
```

## Requisitos previos

- Kubernetes 1.27+
- Helm 3.10+
- Cert-manager (para TLS)
- Prometheus Operator (para ServiceMonitor + PrometheusRule)
- Un ingress controller (recomendado nginx)

## Configuración

La lista completa de opciones está en `values.yaml`. Los valores que más se sobrescriben:

| Parámetro            | Descripción                          | Por defecto            |
| -------------------- | ------------------------------------ | ---------------------- |
| `replicaCount`       | número de pods; más de uno necesita archivos compartidos ([abajo](#varias-réplicas)) | `1` |
| `image.tag`          | etiqueta de la imagen                | `""` (`appVersion`)  |
| `image.digest`       | fijación `sha256:…`, añadida a la etiqueta | `""`             |
| `zenith.port`        | puerto del servidor | `1409` |
| `ingress.hosts[0].host` | nombre de host público            | `api.zenith.example.com` |
| `autoscaling.enabled` | el HPA; también necesita archivos compartidos | `false` |
| `autoscaling.maxReplicas` | máximo del HPA                  | `50`                   |
| `persistence.existingClaim` | PVC para `/data`; sin él, un `emptyDir` que se pierde con su pod | `""` |
| `resources.limits.cpu` | límite de CPU                      | `2000m`                 |
| `resources.limits.memory` | límite de memoria              | `1Gi`                   |
| `networkPolicy.enabled` | activa la microsegmentación ([abajo](#red)) | `true` |
| `serviceMonitor.enabled` | scraping de Prometheus          | `false`                 |
| `prometheusRule.enabled` | reglas de alerta               | `false`                 |
| `terminationGracePeriodSeconds` | periodo de gracia del pod | `60`                    |
| `preStopSleepSeconds` | espera de preStop antes del SIGTERM, para que el balanceador de carga drene; el resto del periodo de gracia es el apagado propio de Zenith | `10` |

### Varias réplicas

Cada pod tiene su propio `/data`: un archivo subido a una réplica no está en las otras y se pierde con su pod. El chart no
se genera con `replicaCount` o `autoscaling` por encima de uno salvo que pongas una de estas:

- `ZENITH_FILES_S3_BUCKET` en `env`: la recomendada, y lo que hace `values-prod.yaml` (pon ahí tu bucket).
- `persistence.existingClaim` con un volumen `ReadWriteMany`.
- `persistence.shared: true`, si el bucket está en el Secret o tu app no guarda archivos.

Ninguna comparte las celdas: con varias réplicas necesitan el proveedor `workerd` (`docs/users/11-celdas.md`).

### Red

Los pods llegan al DNS, al puerto 443 de internet, a las otras réplicas por gRPC y a lo que nombran los valores:

- **MongoDB y Redis:** `networkPolicy.egress.mongodb.hosts` y `.redis.hosts`, por etiqueta o por CIDR.
- **Servicios del clúster en `env`:** una URL como `http://engine-auth.auth.svc:8470` abre ese puerto de ese namespace;
  `http://engine-auth:8470`, el del release. La política ve el puerto del pod: si el Service tiene otro `targetPort`,
  escribe tú la regla.
- **Vault:** con `vault.enabled`, o con `networkPolicy.egress.vault`.
- **Lo demás,** y cualquier dirección que solo esté en un Secret: `networkPolicy.egress.extra`, reglas tal cual.

### Secretos desde Vault

Con el [inyector de Vault](https://developer.hashicorp.com/vault/docs/platform/k8s/injector) en el clúster, los secretos no pasan
por un Secret de Kubernetes. Guárdalos en un secreto KV v2, con un nombre de variable por clave, y di dónde está:

```yaml
vault:
  enabled: true
  role: zenith                      # el rol de Kubernetes en Vault, con permiso para leer ese secreto
  secretPath: secret/data/zenith
envFrom: []                         # sin zenith-secrets
```

- El pod los lee al arrancar: si cambias uno, reinicia los pods (`kubectl rollout restart deployment/zenith`).
- Cada clave tiene que servir como nombre de variable (`MONGO_URI`, no `mongo-uri`): si no, el contenedor no arranca.
- El inyector también mantiene un token renovado. Con `VAULT_ADDR` (`https`) en `env`, Zenith lo usa para Transit y para la clave de
  `Zen-Internal-Token`.

## Variables de entorno

Para arrancar tus aplicaciones, pon en `extraConfig` un archivo `apps.config.ts` y su Cloud Code: se montan en
`/etc/zenith`. Sin él, la imagen arranca dos de prueba, cuya configuración (`zenith-backend/apps.config.ts`) lee estas. Los valores normales van en `env`; los
secretos, en el Secret `zenith-secrets` (`envFrom`). `values.yaml` las lista comentadas.

| Variable | Dónde | Qué hace |
| -------- | ----- | -------- |
| `APP1_MASTER_KEY`, `APP2_MASTER_KEY` | secret | Master key de cada app, de 64 caracteres o más |
| `MONGO_URI`, `SCYLLA_URI` | secret | URIs de las bases de datos. `MONGO_URI` es el servidor de todas las apps: su ruta se ignora y cada app usa la base con el nombre de su `appId` |
| `APP1_MONGO_URI`, `APP2_MONGO_URI` | secret | Opcional: la URI de una app, con su base en la ruta, en lugar de `MONGO_URI` |
| `FILE_SIGNING_KEY`, `AUDIT_SIGNING_KEY`, `WEBHOOK_SECRETS_KEY` | secret | El mismo valor en todas las réplicas; sin las dos primeras cada réplica usa su propia clave aleatoria |
| `ZENITH_CHANNEL_SECRETS_KEY` | secret | Cifra las credenciales de buzones y calendarios. El mismo valor en todas las réplicas |
| `ENGINE_AUTH_ISSUER` | env | Activa engine-auth (usuarios y sesiones). Sin ella las rutas de usuario responden 503 |
| `ENGINE_AUTH_URL` | env | Dónde alcanza Zenith a engine-auth, si no es la URL del issuer |
| `ENGINE_AUTH_CLIENT_ID`, `ENGINE_AUTH_AUDIENCE` | env | Obligatorias cuando `ENGINE_AUTH_ISSUER` está definida: sin ellas el arranque se detiene |
| `ENGINE_AUTH_PROVIDER` | env | Proveedor de contraseñas para `/login`: `local` (por defecto) o el id de un proveedor LDAP |
| `ENGINE_AUTH_SESSION_KEY` | secret | Sella los refresh tokens guardados en `_Session`; el mismo valor en todas las réplicas. Obligatoria con `ENGINE_AUTH_ISSUER` |
| `APP1_SERVER_URL`, `APP2_SERVER_URL` | env | La dirección pública de cada app |
| `ZENITH_TRUSTED_PROXIES` | env | IPs o rangos (`10.0.8.0/24`) del ingress controller separados por comas. Solo de ellas se lee `X-Forwarded-For`; sin ella todos los clientes comparten la IP del controller en los límites de peticiones |
| `ZENITH_INTERNAL_TOKEN_KEYSTORE` | env | `mongo` enciende `Zen-Internal-Token` en producción sin Vault, con su clave de firma en MongoDB. Sin Vault y sin ella, el acceso master por red está apagado |
| `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY` | secret | Credenciales del almacenamiento de objetos. En producción, sin ellas el cliente S3 no tiene credenciales y el almacenamiento falla al usarse |
| `ZENITH_FILES_S3_BUCKET`, `_ENDPOINT`, `_REGION`, `_PREFIX`, `_PATH_STYLE` | env | Guardan los archivos subidos en un bucket S3 en lugar de `/data/files`, que las réplicas no comparten por defecto |
| `ZENITH_FILES_S3_ACCESS_KEY_ID`, `ZENITH_FILES_S3_SECRET_ACCESS_KEY` | secret | Credenciales de ese bucket. En AWS pueden faltar: se usa el rol del pod |
| `RUSTFS_URI` | env | Dirección del almacenamiento de objetos (S3); sin ella, `http://localhost:8614` |

Cada variable `ENGINE_AUTH_*` puede definirse por app con el prefijo `APP1_`/`APP2_` (`APP2_ENGINE_AUTH_AUDIENCE`).

## Despliegue en producción

```bash
# 1. Crear el namespace y los secretos
kubectl create namespace zenith
kubectl -n zenith create secret generic zenith-secrets \
  --from-literal=APP1_MASTER_KEY=$(openssl rand -hex 40) \
  --from-literal=APP2_MASTER_KEY=$(openssl rand -hex 40) \
  --from-literal=MONGO_URI='mongodb://…' \
  --from-literal=SCYLLA_URI='…' \
  --from-literal=FILE_SIGNING_KEY=$(openssl rand -hex 32) \
  --from-literal=AUDIT_SIGNING_KEY=$(openssl rand -hex 32) \
  --from-literal=WEBHOOK_SECRETS_KEY=$(openssl rand -hex 32) \
  --from-literal=ZENITH_CHANNEL_SECRETS_KEY=$(openssl rand -hex 32) \
  --from-literal=ENGINE_AUTH_SESSION_KEY=$(openssl rand -base64 32) \
  --from-literal=RUSTFS_ACCESS_KEY='…' \
  --from-literal=RUSTFS_SECRET_KEY='…'

# 2. En values-prod.yaml pon tu host, bucket, bases y rol. Después, instalar con él y la imagen de GHCR fijada por digest (ver Imagen)
helm install zenith k8s/helm/zenith \
  --namespace zenith \
  --values k8s/helm/zenith/values-prod.yaml \
  --set image.digest=sha256:<digest>
```

La imagen lee `APP1_MASTER_KEY` y `APP2_MASTER_KEY` (64 caracteres o más, `zenith-backend/apps.config.ts`) y las
URIs de las bases de datos del entorno. Los secretos desde Vault se han probado en un
clúster de kind con el inyector 1.8.0. El 2027-01-02 instalé `values-prod.yaml`
en un clúster kind de tres nodos con ingress-nginx, cert-manager, Vault y Prometheus, con dos réplicas: actualizarlo con tráfico
no falló ninguna petición. Falta en una nube de verdad, con tráfico real y el autoescalado trabajando.

## Actualizar

```bash
helm upgrade zenith k8s/helm/zenith \
  --namespace zenith \
  --values k8s/helm/zenith/values-prod.yaml \
  --wait
```

## Desinstalar

```bash
helm uninstall zenith --namespace zenith
```

## Probar el chart

```bash
helm install zenith k8s/helm/zenith --dry-run --debug
helm install zenith k8s/helm/zenith --namespace zenith-test --create-namespace
helm test zenith --namespace zenith-test
```

## Estructura del chart

```
zenith/
├── Chart.yaml
├── values.yaml
├── values-prod.yaml
├── .helmignore
├── README.md
├── README.es.md
├── files/
│   └── zenith-alerts.yaml
└── templates/
    ├── NOTES.txt
    ├── _helpers.tpl
    ├── configmap.yaml
    ├── deployment.yaml
    ├── hpa.yaml
    ├── ingress.yaml
    ├── networkpolicy.yaml
    ├── pdb.yaml
    ├── prometheusrule.yaml
    ├── secret.yaml
    ├── service.yaml
    ├── serviceaccount.yaml
    ├── servicemonitor.yaml
    └── tests/
        └── test-connection.yaml
```
