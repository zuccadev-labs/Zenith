# Zenith

**English** | [Español](./README.es.md)

[![GitHub stars](https://img.shields.io/github/stars/zuccadev-labs/Zenith?style=social)](https://github.com/zuccadev-labs/Zenith/stargazers)

Backend as a service (BaaS) for Deno, compatible with the Parse Server SDKs and built on
[barrits](https://jsr.io/@zuccadev-labs/barrits): every capability of the engine is a trait that is switched on or
off in the project configuration.

The packages have been published since 2026-11-19: the engine and the CLI on JSR, and the client SDK and
`@zuccadev-labs/create-zenith` on npm. The versions are in [Publicación](docs/package/README.md). The documentation is written in
Spanish, published at https://zuccadev-labs.github.io/Zenith/ with its source in `docs/`; this file and the package
READMEs are in English, each with a Spanish version next to it (`README.es.md`).

## Two different SDKs: server and client

|                  | Server SDK                                                                                       | Client SDK                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| What for         | Building and running your backend                                                                | Letting an app (web, mobile, IoT) talk to a running Zenith |
| Packages         | `@zuccadev-labs/zenith` (the engine) and `@zuccadev-labs/zenith-cli` (the `zen` command), on JSR | `@zuccadev-labs/zenith-client`, on npm                     |
| Where it runs    | Deno 2.4 or later                                                                                | Browser, Node, Deno and React                              |
| Creates projects | Yes, with `zen init`                                                                             | No                                                         |
| Code             | `zenith-backend/`, `zenith-cli/`, `create-zenith/`                                               | `sdk/Typescript/`                                          |

`sdk/arduino/` also holds an MQTT library for Arduino and ESP32 (`ZenithIoT.h`, `ZenithIoT.cpp`) and an ESP32
example, meant for the `iot` feature (`features.iot`); I have not tested them against it. The other folders in `sdk/` are empty.

### Server

With `zen` installed:

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen init miapp
cd miapp && zen dev                                                          # http://localhost:1409
```

Or from npm (Node 20 or later), which checks for Deno and runs `zen init` for you; it does not need repeating
afterwards:

```bash
npm create @zuccadev-labs/zenith miapp
cd miapp && zen dev                                                          # with zen installed, as above
```

`zen init` creates the project; the engine stays a dependency and is not edited:

```
miapp/
├── zen.config.ts   app configuration (reads .env)
├── cloud/main.ts   Cloud Code: Zen.Cloud.define(...), triggers
├── plugins/        your own plugins
├── .env            secrets: random master key, MongoDB URI (not committed to git)
├── .gitignore      .env, .zenith/ (except the trusted keys), node_modules/ and the binary
├── .dockerignore   keeps .env out of docker build
└── deno.json       @zuccadev-labs/zenith → the engine
```

From a clone of this repository, `zen init` also copies the engine's `deno.lock`.

In development, a plugin that is not listed in `plugins.lock.json` loads anyway. In production (the `zen compile`
binary) only the ones listed with their hash load, and the file is required as soon as `plugins/` has any `.ts` or
`.js`; it is generated with `zen plugins-lock`.

### Client

```ts
import { Zenith, ZenithObject, ZenithQuery } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "miapp", serverURL: "http://localhost:1409" });
```

The full walkthrough, with what the server requires first (classes, users, keys), is in
[Primeros pasos](docs/users/01-primeros-pasos.mdx).

## Before using it for real

- The master key only works from localhost (an address forwarded by a proxy never counts as localhost), and the
  routes that run the server (`/schemas`, features, webhooks, automation, the ERP catalog…) are for it alone. With
  the default features, 152 of the 372 routes are `master`; which ones are open to users, and why, is in
  [Acceso y API keys](docs/users/05-seguridad.md).
- Users live in engine-auth: without `engineAuth` configured, the user routes respond 503.
- LiveQuery (`/livequery`) and the client SDK's media rooms (`/media/:roomId`) work across replicas only with
  `liveQuery.fanout: "mongo"`, the default in production ([LiveQuery](docs/users/08-livequery.md),
  [media rooms](docs/users/12-medios-en-tiempo-real.md)). What is missing is in
  [Lo que falta](docs/development/10-lo-que-falta.md).

## Repository

| Folder                                            | Contents                                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zenith-backend/`                                 | The engine: traits, security pipeline and adapters. [README](zenith-backend/README.md)                                                                                                                                                                                      |
| `zenith-dashboard-dev/`, `zenith-dashboard-core/` | The developer's dashboard: classes, rows, schema and permissions in the browser. [Guide](docs/users/42-panel-de-desarrollo.md)                                                                                                                                              |
| `zenith-dashboard-admin/`                         | The business dashboard: people sign in with their own account and see what their role allows. [Guide](docs/users/60-panel-del-negocio.md)                                                                                                                                   |
| `zenith-cli/`                                     | `zen`: init, dev, compile, generate, api-keys… [README](zenith-cli/README.md)                                                                                                                                                                                               |
| `create-zenith/`                                  | `npm create @zuccadev-labs/zenith`: checks for Deno and calls `zen init`                                                                                                                                                                                                    |
| `sdk/Typescript/`                                 | Client SDK and an example with Vite and React. [README](sdk/Typescript/README.md)                                                                                                                                                                                           |
| `docs/`                                           | Documentation, published at https://zuccadev-labs.github.io/Zenith/. By area: [usage](docs/users/README.md), [development](docs/development/README.md), [research](docs/investigations/README.md), [publishing](docs/package/README.md) and [agents](docs/agents/README.md) |
| `site/`                                           | Configuration of the documentation site and the generated API reference. It is built by zudocs, which lives in the public [zuix](https://github.com/zuccadev-labs/zuix) repository: `.github/workflows/pages.yml` fetches it at a pinned commit                             |
| `lab-infra/`                                      | Lab with every service (Proxmox and Docker). [Recreating it](docs/development/07-laboratorio.md)                                                                                                                                                                            |
| `k8s/`, `infra/`, `observability/`                | Helm chart, image registry, Terraform and dashboards                                                                                                                                                                                                                        |

For AI agents: `AGENTS.md`. Security: `SECURITY.md`.

## Give it a star

If Zenith is useful to you, give it a [star on GitHub](https://github.com/zuccadev-labs/Zenith): it helps other
people find the project and tells me it is worth carrying on.

## License

MIT. See [LICENSE](LICENSE).
