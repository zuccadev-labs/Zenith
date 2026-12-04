# Security policy

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub:
**Security → Report a vulnerability** in this repository (private vulnerability reporting).

Include what is affected (package and version: `@zuccadev-labs/zenith`, `@zuccadev-labs/zenith-cli`,
`@zuccadev-labs/zenith-client`, `@zuccadev-labs/create-zenith`, or the server image), how to reproduce it and its
impact. You will get an answer within 7 days; a fix and an advisory follow once it is confirmed.

## Supported versions

Only the latest release of each package receives security fixes while the project is below 1.0.

## Supply chain

Releases are built by CI from this repository; JSR and npm packages are published by `release.yml` through
GitHub OIDC (npm with provenance). CI builds the server image on every run, with a CycloneDX SBOM. It is published
to a registry, and signed there, only on `main` and only when the repository has the `COSIGN_PRIVATE_KEY` secret and
the `ZENITH_REGISTRY` variable. A published image then carries:

- a cosign signature with the project's own key (`zenith-backend/cosign.pub`), plus SLSA provenance and SBOM
  attestations signed with that key;
- a keyless Sigstore signature for the `ci.yml` workflow identity on `main`, recorded in the public Rekor log;
- GitHub artifact attestations for its build provenance and SBOM (`gh attestation verify oci://<image> -R
  zuccadev-labs/Zenith`).

With the secret but without the registry (or off `main`), only the SBOM and the image ID are signed, as files kept
with the run. Without the secret nothing is signed or published. See
`docs/development/05-cadena-de-suministro.md`.
