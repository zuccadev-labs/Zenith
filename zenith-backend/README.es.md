# @zuccadev-labs/zenith

[English](./README.md) | **Español**

Un backend como servicio para [Deno](https://deno.com), compatible con los SDK y la API REST de Parse Server. Clases,
usuarios, roles, permisos, archivos, consultas en vivo, cloud code, trabajos y webhooks vienen con el motor. CMS, CRM,
ERP, facturación, videollamadas, vectores o multiempresa son piezas que enciendes en cada proyecto.

[Documentación](https://zuccadev-labs.github.io/Zenith/) ·
[Cambios](https://github.com/zuccadev-labs/Zenith/blob/main/CHANGELOG.md) ·
[Incidencias](https://github.com/zuccadev-labs/Zenith/issues)

## Empezar

Necesitas Deno y un MongoDB en `localhost:27017`. Para tener uno en tu equipo:
`docker run -d --name zenith-mongo -p 127.0.0.1:27017:27017 mongo:9`.

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen init my_app
cd my_app
zen dev                 # http://localhost:1409, con recarga en caliente
```

`zen init` crea el proyecto y una master key aleatoria en `.env`. Guarda un objeto con ella, desde la carpeta del
proyecto:

```bash
set -a; . ./.env; set +a

curl http://localhost:1409/classes/Todo \
  -H "X-Parse-Application-Id: $ZENITH_APP_ID" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"title": "Comprar leche", "done": false}'
```

La API de tu proyecto, ruta por ruta, está en http://localhost:1409/swagger.

## ¿Qué paquete necesito?

| Paquete | Para qué |
| --- | --- |
| `@zuccadev-labs/zenith` (este, JSR) | escribir cloud code, o incrustar el motor en tu propio servidor Deno |
| [`@zuccadev-labs/zenith-cli`](https://jsr.io/@zuccadev-labs/zenith-cli) (JSR) | crear, ejecutar, compilar y operar un proyecto con `zen` |
| [`@zuccadev-labs/zenith-client`](https://www.npmjs.com/package/@zuccadev-labs/zenith-client) (npm) | llamar a un Zenith en marcha desde el navegador, Node, Deno o React |

## Cloud code

`cloud/main.ts` guarda la lógica de tu servidor:

```ts
import { Zen } from "@zuccadev-labs/zenith";

// La pueden llamar los usuarios con sesión. Sin validador, una función es solo para la master key.
Zen.Cloud.define(
  "hello",
  (request) => ({ message: `Hola, ${request.params.name ?? "mundo"}` }),
  { requireUser: true },
);

// Se ejecuta antes de guardar cualquier Todo, venga del cliente que venga.
Zen.Cloud.beforeSave("Todo", (request) => {
  if (!request.object.title) throw new Error("falta el título");
});
```

## Incrustar el motor

Sin el CLI, en un servidor tuyo (`deno run -A --unstable-kv server.ts`):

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
if (!handler) throw new Error("Zenith arrancó sin rutas HTTP");
Deno.serve({ port }, handler);
```

## Configuración

Las opciones que tocarás primero; el resto está en el tipo `ZenithConfig`.

| Opción | Qué hace |
| --- | --- |
| `appId`, `masterKey` | Identifican la app y a quien la administra. La master key, fuera del código |
| `databaseURI` | El MongoDB de la app. La ruta nombra la base (`/my_app`); sin ella, la nombra `appId` |
| `port`, `serverURL` | Dónde escucha (1409 por defecto) y su URL |
| `publicServerURL` | La dirección que usan los clientes, cuando hay un proxy delante |
| `cloudCodePath`, `pluginsPath` | Tus funciones y triggers, y tus propios plugins |
| `features` | Piezas encendidas o apagadas: `{ cms: true, crm: true }`. [La lista completa](https://zuccadev-labs.github.io/Zenith/docs/users/piezas) |
| `engineAuth` | Cuentas y sesiones. Sin ella, las rutas de usuario responden 503 |

## Seguro por defecto

- **Cada ruta declara quién puede llamarla:** cualquiera, un usuario con sesión o master. La que no declara nada es
  para master. `/openapi.json` documenta exactamente las rutas montadas, con su acceso.
- **La master key solo vale desde localhost,** nunca a través de un proxy. Por red, se administra con un token firmado
  que dura cinco minutos como máximo.
- **Las API keys llegan solo a lo que permiten sus ámbitos,** se pueden atar a direcciones IP y ninguna puede crear ni
  revocar otras.

Más en [Seguridad](https://zuccadev-labs.github.io/Zenith/docs/users/seguridad).

## Requisitos

- Deno 2.4 o posterior, con `--unstable-kv`. El CI usa la 2.9.8; no he probado las anteriores.
- MongoDB.
- Para cuentas y sesiones, un engine-auth en marcha y su librería nativa
  ([cómo configurarlo](https://zuccadev-labs.github.io/Zenith/docs/users/usuarios-y-sesiones)).

## Exportaciones

| Ruta | Contenido |
| --- | --- |
| `@zuccadev-labs/zenith` | `Zen`, `createZenithApp`, los tipos de la configuración, los traits de negocio y los adaptadores |
| `@zuccadev-labs/zenith/openapi` | `generateProjectOpenApi(config)`: la especificación OpenAPI 3.1 de un proyecto sin arrancarlo |
| `@zuccadev-labs/zenith/plugin-signing` | Firma Ed25519 de plugins y almacén de confianza, los que usa `zen plugin` |

## Licencia

MIT
