# @zuccadev-labs/zenith

**English** | [Español](https://github.com/zuccadev-labs/Zenith/blob/main/zenith-backend/README.es.md)

The Zenith engine: a Parse Server–compatible backend for Deno, composed from
[barrits](https://jsr.io/@zuccadev-labs/barrits) traits. This is the **server SDK** together with the
`zen` CLI ([`@zuccadev-labs/zenith-cli`](https://jsr.io/@zuccadev-labs/zenith-cli)). Apps that only
talk to a running server use the client SDK, [`@zuccadev-labs/zenith-client`](https://www.npmjs.com/package/@zuccadev-labs/zenith-client).

You normally do not import this package by hand: `zen init` creates a project that depends on it.

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen init myapp && cd myapp && zen dev
```

## Exports

| Path | Contents |
|---|---|
| `@zuccadev-labs/zenith` | `Zen` (Cloud, DB, Config, Logger, Shell, App…), `createZenithApp(config)`, `selectTraits`, the business traits and adapters |
| `@zuccadev-labs/zenith/openapi` | `generateProjectOpenApi(config)`: the OpenAPI 3.1 spec of a project without starting it |
| `@zuccadev-labs/zenith/plugin-signing` | Ed25519 plugin signing and trust store (used by `zen plugin`) |

Cloud code in a project:

```ts
import { Zen } from "@zuccadev-labs/zenith";

// A function without a validator is master-only; requireUser opens it to signed-in users.
Zen.Cloud.define("hello", (req) => ({ message: `hola ${req.params.name ?? "mundo"}` }), { requireUser: true });
Zen.Cloud.beforeSave("Todo", (req) => { if (!req.object.title) throw new Error("title is required"); });
```

## Requirements

- Deno, run with `--unstable-kv` (the engine uses Deno KV). CI tests it on Deno 2.9.8; `create-zenith`
  refuses anything older than 2.4.
- MongoDB (the default database adapter). Without `databaseURI` the engine connects to
  `mongodb://localhost:27614`.
- Users and sessions come from engine-auth (`config.engineAuth`, ADR-012): a running engine-auth, and the
  native library `libzutool_auth_core` (engine-auth 0.2.0; else the older `libzutool_auth` facade), which the
  engine loads through FFI (`--allow-ffi`) from `engineAuth.libDir`, `$SYNCBIN_LIB_DIR` or `$ZUTOOL_LIB_DIR` to
  verify access tokens. Without `engineAuth` the user routes
  answer 503.

I have not run the engine on Deno 2.4 itself; 2.9.8 is the version CI uses.

## Access model

Every route declares who may call it (ADR-013): `public`, `user` (session or API key) or `master`.
Routes that declare nothing are `master`. The live `/openapi.json` documents exactly the routes the
router mounts, with this access as its `security`.

- **Master key:** the static key is accepted only from localhost. A forwarded address
  (`X-Forwarded-For`, even from a trusted proxy) never counts as localhost. Master access over the network
  takes a `Zen-Internal-Token`: an RS256 JWT signed with the app's key, living 5 minutes at most. In
  production without Vault it is off unless `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo`.
- **API keys:** a key reaches a `user` route only within its scopes (`data:read`, `data:write`…), and
  a route that declares no scope does not accept API keys. Any key may be locked to IPs or CIDR ranges
  (`allowedIps`). Scope `*` acts as the master key, so it is only for secret keys (`sk_`), which must
  then have an allowlist (not `0.0.0.0/0` or `::/0`) and expire within 90 days. No API key, not even
  `*`, can create, rotate or revoke keys (ADR-015).
- **Key storage:** with a MongoDB `databaseURI` (`mongodb://` or `mongodb+srv://`) keys are stored in
  the database and shared by every instance; otherwise they live in memory and are lost on restart.
- **Bootstrap key:** outside production mode (`--mode=production` or `ZENITH_MODE=production`), an app
  with no active key gets one at boot: an `sk_live` key with scope `*`, valid for 24 hours and only from
  `127.0.0.1` and `::1`, printed once to stdout. In production mode nothing is created; keys are
  made with `zen api-keys create`.

## License

MIT
