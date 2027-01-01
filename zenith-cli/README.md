# @zuccadev-labs/zenith-cli

**English** | [Español](https://github.com/zuccadev-labs/Zenith/blob/main/zenith-cli/README.es.md)

`zen`, the Zenith CLI. With the engine ([`@zuccadev-labs/zenith`](https://jsr.io/@zuccadev-labs/zenith))
it is Zenith's **server SDK**: it creates, runs, compiles and operates Zenith projects. Client apps
use [`@zuccadev-labs/zenith-client`](https://www.npmjs.com/package/@zuccadev-labs/zenith-client) instead.

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen init myapp        # zen.config.ts, cloud/main.ts, plugins/, .env (random master key), deno.json, .gitignore, .dockerignore
cd myapp && zen dev   # hot reload on http://localhost:1409
zen compile           # ./zenith-app: one binary with zen.config.ts, cloud/ and plugins/ linked in
```

Without installing: `deno run -A --unstable-kv jsr:@zuccadev-labs/zenith-cli/zen <command>`.
From npm (Node 20+, runs `zen init` for you): `npm create @zuccadev-labs/zenith myapp`.

`zen compile` runs in production mode (`--mode=production` is baked into the binary). The binary does not embed
`.env`: `zen.config.ts` reads `ZENITH_APP_ID`, `ZENITH_MASTER_KEY` and `ZENITH_DATABASE_URI` from the environment
at start. `plugins.lock.json` (`zen plugins-lock`) is required only when the plugins folder has `.ts`/`.js` files;
then only the plugins listed in it, with a matching hash, load.

## Commands

| Group        | Command                                            |                                                                                                       |
| ------------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Development  | `init [name]`                                      | New project. Never overwrites an existing one                                                         |
|              | `dev`                                              | Runs the project with hot reload                                                                      |
|              | `compile [--output] [--include <path>]`            | Single binary, production mode                                                                        |
|              | `test`                                             | `deno test` over the project's `tests/e2e/` (which `zen init` does not create)                        |
| Operations   | `deploy [--target local\|docker\|k8s] [--dry-run]` | Compiles `./zenith-server`, then builds an image or writes a manifest. It deploys nothing (see below) |
|              | `logs`, `migrate`                                  | The server's log buffer (`/zen/logs`) and the project's `migrations/` (`/zen/migrations`), master key |
|              | `generate docs\|openapi\|schema\|sdk`              | OpenAPI 3.1 from the routes the project mounts, and what comes from it                                |
|              | `parse import --from <uri> [--to] [--dry-run]`     | Copies a Parse Server's data into Zenith (`--classes`, `--merge`)                                     |
| Plugins      | `plugin keygen\|sign\|verify\|trust\|revoke\|list` | Ed25519 plugin signing                                                                                |
|              | `plugins-lock [dir]`                               | `plugins.lock.json` (SHA-256 of each plugin)                                                          |
| Integrations | `webhook`, `email`, `calendar`, `automation`       | Their HTTP APIs                                                                                       |
| Security     | `api-keys list\|create\|revoke\|rotate`            | The app's API keys (`/zen/api-keys`)                                                                  |
|              | `fields status\|encrypt\|reencrypt\|rotate\|…`     | Encrypted sensitive fields (`fieldEncryption`)                                                        |
|              | `agent list\|get\|run\|chat`                       | Backend agents                                                                                        |
|              | `mtls-gen-dev [--out] [--cn] [--days]`             | Development CA and mTLS certificates (needs `openssl`)                                                |
| Micro-apps   | `tenants list\|create\|suspend\|activate\|…`       | The server's customers (`multiTenant`)                                                                |
|              | `licenses apps\|list\|grant\|set\|usage`           | Micro-app licences and usage (`licenses`, `metering`)                                                 |

`zen --help` prints the same table from the command registry (each command is a barrits trait); `zen --version`
prints the CLI version. Installed with `-n zenith jsr:@zuccadev-labs/zenith-cli`, the same CLI answers as `zenith`.

Commands that talk to a server read `ZENITH_SERVER_URL` (default `http://localhost:$ZENITH_PORT`, port 1409),
`ZENITH_APP_ID` (default `my_app`) and `ZENITH_MASTER_KEY`, from the environment or the `.env` of the current
directory. They use the master key, which the server accepts only from localhost. They send a key over `http://` only
to localhost (otherwise `https://`, or `--allow-insecure-http` / `ZENITH_ALLOW_INSECURE_HTTP=1` in the environment),
and refuse a non-local `ZENITH_SERVER_URL` from the folder's `.env` unless the key comes from that same `.env`.

### deploy

- `--target local` (default): leaves the binary in `./zenith-server`.
- `--target docker`: `docker build` with the project's `./Dockerfile`, which `zen init` does not create. Image
  `<--registry>:<--tag>`, default `registry.io/zenith:latest`; pushed only with `--push`, and a failed push fails the command.
- `--target k8s`: writes `k8s/zenith-deploy.yaml` (namespace `--namespace`, default `zenith`) and does not apply it. One
  replica and a `ClusterIP` service: an Ingress with TLS, storage for the uploaded files and engine-auth are yours to add.
  The container listens on 1409 (`ZENITH_PORT`) with `GET /healthz` (liveness) and `GET /readyz` (readiness: 503
  while the database does not answer) as probes, the two routes of a `zen` project that skip the Application-Id,
  and reads `ZENITH_APP_ID`, `ZENITH_MASTER_KEY` and
  `ZENITH_DATABASE_URI` from the `zenith-secrets` secret (keys `app-id`, `master-key`, `database-uri`).

### api-keys

`create --name <n>` with `--prefix sk|pk|rk` (default `sk`), `--env live|test` (default `live`), `--scopes "a,b"`,
`--expires 90d`, `--rpm <n>` and `--allowed-ips "IP or CIDR,…"`. Scope `*` is only for `sk` keys and requires
`--allowed-ips` (not `0.0.0.0/0`) and `--expires` of at most 90 days. `revoke --id <id> [--reason <text>]`;
`rotate --id <id> [--grace 24h]`. `--api-key [<key>|-]` uses an API key instead of the master key: without a value,
`ZENITH_API_KEY`; with `-`, read from stdin (a value typed on the command line works but warns).

### plugin

```bash
zen plugin keygen acme                                  # ~/.zenith/keys/acme.pub and acme.priv
zen plugin sign plugins/my-plugin.ts --author=acme      # plugins/my-plugin.ts.manifest.json
```

The file goes first and options only as `--name=value`: `--author` (required), `--version`, `--permissions`,
`--key`, `--contact`. The private key comes from `--key`, `ZENITH_PLUGIN_KEY` or `~/.zenith/keys/<author>.priv`.
`--key=-` reads it from stdin. `keygen` creates the private key with mode 600 and never overwrites one.

## Where the engine comes from

`zen init` writes `"@zuccadev-labs/zenith": "jsr:@zuccadev-labs/zenith@^<version>"`. Run from a
checkout of the Zenith monorepo it links the local `zenith-backend/` instead and copies its `deno.lock`, to try
engine changes before publishing. `ZENITH_ENGINE=jsr|local` forces either.

## License

MIT
