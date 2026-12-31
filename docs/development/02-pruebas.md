---
description: "Los niveles de prueba de Zenith, cómo ejecutarlos en local contra servicios reales y qué cubre el CI."
tipo: guia
---

# ¿Cómo se prueba Zenith y qué cubre el CI?

Por niveles, de las unitarias al chart desplegado en un Kubernetes real. Para mí una funcionalidad no está terminada
hasta que pasa contra servicios reales, no solo en pruebas unitarias; este documento es la receta.

## Qué ejecuta el CI

| Trabajo de `.github/workflows/ci.yml` | Qué hace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine`                              | Formato, lint, tipos y pruebas unitarias del motor con `deno.lock` congelado; publicación simulada en JSR                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `integration`                         | Integración contra MongoDB 9.0.8 (standalone y replica set), SurrealDB 4, Vault 2 con TLS, y Dovecot, Mailpit y Radicale; también la prueba de carga                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `services`                            | Las pruebas de integración que piden Redis (también con TLS), Kafka, ScyllaDB, OpenSearch, Qdrant, SurrealDB o EMQX                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `e2e-engine-auth`                     | Punta a punta con engine-auth real: lo descarga de `registry.zucca.dev` con oras y una cuenta de solo lectura (`REGISTRY_READ_USER`, `REGISTRY_READ_PASSWORD`), y antes de ejecutar nada comprueba el digest del manifiesto y el sha256 del binario y de cada biblioteca, fijados con la versión en el bloque `env` de `ci.yml`. En los pull requests de forks y de Dependabot, sin secretos, se omite con un aviso; en `main` y en los del propio repositorio, sin ellos falla. También el laboratorio completo y el cifrado de campos con engine-vault y los avisos con engine-push |
| `cli`                                 | Formato, tipos y pruebas del CLI, `zen init` y `zen dev` de punta a punta, publicación simulada y `tools/docs-coverage.ts` y `tools/ci-tests.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `sdk`                                 | `npm ci`, tipos y pruebas (`npm test`) del SDK de cliente; las pruebas de `create-zenith`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `postgresql`                          | El motor sobre PostgreSQL con FerretDB                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `dashboard`                           | Los dos paneles: servidor, interfaz, imagen con su escaneo y, en el de desarrollo, un navegador contra un Zenith real. El del negocio va en `e2e-engine-auth`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `image`                               | Build de la imagen, Trivy, SBOM, firma y publicación en el registro propio                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `chart`                               | Helm lint y render, kubeconform, promtool sobre las alertas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `terraform`                           | `terraform fmt -check` y `validate` del módulo de AWS (a través de `envs/prod`), sin credenciales                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `security`                            | gitleaks sobre todo el historial, Semgrep, zizmor, actionlint, hadolint, Trivy config, Checkov y OSV-Scanner                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Sin su servicio, una prueba se omite y el CI sigue en verde. Por eso `tools/ci-tests.ts` falla si un fichero de pruebas no corre en ningún
trabajo, o si al trabajo que lo corre le falta una variable que pide. Lo que queda fuera a propósito está en su lista `OUT`, con el
motivo: una cuenta de Stripe, los CAPTCHA contra Cloudflare, hCaptcha y Google y los cinco minutos del barrido de engine-auth.

Aparte, `.github/workflows/codeql.yml` pasa CodeQL (`javascript-typescript`) por el TypeScript del monorepo en cada
pull request, en cada push a `main` y cada lunes.

## Niveles

| Nivel         | Qué prueba                                                                                                                                                                                                               | Dónde                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| Unitarias     | Módulos aislados, con dobles (`tests/unit/_fake_db.ts`)                                                                                                                                                                  | Local y CI                                          |
| Integración   | Adaptadores contra MongoDB 9.0.8 (standalone y replica set), SurrealDB y Vault                                                                                                                                           | Local y CI                                          |
| Punta a punta | `createZenithApp` con MongoDB y engine-auth reales, peticiones HTTP y comprobación en la base (`tests/integration/pieces-e2e.test.ts`, `boot.test.ts`, `engine-auth.test.ts`, `classes.test.ts`, `realtime-e2e.test.ts`) | Local, y CI con la versión de `ENGINE_AUTH_VERSION` |
| Imagen        | Build, escaneo de Trivy y arranque del contenedor con MongoDB y ScyllaDB                                                                                                                                                 | CI (build y Trivy) y local (arranque)               |

Dos pruebas unitarias cubren motores de zutool sin el motor real:

- `tests/unit/engine-auth-facade.test.ts` prueba la fachada de engine-auth (`src/traits/auth/engine-auth.ts`) con
  `fetch` y la feature de zutool inyectados: nombres de campo en el registro, refrescos fallidos que no deben cerrar
  la sesión y la espera tras un fallo al pedir el JWKS. Son los caminos de error que la prueba punta a punta no puede
  forzar.
- `tests/unit/engine-push.test.ts` prueba el cliente de engine-push con dobles; su prueba contra el daemon real
  corre si `ENGINE_PUSH_BIN` apunta al binario de engine-push, como en el trabajo `e2e-engine-auth`.

### Celdas

```bash
cd zenith-backend && TMPDIR=$HOME/.cache/zutool-tmp deno test -A --no-check --unstable-kv tests/unit/cells-*.test.ts
```

| Suite            | Qué cubre                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| `cells-local`    | Ids, puerta de entrada, `blockConcurrencyWhile`, hibernación, alarmas, almacenamiento, SQL, transacciones y límites |
| `cells-bindings` | KV, Queue, `Zen.Cells` y las rutas de administración                                                                |
| `cells-agents`   | Agentes sobre celdas                                                                                                |
| `cells-grants`   | Credenciales de vuelta, identidad de cada evento y de las alarmas, valores que cruzan y `cells.grants`              |
| `cells-workerd`  | Proyecto generado, router, cliente HTTP, comprobaciones del arranque y una configuración que aún nombra celld       |

`tests/integration/cells-workerd.test.ts` corre el workerd real y se omite, con un aviso, si falta lo que necesita:

| Variable                                         | Qué es                                                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `WORKERD_BIN`                                    | El ejecutable de workerd ([cómo se instala](../users/11-celdas.md#proveedor-workerd-experimental)). Sin él se omite todo |
| `ZENITH_TEST_WORKERD_BUCKET` y las `AWS_*` suyas | `s3://NOMBRE[/PREFIJO]` para la prueba de dos nodos, que tarda medio minuto y deja sus objetos en el bucket              |

`tests/integration/cells-parity.test.ts` corre las mismas celdas y las mismas comprobaciones en los dos proveedores, con
MongoDB (`ZENITH_TEST_MONGO`) y dos réplicas de la app que se turnan para contestar a workerd. Sin `WORKERD_BIN` corre
solo la mitad de `local`. Su última prueba escribe lo que cuesta cada llamada.

## Todo en local

```bash
# Servicios
docker run -d --rm --name zenith-it-mongo   -p 127.0.0.1:27999:27017 --memory 2g mongo:9.0.8
docker run -d --rm --name zenith-it-mongors -p 127.0.0.1:28000:27017 --memory 2g mongo:9.0.8 --replSet rs0 --bind_ip_all
docker exec zenith-it-mongors mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})'

# engine-auth y sus bibliotecas: la versión firmada de registry.zucca.dev, instalada en un directorio temporal (la
# misma que usa el CI, ENGINE_AUTH_VERSION en .github/workflows/ci.yml):
#   SYNCBIN_HOME=$TMPDIR/sb SYNCBIN_ENGINES_DIR=$TMPDIR/engines syncbin engine install engine-auth \
#     --from registry.zucca.dev/engines/engine-auth:0.6.8 --require-signature
#   (con ~/.syncbin/trusted-keys copiado en $SYNCBIN_HOME; luego
#   ENGINE_AUTH_BIN=$TMPDIR/engines/engine-auth/bin/engine-auth ZUTOOL_LIB_DIR=$TMPDIR/engines/engine-auth/features)
# Las pruebas de las sesiones (0.1.13), de los nombres de usuario (0.1.14), del modo de gracia (0.1.16), de las
# cuentas anónimas rechazadas (0.1.17 a 0.2.2), de engine/status (0.2.0) y de los proveedores y las llaves de
# acceso (0.2.3, `tests/integration/engine-auth-identities.test.ts`; el `access_token` con `tokenCheck`, 0.3.1) y de
# la sesión por cookie (0.4.0, `tests/integration/device-cookie-e2e.test.ts`) se omiten con una versión anterior.
# De la 0.2.0 a la 0.2.3 traen libzutool_auth_core.so y la fachada libzutool_auth.so; desde la 0.3.0 ya no traen la fachada
# (Zenith verifica solo con auth_core). El laboratorio copia a engine-auth todas las libzutool_auth*.so y libzutool_sign.so (0.4.0) de ZUTOOL_LIB_DIR, o de
# ENGINE_AUTH_LIB_DIR si existe. Para probar a Zenith solo con la fachada (con una 0.2.x): ZUTOOL_LIB_DIR en una copia
# sin libzutool_auth_core.so y ENGINE_AUTH_LIB_DIR en la carpeta completa (engine-auth 0.2.0 necesita auth_core). ENGINE_AUTH_PURGE_WAIT=1 añade la que espera el barrido de engine-auth (unos 5 minutos).
export ENGINE_AUTH_BIN=$TMPDIR/engines/engine-auth/bin/engine-auth ZUTOOL_LIB_DIR=$TMPDIR/engines/engine-auth/features
export ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
export ZENITH_TEST_MONGO_URI="mongodb://127.0.0.1:27999/?directConnection=true"
export MONGO_TEST_URI="mongodb://127.0.0.1:28000/?replicaSet=rs0&directConnection=true"
export TMPDIR=$HOME/.cache/zenith-tests-tmp   # si /tmp es pequeño: las pruebas escriben bases y binarios

cd zenith-backend
deno lint src/ && deno check --frozen src/mod.ts
systemd-run --user --scope -p MemoryMax=6G -E TMPDIR -E ENGINE_AUTH_BIN -E ZUTOOL_LIB_DIR -E ZENITH_TEST_MONGO \
  -E ZENITH_TEST_MONGO_URI -E MONGO_TEST_URI \
  deno test --allow-all --no-check --unstable-kv --frozen --ignore=tests/integration/engine.test.ts tests/
```

SurrealDB y Vault (con TLS, como exige el cliente):

```bash
docker run -d --rm --name zenith-it-surreal -p 127.0.0.1:28800:8000 surrealdb/surrealdb:v4.0.1 start --user root --pass root memory
docker run -d --rm --name zenith-it-vault -p 127.0.0.1:28200:8200 --cap-add IPC_LOCK -e VAULT_DEV_ROOT_TOKEN_ID=root \
  hashicorp/vault:2.2.2 server -dev -dev-tls -dev-listen-address=0.0.0.0:8200 -dev-tls-san=127.0.0.1
docker exec zenith-it-vault sh -c 'cat /tmp/vault-tls*/vault-ca.pem' > $TMPDIR/vault-ca.pem
export ZENITH_TEST_SURREAL_URL=http://127.0.0.1:28800 VAULT_TEST_ADDR=https://127.0.0.1:28200 VAULT_TEST_TOKEN=root
export DENO_CERT=$TMPDIR/vault-ca.pem
```

RustFS para los archivos en un bucket (`tests/integration/files-s3.test.ts`; vale cualquier otro servidor S3):

```bash
export ZENITH_TEST_S3_ACCESS_KEY_ID=zenithlab ZENITH_TEST_S3_SECRET_ACCESS_KEY=$(openssl rand -hex 16)
docker run -d --rm --name zenith-it-s3 -p 127.0.0.1:29001:9000 --memory 1g -e "RUSTFS_VOLUMES=/data/rustfs{0..3}" \
  -e RUSTFS_UNSAFE_BYPASS_DISK_CHECK=true -e RUSTFS_ADDRESS=0.0.0.0:9000 \
  -e RUSTFS_ACCESS_KEY=$ZENITH_TEST_S3_ACCESS_KEY_ID -e RUSTFS_SECRET_KEY=$ZENITH_TEST_S3_SECRET_ACCESS_KEY \
  rustfs/rustfs:1.1.0
export ZENITH_TEST_S3_URL=http://127.0.0.1:29001
```

Redis para la pieza `cache` (`tests/integration/cache-redis.test.ts`), en claro y con TLS; los certificados salen de
openssl, con una CA de prueba y un certificado para `localhost` firmado por ella en `$TMPDIR/redis-tls`:

```bash
docker run -d --rm --name zenith-it-redis -p 127.0.0.1:26391:6379 -p 127.0.0.1:26392:6380 \
  -v $TMPDIR/redis-tls:/tls:ro \
  redis@sha256:6b645a37f49b0546582468706b32e71a8b7fbb5ba4583d0f9e27a8004716b738 \
  redis-server --requirepass $REDISPW --tls-port 6380 --tls-cert-file /tls/redis.pem \
  --tls-key-file /tls/redis.key --tls-ca-cert-file /tls/ca.pem --tls-auth-clients no
export ZENITH_TEST_REDIS="redis://:$REDISPW@127.0.0.1:26391" \
  ZENITH_TEST_REDIS_TLS="rediss://:$REDISPW@localhost:26392" ZENITH_TEST_REDIS_CA=$TMPDIR/redis-tls/ca.pem
```

La imagen es `redis:7` fijada por digest. Con `ZENITH_TEST_MONGO`, la misma prueba arranca una app con `cacheURI` y
comprueba que `/ready` mira la caché. No la he pasado contra LuxDB: el laboratorio usa LuxDB como `REDIS_URI`, y la
caché usa `SCAN`, `SADD`, `SMEMBERS`, `PTTL`, `PEXPIRE` y `SET … PX`, que LuxDB tendría que soportar.

Dovecot (IMAP), Mailpit (SMTP) y Radicale (CalDAV), con TLS de una CA de prueba, para `tests/integration/mail-real.test.ts` y
`calendar-real.test.ts`. El mismo guion los arranca en el CI:

```bash
tools/mail-lab.sh up $TMPDIR/mail-lab && source $TMPDIR/mail-lab/env
cat $TMPDIR/mail-lab/ca.pem >> $TMPDIR/vault-ca.pem      # DENO_CERT, con la de Vault; sin Vault, DENO_CERT=$TMPDIR/mail-lab/ca.pem
tools/mail-lab.sh down                                   # al terminar
```

Sin un servicio, sus pruebas se omiten (`ignored`) en lugar de fallar. Con todos levantados no se omite ninguna.
La primera ejecución contra SurrealDB 4 (la versión del laboratorio) encontró que el adaptador estaba escrito para
2.x: no creaba el namespace ni la base, usaba `type::thing` (ahora `type::record`) y fallaba al leer una tabla aún
vacía.

## El laboratorio completo, en local

`tests/integration/engine.test.ts` arranca Zenith con todos los servicios del laboratorio, con las mismas imágenes
que `lab-infra/docker/docker-compose.yml`. Todo sale del entorno, sin direcciones por defecto: `ZENITH_MASTER_KEY`,
`MONGO_URI`, `SCYLLA_URI`, `RUSTFS_URI`, `REDIS_URI`, `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`, y el binario y la
biblioteca de engine-auth; si falta cualquiera, sus 20 pruebas se omiten.

```bash
docker run -d --rm --name zenith-it-scylla -p 127.0.0.1:29042:9042 --memory 3g scylladb/scylla:2026.4.0 \
  --smp 1 --memory 1G --overprovisioned 1 --developer-mode 1
docker run -d --rm --name zenith-it-lux -p 127.0.0.1:29079:6379 -e LUX_BIND_HOST=0.0.0.0 -e LUX_PASSWORD=$LUXPW \
  ghcr.io/lux-db/lux:0.37.1
docker run -d --rm --name zenith-it-rustfs -p 127.0.0.1:29000:9000 -e "RUSTFS_VOLUMES=/data/rustfs{0..3}" \
  -e RUSTFS_UNSAFE_BYPASS_DISK_CHECK=true -e RUSTFS_ADDRESS=0.0.0.0:9000 -e RUSTFS_ACCESS_KEY=zenithlab \
  -e RUSTFS_SECRET_KEY=$RSK rustfs/rustfs:1.0.7
export ZENITH_MASTER_KEY=$(openssl rand -hex 40) MONGO_URI="mongodb://127.0.0.1:27999/lab?directConnection=true" \
  SCYLLA_URI=127.0.0.1:29042 RUSTFS_URI=http://127.0.0.1:29000 RUSTFS_ACCESS_KEY=zenithlab RUSTFS_SECRET_KEY=$RSK \
  REDIS_URI="redis://:$LUXPW@127.0.0.1:29079"
```

## Carga y fallos

`tests/integration/stress.test.ts` (con `ZENITH_STRESS=1`, el replica set y `ZENITH_STRESS_MONGO_CONTAINER`):

- **Cola:** 3 instancias procesan 600 trabajos sobre el mismo MongoDB. El 10 % falla una vez y MongoDB se pausa
  3 s en mitad de la ejecución.
- **Webhooks:** 300 mensajes, con un receptor que rechaza el 20 %.
- **Lo que comprueba:** cada trabajo se ejecuta y cada mensaje se acepta **exactamente una vez**.

Quitando la concesión de la condición de reclamo (`core/outbox.ts`), la prueba falla con duplicados reales.
Durante la pausa el driver de MongoDB espera en lugar de fallar, y el trabajo continúa al reanudarse.

La carga con k6 y la prueba del chart en un clúster con kind están en
[¿Qué se ha medido del rendimiento?](./09-rendimiento.md).

## La imagen, de verdad

```bash
docker build -t zenith-backend:local zenith-backend/
tools/image-smoke.sh zenith-backend:local   # la arranca como el chart; el CI hace lo mismo
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.77.0 image \
  --severity CRITICAL,HIGH --ignore-unfixed --exit-code 1 zenith-backend:local
docker run -d --rm --name zenith-it-scylla -p 127.0.0.1:29042:9042 --memory 3g scylladb/scylla:2026.4.0 \
  --smp 1 --memory 1G --overprovisioned 1 --developer-mode 1
docker run -d --name zenith-smoke --network host --read-only --tmpfs /tmp:exec -v zenith-smoke-data:/data \
  -e APP1_MASTER_KEY=$(openssl rand -hex 40) -e APP2_MASTER_KEY=$(openssl rand -hex 40) \
  -e MONGO_URI="mongodb://127.0.0.1:27999/smoke?directConnection=true" -e SCYLLA_URI=127.0.0.1:29042 \
  -e WEBHOOK_SECRETS_KEY=$(openssl rand -hex 32) zenith-backend:local
curl http://127.0.0.1:1409/parse/health
```

El arranque con el sistema de archivos de solo lectura encontró tres fallos que las pruebas no veían: el binario no
incluía `apps.config.ts` (import dinámico que `deno compile` no sigue), y los archivos y las celdas se escribían en
`/app`, donde el usuario `zenith` no puede escribir.

## Las tareas de `zenith-backend/deno.json`

Arrancan el servidor multi-app del monorepo (`src/mod.ts` con `apps.config.ts`), el mismo que la imagen; un
proyecto propio arranca con `zen dev` y `zen compile`.

| Tarea                               | Qué hace                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `deno task dev`                     | `src/mod.ts --mode=development` con `--watch`                                                                  |
| `deno task start`                   | `src/mod.ts --mode=production`                                                                                 |
| `deno task compile` (alias `build`) | El binario de la imagen, con las mismas opciones que el `Dockerfile`, en `bin/zenith-server`                   |
| `deno task lab:up`, `lab:down`      | `docker compose` sobre `lab-infra/docker/docker-compose.yml`                                                   |
| `deno task verify`                  | `deno lint src/`, `deno check` de `src/` y todas las pruebas (las que necesitan servicios se omiten sin ellos) |

`apps.config.ts` necesita `APP1_MASTER_KEY` y `APP2_MASTER_KEY` (64 caracteres o más), `MONGO_URI` y
`SCYLLA_URI`. `MONGO_URI` es el servidor de las dos apps: cada una usa la base con el nombre de su `appId`.
`APP1_MONGO_URI` o `APP2_MONGO_URI` dan a una app su propia URI, con la base en la ruta.

Hasta el 2026-12-01, `dev`, `compile` y `build` pasaban por `scripts/zen.ts`, un `zen` antiguo con otras opciones
y el puerto 3000; lo quité porque el CLI de verdad es `zenith-cli`. `lab:up` y `lab:down` apuntaban a un
`docker-compose.yml` que no existe y `verify` llamaba a `coverage:check`, que tampoco.

## Lockfiles

`deno.lock` (motor y CLI) y `package-lock.json` (SDK) están versionados, y el CI usa `--frozen` / `npm ci`. Si
cambias dependencias, actualiza el lock en el mismo commit (`deno install`, `npm install`).

## El chart, en un Kubernetes real (kind + Calico)

Validar el chart (helm lint, kubeconform, Checkov) no basta: hay que desplegarlo. La red por defecto de kind
(kindnet) **no aplica NetworkPolicies**, así que el clúster de prueba usa Calico.

```bash
cat > kind-calico.yaml <<'K'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
networking: { disableDefaultCNI: true, podSubnet: 10.244.0.0/16 }
K
kind create cluster --name zenith-chart --config kind-calico.yaml
gh api -H "Accept: application/vnd.github.raw" "repos/projectcalico/calico/contents/manifests/calico.yaml?ref=v3.33.0" > calico.yaml
docker cp calico.yaml zenith-chart-control-plane:/calico.yaml
docker exec zenith-chart-control-plane kubectl apply -f /calico.yaml
kind load docker-image zenith-backend:local --name zenith-chart
# MongoDB y ScyllaDB en la red "kind" (Scylla debe arrancar ya en ella: escucha en su IP de arranque)
# secreto zenith-secrets con APP1/APP2_MASTER_KEY, WEBHOOK_SECRETS_KEY, MONGO_URI, SCYLLA_URI
helm install zenith k8s/helm/zenith -n zenith --set image.repository=zenith-backend --set image.tag=local \
  --set image.pullPolicy=Never --set autoscaling.enabled=false --set replicaCount=1 -f np-test.yaml
helm test zenith -n zenith
```

Se comprueba:

- **el pod llega a Ready**, con las sondas de vida y arranque en `/health` y la de disponibilidad en `/ready`;
- **pasa `helm test`;**
- **la NetworkPolicy se aplica** (pod con las etiquetas de Zenith frente a pod sin ellas):
  - salida: solo DNS, las bases de datos declaradas y HTTPS;
  - entrada: el propio namespace llega a todo, `monitoring` solo a 9090 y el resto a nada.

La primera vez (2026-11-11) destapó fallos que ninguna validación estática veía:

- **El pod no arrancaba.** La app escuchaba siempre en 1337 aunque el chart dijera otro puerto (producción usaba
  8080), y `/health` fuera de un montaje daba 404, así que las sondas nunca pasaban.
- **Las rutas de escritura.** Raíz de solo lectura sin volúmenes para `/data` ni `/tmp`, y UID 1000 frente al 10001
  dueño de `/data` en la imagen.
- **La NetworkPolicy solo permitía MongoDB como pod del mismo namespace**, así que una base de datos gestionada era
  inalcanzable, y no había forma de declarar ScyllaDB o Redis.
- **`helm test` fallaba siempre:** su pod llevaba las etiquetas selectoras de Zenith, era endpoint del Service y
  quedaba bajo la política de Zenith.

## Pruebas de lo que describe la guía de uso

Las páginas de uso no nombran pruebas; estas son las que fijan lo que cuentan:

| Tema                                     | Pruebas                                                                                                                                                                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Facturación: medición y cuotas           | `tests/unit/billing-metering.test.ts` (base en memoria); `tests/integration/billing-metering-mongo.test.ts`, cuatro réplicas contra MongoDB                                                                                                        |
| Facturación: cliente y webhook de Stripe | `tests/unit/billing-stripe.test.ts`, con un `fetch` simulado y firmas calculadas con WebCrypto                                                                                                                                                     |
| Suscripciones y posts premium            | `tests/unit/blogforum-entitlement.test.ts`                                                                                                                                                                                                         |
| Tienda                                   | `tests/unit/ecommerce-plugin.test.ts`, `tests/unit/ecommerce-migrations.test.ts`; `tests/integration/ecommerce-adapters.test.ts` (MongoDB y, si está, SurrealDB)                                                                                   |
| Órdenes del ERP en `ErpOrder`            | `tests/unit/erp-migrations.test.ts`; `tests/integration/billing-metering-mongo.test.ts`                                                                                                                                                            |
| Registros de negocio con ACL             | `tests/unit/owned-records-migration.test.ts`; `tests/integration/business-owned-records.test.ts`                                                                                                                                                   |
| LiveQuery entre réplicas                 | `tests/integration/realtime-e2e.test.ts`                                                                                                                                                                                                           |
| Varias bases de datos                    | `tests/unit/class-databases.test.ts`; `tests/integration/class-databases-mongo.test.ts`, tres bases de MongoDB                                                                                                                                     |
| ScyllaDB                                 | `tests/unit/scylla-adapter.test.ts`, con un cliente de Cassandra simulado; `tests/integration/scylla-adapter.test.ts`, contra un nodo (`ZENITH_TEST_SCYLLA`); `tests/integration/scylla-order-parity-mongo.test.ts`, su orden contra el de MongoDB |

## Lo que no he comprobado

- **Terraform contra AWS:** el CI pasa `fmt` y `validate` sin credenciales; nunca he ejecutado `terraform plan` ni
  `apply` en una cuenta, tampoco tras pasar al proveedor AWS 6 y a los módulos nuevos (`eks` 21, `iam` 6).
- **El chart con tráfico de producción:** el 2026-12-24 corrió en un clúster gestionado de DigitalOcean con dos réplicas,
  en un solo nodo, con MongoDB y Valkey gestionados. Reiniciar el despliegue y matar un pod mientras llegaban 127
  peticiones no perdió ninguna. No se ha probado en EKS, con varios nodos ni con carga alta.
- **ScyllaDB en clúster:** se prueba contra un nodo ([ScyllaDB como base de datos](./01-piezas-por-dentro.md#scylladb-como-base-de-datos),
  [Lo que falta](./10-lo-que-falta.md#probar-contra-servicios-reales)).
