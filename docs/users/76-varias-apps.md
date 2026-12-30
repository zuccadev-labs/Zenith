---
description: "Cómo servir varias apps desde un proceso y un puerto, cada una con su ruta, su base de datos, sus claves y su Cloud Code, o meterlas dentro de otro servidor."
tipo: guia
---

# ¿Cómo sirvo varias apps desde un solo servidor?

Con una lista de apps en `zen.config.ts`, cada una con su ruta. `zen dev` y `zen compile` las sirven todas, en un puerto o
en uno por app. Cada una tiene su base de datos, sus claves y su Cloud Code. Es lo que en Parse Server se hace con dos `ParseServer` en un Express.

## De Parse Server a Zenith

En Parse Server:

```js
const prod = new ParseServer({
  databaseURI: "mongodb://localhost:27017/prod",
  cloud: "./cloud/main.js",
  appId: process.env.PROD_APP_ID,
  masterKey: process.env.PROD_MASTER_KEY,
  serverURL: "http://localhost:1337/prod",
});
const dev = new ParseServer({/* lo mismo, con /dev */});
await prod.start();
await dev.start();

app.use("/prod", prod.app);
app.use("/dev", dev.app);
app.listen(1337);
```

En Zenith:

```ts title="zen.config.ts"
import type { ZenithMount } from "@zuccadev-labs/zenith";

const env = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Falta ${name}`);
  return value;
};

export default [
  {
    path: "/prod",
    cloud: "./cloud/main.ts",
    config: {
      appId: env("PROD_APP_ID"),
      masterKey: env("PROD_MASTER_KEY"),
      databaseURI: env("PROD_DATABASE_URI"), // mongodb://localhost:27017/prod
      serverURL: "http://localhost:1337/prod",
      port: 1337, // el de todas, si las demás no dicen otro
    },
  },
  {
    path: "/dev",
    cloud: "./cloud/main.ts",
    config: {
      appId: env("DEV_APP_ID"),
      masterKey: env("DEV_MASTER_KEY"),
      databaseURI: env("DEV_DATABASE_URI"), // mongodb://localhost:27017/dev
      serverURL: "http://localhost:1337/dev",
    },
  },
] satisfies ZenithMount[];
```

```bash
zen dev       # las dos, con recarga en caliente
zen compile   # las dos en un binario
```

`serverURL` es la dirección pública de cada app, con su ruta. En producción, pon la de verdad.

## Un puerto para todas, o uno por app

- **El mismo puerto:** lo pones en la primera app. Las que no dicen `port` usan ese.
- **Un puerto por app:** pon un `port` distinto en cada `config`. Así puedes abrir uno al público y dejar otro en la red
  interna. Con puertos distintos, dos apps pueden tener la misma ruta, por ejemplo `/`.

```ts
export default [
  { path: "/", cloud: "./cloud/main.ts", config: { ...prod, port: 1337 } },
  { path: "/", cloud: "./cloud/main.ts", config: { ...dev, port: 1338 } },
];
```

Siguen siendo un solo proceso: si se cae, se caen las dos. `/health` y `/ready` responden en cada puerto por sus apps.

## Desde tu propio programa

`serveZenith` recibe la misma lista, si prefieres tu propio archivo de arranque:

```ts title="main.ts"
import { serveZenith } from "@zuccadev-labs/zenith";

await serveZenith([
  { path: "/prod", config: prod, cloud: "./cloud/main.ts" },
  { path: "/dev", config: dev, cloud: "./cloud/main.ts" },
], { port: 1337 }); // sin `port`, el de cada app
```

Se arranca con `deno run -A --unstable-kv main.ts`.

## Cloud Code de cada app

`cloud` es una función, o la ruta de un módulo que exporta una por defecto. En Parse Server el módulo usa `Parse` a secas;
aquí la función recibe `Zen`:

```ts title="cloud/main.ts"
import type { ZenithCloudFunction } from "@zuccadev-labs/zenith";

export default ((Zen) => {
  Zen.Cloud.define("hola", () => "Hola", { public: true });

  Zen.Cloud.beforeSave("Pedido", (req) => {
    if (!req.object.total) throw new Error("Falta el total");
  });
}) satisfies ZenithCloudFunction;
```

- **Registra dentro de la función.** Corre una vez por app, y lo que define es solo de esa app: otra no puede llamarlo, ni lo
  ve en `/functions`, `/openapi.json` o MCP. Dos apps pueden usar el mismo módulo, o dar el mismo nombre a cosas distintas.
- **Lo que registras fuera es de todas**: al principio de `main.ts`, en un módulo que importas o con `cloudCodePath`. Si una
  app define algo con el mismo nombre, en ella gana lo suyo.
- **Dentro de una función, un trigger, un job o un temporizador,** `Zen.DB`, `Zen.Cloud.run` y lo demás trabajan sobre su app.
- **Fuera de toda app,** con varias en el proceso, `Zen.DB` lanza un error en lugar de elegir una. Di cuál con
  `Zen.App("otraApp").DB`: corren los triggers y los permisos de esa app.
- La ruta de `cloud` parte de la carpeta desde la que arrancas. `zen compile` la mete en el binario; si compilas con
  `deno compile`, importa la función y pásala.
- Con una lista de apps, `zen compile` enlaza solo lo que nombran `cloud` y `cloudCodePath`, no toda la carpeta `cloud/`.

| De cada app                                                           | De todo el proceso                                                |
| --------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Base de datos, claves, usuarios, sesiones y archivos                  | Variables de entorno, y los servicios que se configuran con ellas |
| Funciones, triggers, jobs, horarios y rutas propias                   | Los comandos que permite `Zen.Shell`                              |
| Esquemas, permisos, micro-apps, canales y eventos                     | `Zen.Plugins`                                                     |
| Celdas, trabajadores de cola, agentes, licencias, correo y calendario | CPU y memoria: una app que las agota frena a las demás            |

No es un aislamiento de seguridad entre desconocidos: todo el código corre en el mismo proceso. Para eso, un proceso por app.

## Rutas

- `/prod` atiende `/prod` y `/prod/…`, nunca `/production`. Si dos rutas valen, gana la más larga. Una app puede ir en `/`.
- Dos apps pueden compartir ruta si cada petición lleva su `X-Parse-Application-Id`.
- `/health` y `/ready`, en la raíz, responden por todas.
- Las URL de archivos, los metadatos de OAuth, LiveQuery (`/prod/livequery?appId=…`) y los medios llevan la ruta de su app.

El arranque se detiene si dos apps tienen el mismo `appId` o si una falla. Si dos usan la misma base de datos, avisa en el
log y sigue: verían los mismos objetos, así que comprueba que es lo que quieres.

## Dentro de otro servidor

`mountZenith` recibe la misma lista y devuelve un `handler` sin abrir ningún puerto. Es el equivalente de `app.use`:

```ts
import { mountZenith } from "@zuccadev-labs/zenith";

const zenith = await mountZenith([{ path: "/prod", config: prod, cloud: "./cloud/main.ts" }]);

Deno.serve((req, info) => new URL(req.url).pathname === "/" ? new Response("Mi web") : zenith.handler(req, info));
```

Dale la URL entera, con `/prod`, y el segundo argumento: lleva la IP del cliente, y sin ella la master key se rechaza.
Al terminar, llama a `zenith.stop()`.

Con Hono, en Deno:

```ts
app.all("/prod/*", (c) => zenith.handler(c.req.raw, c.env));
Deno.serve(app.fetch);
```

Con Express hay que pasar de su petición a una `Request`. **LiveQuery y los medios no funcionan a través de Express**,
porque un WebSocket no cabe en ese paso; el resto, sí. Pon esto antes de cualquier `express.json()`, que se quedaría con
el cuerpo:

```ts
import { Readable } from "node:stream";

app.use(async (req, res, next) => {
  if (!/^\/prod(\/|$)/.test(req.path)) return next();
  const answer = await zenith.handler(
    new Request(`http://${req.headers.host}${req.originalUrl}`, {
      method: req.method,
      headers: req.headers as HeadersInit,
      body: ["GET", "HEAD"].includes(req.method) ? undefined : Readable.toWeb(req) as ReadableStream,
    }),
    {
      remoteAddr: {
        transport: "tcp",
        hostname: req.socket.remoteAddress!,
        port: req.socket.remotePort!,
      },
    },
  );
  res.status(answer.status).setHeaders(answer.headers);
  if (answer.body) Readable.fromWeb(answer.body as never).pipe(res);
  else res.end();
});
```

## Escalar

- Cada réplica sirve todas las apps de su lista. Zenith no reparte apps entre réplicas ni las mueve.
- Las réplicas las añade y las quita el autoescalado del chart de Helm (`autoscaling.enabled`), según la carga del conjunto.
  Necesitan archivos compartidos: [Producción](./13-produccion.md).
- Una app que necesita su propia escala, o que no debe notar a las demás, va en su propio despliegue.

## Sigue por aquí

- [Varias bases de datos](./25-varias-bases-de-datos.md): una sola app con sus clases repartidas en varias bases.
- [Micro-apps](./20-micro-apps.md): varios productos sobre los mismos usuarios y la misma base.
- [Migrar desde Parse Server](./16-migrar-desde-parse-server.md)
