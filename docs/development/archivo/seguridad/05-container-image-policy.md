---
description: "Política de seguridad de imágenes de contenedor (firma, SBOM, escaneo, SLSA) que planeé para el servicio alojado de Zenith, que nunca existió."
tipo: referencia
estado: histórica
fecha: 2026-06-06
---

# Política de seguridad de las imágenes de contenedor

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Iba a aplicarse desde el 2026-06-06 a todas las imágenes de Zenith que se desplegaran en producción. La cadena de
abajo (ArgoCD, Kyverno, Falco, Dependency-Track) es la de una plataforma que no se montó; las casillas marcadas de la
sección SLSA son lo que el plan daba por cumplido, no algo que yo haya verificado.

## 1. Cadena de construcción

| Etapa                       | Herramienta                | Qué se firma o se atestigua                     |
| --------------------------- | -------------------------- | ----------------------------------------------- |
| Código fuente               | git + commits firmados     | identidad de autor y committer, firmada con GPG |
| Build de CI                 | GitHub Actions / GitLab CI | procedencia SLSA L3 (in-toto)                   |
| Build de la imagen          | BuildKit + cosign          | firma de la imagen (keyless, Fulcio + Rekor)    |
| Escaneo de vulnerabilidades | Trivy + Grype              | SBOM (SPDX 2.3) + informe de CVE                |
| Registro de imágenes        | GHCR / ECR                 | firma + SBOM guardados junto a la imagen        |
| Despliegue                  | ArgoCD + Kyverno           | firma + SBOM verificados al descargar           |
| Ejecución                   | Falco + eBPF               | vigilancia de syscalls y de red                 |

## 2. Imagen base

La imagen de producción usaría **distroless** (`gcr.io/distroless/*` de Google):

- Sin shell, sin gestor de paquetes, sin binarios setuid.
- Solo la aplicación y sus dependencias de ejecución.
- Menos superficie de ataque que `debian:slim` (el plan hablaba de un 95 % menos, sin decir cómo se midió).

**Imagen de producción:**

```dockerfile
FROM gcr.io/distroless/cc-debian12:nonroot AS runtime
COPY --from=build /app/zenith /usr/local/bin/zenith
COPY --from=build /app/dist /app/dist
USER 65532:65532
EXPOSE 8080 50051 9090
ENTRYPOINT ["/usr/local/bin/zenith"]
```

## 3. SBOM (lista de materiales del software)

Cada imagen publicada llevaría un **SBOM SPDX 2.3** generado con `syft`:

```bash
syft packages docker.io/zuccadev-labs/zenith-backend:v1.0.0 \
  --output spdx-json \
  --output-file /tmp/sbom.spdx.json
```

El SBOM:

- Se adjunta a la imagen como artefacto OCI.
- Se publica en la release de GitHub.
- Lo vigila **Dependency-Track** de forma continua en busca de CVE nuevos.
- Se entrega a clientes bajo NDA para auditorías de cumplimiento.

## 4. Escaneo de vulnerabilidades

### 4.1 En el build (CI)

- **Trivy** bloquea cualquier imagen con un CVE `CRITICAL`.
- **Grype** contrasta con el feed de Anchore.
- **OSV-Scanner** cubre las vulnerabilidades propias de cada lenguaje.

### 4.2 En el registro (continuo)

- Trivy + Grype vuelven a escanear en cada push de imagen.
- Escaneo nativo de ECR / GHCR (Amazon Inspector / GitHub Advanced Security).
- Alerta en Slack ante cualquier CVE nuevo CRITICAL o HIGH.

### 4.3 En ejecución (defensa en profundidad)

- **Falco** detecta syscalls anómalas (por ejemplo, `execve` de binarios inesperados).
- **eBPF** vigila el tráfico de salida y el DNS.
- **Kyverno** bloquea pods que montan rutas sensibles o se ejecutan como root.

## 5. Firma de imágenes (cosign + Sigstore)

```bash
# Sign with keyless OIDC (Fulcio) + Rekor transparency log
cosign sign --yes \
  ghcr.io/zuccadev-labs/zenith-backend@sha256:abc123...
```

- **Clave pública:** `https://zenith.io/cosign.pub`
- **Registro de transparencia:** Rekor (`https://rekor.sigstore.dev`)
- **Verificación:** la harían ArgoCD + Kyverno en cada descarga.

## 6. SLSA nivel 3

El objetivo era **SLSA L3** para todas las imágenes de producción:

- [x] Fuente: commits firmados, revisión por dos personas en main.
- [x] Build: runner alojado, hermético y aislado.
- [x] Procedencia: no falsificable, in-toto v0.1.
- [x] Requisitos comunes: identificador (SHA256) + metadatos firmados.

Se verificaría con `slsa-verifier` en CI:

```bash
slsa-verifier verify-image \
  --image-uri ghcr.io/zuccadev-labs/zenith-backend:v1.0.0 \
  --source-uri github.com/zuccadev-labs/Zenith \
  --provenance-path /tmp/provenance.json
```

## 7. Plazos de respuesta a CVE

| Severidad | Plazo de parche | Despliegue automático |
| --------- | --------------- | --------------------- |
| CRITICAL  | 24 h            | sí (sin canary)       |
| HIGH      | 7 d             | sí (canary del 10 %)  |
| MEDIUM    | 30 d            | no (revisión manual)  |
| LOW       | 90 d            | no (revisión manual)  |

## 8. Ciclo de vida de las imágenes

| Etapa                  | Retención                                             |
| ---------------------- | ----------------------------------------------------- |
| Latest (mutable)       | siempre 1 (se sobrescribe en cada push)               |
| Etiquetada (inmutable) | 1 año, replicada en la región de respaldo             |
| Fin de vida            | 90 d después del fin de vida, para poder volver atrás |

## 9. Transparencia hacia los clientes

| Canal                            | Qué                                                          |
| -------------------------------- | ------------------------------------------------------------ |
| `https://zenith.io/security`     | resumen de la política, clave PGP pública                    |
| `https://zenith.io/trust-center` | centro de confianza, certificaciones, lista de subencargados |
| Pestaña Security de GitHub       | avisos, feed de CVE, avisos firmados                         |
| `security@zenith.io`             | divulgación coordinada                                       |
| HackerOne                        | programa de bug bounty                                       |
