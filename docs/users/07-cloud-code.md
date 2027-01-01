---
description: "Cloud Code en Zenith: funciones con validadores, triggers, clases definidas en código, rutas HTTP propias y Zen.DB."
tipo: guia
---

# Cloud Code

Cloud Code es el código de tu servidor que vive junto a tus datos: funciones que
la app llama por su nombre y triggers que corren antes o después de guardar,
borrar o leer. Se escribe con `Zen.Cloud`, la misma API que `Parse.Cloud`, en
`cloud/main.ts`.

```ts
// cloud/main.ts
import { Zen } from "@zuccadev-labs/zenith";

Zen.Cloud.define(
  "hello",
  (req) => ({ message: `hello ${req.params.name ?? "world"}` }),
  { public: true },
);
```

`zen dev` recarga los cambios solo. En un binario de `zen compile`, Cloud Code
va dentro y cambiarlo exige compilar otra vez
([Producción](./13-produccion.md)).

## Funciones

Una función recibe `req` (con `params`, `user` y `master`) y devuelve el
resultado. El tercer argumento, el validador, dice quién puede llamarla.

```ts
Zen.Cloud.define("countOpenTodos", async (req) => {
  const todos = await Zen.DB.find("Todo", { where: { done: false } });
  return todos.length;
}, { requireUser: true });
```

| Validador                                    | Quién la llama                                                                                      |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Ninguno, o solo `fields`                     | La master key                                                                                       |
| `requireUser: true`                          | Usuarios con sesión y API keys con `functions:invoke` o un `functions:invoke:<patrón>` que la cubra |
| `requireAnyUserRoles`, `requireAllUserRoles` | Usuarios con esos roles                                                                             |
| `public: true`                               | Cualquiera, sin sesión                                                                              |
| `requireMaster: true`                        | La master key                                                                                       |

Una función que no existe responde igual que una cerrada, así que nadie averigua
cuáles tienes. Una API key nunca pasa un requisito de roles: representa un
servicio, no a un usuario.

:::note[Diferente de Parse]

En Parse cualquiera puede llamar a una función. En Zenith, una función sin
validador es solo de la master key: ábrela tú con `requireUser` o `public`
([ADR-013](../investigations/adr/13-composition-and-access.md)).

:::

Los roles de `requireAnyUserRoles` y `requireAllUserRoles` salen de la clase `_Role`, heredados incluidos:
[Seguridad](./05-seguridad.md#roles).

### Qué trae `req`

El tipo es `ZenCloudRequest` (el mismo que `CloudFunctionRequest`), exportado
por `@zuccadev-labs/zenith`:

```ts
import { Zen, type ZenCloudRequest } from "@zuccadev-labs/zenith";

Zen.Cloud.define("quota", (req: ZenCloudRequest) => {
  const max = Number(req.license?.limits.maxItems ?? 0);
  return { tenant: req.tenantId, plan: req.license?.plan, max };
}, { requireUser: true });
```

| Campo           | Qué es                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `params`        | Los parámetros que manda el cliente                                                                                                |
| `user`          | `{ objectId, username? }` del usuario con sesión, si lo hay                                                                        |
| `master`        | `true` si llama la master key o el acceso master                                                                                   |
| `principal`     | Quién llama: `user` (con `roles`, `tenantId`, `tenantRole`, `mfa` y `authTime`), `apiKey`, `device`, `inbound`, `oauth` o `master` |
| `tenantId`      | El cliente de la petición, con la pieza `multiTenant` ([Micro-apps](./20-micro-apps.md))                                           |
| `license`       | La licencia en vigor de la micro-app: `{ app, plan, status, limits, expiresAt? }` (`ZenEffectiveLicense`)                          |
| `headers`, `ip` | Las cabeceras de la petición sin credenciales y la IP del cliente                                                                  |
| `log`           | Un registro con los niveles de Parse: `error`, `warn`, `info`, `verbose` y `debug`                                                 |
| `functionName`  | El nombre de la función                                                                                                            |
| `context`       | Lo que manda el cliente como contexto ([más abajo](#el-contexto-que-manda-el-cliente))                                             |

`tenantRole` es el papel del usuario en ese cliente (`_TenantMember.role`,
`member` por defecto). `license` falta fuera de una micro-app o sin la pieza
`licenses`. `mfa` es `true` si el inicio de sesión pasó un segundo factor, y
`authTime` es cuándo el usuario demostró quién es, en milisegundos: el inicio de
sesión de la sesión (una sesión entregada a una micro-app conserva el de la
sesión de la que salió) o el `auth_time` de un token. Falta si no se sabe.
`req.auth` trae los mismos dos campos.

### Pedir un inicio de sesión reciente: `Zen.Auth.requireRecentAuth`

Para un paso delicado (aprobar algo en producción, revelar un secreto), una
función puede exigir que el usuario haya entrado hace poco, y con un segundo
factor:

```ts
Zen.Cloud.define("approveProdRun", (req) => {
  Zen.Auth.requireRecentAuth(req, 300, { mfa: true }); // entró hace 5 minutos como mucho, con segundo factor
  // …
}, { requireUser: true });
```

Si no se cumple, lanza `ZenReauthRequired` y la función responde 400
`{ code: 210, error, reason: "reauth_required" }`, el mismo código y motivo que
las rutas de la cuenta que piden un inicio de sesión reciente. El cliente vuelve
a iniciar sesión (con passkey o con el segundo factor) y repite la llamada con
la sesión nueva.

- Solo pasa una persona con sesión. La master key, una API key, un webhook o un
  token sin `auth_time` se rechazan: ninguno puede volver a iniciar sesión.
- `seconds` es un entero de 1 a 86 400; otro valor lanza `TypeError`.
- Una hora de inicio de sesión más de un minuto en el futuro cuenta como
  desconocida.

### Llamar a una función

```ts title="SDK"
import { ZenithCloud } from "@zuccadev-labs/zenith-client";

const open = await ZenithCloud.run("countOpenTodos");
```

```bash title="curl"
curl -X POST http://localhost:1409/functions/countOpenTodos \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" -d '{}'
```

```json
{ "result": 3 }
```

`ZenithCloud.run(nombre, params, { sessionToken, useMasterKey })` devuelve
directamente `result`.

### Enviar archivos a una función

Manda un `FormData` y cada archivo llega en `req.params`, como en Parse Server:

```ts title="SDK"
const form = new FormData();
form.append("titulo", "Factura de enero");
form.append("factura", input.files[0]);
await ZenithCloud.run("leerFactura", form);
```

```ts title="Cloud Code"
Zen.Cloud.define("leerFactura", async (req) => {
  const { titulo, factura } = req.params;
  // factura: { filename, contentType, data }, con data en un Buffer
  return { titulo, bytes: factura.data.length };
}, { requireUser: true });
```

- **Los textos llegan como texto:** un `5` es `"5"`.
- **Si dos campos se llaman igual**, queda el último.
- **El tamaño** es el de las subidas, `files.maxBytes` (10 MiB por defecto), y
  nunca más de 100 MiB, porque va entero a memoria. Más grande responde 413
  (código 116). Para archivos mayores, súbelos a `/files` y pasa su nombre.
- **Hasta 1000 campos.** Con más, o con un cuerpo mal formado, responde 400
  (código 107).
- **No te fíes de `filename` ni de `contentType`:** los escribe quien llama.
- **No se guarda nada:** el archivo solo existe mientras corre la función.

### Llamar a otra función desde el servidor

`Zen.Cloud.run(nombre, params, opciones)` corre una función desde Cloud Code,
también una de otra micro-app del mismo servidor, sin pasar por HTTP:

```ts title="cloud/main.ts de inventario"
Zen.Cloud.define("inv_report_incident", async (req) => {
  // Mismo cliente y mismo principal que la petición que llegó a inv_report_incident.
  return await Zen.Cloud.run("sup_open_ticket", { title: req.params.title });
}, { requireUser: true });
```

- **Cliente y principal.** La función destino recibe el `tenantId` y el
  `principal` de la petición en la que corre la llamada. Su
  `principal.tenantRole` es el rol guardado traducido con los `tenantRoles` de
  la micro-app destino (nunca el nombre que le daba la que llama), o el rol
  guardado si la destino no es de una micro-app; el guardado sigue en
  `tenantRoleRaw`.
- **Licencia de la destino.** Si la función es de una micro-app
  (`Zen.Apps.define`), el cliente necesita una licencia en vigor de esa
  micro-app, no de la que llama; sin ella, la llamada lanza un `Zen.Error` con
  el código 119 y `reason: "license_required"`, y la destino recibe en
  `req.license` su propia licencia.
- **No se cambia de cliente.** Dentro de una petición con cliente,
  `{ tenantId }` solo puede repetir el suyo: otro responde 119, también con
  `master: true`. Dentro de una petición sin cliente, nombrar uno exige
  `master: true` o que el usuario de la sesión sea miembro de ese cliente; si
  no, 119. Así una función que reenvía `req.params.org` no deja a nadie actuar
  en un cliente ajeno.
- **Fuera de una petición** (un job o un horario), `{ tenantId }` dice para qué
  cliente es la llamada, y sin cliente solo `{ master: true }` corre una función
  de una micro-app con licencias.
- **Un cliente que no existe** responde 101, y uno suspendido, 119: la destino
  no corre.
- **Hasta 8 llamadas anidadas.** Una función que se llama a sí misma (directa o
  en círculo) recibe 141 en la novena.
- **Una cadena que empezó una API key conserva sus scopes.** Cuando una key
  llama a una función que no es pública (`POST /functions/:nombre` o
  `tools/call` de MCP, también con una sesión al lado), cada `Zen.Cloud.run` de
  esa cadena, en cualquier nivel de anidación, necesita que la key cubra la
  función destino (`functions:invoke:<nombre>`). Si no, la llamada lanza un
  `Zen.Error` con el código 119 y un mensaje genérico
  (`This API key's scopes do not cover a function this call needs.`): el nombre
  de la función solo va al log del servidor, y la destino no corre. Así una key
  con `functions:invoke:inv_*` que llama a `inv_report` no llega a `vault_*` a
  través de ella. Un nombre que no existe responde igual, salvo que los scopes
  lo cubran (entonces, 141). `master: true` no lo salta.
- **Dentro de una cadena se mira el scope de la key, no el acceso de la
  destino.** Una key con `functions:invoke` llega a través de la cadena a una
  función auxiliar solo para master (sin validador), igual que llegan las
  funciones internas; por HTTP directo no llegaría.
- **Una función destino pública no necesita scope:** una key sin
  `functions:invoke` la corre también dentro de una cadena.
- **Lo que no empieza una cadena:** una función pública llamada con una key
  (atiende a la key como a un anónimo, también en sus auxiliares), los triggers
  (de una escritura en `/classes`), las rutas propias (`Zen.API.defineRoute`),
  LiveQuery, los jobs y los handlers de `Zen.Events`. Un handler de evento nunca
  hereda la cadena de quien emitió, ni en proceso ni durable; un evento durable
  corre con los scopes que la key tiene al entregarse, no los que tenía al
  emitirse. Las sesiones de usuario, la master key y los tokens OAuth de un
  cliente no empiezan cadena.
- **`asServer: true`** corre la llamada con la autoridad del servidor, sin mirar
  los scopes de la key. Úsalo solo después de tu propia comprobación de quién
  llama. Vale para esa llamada: las que haga la destino se comprueban de nuevo
  contra la key. La licencia, el cliente y la medición siguen aplicando.

  ```ts
  Zen.Cloud.define("inv_reserve", async (req) => {
    await checkCanReserve(req.principal, req.params); // tu comprobación
    return await Zen.Cloud.run("vault_lock", { id: req.params.id }, {
      asServer: true,
    });
  }, { requireUser: true });
  ```

- **Medición entre micro-apps.** Con la pieza `metering`, una llamada dentro de
  una petición a una función de **otra** micro-app cuenta como `fn:<nombre>`
  para la micro-app destino (`ok`, `error` o `denied`), con el cliente y el
  sujeto de la petición, igual que la misma llamada por HTTP, y pasa por las
  cuotas de esa micro-app (155 al pasarlas; la destino no corre). Una función
  auxiliar de la misma micro-app, o una que no es de ninguna, no cuenta aparte.
  La llamada exterior la cuenta la ruta o MCP. Las peticiones con la master key
  y los jobs no cuentan.
- **El validador de la destino no corre:** es una llamada del servidor, como en
  Parse, y quien decide hacerla es la función que llama. Las comprobaciones que
  dependen de quién llama, hazlas con `req.principal` en la función destino (una
  key trae sus `scopes`).
- Una función que no existe lanza un `Zen.Error` con el código 141.

### Validar los parámetros

`fields` comprueba los parámetros de una función, o los campos del objeto en un
trigger, como en Parse Server.

```ts
Zen.Cloud.define("addComment", async (req) => {/* … */}, {
  requireUser: true,
  fields: {
    text: { required: true, type: "string" },
    tone: { options: ["neutral", "formal"], default: "neutral" },
  },
});
```

| Opción     | Qué hace                                                                             |
| ---------- | ------------------------------------------------------------------------------------ |
| `required` | El campo tiene que venir                                                             |
| `type`     | Su tipo: un constructor, como en Parse (`String`, `Date`…), o su nombre (`"string"`) |
| `default`  | El valor si no viene                                                                 |
| `options`  | Un valor, una lista de valores válidos, o una función que lanza o devuelve `false`   |
| `constant` | En un update, el campo recupera su valor original; al crear, toma su `default`       |
| `error`    | El mensaje si falla                                                                  |

Si solo quieres que vengan, basta una lista: `fields: ["text", "tone"]`.

Si falla, responde 400 con el código 142 y el texto «Validation failed. …». La
master key se salta el validador, salvo con `validateMasterKey: true`. En un
trigger, `skipWithMasterKey: true` hace que con la master key no corra tampoco el
trigger, como en Parse; en una función no cambia nada.

### Comprobar al usuario o con tu propio código

- **`requireUserKeys`** comprueba el `_User` de quien llama: una lista de campos
  que tiene que tener, o reglas por campo, como en `fields`.
- **Una función** como validador recibe la petición y la rechaza si lanza un
  error. Lo que devuelva no cuenta, y corre también con la master key, como en
  Parse. Para combinarla con otras reglas, ponla en `validate`.

```ts
Zen.Cloud.define("exportar", async (req) => {/* … */}, {
  requireUser: true,
  requireUserKeys: { plan: { options: ["pro"], error: "Solo con el plan pro." } },
  validate: (req) => {
    if (!req.params.from) throw "Falta la fecha.";
  },
});

Zen.Cloud.beforeSave("Todo", guardar, (req) => {
  if (!req.object.title) throw "Falta el título.";
});
```

:::caution
`requireUserKeys`, los roles dados con una función y un validador que es una
función no abren una función a los usuarios: sin `requireUser` ni `public`,
sigue siendo solo de la master key. En un trigger, una lista de roles vacía lo
rechaza todo.
:::

Una clave que Zenith no conoce sale una vez en el log y no se aplica. Parse
Server no arranca con una clave desconocida.

### Limitar las llamadas

`rateLimit` dice cuántas veces puede llamar cada uno a una función en un tiempo,
además del [límite por IP del servidor](./05-seguridad.md#límites-de-peticiones):

```ts
Zen.Cloud.define("canjearCodigo", async (req) => {/* … */}, {
  requireUser: true,
  fields: ["codigo"],
  rateLimit: { requestCount: 5, requestTimeWindow: 60_000, zone: "user" },
});
```

- **`requestCount`** y **`requestTimeWindow`** (en milisegundos) son obligatorios.
  Con un valor que no vale, `Zen.Cloud.define` lanza un error.
- **`zone`** dice quién comparte la cuenta: `ip` (por defecto), `user`, `session`
  o `global` (todos). Sin sesión, `user` y `session` cuentan por IP.
- **`errorResponseMessage`** cambia el mensaje. Al pasar el límite, la respuesta es
  429 con el código 155; en Parse Server, el código es 100.
- **`includeMasterKey: true`** cuenta también las llamadas con la master key.

Una llamada con parámetros incorrectos cuenta; una sin permiso, no. Lo que tu
código llama con `Zen.Cloud.run` tampoco cuenta. Con varias réplicas, la cuenta se
comparte si `rateLimit.store` es `mongo`.

También vale en `beforeSave`, `beforeFind` y `beforeDelete`:

```ts
Zen.Cloud.beforeSave("Comentario", () => {}, {
  requireUser: true,
  rateLimit: { requestCount: 10, requestTimeWindow: 60_000, zone: "user" },
});
```

- Cuenta lo que piden los clientes, por REST, GraphQL o las rutas del CRM y el ERP. Lo que lee o escribe tu código con
  `Zen.DB` no cuenta.
- Cada objeto de un lote (`/batch`, `saveAll`) cuenta como uno.
- `session` cuenta por usuario: el trigger no recibe el token de la sesión.
- En los demás triggers (`after…`, inicio de sesión, archivos, LiveQuery) no se aplica, y el log lo avisa. El inicio de
  sesión ya tiene [su límite](./05-seguridad.md#límites-de-peticiones).

### Limitar lo que tarda una función

`timeoutMs` dice cuánto espera como mucho quien llama, en milisegundos (una hora como máximo). Sin él no hay límite:

```ts
Zen.Cloud.define("informe", async (req) => {
  const res = await fetch("https://api.example.com/datos", { signal: req.signal });
  return await res.json();
}, { requireUser: true, timeoutMs: 15_000 });
```

Al pasarse, responde 400 con el código 124. **El código no se corta**: JavaScript no deja parar una función desde fuera.
Sigue hasta que acaba, y lo que devuelva se descarta. Por eso:

- Pasa `req.signal` a lo que espera (`fetch`), y en un bucle largo mira `req.signal?.aborted`.
- Lo que ya guardó, guardado queda. Si la app va a reintentar, haz que repetir la llamada no duplique nada. El SDK
  de Parse no repite un 400 por su cuenta.
- Un bucle que no suelta el procesador bloquea también el reloj, y el servidor entero. Un trabajo pesado va en un
  [job](#jobs).

Vale también para lo que llamas con `Zen.Cloud.run`. En un trigger o un job no se aplica.

### Parámetros sensibles en el log

Lo que una función, un job o un trigger escribe con `req.log`, y los
parámetros que guarda `_JobStatus`, salen con los valores sensibles cambiados
por `[redacted]`, a cualquier profundidad. La función recibe los suyos intactos.

- **Siempre**: cualquier clave que contenga `password`, `passwd`, `secret`,
  `token`, `apiKey`, `authorization`, `cookie`, `privateKey`, `privKey`,
  `credential`, `bearer`, `jwt`, `mnemonic`, `connectionString`,
  `accessKey`, `authData` o `mfa`, o que tenga `otp` o `totp` como palabra (`otpCode`, `user_otp`, no `footprint`);
  las que se llamen exactamente `codeVerifier`, `pwd`, `pass`, `auth`, `dsn`,
  `seed`, `pin`, `cvv`, `cvc`, `cardNumber`, `iban` o `ssn`; y `code` cuando su
  valor es texto (un código de OAuth), no cuando es un número (un código de
  error de Parse). Se comparan sin mayúsculas, `_` ni `-`: `client_secret` y
  `X-Api-Key` cuentan; `countryCode` y `passenger`, no.
- **Las tuyas**: `redact` en el validador añade nombres exactos para esa
  función, y en las opciones de un job
  (`Zen.Cloud.job(nombre, fn, { redact })`), para ese job.
- **Texto suelto**: en un texto de `req.log`, en `req.message()` de un job y en
  el mensaje de error que guarda `_JobStatus`, los valores de esos parámetros
  (de 4 caracteres o más) que aparezcan dentro se cambian por `[redacted]`. Un
  secreto que no venga en los parámetros no se puede reconocer en un texto.
- **Qué se recorre**: objetos planos y listas. Un `Error` sale como
  `{ name, message, stack }` más sus campos; un `Map`, un `Set`, una fecha o una
  instancia de clase salen tal cual, sin mirar dentro. Un ciclo sale como
  `[circular]`, un objeto repetido como `[repeated]`, y pasados 5000 nodos el
  resto es `[truncated]`.

```ts
Zen.Cloud.define("vault_store", async (req) => {
  req.log.info("guardando", req.params); // { name: "db", value: "[redacted]" }
  // …
}, { requireUser: true, redact: ["value"] });
```

`Zen.Cloud.redact(valor, extra?)` devuelve la misma copia para tus propios logs.
Zenith no escribe los parámetros de una función en ningún otro sitio: ni en el
log de peticiones, ni en las trazas, ni en el consumo, que solo guarda
`fn:<nombre>`.

### Errores

Lanza un `ZenithError` con su código, o llama a `response.error`:

```ts
import { Zen, ZenithError, ZenithErrorCode } from "@zuccadev-labs/zenith";

Zen.Cloud.define("reserve", async () => {
  throw new ZenithError(ZenithErrorCode.SCRIPT_FAILED, "No seats left"); // → 400 { code: 141, error: "No seats left" }
}, { requireUser: true });
```

- Un error con `code` entero, o un `ZenithError`, responde 400 con ese código y
  tu mensaje.
- Cualquier otro error (un `Error` normal, un `TypeError`, un fallo de la base
  de datos) responde 400 con el código 141 y el mensaje
  `Cloud function failed.`; el detalle queda en el log del servidor. Parse
  Server devuelve el mensaje de cualquier error; Zenith no, porque puede llevar
  datos internos (una consulta, una dirección).
- El segundo argumento de la función es el `response` de Parse Server 2:
  `response.error(código, mensaje)` o `response.error(mensaje)` lanzan el error,
  y `response.success(valor)` fija el resultado, que gana a lo que devuelva la
  función. También se llama como función: `response(código, mensaje)`.
- `response.status(201)` y `response.header("Location", "/orders/7")` acompañan al
  resultado por HTTP, y se pueden encadenar. El cuerpo sigue siendo
  `{ "result": … }`, así que no puedes cambiar `Content-Type`. Un error responde
  con su propio estado, y una llamada desde código o MCP los ignora. Desde otro
  origen, el navegador solo deja leer las cabeceras que Zenith expone por CORS.
- `response` solo cuenta mientras la función corre. Un `success` o un `error`
  desde un callback que la función no esperó llega tarde: se registra en el log
  y se ignora.

### Jobs

Un job es una función larga que lanzas tú, no la app:

```ts title="cloud/main.ts"
Zen.Cloud.job("cleanup", async (req) => {
  req.message(`limpiando desde ${req.params.since}`);
  // …
  return "42 borrados"; // el último mensaje, como en Parse
});
```

`req` trae además `jobName`, `jobId` y `log`.

```bash title="curl"
curl -X POST http://localhost:1409/jobs/cleanup -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $MASTER" -H "Content-Type: application/json" -d '{"since": "2026-01-01"}'
```

Con la master key, como en Parse, o con una API key con scope `jobs:invoke`
(todos los jobs) o `jobs:invoke:<job>` (solo ese). Así un temporizador de otra
máquina lanza un job sin la master key, que en producción no cruza la red:

```bash title="Una key solo para el job cleanup"
zen api-keys create --name cron-cleanup --scopes "jobs:invoke:cleanup" --allowed-ips 203.0.113.20
curl -X POST https://api.example.com/jobs/cleanup -H "X-Parse-Application-Id: miapp" \
  -H "Zen-Api-Key: $CLEANUP_KEY" -H "Content-Type: application/json" -d '{}'
```

Una key con otro scope, o con `jobs:invoke:<otro>`, responde 403 con el código
119; también una sesión de usuario y una key de un cliente (`--tenant`), porque
un job corre con permisos de master sobre toda la app. Cada job lanzado con una
key deja una línea `key.job_invoked` en el registro de auditoría de keys
(`api-key-audit.jsonl` y la salida) con el id público de la key y el nombre del
job.

Responde enseguida, 200 con las cabeceras `Zen-Job-Status-Id` y
`X-Parse-Job-Status-Id` (y el mismo id en `{"jobStatusId": …}`), y el job sigue
en segundo plano. Su estado queda en la clase `_JobStatus`: `status` pasa de
`running` a `succeeded` o `failed`, `message` guarda el último `req.message()`
(o el error, o el texto que devuelve el job) y `finishedAt`, cuándo acabó. Léelo con
`GET /classes/_JobStatus/<id>` y la master key. Un nombre que no es un job
(tampoco una función de `Zen.Cloud.define`) responde 400 con el código 141. Los
`params` de `_JobStatus` se guardan sin los valores sensibles
([Parámetros sensibles en el log](#parámetros-sensibles-en-el-log)); el job los
recibe enteros.

Si el servidor se para a mitad de un job, su registro pasa a `failed` en unos 13 minutos, con el mensaje
`The server that ran this job stopped before it ended.` Mientras corre, el proceso renueva `leaseUntil` cada 3
minutos, y solo se da por muerto el que lleva 10 sin hacerlo: un job largo que sigue vivo en otra réplica no se toca.
Los que quedaron en `running` con una versión anterior no llevan esa fecha: se quedan así hasta que se borran.

Los registros de `_JobStatus` se borran solos a los 30 días de empezar.
`ZENITH_JOB_STATUS_RETENTION_DAYS` cambia el plazo (días enteros, hasta 3650) y
`0` los guarda para siempre. El borrado pasa un minuto después del arranque y
luego cada hora; la clase tiene índices por `startedAt` y por `jobName` con
`startedAt`.

### Jobs programados

`Zen.Cloud.schedule` lanza un job solo, sin un temporizador de fuera:

```ts title="cloud/main.ts"
Zen.Cloud.job("inv_expirations", async (req) => {
  // req.tenantId: el cliente de esta ejecución; req.schedule: "inv_expirations_daily"
});

Zen.Cloud.schedule("inv_expirations_daily", {
  at: "06:00",
  job: "inv_expirations",
  tenant: "all",
});
Zen.Cloud.schedule("inv_sync", {
  every: "15m",
  job: "inv_sync",
  params: { full: false },
});
```

| Opción     | Qué hace                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| `every`    | Cada `<n>m`, `<n>h` o `<n>d`, de 1 minuto a 7 días, en los múltiplos desde 1970 (`15m`: :00, :15…)      |
| `at`       | Cada día a esa hora, `HH:MM`                                                                            |
| `cron`     | Una expresión cron de cinco campos: `minuto hora día mes día-de-la-semana` (`0 9 * * MON-FRI`)          |
| `timezone` | La zona horaria de `at` o `cron` (`"Europe/Madrid"`); sin ella, UTC                                     |
| `job`      | El job de `Zen.Cloud.job` que corre                                                                     |
| `params`   | Lo que recibe en `req.params`                                                                           |
| `tenant`   | Sin él, una ejecución para la app; `"<id>"`, para ese cliente; `"all"`, una por cliente no suspendido   |
| `app`      | La micro-app del job; sin él, la de su prefijo de nombre. Con `tenant`, salta los clientes sin licencia |

Va exactamente una de `every`, `at` o `cron`. Una declaración que no se entiende
lanza un error al cargar Cloud Code; repetir el nombre sustituye la anterior.

Un campo cron es `*`, un número, un rango (`9-17`), un paso (`*/15`, `9-17/4`) o
una lista de ellos con comas. Los meses y los días de la semana van también por
su nombre en inglés (`JAN`, `MON`) y el domingo es `0` o `7`. Si pones a la vez el
día del mes y el de la semana, basta con que se cumpla uno. Un paso más largo que
su campo (`*/90` en los minutos) se rechaza: para cada 90 minutos, `every: "90m"`.
Cuando el reloj se adelanta, una hora fija que ese día no existe corre justo
después del cambio; cuando se atrasa, corre una sola vez.

- **Una instancia por turno.** Cada 15 segundos, cada instancia mira qué toca.
  El registro del horario en `_JobSchedule` (solo de la master key) se reclama
  con una actualización condicional sobre el turno, la concesión y un contador
  de reclamaciones, como la cola de trabajos: corre la instancia que la gana, y
  las demás lo saltan. El contador que escribió es su prueba de que el registro
  sigue siendo suyo.
- **Concesión renovada.** Mientras el job corre, la concesión (10 minutos) se
  renueva cada 3; al acabar, el registro pasa al turno siguiente solo si sigue
  siendo suyo. Una instancia que se quedó colgada y perdió el registro no lo
  toca.
- **Al menos una vez.** Si la instancia cae a mitad, otra lo repite cuando vence
  su concesión: el job tiene que poder repetirse sin daño.
- **Cada horario va por su cuenta.** Uno largo (un `tenant: "all"` con muchos
  clientes) no retrasa a los demás.
- **Licencias.** Con `tenant`, un cliente sin licencia en vigor de la micro-app
  del job (`app`, o la del prefijo de su nombre) se salta. Sin micro-app, corre
  para todos los clientes activos.
- **Filtra por cliente.** Un job programado corre como el servidor, con permisos
  sobre todos los datos de la app: filtra cada consulta por `req.tenantId`
  (`Zen.DB.find(…, { where: { tenantId: req.tenantId } })`).
- **Sin solaparse ni recuperar turnos.** El siguiente turno se calcula al
  acabar. Un job más largo que su intervalo no se solapa consigo mismo, y los
  turnos perdidos con el servidor parado no se repiten: corre una vez y sigue.
- **Cada ejecución deja un `_JobStatus`** con `source: "schedule"`, `schedule`
  y, si lo hay, `tenantId`. Corre en el contexto de la app y del cliente, así
  que `Zen.DB` y `Zen.Cloud.run` los ven.
- **Si algo falta**, no corre y el log lo avisa una vez: un job que no existe,
  un cliente que no existe o está suspendido, o `tenant: "all"` sin la pieza
  `multiTenant`.

### Horarios guardados y ejecuciones por HTTP

Los horarios también se crean sin tocar el código, con las rutas que usa el panel
de Parse Server. Parse Server solo los guarda y deja que otro proceso los lance;
aquí los corre el motor, con las mismas garantías que los de `Zen.Cloud.schedule`.
Todas piden la master key.

| Ruta                               | Qué hace                                                                                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /cloud_code/jobs`             | `{ results }`: los horarios guardados y los que declara el código                                                                 |
| `GET /cloud_code/jobs/data`        | `{ in_use, jobs }`: los nombres de los jobs con horario y los de todos los jobs                                                   |
| `POST /cloud_code/jobs`            | Crea un horario. 201 `{ objectId, createdAt }`                                                                                    |
| `PUT /cloud_code/jobs/<id>`        | Cambia los campos que llegan. `{ updatedAt }`                                                                                     |
| `DELETE /cloud_code/jobs/<id>`     | Lo borra. `{}`                                                                                                                    |
| `POST /cloud_code/jobs/<id>/run`   | Lanza ya su job con sus `params`, sin mover la próxima ejecución. `{ jobStatusId }`                                               |
| `GET /cloud_code/jobs/status`      | `{ results, count }`: las ejecuciones, la más nueva primero. Filtros `jobName`, `status`, `source` y `schedule`; `limit` y `skip` |
| `GET /cloud_code/jobs/status/<id>` | Una ejecución                                                                                                                     |

`/run` y `/status` no están en Parse Server.

```bash title="Cada lunes a las 9 en Madrid"
curl -X POST http://localhost:1409/cloud_code/jobs -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $MASTER_KEY" -H "Content-Type: application/json" \
  -d '{"job_schedule": {"jobName": "cleanup", "cron": "0 9 * * MON", "timezone": "Europe/Madrid"}}'
```

Los campos van dentro de `job_schedule`, como los manda Parse:

| Campo           | Qué es                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------- |
| `jobName`       | El job. Uno que no existe responde 400 con el código 1, como en Parse                         |
| `description`   | Un texto tuyo                                                                                 |
| `params`        | Un objeto JSON, o su texto. Se devuelve como texto                                            |
| `startAfter`    | No corre antes de esa fecha ISO. Sin ella, desde ahora                                        |
| `repeatMinutes` | Cada cuántos minutos, hasta 10080 (7 días). Sin él, o con `0`, corre una sola vez             |
| `daysOfWeek`    | Siete marcas (`0` o `1`), el domingo primero: los días en que corre, en UTC                   |
| `timeOfDay`     | La hora UTC, `HH:MM`, desde la que se cuenta cada día. Sin ella se cuenta desde `startAfter`  |
| `cron`          | Una expresión cron, en lugar de `repeatMinutes`, `daysOfWeek` y `timeOfDay`. No está en Parse |
| `timezone`      | La zona horaria de `cron`. No está en Parse                                                   |
| `enabled`       | `false` lo pausa. No está en Parse                                                            |

Cada elemento de `results` lleva esos campos y además:

```json
{
  "objectId": "6b2dd4261f7abfc73e36837a",
  "jobName": "cleanup",
  "description": "",
  "params": "{}",
  "startAfter": "2026-12-25T10:00:00.000Z",
  "cron": "0 9 * * MON",
  "timezone": "Europe/Madrid",
  "source": "api",
  "schedule": "api:0b7c…",
  "enabled": true,
  "nextRunAt": "2026-12-28T08:00:00.000Z",
  "lastRunAt": null,
  "lastError": null,
  "createdAt": "2026-12-25T10:00:00.000Z",
  "updatedAt": "2026-12-25T10:00:00.000Z"
}
```

- `source` es `api` para los guardados y `code` para los de `Zen.Cloud.schedule`,
  que llevan `every`, `at` o `cron` y, si lo tienen, `tenant` y `app`. Los de
  código cambian solo en el código: `PUT` y `DELETE` responden 119.
- `nextRunAt` es `null` si está en pausa o si ya corrió la única vez que tocaba.
- `lastError` dice por qué no arrancó la última vez, por ejemplo si su job ya no
  está desplegado.

Una ejecución (`_JobStatus`) es así. `status` es `running`, `succeeded` o `failed`;
`source`, `api` si la lanzaste tú o `schedule`; `scheduleId`, el `objectId` de su
horario, y falta si no vino de uno, igual que `finishedAt` mientras corre:

```json
{
  "objectId": "6b2dd4261f7abfc73e36837b",
  "jobName": "cleanup",
  "source": "schedule",
  "schedule": "api:0b7c…",
  "scheduleId": "6b2dd4261f7abfc73e36837a",
  "status": "succeeded",
  "params": {},
  "message": "120 borrados",
  "startedAt": "2026-12-28T08:00:03.120Z",
  "finishedAt": "2026-12-28T08:00:04.900Z",
  "createdAt": "2026-12-28T08:00:03.120Z",
  "updatedAt": "2026-12-28T08:00:04.900Z"
}
```

:::note[Diferente de Parse]
Parse Server responde `daysOfWeek` y `repeatMinutes` tal como llegaron; aquí las
marcas salen como `0` o `1`, y un horario que no podría correr nunca se rechaza
con el código 142.
:::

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
| `beforeSave`, `afterSave`, `beforeDelete`, `afterDelete`, `beforeFind`, `afterFind` | `/classes`, `/batch` y las escrituras de `Zen.DB`  |
| `beforeSaveFile`, `afterSaveFile`, `beforeDeleteFile`, `afterDeleteFile`            | [Archivos](./06-archivos.md)                       |
| `beforeLogin`, `afterLogin`, `beforeLogout`, `afterLogout`                          | [Usuarios y sesiones](./04-usuarios-y-sesiones.md) |
| `beforeConnect`, `beforeSubscribe`, `afterLiveQueryEvent`, `onLiveQueryEvent`       | [LiveQuery](./08-livequery.md)                     |
| `beforeWatch`, `beforePublish`, `onStreamEvent`                                     | [Medios](./12-medios-en-tiempo-real.md)            |

- **`before*`**: si lanza un error, la operación se cancela y el cliente recibe
  400 con el código 142 y tu mensaje (un `ZenithError` conserva su código). Lo
  que cambies en `req.object` se guarda, también en un update.
- **`afterSave` y `afterDelete`**: el objeto ya está guardado, así que un error
  se registra en el log y no llega al cliente. `afterFind` sí puede rechazar la
  lectura.
- **`_User`:** el `beforeSave` de un registro corre antes de crear la cuenta: si lanza un error, no se crea nada. Puede
  añadir campos, no cambiar `username`, `email` ni `emailVerified`, y nunca ve la contraseña. También corre la primera vez
  que entra una cuenta que no se registró aquí (social, directorio) y cuando un administrador crea una.
- **`req.context`** es el mismo objeto en toda la operación: lo que pones en
  `beforeSave` lo lees en `afterSave`, y lo mismo al borrar. En un lote, cada
  operación tiene el suyo.
- **`req.ip`, `req.installationId` y `req.headers`** son los de la petición.
- **Sin bucles:** lo que un trigger escribe con `Zen.DB` sobre lo que vigila no
  lo vuelve a disparar. Mientras corre un `beforeSave` o un `afterSave` de una
  clase, guardar en esa clase no corre sus triggers de guardado; mientras corre
  un `beforeDelete` o un `afterDelete` de un objeto, borrar ese mismo objeto no
  corre los suyos. Borrar otros objetos de la clase (un borrado en cascada) sí
  corre los de cada uno. Vale también a través de `Zen.Cloud.run`.
- **`onLiveQueryEvent` y `onStreamEvent`** solo observan: corren después del
  hecho y no frenan nada.
- **`beforePasswordResetRequest`** corre antes de enviar el enlace de
  `/requestPasswordReset` o de la función `requestPasswordReset` de
  `authFunctions` (`req.object.email`): si lanza un error, la petición se
  rechaza.

Funcionan igual en `zen dev` y en un binario compilado.

### El contexto que manda el cliente

Como en Parse, el cliente puede mandar un contexto inicial: el SDK de Parse para
JS con `save(null, { context: { origen: "app" } })`, y por HTTP en la cabecera
`X-Parse-Cloud-Context`, con un objeto JSON (otra cosa responde 107). Llega en
`req.context` a los triggers y a las funciones.

:::caution
Es un dato del cliente, como los parámetros: puede traer cualquier cosa. No
decidas con él quién puede hacer algo. Para eso están `req.user` y `req.master`.
:::

:::note[Diferente de Parse]
`req.headers` no trae credenciales: ni el token de sesión, ni la master key, ni
las API keys, ni `Authorization`, ni las cookies. Parse Server las entrega todas.
:::

## Clases definidas en código

`Zen.Cloud.defineSchema` declara una clase y sus campos desde Cloud Code, sin
pasar por `/schemas`. Los plugins declaran así las suyas.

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
- **Al crear**, se rellenan los `defaultValue` y un campo `required` que falta
  responde 142, también por `/classes`.
- **`/schemas`** la lista con `definedBy: "cloud"`. Un campo o un CLP que añadas
  después por `/schemas` se guarda, y desde entonces manda lo guardado.
- **Si la defines dos veces** con campos distintos, gana la última y el log lo
  avisa.
- **`sensitive: true`** (y `searchable: true`) en un campo lo guarda cifrado,
  con la pieza `fieldEncryption`: ver
  [Cifrado de campos](./22-cifrado-de-campos.md). Sin la pieza, el arranque
  falla.
- **`indexes`** crea los índices al arrancar, después de cargar Cloud Code (ver
  abajo).
- **`tenantScoped: true`**: cada objeto es de un cliente, en su campo
  `tenantId`, y la clase queda **aislada por cliente**. Vale para `/classes`
  (también dentro de `/batch`), `Zen.DB` sin `useMasterKey` y LiveQuery:
  - **Lecturas** (`find`, `get`, `count`, `include`, subconsultas y LiveQuery):
    solo las filas del cliente de la petición. Una petición sin cliente no ve
    ninguna.
  - **Cambios y borrados:** solo de una fila del cliente de la petición. Se
    comprueba en la misma operación de la base de datos
    (`{objectId, tenantId}`), así que una fila que cambió de cliente entretanto
    no se toca. Una fila de otro cliente responde 101, como si no existiera.
  - **Altas:** la fila lleva el cliente de la petición aunque no lo mande.
    Nombrar otro, cambiarlo o quitarlo responde 119, y también cualquier
    operación sobre `tenantId` (`AddRelation`, `Add`, `Increment`…).
  - **Sin cliente** (una petición sin `Zen-Tenant-Id` ni key de un cliente, o el
    servidor sin la pieza `multiTenant`), no se escribe nada: ni filas sin
    `tenantId` ni cambios (119).
  - **Lo que cuelga de un registro** (notas, comentarios, adjuntos, timeline,
    favoritos y etiquetas) sigue la misma regla: un registro de otro cliente
    responde 404.
  - **El servidor no cambia:** la master key, `useMasterKey` y el código fuera
    de una petición (un job) leen y escriben cualquier cliente.

  El ACL y el CLP se siguen aplicando encima: dentro de su cliente, un miembro
  ve y cambia lo que su ACL le deja ([LiveQuery](./08-livequery.md#clientes)).
  Sin esta opción, `tenantId` es un campo más y solo filtra el ACL.

  `tenantScoped` se declara solo en el código, con `defineSchema`: `/schemas` no
  lo pone ni lo quita. Cloud Code se carga antes de que el servidor acepte
  peticiones, así que ninguna llega a una clase antes de que esté aislada.

  En MongoDB, la comprobación en la misma operación usa `deleteIf` y `updateIf`
  del adaptador. Con un adaptador sin ellos, se lee la fila y después se
  escribe.
- **Si el nombre es de una pieza del motor** (`Contact`, `Note`…), el arranque
  falla y el error nombra la pieza: renombra tu clase o apaga esa pieza. Las
  clases de cada pieza están en
  [Acceso por pieza](../development/11-acceso-por-pieza.md).

### Índices

```ts
Zen.Cloud.defineSchema("inv_Asset", {
  tenantId: { type: "String" },
  fqdn: { type: "String" },
}, {
  indexes: {
    byTenant: { tenantId: 1, updatedAt: -1 }, // compuesto, en este orden
    oneFqdn: { fields: { tenantId: 1, fqdn: 1 }, unique: true },
  },
});
```

- Cada índice es `{ campo: 1 | -1 | "text" | "2dsphere" }`, como en `/schemas`,
  o `{ fields: { … }, unique: true }` para uno único (solo con `1` y `-1`).
  Hasta 8 campos; `objectId` es `_id`.
- **Único por cliente**: pon `tenantId` primero (`{ tenantId: 1, fqdn: 1 }`).
  Sin él, el valor es único entre todos los clientes y uno bloquea al otro; el
  arranque lo avisa si la clase tiene `tenantId`.
- **Solo algunos objetos**: `sparse: true` deja fuera los que no tienen los
  campos, y
  `partialFilterExpression: { campo: valor | { $exists: true } | { $eq | $gt | $gte | $lt | $lte | $type: … } }`
  indexa solo los que cumplen el filtro (por ejemplo,
  `{ deletedAt: { $exists: false } }` no vale: MongoDB solo admite
  `$exists: true`). Uno u otro, no los dos.
- **Un duplicado** en `/classes` o en una escritura de `Zen.DB` responde 400 con
  el código 137
  (`A duplicate value
  for a field with unique values was provided`), como
  Parse, sin el nombre del índice ni el valor. Por `updateIf` llega el error del
  controlador.
- Se crean al arrancar, en la base de cada app. Arrancar otra vez con los mismos
  no cambia nada.
- Si uno no se puede crear (ya hay otro con ese nombre y otros campos, o la base
  no tiene índices), el log lo avisa y el arranque sigue.
- **Uno `unique` que no se puede crear detiene el arranque**: hay duplicados,
  otro índice con ese nombre o una base sin índices (SurrealDB). Tu
  código cuenta con esa unicidad; sin ella, no arranca.
- Una declaración mal formada también detiene el arranque, con el error 105 o
  102 que dice cuál.
- Quitar un índice del código no lo borra de la base: bórralo con
  `PUT /schemas/<clase>` y `{"__op": "Delete"}`.

## Rutas HTTP propias

`Zen.API.defineRoute` sirve una ruta de tu app con las mismas reglas de acceso
que las del motor.

```ts
Zen.API.defineRoute({
  method: "POST",
  path: "/todos/:id/archive",
  access: "user", // sin `access`, la ruta es solo de la master key
  scope: "functions:invoke", // sin `scope`, una ruta `user` rechaza las API keys
  handler: (req, ctx) => Response.json({ id: ctx.params.id, by: ctx.user.objectId }),
});
```

| Campo                    | Qué hace                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `access`                 | `public`, `user` o `master` (por defecto)                                                |
| `scope`                  | El scope que necesita una API key                                                        |
| `security.requireRoles`  | Además, uno de esos roles: 401 sin sesión, 403 sin el rol                                |
| `security.requireApiKey` | Además, tiene que venir con una API key                                                  |
| `readOnly`               | `true` si no escribe nada ni devuelve secretos: la abre al acceso master de solo lectura |
| `maxBodyBytes`           | El cuerpo más grande que lee, en bytes (1 MiB por defecto; 50 MiB como mucho)            |
| `app`, `tenantFrom`      | Ruta entrante de una micro-app (webhooks): ver abajo                                     |
| `_openapi`               | `summary` y `description` para `/openapi.json`                                           |

- El `handler` recibe la `Request` y el contexto: `ctx.params`, `ctx.user` (con
  `roles`) y `ctx.master`.
- `req.rawBody` es el cuerpo tal como llegó, en bytes (`Uint8Array`), para
  comprobar una firma. `req.json()` y `req.text()` siguen funcionando. Un cuerpo
  mayor que `maxBodyBytes` recibe 413 (código 116) sin llegar al `handler`.
- Tus rutas se montan después de las del motor: si coinciden, gana la del motor. `/users/…`, `/roles/…` e
  `/installations/…` son siempre las de sus clases; `/users-report` es tuya.
- Valen para todas las apps del proceso, salvo las que define el `cloud` de una
  ([Varias apps](./76-varias-apps.md)), y se leen al arrancar: una ruta definida
  más tarde no se sirve hasta reiniciar. Definir otra vez el mismo método y ruta
  sustituye a la anterior.
- Salen en `/openapi.json` con la etiqueta `Custom`.

El atajo `express.get`, `post`, `put` y `delete` de la capacidad `cloud` hace lo
mismo: el tercer argumento lleva `access`, `scope`, `requireRoles` y
`requireApiKey`, y el manejador recibe
`{ params, query, user, master, request }` (en `POST` y `PUT`, `params` es el
cuerpo JSON más los parámetros de la ruta). Lo que devuelve sale como JSON, o
tal cual si es una `Response`.

### Firmas de otros servicios: `Zen.Crypto`

Un webhook de GitHub, Gitea o Shopify firma el cuerpo con un HMAC. Compruébalo
sobre `req.rawBody`, nunca sobre el JSON leído y vuelto a serializar: un espacio
de diferencia cambia la firma.

```ts title="cloud/main.ts"
Zen.API.defineRoute({
  method: "POST",
  path: "/hooks/github",
  access: "public",
  handler: async (req) => {
    const secret = Deno.env.get("GITHUB_WEBHOOK_SECRET")!;
    const sig = req.headers.get("x-hub-signature-256");
    if (!(await Zen.Crypto.verifyHmac("sha256", secret, req.rawBody, sig))) {
      return Response.json({ code: 209, error: "Bad signature." }, {
        status: 401,
      });
    }
    const event = await req.json();
    return Response.json({ received: event.action });
  },
});
```

| Llamada                                              | Qué hace                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `Zen.Crypto.verifyHmac(alg, secret, rawBody, firma)` | `true` si `firma` es el HMAC de `rawBody`; `alg` es `sha1`, `sha256`, `sha384` o `sha512`    |
| `Zen.Crypto.signHmac(alg, secret, datos, "hex")`     | El HMAC en hexadecimal (o `"base64"`)                                                        |
| `Zen.Crypto.secretEquals(a, b)`                      | Compara dos secretos en tiempo constante: el `X-Gitlab-Token` de GitLab, que no es una firma |

- Acepta `sha256=<hex>` (GitHub), el hexadecimal solo (Gitea, Forgejo) y base64
  o base64url (Shopify).
- Un prefijo de otro algoritmo no vale: con `sha256`, `sha1=…` es `false`.
- Falla cerrado: sin cabecera, con una firma mal formada o de otra longitud,
  `false`. Un secreto vacío o un algoritmo desconocido lanzan un error, porque
  son un fallo del código.
- La comparación tarda lo mismo sea cual sea el byte que difiere.

Una firma válida no impide que alguien que capturó una entrega la mande otra
vez. Para eso:

| Llamada                                                  | Qué hace                                                                                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Zen.Crypto.onceDelivery(integración, id, fn, opciones)` | Ejecuta `fn` la primera vez que llega `id` y devuelve `{ first: true, result }`; si se repite en `ttlSeconds` (un día; 30 como mucho), `{ first: false }`. Si `fn` lanza, suelta la entrega |
| `Zen.Crypto.claimDelivery(integración, id, opciones)`    | Lo mismo por partes: devuelve una reserva con `release()`, o `null` si la entrega ya llegó                                                                                                  |
| `Zen.Crypto.withinTolerance(marca, segundos = 300)`      | Si una marca de tiempo firmada (segundos, milisegundos o ISO) está a menos de `segundos` de ahora                                                                                           |

- La entrega se guarda en la base de la app (`_InboundDelivery`) bajo la app, la
  micro-app y el cliente de la petición, más la integración que nombras
  (`"github"`): las réplicas la comparten, dos que la reclaman a la vez no ganan
  las dos y un cliente no gasta los ids de otro. Con MongoDB, un índice TTL
  borra las caducadas.
- Solo frena un reenvío si el servicio firma el id o una marca de tiempo
  (Standard Webhooks, Stripe, Slack). El `X-GitHub-Delivery` de GitHub va sin
  firmar: quien capture una entrega la reenvía con otro id, así que ahí solo
  evita repetir el trabajo cuando GitHub reintenta. Qué hacer con cada servicio,
  en
  [Entregas repetidas y reenvíos](./20-micro-apps.md#entregas-repetidas-y-reenvíos).

Si el webhook es de una micro-app que cobra a sus clientes, declara la ruta como
entrante, con `app` y `tenantFrom`: la licencia y el consumo del cliente se
aplican antes del `handler`
([Webhooks de una micro-app](./20-micro-apps.md#webhooks-de-una-micro-app)).

## Peticiones a otros servicios: `Zen.Cloud.httpRequest`

`Zen.Cloud.httpRequest` es el `Parse.Cloud.httpRequest` de Zenith, con la
política de salida del motor: la misma que usan los webhooks salientes y los
hooks.

```ts
const res = await Zen.Cloud.httpRequest({
  url: "https://api.github.com/repos/acme/app/issues",
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
  },
  body: { title: "Ticket 42" }, // un objeto sale como JSON
  timeoutMs: 10_000,
});
if (res.status !== 201) {
  throw new Zen.Error(141, "GitHub no creó la incidencia.");
}
const issue = res.json<{ number: number }>();
```

| Opción             | Por defecto | Qué hace                                                                      |
| ------------------ | ----------- | ----------------------------------------------------------------------------- |
| `url`              | —           | Solo `https:`                                                                 |
| `method`           | `GET`       |                                                                               |
| `headers`          | —           |                                                                               |
| `body`             | —           | Una cadena o bytes van tal cual; lo demás, como JSON                          |
| `params`           | —           | Parámetros que se añaden a la consulta de `url`                               |
| `timeoutMs`        | 10 000      | Para todo el intercambio, redirecciones y cuerpo incluidos; 60 000 como mucho |
| `followRedirects`  | `false`     | Como en Parse. Con `true`, sigue hasta `maxRedirects` (5; 10 como mucho)      |
| `maxResponseBytes` | 10 MiB      | El cuerpo de respuesta más grande; 50 MiB como mucho                          |

La respuesta trae `status`, `headers`, `text` (el cuerpo como texto), `data` (el
JSON, o el texto si no lo es), `bytes` (el cuerpo tal cual; `buffer` es lo
mismo), `json()`, `url` (la que respondió) y `redirected`. Una respuesta 4xx o
5xx no lanza: mira `status`.

Lo que rechaza, con un error que dice por qué:

- Una URL que no es `https:`, o que lleva usuario y contraseña.
- Un destino que no es Internet pública: loopback (`127.0.0.1`, `[::1]`), redes
  privadas, link-local, `0.0.0.0` y los metadatos de la nube
  (`169.254.169.254`), escritos como sea (`2130706433`, `0x7f000001`,
  `[::ffff:127.0.0.1]`). Un nombre se resuelve y todas sus direcciones tienen
  que ser públicas.
- Una redirección hacia cualquiera de esos destinos: cada salto se comprueba
  otra vez, y uno de `https:` a `http:` no se sigue.
- Una redirección a otro origen que reenviaría el cuerpo (307 o 308). A otro
  origen, además, solo pasan `Accept`, `Accept-Language`, `Content-Language`,
  `User-Agent` y `Content-Type`: cualquier otra cabecera (`Authorization`,
  `X-Api-Key`, `X-Parse-Session-Token`…) puede ser una credencial y se quita.
- Un cuerpo de respuesta mayor que `maxResponseBytes`, y un servidor que no
  responde en `timeoutMs`.

El mensaje del error no dice a qué dirección resolvió el nombre; el log del
servidor sí.

### Qué falló: `code`

Todo error de `httpRequest` es un `CloudHttpError` (se importa de
`@zuccadev-labs/zenith`) con un `code` estable. Decide por `code`, no por el
texto del mensaje: el mensaje puede cambiar, el código no.

| `code`               | Cuándo                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `invalid_request`    | Las opciones no valen: sin `url`, una URL que no se entiende, un límite que no es un entero positivo                |
| `blocked`            | La política de salida rechaza el destino o una redirección (no `https:`, una dirección privada, un puerto cerrado…) |
| `dns`                | El nombre del host no resuelve                                                                                      |
| `timeout`            | No llegó la respuesta entera en `timeoutMs`                                                                         |
| `connection_refused` | Nadie escucha en el destino                                                                                         |
| `tls`                | Falló el saludo TLS: certificado caducado, autofirmado o de otro nombre                                             |
| `too_large`          | El cuerpo pasa de `maxResponseBytes`. No se devuelve nada: ni la respuesta ni un trozo                              |
| `network`            | Cualquier otro fallo de la conexión (reinicio, red inalcanzable…)                                                   |

```ts
import { CloudHttpError } from "@zuccadev-labs/zenith";

try {
  await Zen.Cloud.httpRequest({ url, maxResponseBytes: 1_000_000 });
} catch (e) {
  if (e instanceof CloudHttpError && (e.code === "timeout" || e.code === "network")) {
    return { retry: true };
  }
  throw e;
}
```

El mensaje nombra como mucho el host, nunca la URL entera (la consulta puede
llevar un token); el error original queda en `cause`. `CLOUD_HTTP_ERROR_CODES`
es la lista de los códigos.

:::caution

Hasta esta versión, una respuesta mayor que `maxResponseBytes` lanzaba
«refused by the egress policy (The response is larger than … bytes.)», como si
la política hubiera rechazado el destino. Ahora lanza `too_large` con el
mensaje «the response is larger than … bytes (maxResponseBytes)». Los fallos de
conexión, que antes salían como el `TypeError` de `fetch` («fetch failed»),
salen ahora como `CloudHttpError` con su `code`. Si tu código miraba el texto
del mensaje, mira `code`.

:::

### Servicios internos

Si tu Cloud Code llama al propio motor (`http://127.0.0.1:1409/functions/…`) o a
un servicio de tu red, ábrelo con `ZENITH_EGRESS_ALLOW_HOSTS`, una lista
separada por comas. Vale también en producción, porque abre solo lo que nombra:

| Entrada                                       | Qué abre                                                                                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `http://127.0.0.1:1409`                       | Ese origen exacto (esquema, host y puerto), también por `http:` y hacia una dirección privada                                                                                                    |
| `rdap.interno`, `host:8443`, `[fd00::1]:8443` | Ese host (y puerto), aunque resuelva a una dirección privada; solo por `https:`                                                                                                                  |
| `10.0.4.0/24`                                 | Las direcciones privadas de esa red, solo por `https:`: una IP escrita en la URL, o un nombre cuyas direcciones caen todas en ella. Más ancha que /8 (IPv4) o /32 (IPv6), se ignora con un aviso |

Otro puerto, otro nombre del mismo host (`localhost` en vez de `127.0.0.1`) u
otro esquema siguen cerrados. Una dirección link-local (`169.254.0.0/16`,
`fe80::/10`) solo se abre con un origen exacto, y los metadatos de la nube
(`169.254.169.254`, `fd00:ec2::254`…) no se abren nunca, aunque estén en la
lista.

En desarrollo, `ZENITH_EGRESS_ALLOW_HTTP=1` admite `http:` hacia destinos
públicos y `ZENITH_EGRESS_ALLOW_PRIVATE=1` admite además cualquier destino
privado o de loopback (en `httpRequest`, un nombre que el DNS no resuelve se
rechaza; `localhost` es loopback). En producción (`--mode=production` o
`ZENITH_MODE=production`) `ZENITH_EGRESS_ALLOW_PRIVATE` se ignora con un aviso:
usa la lista.

:::note[Diferente de Parse]

`Parse.Cloud.httpRequest` rechaza la promesa con una respuesta 4xx o 5xx, llega
a cualquier destino y sigue redirecciones con `followRedirects`. Aquí una
respuesta con error se devuelve como las demás, los destinos privados se
rechazan salvo los de `ZENITH_EGRESS_ALLOW_HOSTS` y una redirección a otro
origen no lleva tus cabeceras.

:::

## Programas del servidor: `Zen.Shell`

```ts title="cloud/main.ts"
const { stdout } = await Zen.Shell.exec("git", ["rev-parse", "HEAD"], { cwd: "/srv/repo" });
```

Solo corre los programas de `allowedShellCommands`: sin configurarlo, `git`, `vault`, `kubectl` y `lux-db`; `[]` no
deja ninguno, y es lo que conviene si no usas `Zen.Shell`. Otro programa es un error 600, y uno que termina mal, un 601.

No hay una consola en medio, así que un argumento no puede encadenar otra orden. Pero la lista mira el programa, no lo que
le pides: `git` y `kubectl` tienen opciones que ejecutan otras cosas. No les pases texto de quien llama sin validarlo, y
recuerda que el programa recibe las variables de entorno del servidor, con sus secretos.

## Leer y escribir desde Cloud Code: `Zen.DB`

`Zen.DB` lee y escribe como el usuario de la petición. Las escrituras comprueban
el ACL y el CLP de la clase; las lecturas, el ACL y los
[permisos por puntero](./05-seguridad.md#permisos-por-puntero), no el resto del
CLP. `{ useMasterKey: true }` entra como el servidor y se salta todo.

```ts
const mine = await Zen.DB.find("Todo", { where: { done: false } }); // solo lo que el usuario puede leer
const todo = await Zen.DB.insert("Todo", { title: "Buy milk", done: false }); // ACL: solo su creador
await Zen.DB.update("Todo", todo.objectId, { done: true }); // comprueba el CLP y el ACL de escritura
await Zen.DB.delete("Todo", todo.objectId, { useMasterKey: true });
```

`find`, `findOne`, `count`, `insert`, `update`, `updateIf` y `delete` toman un
tercer argumento con `useMasterKey` y `targetAppId` (otra app del mismo
servidor); `increment`, el quinto. `insert`, `update` y `delete` toman además
`triggers` (ver abajo).

### Las escrituras pasan por el CRUD

`insert`, `update` y `delete` hacen lo mismo que `POST`, `PUT` y `DELETE` en
`/classes`, con el mismo código:

| Paso                                                                                       | Como el usuario de la petición | Con `useMasterKey`, en un job o fuera de una petición |
| ------------------------------------------------------------------------------------------ | ------------------------------ | ----------------------------------------------------- |
| La clase existe y su CLP deja la operación (`create`, `update`, `delete`, `addField`): 119 | Sí                             | No                                                    |
| Las clases que empiezan por `_` (`_User`, `_Role`…): 119                                   | Sí                             | No                                                    |
| El ACL de escritura del objeto (`update`, `delete`): 101                                   | Sí                             | No                                                    |
| ACL por defecto si no mandas uno: solo su creador; sin usuario, 123                        | Sí                             | No: el objeto queda sin ACL                           |
| El ACL se normaliza (`read`/`write` o `r`/`w`, se guarda con las cortas)                   | Sí                             | Sí                                                    |
| `beforeSave` y `afterSave`, `beforeDelete` y `afterDelete`                                 | Sí, con `req.user`             | Sí, con `req.master`                                  |
| Valores por defecto y campos requeridos del esquema                                        | Sí                             | Sí                                                    |
| Eventos (`<Clase>.created`…) y LiveQuery                                                   | Sí                             | Sí                                                    |

Un trigger que lanza un error cancela la escritura con 142, como en `/classes`.
Un usuario puede guardar su propio `_User` (los campos que `/classes` le deja);
`_Installation` solo se escribe con `useMasterKey`. `updateIf` comprueba la
clase y el CLP de `update` y el ACL, pero no corre triggers: es un solo paso
atómico en la base.

`{ useMasterKey: true, triggers: false }` escribe sin correr los triggers del
objeto, como escribía `Zen.DB` hasta la 0.3.15. Solo vale con `useMasterKey` (o
en un job): sin él responde 119.

:::caution

Hasta la 0.3.15, `Zen.DB.insert`, `update` y `delete` escribían directamente en
el adaptador: sin CLP, sin ACL por defecto (un `insert` sin `ACL` creaba un
objeto público) y sin triggers. Si tu Cloud Code escribe como el usuario en una
clase que su CLP no le abre, o crea objetos que otros deben leer sin mandarles
un `ACL`, ahora recibe 119 o crea objetos que solo ve su creador. Pasa
`{ useMasterKey: true }` donde el servidor escribe por su cuenta, o manda el
`ACL` que quieres. `{ useMasterKey: true, triggers: false }` deja la escritura
como era.

:::

:::note[Diferente de Parse] En Parse Server, `save()` en Cloud Code sin
`sessionToken` ni `useMasterKey` escribe sin usuario. `Zen.DB` escribe como el
usuario de la petición sin que lo pases, igual que ya leía. Un objeto sin `ACL`
es solo de su creador, como en `/classes`, y no público. Un trigger que guarda
en su propia clase no se vuelve a disparar, donde Parse entraría en un bucle.
:::

```ts
const open = await Zen.DB.count("Ticket", {
  where: { tenantId, status: "open" },
}); // un número
```

`count` cuenta lo que el usuario puede leer, con el mismo filtro de ACL que
`find`. Lo cuenta la base cuando su adaptador sabe (MongoDB); si no, se leen las
coincidencias y se cuentan. `limit`, `skip`, `order` y `keys` no cambian la
cuenta.

### Sumar a un contador: `increment`

```ts
const n = await Zen.DB.increment("Counter", counterId, "value"); // suma 1 y devuelve el valor guardado
await Zen.DB.increment("Product", id, "stock", -2, { useMasterKey: true }); // resta 2
```

`Zen.DB.increment(clase, id, campo, cantidad = 1, opciones?)` suma `cantidad`
(negativa resta) a un campo numérico en un solo paso de la base, y devuelve el
valor que quedó guardado. Dos llamadas a la vez nunca pierden una suma ni
devuelven el mismo número, así que sirve para numerar (facturas, turnos).

- Comprueba lo mismo que `updateIf`: la clase y el CLP de `update` y el ACL de
  escritura del objeto (con `useMasterKey`, nada de eso). No corre triggers.
  Llega a LiveQuery con el objeto entero.
- Un campo que no existe cuenta desde 0. Un objeto que no existe, o que es de
  otro cliente en una clase por cliente, es 101.
- `objectId`, `createdAt`, `updatedAt`, `ACL`, `tenantId` y los nombres que no
  son de Parse (con punto, con `$`) son 105; una cantidad que no es un número
  finito, 107. Un campo cifrado con [Cifrado de campos](./22-cifrado-de-campos.md)
  no se puede sumar: guarda texto cifrado, no un número.

### La consulta de `find`, `findOne` y `count`

`find`, `findOne` y `count` toman una consulta de Parse: el filtro va en
`where`, y a su lado solo las opciones `order`, `limit`, `skip`, `keys`,
`excludeKeys`, `include`, `count`, `readPreference`, `includeReadPreference`,
`subqueryReadPreference`, `hint` y `explain`. `readPreference` y las suyas, y `explain`, se aceptan y no hacen nada
aquí; `explain` va con [`GET /classes`](./03-consultas.md#ver-por-qué-una-consulta-va-lenta). Cualquier otra clave
responde con un error 102 que la nombra:

```ts
await Zen.DB.find("_License", { where: { tenantId, app } }); // bien
await Zen.DB.find("_License", { tenantId, app }); // ZenithError 102: «unknown query option(s) tenantId, app…»
```

:::caution

Hasta la 0.3.5, un filtro fuera de `where` se ignoraba y la consulta devolvía
todas las filas que el ACL dejaba leer; con `useMasterKey`, todas. Si tu Cloud
Code falla con 102 tras actualizar, mueve esas claves a `where`.

:::

### Lo que `insert` y `update` escriben

- `insert` pone `createdAt` y `updatedAt` como el CRUD de `/classes`: la hora de
  la escritura, en ISO. Un `createdAt` que pasas tú (una cadena ISO o un `Date`)
  se respeta, para importar datos.
- Un `objectId` que eliges tú se respeta con `useMasterKey` (o en un job), como
  el `allowCustomObjectId` de Parse: de 1 a 64 letras, cifras, `-` o `_` (111 si
  no). Un segundo `insert` con el mismo id responde 137, así que sirve como
  clave de idempotencia. Como usuario responde 119. Con SurrealDB no: pone su propio id. Entre la 0.3.17 y la 0.3.23 se ignoraba
  sin avisar y se guardaba otro.
- Los nombres de campo son los de Parse: empiezan por una letra y siguen con
  letras, cifras o `_` (105 si no).
- El ACL se puede escribir como en Parse (`read` y `write`) o con las claves
  cortas (`r` y `w`): se guarda con las cortas, como lo guarda `/classes`, y uno
  mal formado responde 123. Las respuestas a los clientes lo devuelven con
  `read` y `write`. `{ __op: "Delete" }` en un `update` lo quita.
- `update` y `updateIf` ponen `updatedAt` y no tocan `createdAt`, aunque lo
  pases. Devuelven el objeto entero, leído después de escribir (con su ACL y las
  operaciones ya aplicadas), y eso es lo que llega a LiveQuery: un suscriptor
  que no puede leer el objeto no recibe nada.
- Un campo con valor `undefined` no se escribe, ni arriba ni dentro de un
  objeto: no se guarda como `null`. En un `update`, deja el valor que había.
  Para borrar un campo, usa `{ __op: "Delete" }`; para vaciarlo, `null`.
- En un `insert`, las operaciones de Parse quedan como su valor, como en Parse:
  `Increment` es su cantidad y `Add`, la lista. `AddRelation` se escribe en
  cuanto el objeto existe: `_Role.users` con
  `{ __op: "AddRelation", objects: [puntero] }` da el rol, en `insert` y en
  `update`.
- Un `Pointer` se guarda siempre con sus claves en el orden de los SDK
  (`__type`, `className`, `objectId`). Las consultas por puntero (igualdad,
  `$eq`, `$ne`, `$in`, `$nin`, `$all`) y `Remove` buscan sus seis órdenes, así
  que también encuentran los que Cloud Code guardó en otro orden antes de esta
  versión, sin migrar nada. `AddUnique` de un puntero deja una sola copia: quita
  las del mismo puntero en otro orden.
- Un índice único ve dos órdenes de un mismo puntero como valores distintos. Si
  una clase tiene un índice único sobre un campo de punteros que se escribieron
  en otro orden antes de esta versión, reescribe esas filas (un `update` del
  campo lo guarda en el orden de los SDK) antes de fiarte del índice. Zenith no
  lo migra al arrancar.

### Operadores comprobados con MongoDB

`tests/integration/tenant-data-mongo.test.ts` los prueba contra MongoDB 9.0.8:

| Consulta                                                      | Cómo se comporta                                                                   |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `$in`, `$nin`                                                 | Con valores y con punteros                                                         |
| `$regex` con `^…` o `…$`, `$options: "i"`                     | Anclado y sensible a mayúsculas salvo `i`                                          |
| `$exists`                                                     | Un campo guardado como `null` existe, como en MongoDB y Parse                      |
| `$ne`, `$lt`, `$lte`, `$gt`, `$gte`                           | Con números y con fechas `{ __type: "Date", iso }`; `createdAt` también con un ISO |
| Un puntero, `"owner.objectId"`, campos con punto (`"a.b"`)    | Igualdad sobre el objeto anidado                                                   |
| `order: "cat,-qty,name"`, `order: "-meta.rank"`               | Varios campos y campos con punto                                                   |
| `limit` y `skip`                                              | Sin `limit` devuelve todo: en Cloud Code no hay límite por defecto ni máximo       |
| `updateIf(cls, id, { qty: { $gte: 1 } }, { qty: Increment })` | Atómico: devuelve `null` cuando la condición ya no se cumple                       |

:::note[Diferente de Parse] En Parse Server una consulta de Cloud Code devuelve
100 objetos si no pide otro `limit`. `Zen.DB` devuelve todos los que cumplen el
filtro: pon `limit` en las consultas que pueden crecer. :::

## Parámetros de la app: `Zen.Config`

Los mismos parámetros que lee `GET /config` y cambia `PUT /config` con la master
key (la pieza `parseConfig`):

```ts
const welcome = await Zen.Config.get("welcome"); // uno
const all = await Zen.Config.get(); // todos, también los que solo ve la master key
await Zen.Config.save({ maxItems: 50, old: { __op: "Delete" } }, {
  masterKeyOnly: { apiSecret: true },
});
```

`PUT /config` corre los triggers de `_Config`, como `Parse.Cloud.beforeSave(Parse.Config, …)` en Parse:

```ts
Zen.Cloud.beforeSave("_Config", (req) => {
  if (Number(req.object.maxItems) < 0) throw new Error("maxItems no puede ser negativo"); // → 400, código 142
});
```

`req.object` trae lo que se manda (en `afterSave`, todos los parámetros) y `req.original`, lo que había. Sirven para rechazar o
para enterarse: lo que cambies en `req.object` no se guarda. `Zen.Config.save` no los corre.

Cada réplica los guarda 5 segundos. Un cambio se ve al momento en la réplica que
lo hace, y en las demás en 5 segundos como mucho.

Para encender algo solo para algunos usuarios usa
[`Zen.Flags`](./31-interruptores-de-funcion.md), no un parámetro.

## Claves, licencias y consumo de los clientes

Con varias micro-apps y clientes ([Micro-apps](./20-micro-apps.md)), un panel
propio puede gestionar desde Cloud Code lo mismo que las rutas de clientes, con
sus mismas reglas:

| Llamada                                                                       | Qué hace                                                                                                                                                            | Pieza         |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `Zen.Keys.create(tenantId, { name, scopes?, metadata?, expiresIn? })`         | Crea una key del cliente; devuelve `{ key, record }` (el secreto, una sola vez)                                                                                     | `multiTenant` |
| `Zen.Keys.list(tenantId)`                                                     | Sus keys, sin hash ni secreto                                                                                                                                       | `multiTenant` |
| `Zen.Keys.revoke(tenantId, keyId)`                                            | Revoca una; la última con `tenant:admin` se queda                                                                                                                   | `multiTenant` |
| `Zen.Tenants.memberRole(tenantId, userId)`                                    | El rol del usuario en el cliente (`member` por defecto), o `null`                                                                                                   | `multiTenant` |
| `Zen.Tenants.members(tenantId, { role? })`                                    | Sus miembros: `userId`, `role` y `username`/`email` (`missing` si ya no existe)                                                                                     | `multiTenant` |
| `Zen.Apps.license(tenantId, app)`                                             | La licencia en vigor con sus límites efectivos, o `null`                                                                                                            | `licenses`    |
| `Zen.Licenses.effective(tenantId, app)`                                       | Lo mismo; `null` en un límite es sin límite                                                                                                                         | `licenses`    |
| `Zen.Licenses.plans(app)`, `Zen.Licenses.set(tenantId, app, cambios, { by })` | Los planes con los cambios del operador; cambia o crea la licencia del cliente (auditado; quitar un tope pide `allowLift`)                                          | `licenses`    |
| `Zen.Licenses.invalidate(tenantId?, app?)`                                    | Olvida la caché de licencias, también en las demás réplicas con `REDIS_URI`                                                                                         | `licenses`    |
| `Zen.Permissions.declare([{ name, description }])`, `Zen.Permissions.list()`  | Declara los permisos `área:acción` que comprueban tus funciones, para que un rol pueda llevarlos ([Seguridad](./05-seguridad.md#roles-y-permisos)); los lista todos | `rbac`        |
| `Zen.Metering.usage(month, { tenantId? })`                                    | El consumo de un mes, como `GET /metering/usage`                                                                                                                    | `metering`    |

Actúan como el servidor: quién puede hacer qué lo decide tu función antes de
llamarlas. Un rechazo llega como `Zen.Error` con el código de Parse de la ruta
(142, 119, 101). Con la pieza apagada, lanzan un error que dice qué pieza
encender (`features.multiTenant`).

`Zen.Tenants` responde por cualquier cliente y cualquier usuario, así que
compruébalo antes de contestar a un cliente. Los roles son los guardados en
`_TenantMember`, no los nombres de una micro-app (`tenantRoles`); `members`
devuelve hasta 1000.

```ts title="cloud/main.ts"
Zen.Cloud.define("org_members", async (req) => {
  const tenantId = req.principal?.tenantId;
  if (!tenantId || req.principal?.kind !== "user") {
    throw new Zen.Error(119, "Elige un cliente.");
  }
  const role = await Zen.Tenants.memberRole(tenantId, req.principal.userId);
  if (role !== "admin") {
    throw new Zen.Error(119, "Solo los administradores del cliente.");
  }
  return await Zen.Tenants.members(tenantId);
}, { requireUser: true });
```

## Eventos entre micro-apps: `Zen.Events`

Una micro-app avisa a otras del mismo cliente sin llamar a sus funciones:

```ts title="cloud/main.ts"
// inventario: avisa
await Zen.Events.emit("inventory.item.low", { itemId, name, ownerId });

// compras: escucha
Zen.Events.on("inventory.item.low", async (event) => {
  // event: { id, name, payload, tenantId?, appId, app?, emittedAt, durable, principal? }
  await Zen.DB.insert("PurchaseRequest", {
    itemId: event.payload.itemId,
    tenantId: event.tenantId,
  });
});
```

- **Nombres** `<app>.<entidad>.<acción>`: la app en minúsculas, como en
  `Zen.Apps.define`; si no, 142.
- **Cada micro-app emite lo suyo:** el código de una micro-app solo emite
  nombres que empiezan por su id (119 si no), y `event.app` dice qué micro-app
  lo emitió. Es código de una micro-app:
  - sus funciones y sus jobs, por los `functions` de `Zen.Apps.define`;
  - sus rutas de `Zen.API.defineRoute`: las que nombran la app (`app`) o caen
    bajo uno de sus `routes`;
  - los manejadores de `Zen.Events.on` registrados desde ese código, que corren
    como esa app aunque emita otra.

  El código que no es de ninguna micro-app solo emite nombres que no empiezan
  por el id de una micro-app declarada. Eso incluye los triggers y los
  manejadores registrados al cargar el módulo (fuera de una función), que corren
  como ninguna app. Para que un manejador así corra como su micro-app, nómbrala:
  `Zen.Events.on("inventory.item.low", handler, { app: "inventory" })`. Solo
  vale para un evento de esa micro-app, declarada, y no desde el código de otra
  (119). Dos micro-apps no pueden reclamar la misma función ni la misma ruta.
- **Después de `emit`:** los manejadores corren cuando `emit` ya ha vuelto, y
  `emit` nunca espera ni falla por ellos.
- **En el cliente del que emite:** cada manejador corre con la app, el cliente
  (`tenantId`), el principal y el usuario de quien emitió, así que `Zen.DB`
  aplica el mismo ACL y las mismas entradas `tenant:<id>`. Dentro de una
  petición no se puede emitir para otro cliente (119); un job o código fuera de
  una petición puede nombrar uno con `{ tenantId }`, que tiene que existir y no
  estar suspendido.
- **Aislados:** el error de un manejador se registra en el log y no llega a
  quien emite ni a los demás. Cada uno recibe su copia del `payload`, que es
  JSON de hasta 64 KiB (142 si no).
- **Sin bucles:** un manejador que emite, cuyo manejador emite… se corta a los 8
  niveles.

| Entrega                                  | Garantía                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| En proceso (por defecto)                 | Como mucho una vez, en la réplica que emite. Un proceso que se para pierde lo que no entregó   |
| `emit(name, payload, { durable: true })` | Al menos una vez, en cualquier réplica: es un trabajo `zen.event` de la cola duradera (`_Job`) |

Un evento duradero necesita la pieza `queue` (si no, `emit` lanza un error). Si
un manejador falla, el trabajo se reintenta con espera creciente (`maxAttempts`,
5 por defecto, de 1 a 20) y **todos** sus manejadores vuelven a correr: descarta
los repetidos por `event.id`, que es el mismo en cada intento. Lo ejecuta la
réplica que lo reclama, con los manejadores que tenga registrados; Cloud Code es
el mismo en todas.

Un evento duradero se entrega más tarde, quizá cuando quien lo emitió ya no
tiene los mismos permisos. Al entregarlo se comprueba otra vez:

- el cliente tiene que existir y estar activo; si no, el trabajo falla con ese
  motivo y no corre ningún manejador;
- los roles del usuario se leen otra vez de `_Role` (los grupos del directorio
  se quitan);
- las entradas `tenant:<id>`, solo si sigue siendo miembro, con el rol que tenga
  ahora;
- el operador, solo si sigue siendo `superadmin`; una API key, solo si sigue
  activa; un principal de OAuth, cuyo token ya no está, se quita;
- el usuario tiene que seguir existiendo (su perfil `_User`); si se borró, los
  manejadores corren sin usuario. Una cuenta desactivada en engine-auth conserva
  su perfil: sus sesiones acaban en la siguiente renovación.

## Contenido: `Zen.Cms`

Con la pieza `cms`, `Zen.Cms.list` y `Zen.Cms.get` leen lo publicado, y `create`, `update`, `publish`, `unpublish`,
`schedule` y `delete` cambian entradas. Actúa como el servidor, en el cliente de la petición: la función decide quién
puede llamarla ([CMS](./26-cms.md#desde-cloud-code)).

## Avisos a un usuario: `Zen.Notifications`

```ts
await Zen.Notifications.send(userId, {
  title: "Stock bajo",
  body: "Tornillos: quedan 2",
  link: "/items/42",
});
```

Guarda la notificación en `Notification` y la entrega al momento: a las pestañas
del usuario que escuchan `GET /zen/notifications/stream` (SSE) y, con
`enginePush` configurado, a sus dispositivos. Necesita la pieza `notifications`.

- **Dentro de la petición de un cliente, solo a sus miembros** (119 si no lo
  es), y la notificación guarda ese `tenantId`.
- **Sin cliente, con la pieza `multiTenant`**, el código tiene que decir que
  quiere avisar a cualquier usuario del servidor en las opciones,
  `send(userId, { body }, { anyUser: true })`; si no, 119. `anyUser` dentro del
  borrador no vale: el borrador puede venir de lo que mandó un cliente, y Zenith
  solo lee de él sus campos conocidos. Cada envío así deja una línea
  `notifications.send_any_user` (`event.dataset: zenith.tenant`). Sin la pieza
  `multiTenant`, a cualquier usuario, como antes.
- `body` hasta 2000 caracteres, `title` hasta 200, `type` (`info` por defecto,
  `success`, `warning`, `error`, `mention`, `task` o `comment`),
  `targetClassName` y `targetId`.
- `link` es una ruta de la app (`/…`, que se queda en el mismo origen) o una URL
  que empieza por `http://` o `https://`. `javascript:`, `data:`, `//otro`,
  `http:otro`, `https:/otro`, las barras invertidas, los espacios y los
  caracteres de control responden 142.
- El SSE vive en cada réplica: con varias, el aviso en vivo llega a las pestañas
  conectadas a la réplica que lo manda, y las demás lo ven en
  `GET /zen/notifications`.

## Trabajos, reglas, workflows, correo y caché

Lo que se registra va al cargar el archivo, igual con `zen dev` y en el binario de `zen compile`:

| Llamada                                                     | Qué hace                                                                                              |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `Zen.Queue.registerWorker(tipo, worker)`                    | Quién hace los [trabajos](./70-cola-y-cache.md) de ese tipo, como el servidor                         |
| `Zen.Queue.enqueue(tipo, datos, opciones)`                  | Encola un trabajo; `Zen.Queue.get(jobId)` dice cómo va                                                |
| `Zen.Automation.registerAction(tipo, acción)`               | Una acción tuya para las [reglas](./28-automatizaciones.md#acciones)                                  |
| `Zen.Workflows.define(nombre, workflow)`                    | Un [workflow](./30-workflows.md#definir-uno) escrito en el código                                     |
| `Zen.Email.registerAdapter` y `Zen.Email.sync`              | El adaptador de otro proveedor de [correo](./68-correo-y-calendario.md), y leer un buzón desde un job |
| `Zen.Calendar.registerAdapter` y `Zen.Calendar.sync`        | Lo mismo con un calendario                                                                            |
| `Zen.Cache.wrap`, `get`, `set`, `delete`, `invalidateByTag` | Guardar un rato lo que cuesta calcular ([caché](./70-cola-y-cache.md#la-caché))                       |
| `Zen.Resilience.execute(nombre, función, opciones)`         | Dejar de llamar a un servicio que está caído                                                          |
| `Zen.Compliance.recordAudit(entrada)`                       | Una entrada firmada en el registro de auditoría                                                       |

## Relacionado

- [Webhooks y hooks](./09-webhooks-y-hooks.md): que una URL externa resuelva una
  función o un trigger.
- [Micro-apps](./20-micro-apps.md#webhooks-de-una-micro-app): webhooks con
  licencia y consumo del cliente.
- [Errores](./18-errores.md): los códigos.
- [ADR-013](../investigations/adr/13-composition-and-access.md): acceso por
  defecto.
- Código: `zenith-backend/src/core/cloud.ts` y
  `zenith-backend/src/traits/cloud/`.
