# Zenith Helm Chart

**English** | [Español](./README.es.md)

> The chart is not published to a chart repository: install it from this folder. Tested on kind with Calico on
> 2026-11-11 (`docs/development/02-pruebas.md`).

Helm chart for deploying Zenith on Kubernetes. All paths below are relative to the repository root.

## Image

By default the chart pulls `ghcr.io/zuccadev-labs/zenith-backend:<appVersion>`. `appVersion` in `Chart.yaml` is
the engine version (`zenith-backend/deno.json`), and the `ghcr` job of `.github/workflows/release.yml` builds the
image and pushes it there with each engine release: scanned with Trivy, signed keyless with cosign (Sigstore, the
workflow's OIDC identity) and with GitHub's build provenance attestation. The images are public, from 0.3.0 on: no pull
secret.

Pin the digest in production:

```bash
--set image.digest=sha256:<digest>
```

Verifying a GHCR image:

```bash
cosign verify ghcr.io/zuccadev-labs/zenith-backend@sha256:<digest> \
  --certificate-identity https://github.com/zuccadev-labs/Zenith/.github/workflows/release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/zuccadev-labs/zenith-backend@sha256:<digest> -R zuccadev-labs/Zenith
```

CI also pushes an image of every commit of `main` to the Zot registry as
`<registry>/zenith/zenith-backend:<commit sha>`, signed with cosign (`docs/development/06-registro-de-imagenes.md`).
To deploy one of those:

```bash
--set image.registry=<registry> \
--set image.repository=zenith/zenith-backend \
--set image.tag=<commit sha> \
--set image.digest=sha256:<digest>
```

With `image.tag` empty the chart uses `appVersion`, never `latest`.

## TL;DR

```bash
helm install zenith k8s/helm/zenith \
  --namespace zenith --create-namespace \
  --values k8s/helm/zenith/values-prod.yaml \
  --set image.digest=sha256:<digest>
```

## Prerequisites

- Kubernetes 1.27+
- Helm 3.10+
- Cert-manager (for TLS)
- Prometheus Operator (for ServiceMonitor + PrometheusRule)
- An ingress controller (nginx recommended)

## Configuration

See `values.yaml` for the full list of options. Common overrides:

| Parameter            | Description                          | Default                |
| -------------------- | ------------------------------------ | ---------------------- |
| `replicaCount`       | number of pods; more than one needs shared files ([below](#several-replicas)) | `1` |
| `image.tag`          | image tag                            | `""` (`appVersion`)  |
| `image.digest`       | `sha256:…` pin, appended to the tag   | `""`                   |
| `zenith.port`        | server port | `1409` |
| `ingress.hosts[0].host` | public hostname                  | `api.zenith.example.com` |
| `autoscaling.enabled` | the HPA; also needs shared files | `false` |
| `autoscaling.maxReplicas` | HPA max                         | `50`                   |
| `persistence.existingClaim` | PVC for `/data`; without it, an `emptyDir` lost with its pod | `""` |
| `resources.limits.cpu` | CPU limit                          | `2000m`                 |
| `resources.limits.memory` | Memory limit                   | `1Gi`                   |
| `networkPolicy.enabled` | enable microsegmentation ([below](#network)) | `true` |
| `serviceMonitor.enabled` | Prometheus scraping             | `false`                 |
| `prometheusRule.enabled` | alert rules                    | `false`                 |
| `terminationGracePeriodSeconds` | pod grace period        | `60`                    |
| `preStopSleepSeconds` | preStop sleep before SIGTERM, so the load balancer drains; the rest of the grace period is Zenith's own shutdown | `10` |

### Several replicas

Each pod has its own `/data`, so a file uploaded to one replica is missing in the others and lost with its pod. The chart
does not render with `replicaCount` or `autoscaling` above one unless one of these is set:

- `ZENITH_FILES_S3_BUCKET` in `env`: the recommended one, and what `values-prod.yaml` does (put your bucket there).
- `persistence.existingClaim` with a `ReadWriteMany` volume.
- `persistence.shared: true`, if the bucket is named in the Secret or your app keeps no files.

None of them shares the cells: with several replicas they need the `workerd` provider (`docs/users/11-celdas.md`).

### Network

The pods reach DNS, port 443 on the internet, the other replicas by gRPC, and what the values name:

- **MongoDB and Redis:** `networkPolicy.egress.mongodb.hosts` and `.redis.hosts`, by label or by CIDR.
- **Services of the cluster in `env`:** a URL such as `http://engine-auth.auth.svc:8470` opens that port of that namespace;
  `http://engine-auth:8470`, of the release's. The policy sees the pod's port: if the Service has another `targetPort`,
  write the rule yourself.
- **Vault:** with `vault.enabled`, or `networkPolicy.egress.vault`.
- **Anything else,** and any address that is only in a Secret: `networkPolicy.egress.extra`, raw rules.

### Secrets from Vault

With [Vault's injector](https://developer.hashicorp.com/vault/docs/platform/k8s/injector) in the cluster, the secrets skip the
Kubernetes Secret. Keep them in a KV v2 secret, one variable name per key, and say where it is:

```yaml
vault:
  enabled: true
  role: zenith                      # the Kubernetes role in Vault, allowed to read that secret
  secretPath: secret/data/zenith
envFrom: []                         # no zenith-secrets
```

- The pod reads them when it starts: after changing one, restart the pods (`kubectl rollout restart deployment/zenith`).
- Each key has to work as a variable name (`MONGO_URI`, not `mongo-uri`), or the container does not start.
- The injector also keeps a token renewed. With `VAULT_ADDR` (`https`) in `env`, Zenith uses it for Transit and for the key of
  `Zen-Internal-Token`.

## Environment variables

To run your own apps, put an `apps.config.ts` file and their Cloud Code in `extraConfig`: they are mounted in
`/etc/zenith`. Without it the image runs two demo apps, whose configuration (`zenith-backend/apps.config.ts`) reads these. Plain values go in `env`, secrets in the
`zenith-secrets` Secret (`envFrom`). `values.yaml` lists them commented out.

| Variable | Where | What it does |
| -------- | ----- | ------------ |
| `APP1_MASTER_KEY`, `APP2_MASTER_KEY` | secret | Master key of each app, 64 characters or more |
| `MONGO_URI`, `SCYLLA_URI` | secret | Database URIs. `MONGO_URI` is the server for every app: its path is ignored and each app uses the database named after its `appId` |
| `APP1_MONGO_URI`, `APP2_MONGO_URI` | secret | Optional: one app's URI, database in the path, instead of `MONGO_URI` |
| `FILE_SIGNING_KEY`, `AUDIT_SIGNING_KEY`, `WEBHOOK_SECRETS_KEY` | secret | Same value in every replica; without the first two each replica uses its own random key |
| `ZENITH_CHANNEL_SECRETS_KEY` | secret | Encrypts the credentials of mailboxes and calendars. Same value in every replica |
| `ENGINE_AUTH_ISSUER` | env | Turns engine-auth (users and sessions) on. Without it the user routes answer 503 |
| `ENGINE_AUTH_URL` | env | Where Zenith reaches engine-auth, if not the issuer URL |
| `ENGINE_AUTH_CLIENT_ID`, `ENGINE_AUTH_AUDIENCE` | env | Required when `ENGINE_AUTH_ISSUER` is set: without them the boot stops |
| `ENGINE_AUTH_PROVIDER` | env | Password provider for `/login`: `local` (default) or the id of an LDAP provider |
| `ENGINE_AUTH_SESSION_KEY` | secret | Seals the refresh tokens kept in `_Session`; same value in every replica. Required with `ENGINE_AUTH_ISSUER` |
| `APP1_SERVER_URL`, `APP2_SERVER_URL` | env | The public address of each app |
| `ZENITH_TRUSTED_PROXIES` | env | Comma-separated IPs or ranges (`10.0.8.0/24`) of the ingress controller. Only from them is `X-Forwarded-For` read; without it every client shares the controller's IP for rate limits |
| `ZENITH_INTERNAL_TOKEN_KEYSTORE` | env | `mongo` turns `Zen-Internal-Token` on in production without Vault, with its signing key in MongoDB. Without Vault and without it, network master access is off |
| `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY` | secret | Object storage credentials. In production, without them the S3 client has no credentials and storage fails when used |
| `ZENITH_FILES_S3_BUCKET`, `_ENDPOINT`, `_REGION`, `_PREFIX`, `_PATH_STYLE` | env | Keep the uploaded files in an S3 bucket instead of `/data/files`, which replicas do not share by default |
| `ZENITH_FILES_S3_ACCESS_KEY_ID`, `ZENITH_FILES_S3_SECRET_ACCESS_KEY` | secret | Credentials of that bucket. On AWS they may be missing: the pod's role is used |
| `RUSTFS_URI` | env | Object storage (S3) endpoint; without it, `http://localhost:8614` |

Each `ENGINE_AUTH_*` variable can be set per app with the `APP1_`/`APP2_` prefix (`APP2_ENGINE_AUTH_AUDIENCE`).

## Production deployment

```bash
# 1. Create namespace + secrets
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

# 2. In values-prod.yaml put your host, bucket, databases and role. Then install with it and the GHCR image pinned by digest (see Image)
helm install zenith k8s/helm/zenith \
  --namespace zenith \
  --values k8s/helm/zenith/values-prod.yaml \
  --set image.digest=sha256:<digest>
```

The image reads `APP1_MASTER_KEY` and `APP2_MASTER_KEY` (64 characters or more, `zenith-backend/apps.config.ts`)
and the database URIs from the environment. The secrets from Vault were tested on a kind
cluster with injector 1.8.0. `values-prod.yaml` was installed
on 2027-01-02 on a three-node kind cluster with ingress-nginx, cert-manager, Vault and Prometheus, with two replicas: an
update under traffic failed no request. It still has to run on a real cloud, with real traffic and the autoscaler working.

## Upgrading

```bash
helm upgrade zenith k8s/helm/zenith \
  --namespace zenith \
  --values k8s/helm/zenith/values-prod.yaml \
  --wait
```

## Uninstalling

```bash
helm uninstall zenith --namespace zenith
```

## Testing the chart

```bash
helm install zenith k8s/helm/zenith --dry-run --debug
helm install zenith k8s/helm/zenith --namespace zenith-test --create-namespace
helm test zenith --namespace zenith-test
```

## Chart structure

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
