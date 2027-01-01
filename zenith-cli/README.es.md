# @zuccadev-labs/zenith-cli

[English](./README.md) | **Español**

`zen`, el CLI de Zenith. Junto con el motor ([`@zuccadev-labs/zenith`](https://jsr.io/@zuccadev-labs/zenith))
es el **SDK de servidor** de Zenith: crea, ejecuta, compila y opera proyectos de Zenith. Las apps cliente usan
[`@zuccadev-labs/zenith-client`](https://www.npmjs.com/package/@zuccadev-labs/zenith-client) en su lugar.

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen init myapp        # zen.config.ts, cloud/main.ts, plugins/, .env (master key aleatoria), deno.json, .gitignore, .dockerignore
cd myapp && zen dev   # recarga en caliente en http://localhost:1409
zen compile           # ./zenith-app: un binario con zen.config.ts, cloud/ y plugins/ enlazados
```

Sin instalar: `deno run -A --unstable-kv jsr:@zuccadev-labs/zenith-cli/zen <command>`.
Desde npm (Node 20+, ejecuta `zen init` por ti): `npm create @zuccadev-labs/zenith myapp`.

`zen compile` trabaja en modo producción (`--mode=production` va dentro del binario). El binario no incluye
`.env`: `zen.config.ts` lee `ZENITH_APP_ID`, `ZENITH_MASTER_KEY` y `ZENITH_DATABASE_URI` del entorno al
arrancar. `plugins.lock.json` (`zen plugins-lock`) es obligatorio solo si la carpeta de plugins tiene archivos
`.ts`/`.js`; entonces solo se cargan los plugins que figuran en él, con su hash coincidente.

## Comandos

| Grupo         | Comando                                            |                                                                                                                      |
| ------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Desarrollo    | `init [name]`                                      | Proyecto nuevo. Nunca sobrescribe uno que exista                                                                     |
|               | `dev`                                              | Ejecuta el proyecto con recarga en caliente                                                                          |
|               | `compile [--output] [--include <ruta>]`            | Binario único, modo producción                                                                                       |
|               | `test`                                             | `deno test` sobre `tests/e2e/` del proyecto (que `zen init` no crea)                                                 |
| Operaciones   | `deploy [--target local\|docker\|k8s] [--dry-run]` | Compila `./zenith-server` y después construye una imagen o escribe un manifiesto. No despliega nada (ver abajo)      |
|               | `logs`, `migrate`                                  | El búfer de log del servidor (`/zen/logs`) y las migraciones de `migrations/` (`/zen/migrations`), con la master key |
|               | `generate docs\|openapi\|schema\|sdk`              | OpenAPI 3.1 a partir de las rutas que monta el proyecto, y lo que sale de ella                                       |
|               | `parse import --from <uri> [--to] [--dry-run]`     | Copia los datos de un Parse Server a Zenith (`--classes`, `--merge`)                                                 |
| Plugins       | `plugin keygen\|sign\|verify\|trust\|revoke\|list` | Firma de plugins, híbrida poscuántica                                                                                |
|               | `plugins-lock [dir]`                               | `plugins.lock.json` (SHA-256 de cada plugin)                                                                         |
| Integraciones | `webhook`, `email`, `calendar`, `automation`       | Sus APIs HTTP                                                                                                        |
| Seguridad     | `api-keys list\|create\|revoke\|rotate`            | Las API keys de la app (`/zen/api-keys`)                                                                             |
|               | `fields status\|encrypt\|reencrypt\|rotate\|…`     | Campos sensibles cifrados (`fieldEncryption`)                                                                        |
|               | `agent list\|get\|run\|chat`                       | Agentes del backend                                                                                                  |
|               | `mtls-gen-dev [--out] [--cn] [--days]`             | CA y certificados mTLS de desarrollo (necesita `openssl`)                                                            |
| Micro-apps    | `tenants list\|create\|suspend\|activate\|…`       | Los clientes del servidor (`multiTenant`)                                                                            |
|               | `licenses apps\|list\|grant\|set\|usage`           | Licencias de micro-apps y consumo (`licenses`, `metering`)                                                           |

`zen --help` imprime la misma tabla a partir del registro de comandos (cada comando es un trait de barrits);
`zen --version` imprime la versión del CLI. Instalado con `-n zenith jsr:@zuccadev-labs/zenith-cli`, el mismo CLI
responde como `zenith`.

Los comandos que hablan con un servidor leen `ZENITH_SERVER_URL` (por defecto `http://localhost:$ZENITH_PORT`,
puerto 1409), `ZENITH_APP_ID` (por defecto `my_app`) y `ZENITH_MASTER_KEY`, del entorno o del `.env` de la
carpeta actual. Usan la master key, que el servidor solo acepta desde localhost. Solo mandan una clave por
`http://` a localhost (si no, `https://`, o `--allow-insecure-http` / `ZENITH_ALLOW_INSECURE_HTTP=1` en el
entorno), y rechazan un `ZENITH_SERVER_URL` que no es local y sale del `.env` de la carpeta si la clave no sale de
ese mismo `.env`.

### deploy

- `--target local` (por defecto): deja el binario en `./zenith-server`.
- `--target docker`: `docker build` con el `./Dockerfile` del proyecto, que `zen init` no crea. Imagen
  `<--registry>:<--tag>`, por defecto `registry.io/zenith:latest`; solo se sube con `--push`, y si la subida falla,
  el comando falla.
- `--target k8s`: escribe `k8s/zenith-deploy.yaml` (namespace `--namespace`, por defecto `zenith`) y no lo aplica. Una
  réplica y un servicio `ClusterIP`: el Ingress con TLS, dónde guardar los archivos subidos y engine-auth los pones tú.
  El contenedor escucha en el 1409 (`ZENITH_PORT`) con las sondas `GET /healthz` (vida) y `GET /readyz`
  (disponibilidad: 503 mientras la base no contesta), las dos rutas de un proyecto `zen` que no piden el
  Application-Id, y lee `ZENITH_APP_ID`, `ZENITH_MASTER_KEY` y
  `ZENITH_DATABASE_URI` del secret `zenith-secrets` (claves `app-id`, `master-key`, `database-uri`).

### api-keys

`create --name <n>` con `--prefix sk|pk|rk` (por defecto `sk`), `--env live|test` (por defecto `live`),
`--scopes "a,b"`, `--expires 90d`, `--rpm <n>` y `--allowed-ips "IP or CIDR,…"`. El scope `*` es solo para keys
`sk` y exige `--allowed-ips` (no `0.0.0.0/0`) y un `--expires` de 90 días como máximo.
`revoke --id <id> [--reason <text>]`; `rotate --id <id> [--grace 24h]`. `--api-key [<key>|-]` usa una API key
en lugar de la master key: sin valor, `ZENITH_API_KEY`; con `-`, la lee de la entrada estándar (un valor escrito en
la orden funciona, pero avisa).

### plugin

```bash
zen plugin keygen acme                                  # ~/.zenith/keys/acme.pub y acme.priv
zen plugin sign plugins/my-plugin.ts --author=acme      # plugins/my-plugin.ts.manifest.json
```

Primero va el archivo, y las opciones solo como `--name=value`: `--author` (obligatoria), `--version`,
`--permissions`, `--key`, `--contact`. La clave privada sale de `--key`, de `ZENITH_PLUGIN_KEY` o de
`~/.zenith/keys/<author>.priv`. `--key=-` la lee de la entrada estándar. `keygen` crea la privada con permisos
600 y nunca sobrescribe una.

## De dónde sale el motor

`zen init` escribe `"@zuccadev-labs/zenith": "jsr:@zuccadev-labs/zenith@^<version>"`. Ejecutado desde un clon
del monorepo de Zenith enlaza en su lugar el `zenith-backend/` local y copia su `deno.lock`, para probar cambios
del motor antes de publicarlos. `ZENITH_ENGINE=jsr|local` fuerza uno u otro.

## Licencia

MIT
