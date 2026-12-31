---
description: "Lo que analiza el CI en cada ejecución, el SBOM y la firma y atestación de la imagen del servidor."
tipo: explicacion
---

# ¿Cómo se analizan, firman y atestiguan las imágenes?

El CI analiza secretos, código, flujos de trabajo, Dockerfile, configuración y dependencias en cada ejecución;
genera el SBOM de la imagen y la firma dos veces, con clave propia y sin clave (Sigstore). Todo funciona con el plan
gratuito de GitHub desde que el repositorio es público (2026-11-19).

## Qué hace el CI en cada ejecución

| Paso                                            | Herramienta                                                                                                                                                                                      | Falla el CI si…                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Secretos en todo el historial                   | gitleaks 8.30.1, con el repositorio montado de solo lectura                                                                                                                                      | aparece un secreto que no está en `.gitleaksignore`, donde cada falso positivo revisado figura por su huella |
| Análisis estático (SAST)                        | Semgrep OSS 1.188.0, reglas `p/default`, con el repositorio montado de solo lectura                                                                                                              | hay un hallazgo WARNING o ERROR                                                                              |
| Análisis semántico                              | CodeQL (`codeql.yml`, `javascript-typescript` sin compilación, consultas `security-extended`), en cada push y PR a `main` y cada lunes                                                           | — (los hallazgos van a las alertas de _code scanning_ del repositorio)                                       |
| Vulnerabilidades de la imagen                   | `aquasecurity/trivy-action` v0.36.0, que sin `version` usa su Trivy por defecto, v0.70.0                                                                                                         | hay una CRITICAL o HIGH con arreglo disponible                                                               |
| Vulnerabilidades de las imágenes de los paneles | Trivy 0.77.0 sobre las dos, en el trabajo `dashboard`                                                                                                                                            | hay una CRITICAL o HIGH con arreglo disponible                                                               |
| Inventario de componentes                       | syft vía `anchore/sbom-action` v0.24.4 (CycloneDX 1.7)                                                                                                                                           | — (se publica como artefacto)                                                                                |
| Firma del SBOM y del ID de la imagen            | cosign v3.1.6 (`cosign-installer` v4.1.4), con clave propia                                                                                                                                      | la firma no verifica con `zenith-backend/cosign.pub`                                                         |
| Provenance SLSA v1                              | `tools/supply-chain/slsa-provenance.sh` + `cosign attest-blob`                                                                                                                                   | la atestación no verifica                                                                                    |
| Publicación en el registro (desde `main`)       | Zot propio + `cosign sign`/`attest` sobre el digest                                                                                                                                              | la firma o la provenance no verifican                                                                        |
| Firma _keyless_ de la imagen (desde `main`)     | cosign con la identidad OIDC del workflow, en el log público Rekor                                                                                                                               | la firma no verifica con la identidad exacta de `ci.yml@refs/heads/main`                                     |
| Atestaciones de GitHub (desde `main`)           | `actions/attest` 4.2.2: provenance SLSA y SBOM CycloneDX sobre el digest                                                                                                                         | — (las verifica `gh attestation verify`)                                                                     |
| Imagen del motor en GHCR (por tag `zenith-v*`)  | `release.yml`, trabajo `ghcr`: Trivy, `docker push` a `ghcr.io/zuccadev-labs/zenith-backend:<versión>`, `cosign sign` _keyless_ y `actions/attest` sobre el digest                               | la versión del tag no es la de `deno.json`, la etiqueta ya existe en GHCR, o la firma no verifica            |
| Paquetes npm y JSR                              | `release.yml` por tag, OIDC sin tokens; npm con `npm ci --ignore-scripts`, `npm run build` explícito y `npm publish --provenance --ignore-scripts`; JSR con provenance del repositorio vinculado | la versión del tag no es la del manifiesto                                                                   |
| Vulnerabilidades de dependencias npm            | OSV-Scanner 2.7 (un `osv-scanner.toml` en la carpeta del paquete para las excepciones revisadas, con fecha de caducidad; hoy no hay ninguno)                                                     | hay una vulnerabilidad conocida                                                                              |
| Vulnerabilidades de dependencias Deno           | `deno audit` (OSV-Scanner no lee `deno.lock`)                                                                                                                                                    | hay una vulnerabilidad conocida                                                                              |
| Infraestructura como código                     | Trivy config 0.77 (`.trivyignore.yaml`) y Checkov 3.4.14 (`.checkov.yaml`, y sobre el chart renderizado)                                                                                         | un hallazgo HIGH/CRITICAL sin justificar                                                                     |
| Terraform                                       | `terraform fmt -check` y `terraform validate` (1.17.3) sobre `infra/terraform/envs/prod`, sin credenciales                                                                                       | el formato o la configuración no son válidos                                                                 |
| Imágenes fijadas por digest                     | `tools/supply-chain/image-pins.sh` sobre el Dockerfile y los workflows                                                                                                                           | una imagen está fijada solo por etiqueta                                                                     |
| Dockerfile                                      | hadolint 2.15                                                                                                                                                                                    | un aviso                                                                                                     |
| Workflows de GitHub Actions                     | zizmor 1.33.1 (medio y superior) y actionlint 1.7                                                                                                                                                | inyección de plantillas, credenciales persistidas, acciones sin fijar…                                       |
| Dependencias                                    | Dependabot (Deno, npm, Docker, Compose y Actions), con un día de espera (`cooldown`) antes de proponer una versión                                                                               | — (abre PR semanales)                                                                                        |

Todas las Actions de terceros están fijadas por SHA de commit, con la versión en un comentario; Dependabot las
actualiza.

Las imágenes de contenedor están fijadas por digest, con la etiqueta delante para leerlas (`imagen:etiqueta@sha256:…`,
el digest del índice multiarquitectura): las bases del Dockerfile (`denoland/deno`, `debian`) y todas las que el CI
ejecuta con `docker run` (MongoDB, SurrealDB, Vault, Helm, kubeconform, Checkov, promtool, gitleaks, Semgrep,
zizmor, actionlint, hadolint, Trivy, OSV-Scanner y Terraform). Una etiqueta que se mueve en el registro ya no cambia
lo que corre el CI. `tools/supply-chain/image-pins.sh` hace fallar el CI si alguna queda solo con etiqueta.

Dependabot actualiza las del Dockerfile (ecosistema `docker`), etiqueta y digest juntos. Las de `docker run` no
las ve ningún ecosistema de Dependabot, así que se suben a mano: `tools/supply-chain/image-pins.sh --latest` lista
las que tienen la etiqueta apuntando a otro digest, y `docker buildx imagetools inspect <imagen:etiqueta>` da el
digest nuevo.

Las dependencias tampoco entran el mismo día que se publican: los paquetes Deno tienen `minimumDependencyAge`, los
de npm un `.npmrc` con `min-release-age=1` y Dependabot el `cooldown` de un día.

## Activar la firma (una vez)

> Hecho el 2026-11-12: `zenith-backend/cosign.pub` está versionada y los secretos están en GitHub. La clave privada
> cifrada y su contraseña quedaron en `~/.config/zenith/cosign/` (0600) de la máquina que la generó: muévelas a un
> gestor de secretos. Para rotarla, repite estos pasos.

Esta firma usa **una clave propia** y no publica nada en el log de transparencia público de Sigstore. La elegí
cuando el repositorio era privado: la firma _keyless_ habría publicado en Rekor el nombre del repositorio y de su
workflow. Desde que es público, `ci.yml` firma además cada imagen de `main` sin clave, con registro en Rekor
([Verificar sin nuestra clave](#verificar-sin-nuestra-clave-keyless-y-atestaciones-de-github)).

```bash
cosign generate-key-pair        # pide una contraseña; crea cosign.key (privada) y cosign.pub (pública)
gh secret set COSIGN_PRIVATE_KEY -R zuccadev-labs/Zenith < cosign.key
gh secret set COSIGN_PASSWORD    -R zuccadev-labs/Zenith      # la contraseña de la clave
mv cosign.pub zenith-backend/cosign.pub && git add zenith-backend/cosign.pub   # se versiona la pública
shred -u cosign.key             # la privada solo vive en el secreto (o en tu gestor de secretos)
```

A partir de ahí, el job `image` firma `zenith-backend.cdx.json` (el SBOM) y `zenith-backend.image-id` (el ID de la
imagen construida), verifica las firmas con la clave pública del repo y publica todo como artefacto.

## Verificar una imagen

```bash
gh run download <run-id> -R zuccadev-labs/Zenith -n sbom-zenith-backend-<sha>
cosign verify-blob --key zenith-backend/cosign.pub --insecure-ignore-tlog=true \
  --bundle zenith-backend.image-id.sigstore.json zenith-backend.image-id
docker image inspect zenith-backend:<tag> --format '{{.Id}}'   # tiene que ser el ID firmado
```

`--insecure-ignore-tlog=true` es necesario porque la firma con clave propia no se publica en el log de
transparencia; la confianza la da la clave pública versionada. Una modificación de un solo byte en lo firmado hace fallar la
verificación; lo probé en local.

## Verificar la provenance y la imagen del registro

```bash
cosign verify-blob-attestation --key zenith-backend/cosign.pub --insecure-ignore-tlog=true --type slsaprovenance1 \
  --bundle zenith-backend.image-id.provenance.sigstore.json zenith-backend.image-id
cosign verify --key zenith-backend/cosign.pub --insecure-ignore-tlog=true <registro>/zenith/zenith-backend@sha256:…
cosign verify-attestation --key zenith-backend/cosign.pub --insecure-ignore-tlog=true --type slsaprovenance1 \
  <registro>/zenith/zenith-backend@sha256:…
```

La provenance dice qué se construyó (repositorio y commit), cómo (workflow, ejecución, evento) y a partir de qué
(los digests de las imágenes base del Dockerfile). Es el mismo predicado SLSA que generan las atestaciones de GitHub,
firmado con nuestra clave en lugar de la de GitHub.

## Verificar sin nuestra clave (keyless y atestaciones de GitHub)

Desde que el repositorio es público, cada imagen de `main` lleva además una firma _keyless_ registrada en Rekor y
las atestaciones de GitHub. Las dos se verifican solo con la identidad del workflow:

```bash
cosign verify <registro>/zenith/zenith-backend@sha256:… \
  --certificate-identity https://github.com/zuccadev-labs/Zenith/.github/workflows/ci.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://<registro>/zenith/zenith-backend@sha256:… -R zuccadev-labs/Zenith
gh attestation verify oci://<registro>/zenith/zenith-backend@sha256:… -R zuccadev-labs/Zenith \
  --predicate-type https://cyclonedx.org/bom
```

La firma con clave propia se mantiene: sirve sin conexión y sin depender de Sigstore.

## La imagen de cada versión en GHCR

Cuando empujo una etiqueta `zenith-v<versión>`, `release.yml` construye la imagen, la analiza con Trivy y la sube a
`ghcr.io/zuccadev-labs/zenith-backend:<versión>` con el `GITHUB_TOKEN` del workflow (`packages: write` solo en ese
trabajo). La firma sin clave y la atestación de procedencia de GitHub quedan sobre el digest. Es la imagen a la que
apunta el chart de Helm por defecto: `appVersion` de `Chart.yaml` es la versión del motor, y el trabajo avisa si no
coinciden. La etiqueta de GHCR se puede sobrescribir, así que el trabajo no vuelve a subir una versión que ya existe.
El mismo workflow publica los paquetes de JSR y npm ([Publicar Zenith](../package/README.md)).

El paquete de GHCR es público: `values-prod.yaml` no necesita `imagePullSecrets`. Se verifica así:

```bash
cosign verify ghcr.io/zuccadev-labs/zenith-backend@sha256:… \
  --certificate-identity-regexp '^https://github.com/zuccadev-labs/Zenith/.github/workflows/release.yml@refs/heads/main' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/zuccadev-labs/zenith-backend@sha256:… -R zuccadev-labs/Zenith
```

## La imagen por dentro

- **Base de ejecución:** `debian:13-slim`. distroless no sirve porque `@node-rs/argon2` busca `/usr/bin/ldd` para
  elegir el binario de glibc.
- **Sistema de archivos de solo lectura:** hay que montar `/data` con escritura y `/tmp` con escritura y `exec`;
  ahí se extraen y se cargan los addons nativos.
- **URI de los servicios:** `apps.config.ts` las lee del entorno y no trae ninguna dirección fija. En producción
  (`ZENITH_MODE=production`, el valor de la imagen), sin `MONGO_URI` el arranque se detiene con un mensaje que la
  nombra; en desarrollo usa `mongodb://localhost:27017`. `SCYLLA_URI`, `RUSTFS_URI` y `REDIS_URI` son opcionales:
  sin `SCYLLA_URI` ninguna app conecta con ScyllaDB, y sin `RUSTFS_URI` el almacenamiento de objetos apunta a un
  RustFS local. Antes traía por defecto las IP del laboratorio, y la imagen intentaba conectar con ellas.

## Lo que GitHub cobra y cómo se cubre gratis

La tabla describe el repositorio cuando era privado, y explica por qué existen Zot, la firma con clave propia y
`tools/ship.sh`. Desde que es público (2026-11-19), CodeQL, las atestaciones de GitHub, la firma _keyless_ y los
rulesets (`main` sin force-push ni borrado) ya están activos.

| De pago en un repo privado             | Alternativa libre en uso                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CodeQL (licencia: solo código abierto) | Semgrep OSS, Trivy, Checkov, hadolint, zizmor, actionlint, OSV-Scanner, `deno audit`. Con el repositorio público, CodeQL ya corre (`codeql.yml`)                                            |
| Atestaciones de GitHub (Enterprise)    | Provenance SLSA v1 firmada con cosign y clave propia, sin log público                                                                                                                       |
| Registro con espacio (GHCR: 500 MB)    | Zot propio ([Registro de imágenes](./06-registro-de-imagenes.md)). La imagen comprimida pesa ~97 MB. Con el repositorio público, las versiones del motor también van a GHCR (`release.yml`) |
| Protección de ramas / rulesets         | `.githooks/pre-push` + `tools/ship.sh` (push → CI de ese commit → veredicto)                                                                                                                |
| CI en cada push                        | `tools/ship.sh` lanza el CI del commit empujado y espera su resultado                                                                                                                       |
