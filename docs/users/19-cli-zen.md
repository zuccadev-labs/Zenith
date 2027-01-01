---
description: "Referencia de los comandos de zen, el CLI de Zenith: desarrollo, operaciones, plugins, integraciones y seguridad."
tipo: referencia
---

# El comando zen

`zen` es el CLI de Zenith: crea proyectos, los arranca en desarrollo, los compila para producción y opera un
servidor en marcha (API keys, webhooks, migraciones, logs). `zen --help` imprime la misma lista que esta página.

## Instalar

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen --help
zen <comando> --help
zen --version          # también: zen version
```

`zen <comando> --help` solo imprime la ayuda de ese comando: no ejecuta nada ni pide la master key. Un comando que falla, o un
subcomando que no existe, termina con un código distinto de 0.

Sin instalar: `deno run -A --unstable-kv jsr:@zuccadev-labs/zenith-cli/zen <comando>`. El paquete es
`@zuccadev-labs/zenith-cli`, en JSR.

### Una versión publicada hace menos de 24 horas

Deno no elige versiones publicadas hace menos de 24 horas (la edad se cambia con `minimumDependencyAge` en
`deno.json`): un `zen` publicado hoy no aparece y se queda el anterior. Para esa instalación:

```bash
# Sin edad mínima solo para este comando (Deno 2.9: la opción es inestable y se llama --min-dep-age)
deno install -g -A --unstable-kv -n zen --min-dep-age 0 jsr:@zuccadev-labs/zenith-cli/zen
```

O, para no repetirlo, exclúyelo en ese `deno.json`:

```jsonc
"minimumDependencyAge": {
  "age": "1440",
  "exclude": ["jsr:@zuccadev-labs/zenith-cli", "jsr:@zuccadev-labs/zenith"]
}
```

Los proyectos que crea `zen init` ya excluyen el motor, barrits y syncbin-ffi. El resto de dependencias sigue esperando
un día.

## Comandos

| Comando                                                                                                            | Grupo         | Qué hace                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------ | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init [nombre]`                                                                                                    | Desarrollo    | Crea un proyecto: `zen.config.ts`, `cloud/main.ts`, `plugins/`, `.env` con una master key aleatoria, `deno.json`, `.gitignore` y `.dockerignore`. Nunca sobrescribe uno que exista |
| `dev`                                                                                                              | Desarrollo    | Levanta el proyecto con recarga en caliente; carga `.env` y lee `zen.config.ts`, `cloud/` y `plugins/`                                                                             |
| `compile [--output <archivo>] [--include <ruta>]`                                                                  | Desarrollo    | Un binario único (por defecto `zenith-app`) con `zen.config.ts`, `cloud/` y `plugins/` enlazados, que arranca en modo producción                                                   |
| `test [--watch] [--coverage] [<suite>]`                                                                            | Desarrollo    | `deno test` sobre `tests/e2e/` (o `tests/e2e/<suite>.test.ts`) del proyecto                                                                                                        |
| `types [--out <archivo>] [--classes A,B] [--check]`                                                                | Desarrollo    | Los tipos TypeScript de las clases del servidor, para el SDK ([Tipos de tu app](./49-tipos-de-tu-app.md))                                                                          |
| `deploy [--target local\|docker\|k8s] [--dry-run]`                                                                 | Operaciones   | Compila el binario y, según el destino, construye una imagen o escribe un manifiesto. No despliega nada                                                                            |
| `logs [--follow] [--level] [--service] [--tail N] [--json]`                                                        | Operaciones   | Las últimas entradas del log estructurado del servidor, o en directo con `--follow`                                                                                                |
| `backup [carpeta] [--resume] [--key -] [--allow-plain]`                                                            | Operaciones   | Copia una app entera en una carpeta, cifrada con `ZENITH_BACKUP_KEY` ([Copias y restauración](./48-copias-y-restauracion.md))                                                      |
| `restore <carpeta> [--dry-run] [--merge] [--overwrite] [--no-verify] [--key -]`                                    | Operaciones   | Restaura esa copia en una app vacía y comprueba que quedó igual ([Copias y restauración](./48-copias-y-restauracion.md))                                                           |
| `migrate run\|status\|rollback [--steps N]\|create <nombre>`                                                       | Operaciones   | Crea, aplica, revisa y revierte las migraciones de `migrations/`                                                                                                                   |
| `generate docs\|openapi\|schema\|sdk`                                                                              | Operaciones   | Especificación OpenAPI 3.1 y lo que sale de ella ([Referencia rápida](./17-referencia-rapida.md))                                                                                  |
| `parse import --from <uri> [--to <uri>] [--classes A,B] [--dry-run] [--merge]`                                     | Operaciones   | Copia una base MongoDB de Parse Server en la de la app ([Migrar desde Parse Server](./16-migrar-desde-parse-server.md#copiar-los-datos-de-parse-server))                           |
| `plugin keygen\|sign\|verify\|trust\|revoke\|list`                                                                 | Plugins       | Firma de plugins, también frente a ordenadores cuánticos ([ADR-004](../investigations/adr/04-plugin-signing.md))                                                                   |
| `plugins-lock [dir]`                                                                                               | Plugins       | `plugins.lock.json`, con el SHA-256 de cada plugin. Alias: `plugins:lock`                                                                                                          |
| `webhook list\|create\|verify\|delete\|pause\|resume\|test\|rotate-secret\|messages\|attempts\|redeliver\|recover` | Integraciones | Webhooks ([Webhooks y Cloud Code Hooks](./09-webhooks-y-hooks.md))                                                                                                                 |
| `email channels\|threads\|send\|sync`                                                                              | Integraciones | Correo IMAP y SMTP                                                                                                                                                                 |
| `calendar channels\|events\|slots\|conflicts\|ics\|sync`                                                           | Integraciones | Calendarios                                                                                                                                                                        |
| `automation list\|create\|get\|toggle\|test\|logs\|delete\|actions`                                                | Integraciones | Reglas de automatización (si pasa esto, haz aquello)                                                                                                                               |
| `api-keys list\|create\|revoke\|rotate`                                                                            | Seguridad     | API keys de la app ([Acceso y API keys](./05-seguridad.md))                                                                                                                        |
| `tenants list\|create\|suspend\|activate\|oauth\|member\|delete`                                                   | Micro-apps    | Clientes del servidor; `delete --yes` es irreversible ([Micro-apps](./20-micro-apps.md))                                                                                           |
| `licenses apps\|list\|grant\|set\|usage`                                                                           | Micro-apps    | Licencias de micro-apps y consumo del mes, también en CSV ([Micro-apps](./20-micro-apps.md))                                                                                       |
| `fields status\|encrypt\|reencrypt\|rotate\|rewrap\|shred\|config`                                                 | Seguridad     | Campos sensibles cifrados: migrar un campo, rotar, reenvolver y destruir claves, ajuste de LiveQuery ([Cifrado de campos](./22-cifrado-de-campos.md))                              |
| `agent list\|get\|run\|chat`                                                                                       | Seguridad     | Agentes del backend                                                                                                                                                                |
| `mtls-gen-dev [--out] [--cn] [--days]`                                                                             | Seguridad     | CA y certificados mTLS de desarrollo ([ADR-002](../investigations/adr/02-mtls.md)). Alias: `mtls:gen-dev`                                                                          |

## Detalles

### Variables de entorno

| Variable                     | Quién la lee                                                                                                               | Por defecto                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `ZENITH_SERVER_URL`          | Los comandos que hablan con un servidor                                                                                    | `http://localhost:<ZENITH_PORT>`                        |
| `ZENITH_PORT`                | Lo mismo, si no hay `ZENITH_SERVER_URL`; y `zen.config.ts` del proyecto                                                    | `1409`                                                  |
| `ZENITH_HOSTNAME`            | `zen dev` y el binario de `zen compile`: la interfaz en la que escuchan                                                    | `hostname` de `zen.config.ts`; si no, todas (`0.0.0.0`) |
| `ZENITH_APP_ID`              | Lo mismo                                                                                                                   | `my_app`                                                |
| `ZENITH_MASTER_KEY`          | Lo mismo                                                                                                                   | Obligatoria si no hay la siguiente                      |
| `ZENITH_API_KEY`             | Lo mismo, sin master key; y `zen api-keys --api-key` sin valor                                                             | Ninguna                                                 |
| `ZENITH_ALLOW_INSECURE_HTTP` | Lo mismo: con `1`, deja mandar la clave por `http://` a un host que no es local. Solo desde el entorno, nunca desde `.env` | Sin definir                                             |
| `ZENITH_ENGINE`              | `zen init`: `jsr` o `local`                                                                                                | Según desde dónde corre `zen`                           |
| `ZENITH_PLUGIN_KEY`          | `zen plugin sign`: la clave privada en base64                                                                              | `~/.zenith/keys/<autor>.priv`                           |
| `ZENITH_CHANNEL_PASSWORD`    | `zen email` y `zen calendar channels create`: la contraseña del buzón o del calendario                                     | Ninguna: la pregunta                                    |
| `ZENITH_DATABASE_URI`        | `zen parse import`: la base de destino, si no hay `--to`                                                                   | Ninguna                                                 |
| `ZENITH_BACKUP_KEY`          | `zen backup` y `zen restore`: la clave que cifra la copia, de 32 caracteres o más. Solo desde el entorno                   | Ninguna: la copia va sin cifrar                         |
| `PARSE_SERVER_DATABASE_URI`  | `zen parse import`: la base de Parse Server, si no hay `--from`                                                            | Ninguna                                                 |

Los comandos que hablan con un servidor son `api-keys`, `tenants`, `licenses`, `fields`, `webhook`, `email`, `calendar`, `automation`, `agent`,
`logs`, `migrate`, `types`, `backup` y `restore`. Leen esas variables del entorno o, si faltan, del `.env` de la carpeta actual; el entorno gana.
El `.env` se lee igual que en `zen dev` (comillas, comentarios con `#`, `export`, `$OTRA`), con una diferencia: aquí `$OTRA` solo
vale para lo que define el propio archivo, no para tus variables exportadas. `zen generate` y `zen parse import` también lo leen.
Usan la master key, que solo vale desde localhost. Sin `ZENITH_MASTER_KEY` y con `ZENITH_API_KEY`, mandan esa API key;
`zen api-keys --api-key` la manda aunque haya master key. Nunca mandan las dos.

Antes de mandar una clave comprueban a dónde va, y si no les gusta fallan sin mandar nada:

- Por `http://` solo la mandan a localhost (`localhost`, `127.0.0.0/8` o `::1`). A otro host hace falta `https://`,
  o decirlo a propósito: `--allow-insecure-http` en esa orden (vale para cualquier comando) o
  `ZENITH_ALLOW_INSECURE_HTTP=1` en el entorno. Esa variable no cuenta si sale del `.env` de la carpeta.
- Un `ZENITH_SERVER_URL` que no es local y sale del `.env` de la carpeta solo vale si la clave sale del mismo
  `.env`. Si la clave es tuya (exportada en el entorno o escrita en la orden) y la URL la pone el `.env`, fallan:
  un repositorio clonado no puede mandar tus claves a su servidor. Exporta `ZENITH_SERVER_URL` si confías en él.
  El proyecto de siempre, con URL y clave en su `.env`, o `zen dev` en localhost, funcionan igual que antes.
- No siguen una redirección: la clave llegaría a otra dirección. Si el servidor redirige (de `http://` a `https://`, por
  ejemplo), fallan y hay que poner en `ZENITH_SERVER_URL` la dirección definitiva.

### Desarrollo y binario

- `zen init` escribe la dependencia `"@zuccadev-labs/zenith": "jsr:@zuccadev-labs/zenith@^<versión>"`. Ejecutado
  desde un clon del repositorio enlaza `zenith-backend/` en su lugar, con una ruta relativa, y copia su
  `deno.lock`. `ZENITH_ENGINE=jsr` o `ZENITH_ENGINE=local` fuerzan uno u otro.
- El `.gitignore` que escribe `zen init` deja fuera `.zenith/`, salvo `.zenith/trusted-keys.json`: son las claves públicas que
  aceptas con `zen plugin trust`, y sin ellas en el repositorio una compilación del CI no comprueba las firmas. Si tu
  proyecto es de antes, cambia la línea `.zenith/` por `.zenith/*` y `!.zenith/trusted-keys.json`. El `.dockerignore` deja el
  `.env` fuera de lo que recibe `docker build`. Si la carpeta ya tenía esos archivos, `zen init` añade sus líneas al final.
- `zen dev` y `zen compile` lanzan Deno ellos mismos con `--unstable-kv`. La instalación de arriba lo lleva porque
  `zen` importa el motor, que usa Deno KV.
- `zen dev` y el binario de `zen compile` escuchan en todas las interfaces (`0.0.0.0`) y en `port`. Para escuchar solo
  en una, pon `hostname: "127.0.0.1"` en `zen.config.ts` o `ZENITH_HOSTNAME=127.0.0.1` en el entorno, que gana. El
  binario lo lee al arrancar, así que la misma compilación sirve para los dos casos.
- En un workspace de Deno (un anfitrión de micro-apps), Deno avisa
  `"minimumDependencyAge" field can only be specified in the workspace root deno.json file.` por cada miembro cuyo
  `deno.json` lleva `minimumDependencyAge`, `nodeModulesDir` o `unstable`. Es solo un aviso: esos campos de los
  miembros no se aplican y mandan los del anfitrión
  ([Varias micro-apps en un Zenith](./20-micro-apps.md#8-varias-micro-apps-en-un-zenith)).
- `zen compile` genera `.zenith/entry.ts` y `.zenith/manifest.ts`, enlaza estáticamente `cloud/` y `plugins/` y
  ejecuta `deno compile` con `--mode=production` dentro del binario. El binario no incluye `.env`: `zen.config.ts`
  lee `ZENITH_APP_ID`, `ZENITH_MASTER_KEY` y `ZENITH_DATABASE_URI` del entorno al arrancar.
- Un archivo que tu código lee en marcha (una plantilla, un JSON) no va en el binario si no lo dices:
  `zen compile --include templates --include data/paises.json`. Se lee con una ruta relativa al módulo,
  `new URL("../templates/hola.html", import.meta.url)`, no a la carpeta desde la que arrancas. `zen deploy` acepta la misma opción.
- `zen compile` comprueba los plugins con las reglas de producción antes de enlazarlos: el hash de
  `plugins.lock.json` y, si hay trust store, la firma. Uno que no pasa detiene la compilación. El binario carga
  los plugins que lleva dentro, una sola vez, y no lee la carpeta `plugins/` que haya junto a él: cambiar un
  plugin exige compilar otra vez.
- En modo producción, `plugins.lock.json` es obligatorio solo si la carpeta de plugins tiene archivos `.ts` o `.js`,
  y solo se cargan los plugins que figuran en él con su hash. Se genera con `zen plugins-lock`.
- `zen test` necesita una carpeta `tests/e2e/` en el proyecto; `zen init` no la crea.

### `zen deploy`

Los tres destinos compilan primero el binario en `./zenith-server`, o en `--output <ruta>`.

- **`--target local`** (por defecto): deja el binario y termina.
- **`--target docker`**: ejecuta `docker build` con el `./Dockerfile` del proyecto, que `zen init` no crea; otro con
  `--dockerfile <fichero>` y otro contexto con `--context <dir>` (por defecto, el proyecto). La
  imagen es `<registro>:<etiqueta>`: `--registry` (por defecto `registry.io/zenith`) y `--tag` (por defecto
  `latest`). Solo la sube con `--push`; si la subida falla, el comando falla.
- **`--target k8s`**: escribe `k8s/zenith-deploy.yaml` en el namespace `--namespace` (por defecto `zenith`) y no lo
  aplica. Es un punto de partida, con una réplica y un `Service` que solo se ve dentro del clúster
  ([lo que falta](#lo-que-falta-en-el-manifiesto-de-kubernetes)). El contenedor escucha en el 1409 (`ZENITH_PORT`). Las sondas son `GET /healthz` (vida) y `GET /readyz`
  (disponibilidad: responde 503 si la base no contesta), las dos rutas de un proyecto `zen` que no piden el
  Application-Id; las sirve `.zenith/entry.ts` y solo dicen si el proceso y su base responden. Lee `ZENITH_APP_ID`,
  `ZENITH_MASTER_KEY` y `ZENITH_DATABASE_URI` del secret `zenith-secrets` (claves `app-id`, `master-key` y
  `database-uri`), que hay que crear antes. La sonda de arranque espera hasta una hora, por si una versión nueva del motor
  tiene que migrar los datos.
- **`--dry-run`**: imprime el plan sin compilar. `zen deploy --help` lista todas las opciones.

#### Lo que falta en el manifiesto de Kubernetes

| Falta                    | Qué hacer                                                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Salida a Internet        | Un `Ingress` con certificado delante de `zenith-service` (puerto 80, HTTP sin cifrar)                                                                             |
| Los archivos subidos     | Están en el disco del pod y se pierden con él: un [bucket S3](./06-archivos.md#en-un-bucket-s3) o un volumen                                                      |
| Más de una réplica       | Solo con esos archivos compartidos y las claves iguales en todas ([Varias réplicas](./13-produccion.md#varias-réplicas))                                          |
| Usuarios (engine-auth)   | Las variables que lea tu `zen.config.ts` en `engineAuth`, como `ZENITH_SESSION_KEY`, en `env` y en el secret ([Usuarios](./04-usuarios-y-sesiones.md#requisitos)) |
| El resto de tus secretos | Cada variable que lea tu `zen.config.ts` y cada clave de [Producción](./13-produccion.md#seguridad-y-secretos)                                                    |
| Red y permisos del pod   | `NetworkPolicy`, usuario sin privilegios, disco de solo lectura: los trae el chart de Helm (`k8s/helm/zenith`), que es para la imagen de Zenith                   |

### `zen logs` y `zen migrate`

Las dos piden la master key, así que funcionan desde la máquina del servidor (o a través de un túnel a
localhost).

`zen logs` lee `GET /zen/logs`: las últimas entradas del motor y de Cloud Code, de la más antigua a la más
reciente. Los caracteres de control que lleve un mensaje no llegan al terminal; con `--json` salen escapados. Con `--follow` abre `GET /zen/logs/stream`, que envía esas mismas entradas y después cada una nueva
(server-sent events) hasta que pulsas Ctrl+C.

| Opción      | Valor                                                                                |
| ----------- | ------------------------------------------------------------------------------------ |
| `--level`   | Nivel mínimo: `debug`, `info`, `warn` o `error`. `warn` devuelve también los `error` |
| `--service` | Solo las entradas de un logger hijo con ese `service`                                |
| `--tail`    | Cuántas entradas, de 1 a 1000 (100 por defecto)                                      |
| `--json`    | Una entrada JSON por línea en lugar del formato con colores                          |

El servidor guarda en memoria las últimas 1000 entradas de cada proceso: se pierden al reiniciar y, con varias
réplicas, cada una tiene las suyas. Con [`logs.store`](./43-api-para-paneles.md#leer-el-log) se guardan en la base de
datos y `zen logs` muestra las de todas; `--follow` sigue mostrando solo las del proceso que responde. Para un histórico largo, la plataforma de logs que
lea la salida del proceso ([ADR-006](../investigations/adr/06-prometheus-remote-write-loki.md)).

`zen migrate create <nombre>` escribe `migrations/<fecha>_<nombre>.ts` con `up(db, schema)` y `down(db, schema)`.
`zen dev` y `zen compile` registran en el motor cada archivo de `migrations/` al arrancar; uno nuevo necesita
reiniciar `zen dev`. Después:

| Comando                        | Ruta                            | Qué hace                                                                                                                                        |
| ------------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `migrate status`               | `GET /zen/migrations/status`    | Cada migración, aplicada o pendiente, con la fecha en que se aplicó                                                                             |
| `migrate run`                  | `POST /zen/migrations/run`      | Aplica las pendientes en orden de nombre (la fecha del prefijo) y para en la primera que falla                                                  |
| `migrate rollback [--steps N]` | `POST /zen/migrations/rollback` | Revierte con su `down` las N últimas tuyas (1 por defecto, hasta 100), por la fecha en que se aplicaron. Las del motor y sus piezas no se tocan |

Lo aplicado queda en la clase `_Migration`. Un intento fallido también deja su registro, con `status: "failed"`,
pero no cuenta como aplicado: el siguiente `run` lo vuelve a intentar. No hay una transacción alrededor de cada
migración: escríbela para que se pueda repetir, porque una que se corta a medias empieza otra vez desde el principio.
Un `run` o un `rollback` mientras otro está en marcha, en cualquier réplica, responde 409. Las migraciones del propio
motor se aplican al arrancar: si varias réplicas arrancan a la vez, una las aplica y las demás esperan a que acabe; si
muere a medias, otra sigue al cabo de un minuto. En un proyecto `zen` las migraciones no se aplican solas al arrancar: lo
decides tú con `zen migrate run`. La imagen del servidor multi-app (la que se configura con
`apps.config.ts`) sí aplica al arrancar las que tiene registradas: la del esquema inicial y las de las piezas
(`crm_001_owner_acl`, `erp_001_order_class`…).

### `zen parse import`

Copia una base MongoDB de Parse Server en la base de la app. No habla con el servidor: lee el origen y escribe en el
destino directamente, así que no pide la master key.

| Opción            | Valor                                                                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--from`          | La URI de la base de Parse Server, con el nombre de la base. Sin ella, `PARSE_SERVER_DATABASE_URI`                                                                                                                                                                  |
| `--to`            | La URI de destino, con el nombre de la base. Sin ella, `ZENITH_DATABASE_URI` del entorno o del `.env`                                                                                                                                                               |
| `--classes`       | Solo esas clases, separadas por comas, con sus relaciones                                                                                                                                                                                                           |
| `--dry-run`       | Lee y convierte todo, y dice qué escribiría, sin escribir nada                                                                                                                                                                                                      |
| `--merge`         | Escribe aunque el destino ya tenga objetos o esquemas de esas clases; sin ella, el comando se niega                                                                                                                                                                 |
| `--batch`         | Documentos por escritura, de 1 a 10000 (500 por defecto). La progresión se imprime tras cada lote                                                                                                                                                                   |
| `--installations` | Copia también `_Installation`, que se omite por defecto                                                                                                                                                                                                             |
| `--accounts`      | La ruta del socket local de engine-auth: crea la cuenta de cada `_User` con email o nombre de usuario, con el mismo id, el nombre, el hash bcrypt y el `id` de cada proveedor de `authData` de Parse ([Las cuentas](./16-migrar-desde-parse-server.md#las-cuentas)) |
| `--json`          | Solo el informe final, en JSON                                                                                                                                                                                                                                      |

Las URI se imprimen sin contraseña y sin parámetros. Qué se copia, qué se convierte y qué se omite está en
[Migrar desde Parse Server](./16-migrar-desde-parse-server.md#copiar-los-datos-de-parse-server).

### `zen api-keys`

| Opción          | Subcomando         | Valor                                                                                                                                                                                                                                                                                                        |
| --------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--name`        | `create`           | Obligatoria                                                                                                                                                                                                                                                                                                  |
| `--prefix`      | `create`           | `sk` (por defecto), `pk` o `rk`                                                                                                                                                                                                                                                                              |
| `--env`         | `create`           | `live` (por defecto) o `test`                                                                                                                                                                                                                                                                                |
| `--scopes`      | `create`           | Lista separada por comas. `*` solo para claves `sk`, y exige `--allowed-ips` sin `0.0.0.0/0` y `--expires` de 90 días como máximo                                                                                                                                                                            |
| `--expires`     | `create`           | Duración, como `90d`                                                                                                                                                                                                                                                                                         |
| `--rpm`         | `create`           | Peticiones por minuto                                                                                                                                                                                                                                                                                        |
| `--allowed-ips` | `create`           | IP o CIDR separados por comas (hasta 100)                                                                                                                                                                                                                                                                    |
| `--tenant`      | `create`           | La clave es de ese cliente ([Micro-apps](./20-micro-apps.md)); no admite `*`                                                                                                                                                                                                                                 |
| `--metadata`    | `create`           | JSON con los datos de la clave que leen las micro-apps                                                                                                                                                                                                                                                       |
| `--id`          | `revoke`, `rotate` | Obligatoria                                                                                                                                                                                                                                                                                                  |
| `--reason`      | `revoke`           | Motivo; por defecto `manual`                                                                                                                                                                                                                                                                                 |
| `--grace`       | `rotate`           | Cuánto sigue valiendo la clave anterior: `30m`, `24h` (por defecto), `7d`                                                                                                                                                                                                                                    |
| `--json`        | `list`             | Salida en JSON                                                                                                                                                                                                                                                                                               |
| `--api-key`     | Todos              | Usa una API key con `keys:manage` en lugar de la master key; sin valor, la de `ZENITH_API_KEY`; con `-`, la lee de la entrada estándar. Un valor escrito en la orden funciona, pero avisa: queda en el historial y en la lista de procesos ([Seguridad](./05-seguridad.md#gestionar-keys-sin-la-master-key)) |

### `zen plugin`

- `zen plugin keygen <autor>` escribe `~/.zenith/keys/<autor>.pub` y `<autor>.priv`. El autor va en minúsculas,
  números y guiones. La privada se crea ya con permisos 600 y nunca se sobrescribe: si existe, falla. Si no puede
  dejarla en 600, la borra y falla.
- **La clave es híbrida:** ML-DSA-65 (FIPS 204, pensada para resistir a un ordenador cuántico) y Ed25519 juntas
  (RFC 10073). Una firma vale solo si valen las dos. Con `--alg=ed25519` es una sola de Ed25519, la de antes de 0.21.0:
  esas claves y sus firmas siguen valiendo.
- **Quién decide el algoritmo es la clave en la que confías**, nunca el manifiesto. Para dejar de aceptar Ed25519, firma
  otra vez con una clave híbrida, confía en ella y revoca la anterior con `zen plugin revoke <keyId>`.
- **La primera vez hace falta internet:** la librería de firma (`syncbin-sign`, 400 KB de WebAssembly) se baja de JSR, se
  comprueba con la huella que fija esta versión y se guarda en `~/.zenith/cache`. También la usa un servidor que carga plugins
  firmados así desde su carpeta. Uno compilado con `zen compile` no la necesita: se comprobaron al compilar.
- **Sin auditoría externa:** `syncbin-sign` no la ha tenido. Para falsificar una firma hay que romper también la mitad Ed25519.
- `zen plugin sign <archivo> --author=<autor>` escribe `<archivo>.manifest.json`. El archivo va primero y las
  opciones solo en la forma `--opción=valor`: `--author` (obligatoria), `--version` (por defecto `0.0.0`),
  `--permissions` (por defecto `data:read`), `--key` y `--contact`. **Los permisos solo se declaran:** van firmados, pero el
  motor no los hace cumplir y un plugin puede hacer lo mismo que tu servidor. Y tanto la firma como `plugins.lock.json`
  cubren los archivos de la primera carpeta de `plugins/`, no los que importen de una subcarpeta. La clave privada sale de `--key`, de
  `ZENITH_PLUGIN_KEY` o de `~/.zenith/keys/<autor>.priv`, por ese orden. `--key=-` la lee de la entrada estándar;
  un valor escrito en la orden funciona, pero avisa. La pública, que da el `keyId`, se
  deriva de la privada: no hace falta `~/.zenith/keys/<autor>.pub`.

### `zen email` y `zen calendar`

Un buzón por IMAP y un calendario por CalDAV se crean aquí, con lo que hace falta para sincronizarlos:

```bash
zen email channels create --email ventas@example.com --provider imap --imap-host imap.example.com --smtp-host smtp.example.com
zen calendar channels create --email ana@example.com --provider caldav --url https://dav.example.com/ana/visitas/
```

- **La contraseña no va en la orden.** Sale de `ZENITH_CHANNEL_PASSWORD`; si no está, la pregunta en el terminal sin mostrarla,
  o la lee de la entrada estándar. `--user` es el usuario, si no es el email. `--imap-port` y `--smtp-port`, si no son 993 y 465.
- **Uno de Google o de Microsoft** lo conecta su dueño, desde tu app y con su permiso. Los demás proveedores necesitan un
  adaptador tuyo ([Correo y calendario](./68-correo-y-calendario.md)).
- **El canal es de la master key**: ningún usuario lo ve. Para que sea de alguien, créalo desde tu app con su sesión.
- `zen calendar slots list|create <canal>` y `zen calendar slots book <hueco> --email <email>`.

### `zen mtls-gen-dev`

Necesita `openssl`. `--out` (por defecto `./.zenith-tls`), `--cn` (por defecto `zenith-dev-node`) y `--days` (por
defecto `30`). Imprime el pin del certificado del servidor, listo para `ZENITH_PEER_SPKI_PINS`.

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
zen webhook create --url https://api.example.com/zenith --events "Todo.*,CRM.dealUpdated" --name crm
zen plugin keygen acme
zen plugin sign plugins/my-plugin.ts --author=acme
zen plugins-lock
zen parse import --from "$PARSE_SERVER_DATABASE_URI" --dry-run
zen compile --output my-app-server
```

:::caution

`zen deploy --target docker` y `--target k8s` no están probados contra un registro y un clúster reales.

:::

## Relacionado

- [Primeros pasos](./01-primeros-pasos.mdx) y [Producción](./13-produccion.md).
- El README del paquete en JSR (`zenith-cli/README.md`).
- Código: `zenith-cli/commands/registry.ts`.
