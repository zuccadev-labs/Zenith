---
description: "Un servidor Zenith con zen y una app que lo usa con el SDK de cliente."
tipo: tutorial
---

# ¿Cómo levanto un servidor y le hablo desde una app?

Con `zen init` y `zen dev` tienes un servidor en `http://localhost:1337`; con `@zuccadev-labs/zenith-client`, una
app que guarda y consulta objetos en él.

## Qué vas a construir

Un backend con una clase `Todo`, una función de Cloud Code y un trigger, y un script de cliente que inicia sesión,
crea una tarea y la consulta.

## Antes de empezar

- Deno. La CI prueba con 2.9.8; `create-zenith` rechaza versiones anteriores a 2.4.
- MongoDB. Para probar: `docker run -d --name zenith-mongo -p 127.0.0.1:27017:27017 --memory 1g mongo:9`. El
  `.env` que genera `zen init` apunta a `mongodb://127.0.0.1:27017/<app>`. Publicar el puerto solo en `127.0.0.1`
  evita dejar una base sin contraseña abierta a la red.
- Para el paso 7, un engine-auth al que apunte `engineAuth` en `zen.config.ts` (ver
  [Usuarios y sesiones](./02-usuarios-y-sesiones.md)). Sin él, el resto funciona y las rutas de usuario responden
  503.

## Paso 1: instalar `zen`

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
```

Desde npm hay un atajo que comprueba que tienes Deno y crea el proyecto del paso 2:
`npm create @zuccadev-labs/zenith miapp`.

Desde un clon del repositorio, sin instalar nada:

```bash
alias zen="deno run -A --unstable-kv --config $PWD/zenith-cli/deno.json $PWD/zenith-cli/zen.ts"
```

Un proyecto creado así enlaza el motor de `zenith-backend/` en lugar del publicado. `ZENITH_ENGINE=jsr` o
`ZENITH_ENGINE=local` fuerzan uno u otro.

## Paso 2: crear el proyecto y arrancarlo

```bash
zen init miapp
cd miapp
zen dev
```

`zen init` genera `zen.config.ts`, `cloud/main.ts`, `plugins/`, `deno.json`, `.gitignore` y un `.env` con permisos
600 que lleva una master key aleatoria de 64 bytes y la URI de MongoDB. El `.env` no se sube a git. Nunca
sobrescribe un proyecto que ya existe.

Resultado esperado:

```bash
curl -H "X-Parse-Application-Id: miapp" http://localhost:1337/health
```

responde, y `http://localhost:1337/swagger` muestra la API del proyecto. `/openapi.json` documenta exactamente las
rutas que ha montado el router.

Toda petición lleva el Application ID, en la cabecera `X-Parse-Application-Id` o en el parámetro `?appId=`; sin él,
incluso `/health` responde 401. Solo `/openapi.json` y `/swagger` se sirven sin él. El `appId` es el nombre del
proyecto (`ZENITH_APP_ID` en `.env`).

## Paso 3: definir una clase

`/classes` solo acepta clases definidas antes ([ADR-014](../investigations/adr/14-classes-for-users.md)). Se
definen con la master key, que el servidor solo acepta desde localhost:

```bash
source .env
curl -X POST http://localhost:1337/schemas/Todo \
  -H "X-Parse-Application-Id: $ZENITH_APP_ID" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"fields": {"title": {"type": "String"}, "done": {"type": "Boolean"}}}'
```

Resultado esperado: la respuesta trae el esquema de `Todo` con sus dos campos.

## Paso 4: escribir Cloud Code

En `cloud/main.ts`:

```ts
import { Zen } from "@zuccadev-labs/zenith";

Zen.Cloud.define("hello", (req) => ({ message: `hello ${req.params.name ?? "world"}` }), { requireUser: true });

Zen.Cloud.beforeSave("Todo", (req) => {
  if (!req.object.title) throw new Error("title is required");
});
```

`zen dev` recarga solo. Una función sin validador solo la puede llamar la master key; `requireUser: true` la abre a
usuarios con sesión y `public: true`, a cualquiera ([ADR-013](../investigations/adr/13-composition-and-access.md)).

```bash
curl -X POST http://localhost:1337/functions/hello \
  -H "X-Parse-Application-Id: $ZENITH_APP_ID" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" -d '{"name":"zen"}'
```

Resultado esperado: `{"result":{"message":"hello zen"}}`.

## Paso 5: elegir la credencial

| Credencial        | Para                           | Cómo                                                                                                  |
| ----------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Sesión de usuario | Apps de usuario final          | `ZenithUser.logIn`. Necesita `engineAuth`                                                             |
| API key `sk_`     | Backends de confianza          | `zen api-keys create --name ci --env test --allowed-ips 203.0.113.10`. La key se muestra una sola vez |
| API key `pk_`     | Lectura pública                | Por defecto solo lee; una escritura responde 403                                                      |
| Master key        | Administración desde localhost | Está en `.env`. Nunca en un cliente                                                                   |

El detalle está en [Acceso y API keys](./04-acceso-y-api-keys.md).

## Paso 6: instalar el SDK de cliente

```bash
npm install @zuccadev-labs/zenith-client
```

## Paso 7: la app

```ts
import { Zenith, ZenithObject, ZenithQuery, ZenithUser } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "miapp", serverURL: "http://localhost:1337" });

await ZenithUser.logIn("alice", "s3cret");

const todo = new ZenithObject("Todo");
todo.set({ title: "Buy milk", done: false });
await todo.save(); // POST /classes/Todo

const open = await new ZenithQuery("Todo").equalTo("done", false).limit(10).find();
```

Con React: `import { ZenithProvider, useZenithQuery } from "@zuccadev-labs/zenith-client/react"`. Hay un ejemplo
completo con Vite en `sdk/Typescript/example/vite-react-app`.

La tarea se guarda con la ACL de quien la crea: solo `alice` la lee y la modifica. Zenith no hace públicos los
objetos que llegan sin ACL, como Parse Server. Con una API key y sin sesión no hay creador, así que la petición tiene
que traer su propia ACL; sin ella responde 400 con código 123. Con una key creada con `zen api-keys create`:

```bash
curl -X POST http://localhost:1337/classes/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-API-Key: $ZENITH_API_KEY" -H "Content-Type: application/json" \
  -d '{"title": "Buy milk", "done": false, "ACL": {"*": {"read": true}}}'
```

Límites de las consultas y lotes, para cualquier credencial:

| Qué      | Límite                                                                     |
| -------- | -------------------------------------------------------------------------- |
| `limit`  | 100 por defecto; un valor mayor que 1000 se queda en 1000                  |
| `skip`   | De 0 a 100 000; fuera de ese rango, 400                                    |
| `/batch` | De 1 a 50 operaciones por petición; se ejecutan una a una, sin transacción |

## Comprueba el resultado

`open` contiene la tarea recién creada. Con la master key, `GET /classes/Todo` la devuelve también.

## Llevarlo a producción

```bash
zen compile --output miapp-server
```

Genera un binario con `cloud/` y `plugins/` dentro, que arranca en modo producción (`--mode=production` queda
dentro del binario). `zen deploy` compila el mismo binario; con `--target docker` construye además una imagen y
con `--target k8s` escribe un manifiesto, sin aplicarlo ([El comando zen](./12-cli-zen.md#zen-deploy)).

Qué cambia en modo producción:

| Qué                                      | En desarrollo                                                                                                             | En producción                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cloud Code                               | Se importa de `cloudCodePath` al arrancar                                                                                 | No se importa: vale lo que `zen compile` enlazó dentro del binario. Cambiar `cloud/` exige compilar otra vez                                     |
| `plugins.lock.json`                      | Opcional; si existe, un hash distinto detiene el arranque                                                                 | Obligatorio cuando la carpeta de plugins tiene archivos `.ts` o `.js` (`zen plugins-lock`). Un plugin que no está en el lock detiene el arranque |
| Un plugin alterado o que falla al cargar | Detiene el arranque. `ZENITH_ALLOW_UNVERIFIED_PLUGINS=true` lo salta con un aviso en el log                               | Detiene el arranque; `ZENITH_ALLOW_UNVERIFIED_PLUGINS` no cuenta                                                                                 |
| Plugins                                  | Se comprueban y se importan de `pluginsPath`                                                                              | Los del binario de `zen compile`, comprobados al compilar; la carpeta junto al binario no se lee                                                 |
| Key de arranque                          | Se crea una `sk_live` de 24 h si la app no tiene keys ([Acceso y API keys](./04-acceso-y-api-keys.md#la-key-de-arranque)) | No se crea                                                                                                                                       |
| Credenciales de RustFS                   | `admin`/`admin` si faltan `RUSTFS_ACCESS_KEY` y `RUSTFS_SECRET_KEY`                                                       | Ninguna fija: el almacenamiento de objetos falla al usarse                                                                                       |

Si hay un trust store de autores (`zen plugin`), cada plugin necesita su `<archivo>.manifest.json` firmado
(`zen plugin sign <archivo> --author=<id>`). Un plugin sin manifiesto o con una firma que no cuadra detiene el
arranque, como cualquier otro fallo de carga.

Antes, en desarrollo, un plugin alterado solo se saltaba con un aviso y hacía falta `ZENITH_STRICT_PLUGINS=true`
para detener el arranque. Lo cambié porque un hash que no cuadra es justo lo que el lock tiene que parar, también
en la máquina de quien desarrolla. `ZENITH_STRICT_PLUGINS` ya no hace nada y avisa de que está obsoleta;
`ZENITH_ALLOW_UNVERIFIED_PLUGINS=true` es la salida explícita para desarrollo, y en producción se ignora.

El modo producción es `--mode=production`, que el binario de `zen compile` ya lleva, o `ZENITH_MODE=production`
en el entorno: cualquiera de los dos activa toda la columna.

Sin `databaseURI`, el motor se conecta a `mongodb://localhost:27614`.

La base de MongoDB de la app es la que nombra la ruta de `databaseURI` (`shop` en
`mongodb://db:27017/shop?replicaSet=rs0`); si la URI no nombra ninguna, se usa el `appId`. Ahí van las clases, la
colección `_GlobalConfig` con las claves de firma y la colección del fan-out de LiveQuery. Un nombre que MongoDB no
acepta (con `.`, `/`, `$`, espacios…) detiene el arranque. Con el `.env` de `zen init` las dos coinciden, porque la
ruta es el `appId`.

## Siguientes pasos

- [Usuarios y sesiones](./02-usuarios-y-sesiones.md): engine-auth y lo que todavía responde 501.
- [Piezas y motores](./05-piezas-y-motores.md): qué traer encendido y qué apagar.
- [Referencia de la API](./08-referencia-de-la-api.md).
