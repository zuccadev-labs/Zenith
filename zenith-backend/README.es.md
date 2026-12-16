# @zuccadev-labs/zenith

[English](./README.md) | **Español**

El motor de Zenith: un backend para Deno compatible con Parse Server, compuesto con traits de
[barrits](https://jsr.io/@zuccadev-labs/barrits). Es el **SDK de servidor** junto con el CLI `zen`
([`@zuccadev-labs/zenith-cli`](https://jsr.io/@zuccadev-labs/zenith-cli)). Las apps que solo hablan con un
servidor en marcha usan el SDK de cliente, [`@zuccadev-labs/zenith-client`](https://www.npmjs.com/package/@zuccadev-labs/zenith-client).

Normalmente este paquete no se importa a mano: `zen init` crea un proyecto que depende de él.

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen init myapp && cd myapp && zen dev
```

## Exportaciones

| Ruta | Contenido |
|---|---|
| `@zuccadev-labs/zenith` | `Zen` (Cloud, DB, Config, Logger, Shell, App…), `createZenithApp(config)`, `selectTraits`, los traits de negocio y los adaptadores |
| `@zuccadev-labs/zenith/openapi` | `generateProjectOpenApi(config)`: la especificación OpenAPI 3.1 de un proyecto sin arrancarlo |
| `@zuccadev-labs/zenith/plugin-signing` | Firma de plugins con Ed25519 y almacén de confianza (lo usa `zen plugin`) |

Cloud Code en un proyecto:

```ts
import { Zen } from "@zuccadev-labs/zenith";

// Una función sin validador es solo de master; requireUser la abre a los usuarios con sesión iniciada.
Zen.Cloud.define("hello", (req) => ({ message: `hola ${req.params.name ?? "mundo"}` }), { requireUser: true });
Zen.Cloud.beforeSave("Todo", (req) => { if (!req.object.title) throw new Error("title is required"); });
```

## Requisitos

- Deno, ejecutado con `--unstable-kv` (el motor usa Deno KV). La CI lo prueba en Deno 2.9.8; `create-zenith`
  rechaza cualquier versión anterior a 2.4.
- MongoDB (el adaptador de base de datos por defecto). Sin `databaseURI` el motor se conecta a
  `mongodb://localhost:27614`.
- Los usuarios y las sesiones vienen de engine-auth (`config.engineAuth`, ADR-012): un engine-auth en marcha y
  la biblioteca nativa `libzutool_auth_core` (engine-auth 0.2.0; si no, la fachada anterior `libzutool_auth`), que
  el motor carga por FFI (`--allow-ffi`) desde `engineAuth.libDir`, `$SYNCBIN_LIB_DIR` o `$ZUTOOL_LIB_DIR` para
  verificar los access tokens. Sin `engineAuth` las rutas de usuario responden 503.

No he ejecutado el motor en Deno 2.4 propiamente; 2.9.8 es la versión que usa la CI.

## Modelo de acceso

Cada ruta declara quién puede llamarla (ADR-013): `public`, `user` (sesión o API key) o `master`. Las rutas
que no declaran nada son `master`. El `/openapi.json` en vivo documenta exactamente las rutas que monta el
router, con ese acceso como su `security`.

- **Master key:** la clave estática solo se acepta desde localhost. Una dirección reenviada
  (`X-Forwarded-For`, aunque venga de un proxy de confianza) nunca cuenta como localhost. El acceso master
  por la red usa un `Zen-Internal-Token`: un JWT RS256 firmado con la clave de la app, de 5 minutos como
  máximo. En producción sin Vault está apagado salvo `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo`.
- **API keys:** una key llega a una ruta `user` solo dentro de sus scopes (`data:read`, `data:write`…), y una
  ruta que no declara scope no acepta API keys. Cualquier key puede limitarse a IPs o rangos CIDR
  (`allowedIps`). El scope `*` actúa como la master key, así que es solo para keys secretas (`sk_`), que
  entonces deben tener una lista de IPs permitidas (no `0.0.0.0/0` ni `::/0`) y caducar en 90 días como
  máximo. Ninguna API key, ni siquiera con `*`, puede crear, rotar ni revocar keys (ADR-015).
- **Almacenamiento de las keys:** con un `databaseURI` de MongoDB (`mongodb://` o `mongodb+srv://`) las keys se
  guardan en la base de datos y las comparten todas las instancias; si no, viven en memoria y se pierden al
  reiniciar.
- **Key de arranque:** fuera del modo producción (`--mode=production` o `ZENITH_MODE=production`), una app sin
  ninguna key activa recibe una al arrancar: una key `sk_live` con scope `*`, válida 24 horas y solo desde
  `127.0.0.1` y `::1`, impresa una vez en stdout. En modo producción no se crea nada; las keys se crean con
  `zen api-keys create`.

## Licencia

MIT
