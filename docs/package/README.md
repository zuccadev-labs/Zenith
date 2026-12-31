---
description: "Qué paquetes publica Zenith, en qué versión están y cómo se publica una nueva."
---

# Publicar Zenith

Zenith publica cuatro paquetes, cada uno con su propia versión. Los publica `.github/workflows/release.yml` desde
CI, sin tokens guardados: JSR y npm confían en ese flujo por OIDC de GitHub, y npm añade una atestación de
procedencia. Un proyecto, como el backend de producción, depende de la versión publicada
(`jsr:@zuccadev-labs/zenith@^x.y.z`, lo que escribe `zen init` fuera de este repositorio) y no de un clon.

## Paquetes

| Paquete                        | Versión | Registro | Carpeta           | Etiqueta de publicación |
| ------------------------------ | ------- | -------- | ----------------- | ----------------------- |
| `@zuccadev-labs/zenith`        | 0.18.0  | JSR      | `zenith-backend/` | `zenith-v*`             |
| `@zuccadev-labs/zenith-cli`    | 0.18.0  | JSR      | `zenith-cli/`     | `zenith-cli-v*`         |
| `@zuccadev-labs/zenith-client` | 0.13.0  | npm      | `sdk/Typescript/` | `zenith-client-v*`      |
| `@zuccadev-labs/create-zenith` | 0.1.1   | npm      | `create-zenith/`  | `create-zenith-v*`      |

La tabla da la versión de cada manifiesto, y `CHANGELOG.md` la fecha de cada versión. La primera publicación fue el
2026-11-19: ese día salieron `@zuccadev-labs/zenith` 0.1.0 y `@zuccadev-labs/zenith-cli` 0.2.0 en JSR, y
`0.0.0-stage` de `@zuccadev-labs/zenith-client` y de `@zuccadev-labs/create-zenith` en npm (lo dicen
`https://jsr.io/@zuccadev-labs/<paquete>/meta.json` y `npm view <paquete> time`). `tools/docs-coverage.ts` comprueba que esta tabla da la versión de cada manifiesto.

## Publicar una versión

1. Subir la versión con `deno run -A tools/bump-version.ts <paquete> <x.y.z>` (`zenith`, `zenith-cli`,
   `zenith-client` o `create-zenith`). Cambia el manifiesto y su fila de la tabla de arriba. Con `zenith` cambia
   además `ZENITH_VERSION` (`zenith-backend/src/version.ts`, lo que responde `GET /version`), `ENGINE_VERSION`
   (`zenith-cli/zen.ts`, lo que `zen init` escribe en los proyectos nuevos) y `appVersion` del chart de Helm, y
   convierte `## Unreleased` del CHANGELOG en la sección de esa versión.
2. Abrir el PR, esperar el CI en verde y fusionarlo.
3. Publicar, de una de estas dos formas:
   - **Todo lo pendiente:** en GitHub, Actions → `release` → «Run workflow» sobre `main`. `packages` elige todos o
     uno, y `dry_run` (encendido por defecto) lo comprueba todo sin publicar nada. Con `dry_run` apagado publica cada
     paquete cuya versión no está aún en su registro y crea su etiqueta.
   - **Un paquete por etiqueta:** `git tag zenith-client-v0.2.1 && git push origin zenith-client-v0.2.1`.

Antes de publicar nada, el workflow comprueba que:

- el commit está en `main` y su CI completo (`ci.yml`) terminó en verde;
- la versión de la etiqueta es la del manifiesto;
- las cuatro versiones del motor coinciden.

Una versión que ya está en su registro se salta, así que repetir una ejecución no rompe nada. Cada trabajo que
publica corre en el entorno `release`, que pide aprobación. Al terminar, cada paquete publicado tiene su etiqueta y
una GitHub Release con su sección del CHANGELOG. `zenith` sube además la imagen firmada a GHCR.

### Lo que hay que configurar una vez

- **Entorno `release`:** en Settings → Environments, crearlo con un revisor obligatorio (yo) y limitarlo a `main` y a
  las etiquetas `*-v*`. Si no existe, GitHub lo crea solo en la primera ejecución, **sin protección**.
- **JSR:** los dos paquetes ya están enlazados a este repositorio (se publicaron así el 2026-11-19). Un paquete nuevo
  se enlaza en jsr.io → paquete → Settings → GitHub repository.
- **npm:** en npmjs.com, en cada paquete (`@zuccadev-labs/zenith-client` y `@zuccadev-labs/create-zenith`), Settings →
  Trusted publishing → GitHub Actions, con `zuccadev-labs/Zenith`, el workflow `release.yml` y el entorno `release`.
  No hace falta ningún token. Desde el 2026-12-07 (`zenith-client` 0.3.0 y `create-zenith` 0.1.1) todas las versiones
  salen de este workflow, con su atestación de procedencia en npm.
- **GHCR:** el paquete `zenith-backend` ya es público, con una imagen por versión desde la 0.3.0. Uno nuevo nace privado:
  hay que hacerlo público tras la primera publicación.

## Documentos

| Documento                                    | Pregunta que responde                                            |
| -------------------------------------------- | ---------------------------------------------------------------- |
| [Contrato público](./01-contrato-publico.md) | ¿Qué exporta cada paquete y qué cuenta como cambio incompatible? |
