# @zuccadev-labs/zenith

**English** | [Español](https://github.com/zuccadev-labs/Zenith/blob/main/zenith-backend/README.es.md)

A backend as a service for [Deno](https://deno.com), compatible with the Parse Server SDKs and REST API. Classes,
users, roles, permissions, files, live queries, cloud code, jobs and webhooks come with the engine. CMS, CRM, ERP,
billing, video calls, vectors or multi-tenancy are pieces you switch on per project.

[Documentation](https://zuccadev-labs.github.io/Zenith/) ·
[Changelog](https://github.com/zuccadev-labs/Zenith/blob/main/CHANGELOG.md) ·
[Issues](https://github.com/zuccadev-labs/Zenith/issues)

## Quick start

You need Deno and a MongoDB on `localhost:27017`. For a local one:
`docker run -d --name zenith-mongo -p 127.0.0.1:27017:27017 mongo:9`.

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen init my_app
cd my_app
zen dev                 # http://localhost:1409, with hot reload
```

`zen init` writes the project and a random master key in `.env`. Save an object with it, from the project folder:

```bash
set -a; . ./.env; set +a

curl http://localhost:1409/classes/Todo \
  -H "X-Parse-Application-Id: $ZENITH_APP_ID" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"title": "Buy milk", "done": false}'
```

The API of your project, route by route, is at http://localhost:1409/swagger.

## Which package do I need?

| Package                                                                                            | Use it to                                                     |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `@zuccadev-labs/zenith` (this one, JSR)                                                            | write cloud code, or embed the engine in your own Deno server |
| [`@zuccadev-labs/zenith-cli`](https://jsr.io/@zuccadev-labs/zenith-cli) (JSR)                      | create, run, compile and operate a project with `zen`         |
| [`@zuccadev-labs/zenith-client`](https://www.npmjs.com/package/@zuccadev-labs/zenith-client) (npm) | call a running Zenith from the browser, Node, Deno or React   |

## Cloud code

`cloud/main.ts` holds your server logic:

```ts
import { Zen } from "@zuccadev-labs/zenith";

// Callable by signed-in users. Without a validator, a function is for the master key only.
Zen.Cloud.define(
  "hello",
  (request) => ({ message: `Hello, ${request.params.name ?? "world"}!` }),
  { requireUser: true },
);

// Runs before every save of a Todo, whichever client sends it.
Zen.Cloud.beforeSave("Todo", (request) => {
  if (!request.object.title) throw new Error("title is required");
});
```

## Embed the engine

Without the CLI, in a server of yours (`deno run -A --unstable-kv server.ts`):

```ts
import { createZenithApp } from "@zuccadev-labs/zenith";

const port = 1409;
const { handler } = await createZenithApp({
  appId: "my_app",
  masterKey: Deno.env.get("ZENITH_MASTER_KEY")!,
  databaseURI: "mongodb://localhost:27017/my_app",
  serverURL: `http://localhost:${port}`,
  port,
});
if (!handler) throw new Error("Zenith started without HTTP routes");
Deno.serve({ port }, handler);
```

## Configuration

The options you will touch first; the rest are in the `ZenithConfig` type.

| Option                         | What it does                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `appId`, `masterKey`           | Identify the app and its administrator. Keep the master key out of the code                                             |
| `databaseURI`                  | MongoDB of the app. The path names the database (`/my_app`); without it, `appId` does                                   |
| `port`, `serverURL`            | Where it listens (1409 by default) and its URL                                                                          |
| `publicServerURL`              | The address clients use, when a proxy sits in front                                                                     |
| `cloudCodePath`, `pluginsPath` | Your functions and triggers, and your own plugins                                                                       |
| `features`                     | Pieces on or off: `{ cms: true, crm: true }`. [The full list](https://zuccadev-labs.github.io/Zenith/docs/users/piezas) |
| `engineAuth`                   | Accounts and sessions. Without it, the user routes answer 503                                                           |

## Security by default

- **Every route declares who may call it:** public, a signed-in user, or master. One that declares nothing is for
  master. `/openapi.json` documents exactly the routes that are mounted, with their access.
- **The master key works only from localhost,** never through a proxy. Over the network, administration takes a signed
  token that lasts five minutes at most.
- **API keys reach only what their scopes allow,** can be tied to IP addresses, and none can create or revoke others.

More in [Security](https://zuccadev-labs.github.io/Zenith/docs/users/seguridad).

## Requirements

- Deno 2.4 or later, with `--unstable-kv`. CI runs on 2.9.8; I have not tested the older ones.
- MongoDB.
- For accounts and sessions, a running engine-auth and its native library
  ([how to set it up](https://zuccadev-labs.github.io/Zenith/docs/users/usuarios-y-sesiones)).

## Exports

| Path                                   | Contents                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------- |
| `@zuccadev-labs/zenith`                | `Zen`, `createZenithApp`, the configuration types, the business traits and the adapters |
| `@zuccadev-labs/zenith/openapi`        | `generateProjectOpenApi(config)`: the OpenAPI 3.1 spec of a project without starting it |
| `@zuccadev-labs/zenith/parse`          | `useParse(Parse)`: runs Cloud Code written for Parse Server, with your own `npm:parse`  |
| `@zuccadev-labs/zenith/plugin-signing` | Plugin signing (post-quantum hybrid or Ed25519) and trust store, used by `zen plugin`   |

## License

MIT
