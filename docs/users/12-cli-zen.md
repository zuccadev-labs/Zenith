---
description: "Referencia de los comandos de zen, el CLI de Zenith: desarrollo, operaciones, plugins, integraciones y seguridad."
tipo: referencia
---

# ¿Qué hace cada comando de `zen`?

`zen` es el CLI de Zenith, del paquete `@zuccadev-labs/zenith-cli`. Junto con el motor es el SDK de servidor: crea,
ejecuta, compila y opera proyectos. Cada comando es un trait de barrits (`zenith-cli/commands/registry.ts`), así que
`zen --help` imprime la misma lista que esta página.

## Resumen

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen --help
zen <comando> --help
zen --version          # también: zen version
```

Sin instalar: `deno run -A --unstable-kv jsr:@zuccadev-labs/zenith-cli/zen <comando>`.

## Comandos

| Comando | Grupo | Qué hace |
|---|---|---|
| `init [nombre]` | Desarrollo | Crea un proyecto: `zen.config.ts`, `cloud/main.ts`, `plugins/`, `.env` con una master key aleatoria, `deno.json` y `.gitignore`; desde un clon del monorepo copia además el `deno.lock` del motor. Nunca sobrescribe uno que exista |
| `dev` | Desarrollo | Levanta el proyecto con recarga en caliente; carga `.env` y lee `zen.config.ts`, `cloud/` y `plugins/` |
| `compile [--output <archivo>]` | Desarrollo | Un binario único (por defecto `zenith-app`) con `zen.config.ts`, `cloud/` y `plugins/` enlazados, que arranca en modo producción |
| `test [--watch] [--coverage] [<suite>]` | Desarrollo | `deno test` sobre `tests/e2e/` (o `tests/e2e/<suite>.test.ts`) del proyecto |
| `deploy [--target local\|docker\|k8s] [--dry-run]` | Operaciones | Compila el binario y, según el destino, construye una imagen o escribe un manifiesto. No despliega nada |
| `logs [--follow] [--level] [--service] [--tail N]` | Operaciones | Pide los logs al servidor. Hoy no funciona: el motor no tiene esas rutas |
| `migrate run\|status\|rollback\|create <nombre>` | Operaciones | Migraciones. Hoy solo funciona `create`: el motor no tiene las rutas de las demás |
| `generate docs\|openapi\|schema\|sdk` | Operaciones | Especificación OpenAPI 3.1 y lo que sale de ella ([Referencia de la API](./08-referencia-de-la-api.md)) |
| `plugin keygen\|sign\|verify\|trust\|revoke\|list` | Plugins | Firma de plugins con Ed25519 ([ADR-004](../investigations/adr/04-plugin-signing.md)) |
| `plugins-lock [dir]` | Plugins | `plugins.lock.json`, con el SHA-256 de cada plugin. Alias: `plugins:lock` |
| `webhook list\|create\|verify\|delete\|pause\|resume\|test\|rotate-secret\|messages\|attempts\|redeliver\|recover` | Integraciones | Webhooks ([Webhooks y Cloud Code Hooks](./06-webhooks-y-hooks.md)) |
| `email channels\|threads\|send\|sync` | Integraciones | Correo IMAP y SMTP |
| `calendar channels\|events\|slots\|conflicts\|ics\|sync` | Integraciones | Calendarios |
| `automation list\|create\|get\|toggle\|test\|logs\|delete\|actions` | Integraciones | Reglas de automatización (si pasa esto, haz aquello) |
| `api-keys list\|create\|revoke\|rotate` | Seguridad | API keys de la app ([Acceso y API keys](./04-acceso-y-api-keys.md)) |
| `agent list\|get\|run\|chat` | Seguridad | Agentes del backend |
| `mtls-gen-dev [--out] [--cn] [--days]` | Seguridad | CA y certificados mTLS de desarrollo ([ADR-002](../investigations/adr/02-mtls.md)). Alias: `mtls:gen-dev` |

## Valores y restricciones

### Variables de entorno

| Variable | Quién la lee | Por defecto |
|---|---|---|
| `ZENITH_SERVER_URL` | Los comandos que hablan con un servidor | `http://localhost:<ZENITH_PORT>` |
| `ZENITH_PORT` | Lo mismo, si no hay `ZENITH_SERVER_URL`; y `zen.config.ts` del proyecto | `1337` |
| `ZENITH_APP_ID` | Lo mismo | `my_app` |
| `ZENITH_MASTER_KEY` | Lo mismo | Obligatoria |
| `ZENITH_ENGINE` | `zen init`: `jsr` o `local` | Según desde dónde corre `zen` |
| `ZENITH_PLUGIN_KEY` | `zen plugin sign`: la clave privada en base64 | `~/.zenith/keys/<autor>.priv` |

Los comandos que hablan con un servidor son `api-keys`, `webhook`, `email`, `calendar`, `automation`, `agent`,
`logs` y `migrate`. Leen esas variables del entorno o, si faltan, del `.env` de la carpeta actual; el entorno gana.
Usan la master key, que solo vale desde localhost.

### Desarrollo y binario

- `zen init` escribe la dependencia `"@zuccadev-labs/zenith": "jsr:@zuccadev-labs/zenith@^<versión>"`. Ejecutado
  desde un clon del repositorio enlaza `zenith-backend/` en su lugar y copia su `deno.lock`. `ZENITH_ENGINE=jsr` o
  `ZENITH_ENGINE=local` fuerzan uno u otro.
- `zen dev` y `zen compile` lanzan Deno ellos mismos con `--unstable-kv`. La instalación de arriba lo lleva porque
  `zen` importa el motor, que usa Deno KV.
- `zen compile` genera `.zenith/entry.ts` y `.zenith/manifest.ts`, enlaza estáticamente `cloud/` y `plugins/` y
  ejecuta `deno compile` con `--mode=production` dentro del binario. El binario no incluye `.env`: `zen.config.ts`
  lee `ZENITH_APP_ID`, `ZENITH_MASTER_KEY` y `ZENITH_DATABASE_URI` del entorno al arrancar.
- En modo producción, `plugins.lock.json` es obligatorio solo si la carpeta de plugins tiene archivos `.ts` o `.js`,
  y solo se cargan los plugins que figuran en él con su hash. Se genera con `zen plugins-lock`.
- `zen test` necesita una carpeta `tests/e2e/` en el proyecto; `zen init` no la crea.

### `zen deploy`

Los tres destinos compilan primero el binario en `./zenith-server`.

- **`--target local`** (por defecto): deja el binario y termina.
- **`--target docker`**: ejecuta `docker build` con el `./Dockerfile` del proyecto, que `zen init` no crea. La
  imagen es `<registro>:<etiqueta>`: `--registry` (por defecto `registry.io/zenith`) y `--tag` (por defecto
  `latest`). Solo la sube con `--push`; si la subida falla, el comando falla.
- **`--target k8s`**: escribe `k8s/zenith-deploy.yaml` en el namespace `--namespace` (por defecto `zenith`) y no lo
  aplica. El contenedor escucha en el 1337 (`ZENITH_PORT`) y la sonda de disponibilidad es TCP, porque toda ruta
  de un proyecto `zen`, `/health` incluida, pide el Application-Id. Lee `ZENITH_APP_ID`, `ZENITH_MASTER_KEY` y
  `ZENITH_DATABASE_URI` del secret `zenith-secrets` (claves `app-id`, `master-key` y `database-uri`), que hay que
  crear antes.
- **`--dry-run`**: imprime el plan sin compilar.

### `zen logs` y `zen migrate`

`zen logs` llama a `/zen/logs` y `/zen/logs/stream`, y `zen migrate` a `/zen/migrations/run`, `/status` y
`/rollback`. El motor no tiene ninguna de esas rutas, así que contra un servidor de hoy no funcionan: `zen logs`
imprime que el endpoint no está disponible. `zen migrate create <nombre>` sí funciona, porque solo escribe
`migrations/<fecha>_<nombre>.ts`; nada lo ejecuta después. Está en [Lo que falta](../development/10-lo-que-falta.md).

### `zen api-keys`

| Opción | Subcomando | Valor |
|---|---|---|
| `--name` | `create` | Obligatoria |
| `--prefix` | `create` | `sk` (por defecto), `pk` o `rk` |
| `--env` | `create` | `live` (por defecto) o `test` |
| `--scopes` | `create` | Lista separada por comas. `*` solo para claves `sk`, y exige `--allowed-ips` sin `0.0.0.0/0` y `--expires` de 90 días como máximo |
| `--expires` | `create` | Duración, como `90d` |
| `--rpm` | `create` | Peticiones por minuto |
| `--allowed-ips` | `create` | IP o CIDR separados por comas (hasta 100) |
| `--id` | `revoke`, `rotate` | Obligatoria |
| `--reason` | `revoke` | Motivo; por defecto `manual` |
| `--grace` | `rotate` | Cuánto sigue valiendo la clave anterior: `30m`, `24h` (por defecto), `7d` |
| `--json` | `list` | Salida en JSON |

### `zen plugin`

- `zen plugin keygen <autor>` escribe `~/.zenith/keys/<autor>.pub` y `<autor>.priv`. El autor va en minúsculas,
  números y guiones.
- `zen plugin sign <archivo> --author=<autor>` escribe `<archivo>.manifest.json`. El archivo va primero y las
  opciones solo en la forma `--opción=valor`: `--author` (obligatoria), `--version` (por defecto `0.0.0`),
  `--permissions` (por defecto `data:read`), `--key` y `--contact`. La clave privada sale de `--key`, de
  `ZENITH_PLUGIN_KEY` o de `~/.zenith/keys/<autor>.priv`, por ese orden; la pública siempre de
  `~/.zenith/keys/<autor>.pub`.

### `zen mtls-gen-dev`

Necesita `openssl`. `--out` (por defecto `./.zenith-tls`), `--cn` (por defecto `zenith-dev-node`) y `--days` (por
defecto `30`).

### El nombre `zenith`

El mismo CLI responde como `zenith` si se instala la entrada principal del paquete con ese nombre:

```bash
deno install -g -A --unstable-kv -n zenith jsr:@zuccadev-labs/zenith-cli
```

## Ejemplos

```bash
zen init my-app && cd my-app && zen dev
zen generate docs --out ./docs
zen api-keys create --name ci --env test --allowed-ips 203.0.113.10
zen webhook create --url https://api.example.com/zenith --events "Contact.*,Deal.won" --name crm
zen plugin keygen acme
zen plugin sign plugins/my-plugin.ts --author=acme
zen plugins-lock
zen compile --output my-app-server
```

## Lo que no he comprobado

- `zen deploy --target docker` y `--target k8s` contra un registro y un clúster reales.
- La instalación con el nombre `zenith` desde JSR. `zenith-cli/mod.ts` es la entrada `.` del paquete y se presenta
  como `zenith`, pero no lo he instalado así.

## Ver también

- `zenith-cli/README.md`, que es el README del paquete en JSR.
- [Primeros pasos](./01-primeros-pasos.md).
