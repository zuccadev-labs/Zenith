---
description: "Cloud Code en Zenith: funciones con validadores, triggers, clases definidas en código, rutas HTTP propias y Zen.DB."
tipo: guia
---

# Cloud Code

Cloud Code es el código de tu servidor que vive junto a tus datos: funciones que la app llama por su nombre y
triggers que corren antes o después de guardar, borrar o leer. Se escribe con `Zen.Cloud`, la misma API que
`Parse.Cloud`, en `cloud/main.ts`.

```ts
// cloud/main.ts
import { Zen } from "@zuccadev-labs/zenith";

Zen.Cloud.define("hello", (req) => ({ message: `hello ${req.params.name ?? "world"}` }), { public: true });
```

`zen dev` recarga los cambios solo. En un binario de `zen compile`, Cloud Code va dentro y cambiarlo exige compilar
otra vez ([Producción](./13-produccion.md)).

## Funciones

Una función recibe `req` (con `params`, `user` y `master`) y devuelve el resultado. El tercer argumento, el
validador, dice quién puede llamarla.

```ts
Zen.Cloud.define("countOpenTodos", async (req) => {
  const todos = await Zen.DB.find("Todo", { where: { done: false } });
  return todos.length;
}, { requireUser: true });
```

| Validador                                    | Quién la llama                                        |
| -------------------------------------------- | ----------------------------------------------------- |
| Ninguno, o solo `fields`                     | La master key                                         |
| `requireUser: true`                          | Usuarios con sesión y API keys con `functions:invoke` |
| `requireAnyUserRoles`, `requireAllUserRoles` | Usuarios con esos roles                               |
| `public: true`                               | Cualquiera, sin sesión                                |
| `requireMaster: true`                        | La master key                                         |

Una función que no existe responde igual que una cerrada, así que nadie averigua cuáles tienes. Una API key nunca
pasa un requisito de roles: representa un servicio, no a un usuario.

:::note[Diferente de Parse]

En Parse cualquiera puede llamar a una función. En Zenith, una función sin validador es solo de la master key:
ábrela tú con `requireUser` o `public` ([ADR-013](../investigations/adr/13-composition-and-access.md)).

:::

:::caution

Los roles de usuario todavía no salen de la clase `_Role`: mira [Seguridad](./05-seguridad.md#roles) antes de
proteger una función con `requireAnyUserRoles`.

:::

### Qué trae `req`

El tipo es `ZenCloudRequest` (el mismo que `CloudFunctionRequest`), exportado por `@zuccadev-labs/zenith`:

```ts
import { Zen, type ZenCloudRequest } from "@zuccadev-labs/zenith";

Zen.Cloud.define("quota", (req: ZenCloudRequest) => {
  const max = Number(req.license?.limits.maxItems ?? 0);
  return { tenant: req.tenantId, plan: req.license?.plan, max };
}, { requireUser: true });
```

| Campo                  | Qué es                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| `params`               | Los parámetros que manda el cliente                                                                       |
| `user`                 | `{ objectId, username? }` del usuario con sesión, si lo hay                                               |
| `master`               | `true` si llama la master key o el acceso master                                                          |
| `principal`            | Quién llama: `user` (con `roles`, `tenantId` y `tenantRole`), `apiKey`, `oauth` o `master`                |
| `tenantId`             | El cliente de la petición, con la pieza `multiTenant` ([Micro-apps](./20-micro-apps.md))                  |
| `license`              | La licencia en vigor de la micro-app: `{ app, plan, status, limits, expiresAt? }` (`ZenEffectiveLicense`) |
| `headers`, `ip`, `log` | Las cabeceras de la petición, la IP del cliente y un registro con `info` y `error`                        |

`tenantRole` es el papel del usuario en ese cliente (`_TenantMember.role`, `member` por defecto). `license` falta
fuera de una micro-app o sin la pieza `licenses`.

### Llamar a una función

```ts title="SDK"
import { ZenithCloud } from "@zuccadev-labs/zenith-client";

const open = await ZenithCloud.run("countOpenTodos");
```

```bash title="curl"
curl -X POST http://localhost:1337/functions/countOpenTodos \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" -d '{}'
```

```json
{ "result": 3 }
```

`ZenithCloud.run(nombre, params, { sessionToken, useMasterKey })` devuelve directamente `result`.

### Validar los parámetros

`fields` comprueba los parámetros de una función, o los campos del objeto en un trigger, como en Parse Server.

```ts
Zen.Cloud.define("addComment", async (req) => {/* … */}, {
  requireUser: true,
  fields: {
    text: { required: true, type: "string" },
    tone: { options: ["neutral", "formal"], default: "neutral" },
  },
});
```

| Opción     | Qué hace                                                        |
| ---------- | --------------------------------------------------------------- |
| `required` | El campo tiene que venir                                        |
| `type`     | Su tipo (`"string"`, `"number"`…)                               |
| `default`  | El valor si no viene                                            |
| `options`  | Una lista de valores válidos, o una función que devuelve `true` |
| `constant` | En un update, el campo recupera su valor original               |
| `error`    | El mensaje si falla                                             |

Si falla, responde 400 con el código 142 y el texto «Validation failed. …». La master key se salta el validador,
salvo con `validateMasterKey: true`.

### Errores

Lanza un `ZenithError` con su código, o llama a `response.error`:

```ts
import { Zen, ZenithError, ZenithErrorCode } from "@zuccadev-labs/zenith";

Zen.Cloud.define("reserve", async () => {
  throw new ZenithError(ZenithErrorCode.SCRIPT_FAILED, "No seats left"); // → 400 { code: 141, error: "No seats left" }
}, { requireUser: true });
```

- Un error con `code` entero, o un `ZenithError`, responde 400 con ese código y tu mensaje.
- Cualquier otro error (un `Error` normal, un `TypeError`, un fallo de la base de datos) responde 400 con el código
  141 y el mensaje `Cloud function failed.`; el detalle queda en el log del servidor. Parse Server devuelve el
  mensaje de cualquier error; Zenith no, porque puede llevar datos internos (una consulta, una dirección).
- El segundo argumento de la función es el `response` de Parse Server 2: `response.error(código, mensaje)` o
  `response.error(mensaje)` lanzan el error, y `response.success(valor)` fija el resultado, que gana a lo que
  devuelva la función. También se llama como función: `response(código, mensaje)`.
- `response` solo cuenta mientras la función corre. Un `success` o un `error` desde un callback que la función no
  esperó llega tarde: se registra en el log y se ignora.

### Jobs

Un job es una función larga que lanzas tú, no la app:

```ts title="cloud/main.ts"
Zen.Cloud.job("cleanup", async (req) => {
  req.message(`limpiando desde ${req.params.since}`);
  // …
});
```

```bash title="curl"
curl -X POST http://localhost:1337/jobs/cleanup -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $MASTER" -H "Content-Type: application/json" -d '{"since": "2026-01-01"}'
```

Con la master key, como en Parse, o con una API key con scope `jobs:invoke` (todos los jobs) o `jobs:invoke:<job>`
(solo ese). Así un temporizador de otra máquina lanza un job sin la master key, que en producción no cruza la red:

```bash title="Una key solo para el job cleanup"
zen api-keys create --name cron-cleanup --scopes "jobs:invoke:cleanup" --allowed-ips 203.0.113.20
curl -X POST https://api.example.com/jobs/cleanup -H "X-Parse-Application-Id: miapp" \
  -H "Zen-Api-Key: $CLEANUP_KEY" -H "Content-Type: application/json" -d '{}'
```

Una key con otro scope, o con `jobs:invoke:<otro>`, responde 403 con el código 119; también una sesión de usuario
y una key de un cliente (`--tenant`), porque un job corre con permisos de master sobre toda la app. Cada job lanzado
con una key deja una línea `key.job_invoked` en el registro de auditoría de keys (`api-key-audit.jsonl` y la salida) con el id público de la key y el nombre del job.

Responde enseguida, 200 con la cabecera `X-Parse-Job-Status-Id` (y el mismo
id en `{"jobStatusId": …}`), y el job sigue en segundo plano. Su estado queda en la clase `_JobStatus`: `status`
pasa de `running` a `succeeded` o `failed`, `message` guarda el último `req.message()` (o el error) y `finishedAt`,
cuándo acabó. Léelo con `GET /classes/_JobStatus/<id>` y la master key. Un nombre que no es un job (tampoco una
función de `Zen.Cloud.define`) responde 400 con el código 141.

## Triggers

Un trigger corre alrededor de una operación de una clase.

```ts
Zen.Cloud.beforeSave("Todo", (req) => {
  const todo = req.object as Record<string, unknown>; // req.object es de solo lectura en su tipo
  if (!todo.title) throw new Error("title is required"); // → 400 { code: 142, error: "title is required" }
  todo.title = String(todo.title).trim(); // el cambio se guarda
}, { fields: { owner: { constant: true } } });
```

| Triggers                                                                            | Alrededor de                                       |
| ----------------------------------------------------------------------------------- | -------------------------------------------------- |
| `beforeSave`, `afterSave`, `beforeDelete`, `afterDelete`, `beforeFind`, `afterFind` | `/classes` y `/batch`                              |
| `beforeSaveFile`, `afterSaveFile`, `beforeDeleteFile`, `afterDeleteFile`            | [Archivos](./06-archivos.md)                       |
| `beforeLogin`, `afterLogin`, `beforeLogout`, `afterLogout`                          | [Usuarios y sesiones](./04-usuarios-y-sesiones.md) |
| `beforeConnect`, `beforeSubscribe`, `afterLiveQueryEvent`, `onLiveQueryEvent`       | [LiveQuery](./08-livequery.md)                     |
| `beforeWatch`, `beforePublish`, `onStreamEvent`                                     | [Medios](./12-medios-en-tiempo-real.md)            |

- **`before*`**: si lanza un error, la operación se cancela y el cliente recibe 400 con el código 142 y tu mensaje
  (un `ZenithError` conserva su código). Lo que cambies en `req.object` se guarda, también en un update.
- **`afterSave` y `afterDelete`**: el objeto ya está guardado, así que un error se registra en el log y no llega al
  cliente. `afterFind` sí puede rechazar la lectura.
- **`onLiveQueryEvent` y `onStreamEvent`** solo observan: corren después del hecho y no frenan nada.
- **`beforePasswordResetRequest`** corre antes de enviar el enlace de `/requestPasswordReset` o de la función
  `requestPasswordReset` de `authFunctions` (`req.object.email`): si lanza un error, la petición se rechaza.

Funcionan igual en `zen dev` y en un binario compilado.

## Clases definidas en código

`Zen.Cloud.defineSchema` declara una clase y sus campos desde Cloud Code, sin pasar por `/schemas`. Los plugins
declaran así las suyas.

```ts
Zen.Cloud.defineSchema("Todo", {
  title: { type: "String", required: true },
  done: { type: "Boolean", defaultValue: false },
  priority: { type: "Number" },
}, {
  clp: {
    find: { requiresAuthentication: true },
    get: { requiresAuthentication: true },
    create: { requiresAuthentication: true },
    update: { requiresAuthentication: true },
    delete: { requiresAuthentication: true },
  },
});
```

- **Sin `clp`**, la clase es solo de la master key: ábrela operación a operación
  ([permisos de clase](./05-seguridad.md#permisos-de-clase-clp)).
- **Al crear**, se rellenan los `defaultValue` y un campo `required` que falta responde 142, también por
  `/classes`.
- **`/schemas`** la lista con `definedBy: "cloud"`. Un campo o un CLP que añadas después por `/schemas` se guarda, y
  desde entonces manda lo guardado.
- **Si la defines dos veces** con campos distintos, gana la última y el log lo avisa.
- **Si el nombre es de una pieza del motor** (`Contact`, `Note`…), el arranque falla y el error nombra la pieza:
  renombra tu clase o apaga esa pieza. Las clases de cada pieza están en
  [Acceso por pieza](../development/11-acceso-por-pieza.md).

## Rutas HTTP propias

`Zen.API.defineRoute` sirve una ruta de tu app con las mismas reglas de acceso que las del motor.

```ts
Zen.API.defineRoute({
  method: "POST",
  path: "/todos/:id/archive",
  access: "user", // sin `access`, la ruta es solo de la master key
  scope: "functions:invoke", // sin `scope`, una ruta `user` rechaza las API keys
  handler: (req, ctx) => Response.json({ id: ctx.params.id, by: ctx.user.objectId }),
});
```

| Campo                    | Qué hace                                                  |
| ------------------------ | --------------------------------------------------------- |
| `access`                 | `public`, `user` o `master` (por defecto)                 |
| `scope`                  | El scope que necesita una API key                         |
| `security.requireRoles`  | Además, uno de esos roles: 401 sin sesión, 403 sin el rol |
| `security.requireApiKey` | Además, tiene que venir con una API key                   |
| `_openapi`               | `summary` y `description` para `/openapi.json`            |

- El `handler` recibe la `Request` y el contexto: `ctx.params`, `ctx.user` (con `roles`) y `ctx.master`.
- Tus rutas se montan después de las del motor: si coinciden, gana la del motor.
- Valen para todas las apps del proceso y se leen al arrancar: una ruta definida más tarde no se sirve hasta
  reiniciar. Definir otra vez el mismo método y ruta sustituye a la anterior.
- Salen en `/openapi.json` con la etiqueta `Custom`.

El atajo `express.get`, `post`, `put` y `delete` de la capacidad `cloud` hace lo mismo: el tercer argumento lleva
`access`, `scope`, `requireRoles` y `requireApiKey`, y el manejador recibe `{ params, query, user, master, request }`
(en `POST` y `PUT`, `params` es el cuerpo JSON más los parámetros de la ruta). Lo que devuelve sale como JSON, o tal
cual si es una `Response`.

## Leer y escribir desde Cloud Code: `Zen.DB`

`Zen.DB` lee y escribe como el usuario de la petición, con su ACL. `{ useMasterKey: true }` se lo salta.

```ts
const mine = await Zen.DB.find("Todo", { where: { done: false } }); // solo lo que el usuario puede leer
const todo = await Zen.DB.insert("Todo", { title: "Buy milk", done: false, ACL: { [userId]: { r: true, w: true } } });
await Zen.DB.update("Todo", todo.objectId, { done: true }); // comprueba el ACL de escritura
await Zen.DB.delete("Todo", todo.objectId, { useMasterKey: true });
```

`find`, `findOne`, `insert`, `update`, `updateIf` y `delete` toman un tercer argumento con `useMasterKey` y
`targetAppId` (otra app del mismo servidor). Sus escrituras avisan a LiveQuery.

### La consulta de `find` y `findOne`

`find` y `findOne` toman una consulta de Parse: el filtro va en `where`, y a su lado solo las opciones `order`,
`limit`, `skip`, `keys`, `excludeKeys`, `include`, `count`, `readPreference`, `includeReadPreference`,
`subqueryReadPreference`, `hint` y `explain`. Cualquier otra clave responde con un error 102 que la nombra:

```ts
await Zen.DB.find("_License", { where: { tenantId, app } }); // bien
await Zen.DB.find("_License", { tenantId, app }); // ZenithError 102: «unknown query option(s) tenantId, app…»
```

:::caution

Hasta la 0.3.5, un filtro fuera de `where` se ignoraba y la consulta devolvía todas las filas que el ACL dejaba leer;
con `useMasterKey`, todas. Si tu Cloud Code falla con 102 tras actualizar, mueve esas claves a `where`.

:::

### Lo que `insert` y `update` escriben

- `insert` pone `createdAt` y `updatedAt` como el CRUD de `/classes`: la hora de la escritura, en ISO. Un
  `createdAt` que pasas tú se respeta (sirve para importar datos).
- `update` y `updateIf` ponen `updatedAt` y no tocan `createdAt`, aunque lo pases.
- Un campo con valor `undefined` no se escribe, ni arriba ni dentro de un objeto: no se guarda como `null`. En un
  `update`, deja el valor que había. Para borrar un campo, usa `{ __op: "Delete" }`; para vaciarlo, `null`.

:::caution

`Zen.DB` no pasa por `/classes`: no comprueba el CLP, no pone un ACL por defecto ni corre los triggers. Un `insert`
sin `ACL` crea un objeto público, y el ACL se escribe con las claves cortas con que se guarda (`r` y `w`, no `read` y
`write`). Las respuestas a los clientes lo devuelven con `read` y `write`.

:::

## Parámetros de la app: `Zen.Config`

Los mismos parámetros que lee `GET /config` y cambia `PUT /config` con la master key (la pieza `parseConfig`):

```ts
const welcome = await Zen.Config.get("welcome"); // uno
const all = await Zen.Config.get(); // todos, también los que solo ve la master key
await Zen.Config.save({ maxItems: 50, old: { __op: "Delete" } }, { masterKeyOnly: { apiSecret: true } });
```

Cada réplica los guarda 5 segundos. Un cambio se ve al momento en la réplica que lo hace, y en las demás en 5
segundos como mucho.

## Claves, licencias y consumo de los clientes

Con varias micro-apps y clientes ([Micro-apps](./20-micro-apps.md)), un panel propio puede gestionar desde Cloud Code
lo mismo que las rutas de clientes, con sus mismas reglas:

| Llamada                                                               | Qué hace                                                                        | Pieza         |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------- |
| `Zen.Keys.create(tenantId, { name, scopes?, metadata?, expiresIn? })` | Crea una key del cliente; devuelve `{ key, record }` (el secreto, una sola vez) | `multiTenant` |
| `Zen.Keys.list(tenantId)`                                             | Sus keys, sin hash ni secreto                                                   | `multiTenant` |
| `Zen.Keys.revoke(tenantId, keyId)`                                    | Revoca una; la última con `tenant:admin` se queda                               | `multiTenant` |
| `Zen.Tenants.memberRole(tenantId, userId)`                            | El rol del usuario en el cliente (`member` por defecto), o `null`               | `multiTenant` |
| `Zen.Tenants.members(tenantId, { role? })`                            | Sus miembros: `userId`, `role` y `username`/`email` (`missing` si ya no existe) | `multiTenant` |
| `Zen.Apps.license(tenantId, app)`                                     | La licencia en vigor con sus límites efectivos, o `null`                        | `licenses`    |
| `Zen.Metering.usage(month, { tenantId? })`                            | El consumo de un mes, como `GET /metering/usage`                                | `metering`    |

Actúan como el servidor: quién puede hacer qué lo decide tu función antes de llamarlas. Un rechazo llega como
`Zen.Error` con el código de Parse de la ruta (142, 119, 101). Con la pieza apagada, lanzan un error que dice qué
pieza encender (`features.multiTenant`).

`Zen.Tenants` responde por cualquier cliente y cualquier usuario, así que compruébalo antes de contestar a un
cliente. Los roles son los guardados en `_TenantMember`, no los nombres de una micro-app (`tenantRoles`); `members`
devuelve hasta 1000.

```ts title="cloud/main.ts"
Zen.Cloud.define("org_members", async (req) => {
  const tenantId = req.principal?.tenantId;
  if (!tenantId || req.principal?.kind !== "user") throw new Zen.Error(119, "Elige un cliente.");
  const role = await Zen.Tenants.memberRole(tenantId, req.principal.userId);
  if (role !== "admin") throw new Zen.Error(119, "Solo los administradores del cliente.");
  return await Zen.Tenants.members(tenantId);
}, { requireUser: true });
```

## Relacionado

- [Webhooks y hooks](./09-webhooks-y-hooks.md): que una URL externa resuelva una función o un trigger.
- [Errores](./18-errores.md): los códigos.
- [ADR-013](../investigations/adr/13-composition-and-access.md): acceso por defecto.
- Código: `zenith-backend/src/core/cloud.ts` y `zenith-backend/src/traits/cloud/`.
