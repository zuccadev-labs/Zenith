---
description: "Webhooks salientes con Standard Webhooks, Cloud Code Hooks de Parse Server y los validadores de Zen.Cloud."
tipo: guia
---

# ¿Cómo aviso a otros sistemas y cómo dejo que una URL externa resuelva Cloud Code?

Con webhooks para avisar de lo que ya pasó, y con Cloud Code Hooks para que una URL externa conteste durante la
petición. La decisión está en [ADR-017](../investigations/adr/17-webhooks-hooks-event-bus.md).

Las dos formas, una al lado de la otra:

|          | Webhooks (`/zen/webhooks`)                            | Cloud Code Hooks (`/hooks`, Parse Server)                           |
| -------- | ----------------------------------------------------- | ------------------------------------------------------------------- |
| Para qué | Avisar de eventos: `Todo.created`, `CRM.dealUpdated`… | Que una URL externa resuelva una función de Cloud Code o un trigger |
| Cuándo   | Después, de forma asíncrona y con reintentos          | Durante la petición, de forma síncrona                              |
| Formato  | Standard Webhooks 1.0                                 | El de Parse Server, más la firma Standard Webhooks                  |
| Pieza    | `webhooks`                                            | `cloudHooks`                                                        |

Las dos son solo para la master key y se pueden apagar en caliente (`/zen/features`).

## Webhooks

```bash
zen webhook create --url https://api.example.com/zenith --events "Todo.*,CRM.dealUpdated" --name crm
# ⚠️  Secret (solo visible ahora): whsec_…
# Configura el secreto en el receptor y verifica el endpoint (hasta entonces no recibe nada):
zen webhook verify <id>
zen webhook messages <id>            # estado de cada mensaje
zen webhook attempts <id> <messageId>
zen webhook redeliver <id> <messageId>
zen webhook recover <id> --since 2026-11-10T00:00:00Z
zen webhook rotate-secret <id> --grace-hours 24
```

### Eventos

Un endpoint recibe los eventos del bus que encajan con su lista: el nombre exacto, `Prefijo.*` o `*`.

| Quién lo emite           | Eventos                                                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CRUD de `/classes`       | `<Clase>.created`, `<Clase>.updated`, `<Clase>.deleted` (`Todo.created`…)                                                                                                                               |
| CRM                      | `CRM.contactCreated`, `CRM.contactUpdated`, `CRM.contactDeleted`, `CRM.leadCreated`, `CRM.leadUpdated`, `CRM.leadDeleted`, `CRM.leadConverted`, `CRM.dealCreated`, `CRM.dealUpdated`, `CRM.dealDeleted` |
| Sincronización de correo | `CRM.emailReceived`                                                                                                                                                                                     |

No hay un evento para un trato ganado: cambiar la etapa de un trato emite `CRM.dealUpdated`.

### Verificar en el receptor

Con la biblioteca oficial de Standard Webhooks (`npm i standardwebhooks`; también existe para Go, Python, Ruby,
PHP, Java, C#, Rust y Elixir):

```ts
import { createHmac } from "node:crypto";
import express from "express";
import { Webhook } from "standardwebhooks";

const secret = process.env.ZENITH_WEBHOOK_SECRET!; // whsec_…
const wh = new Webhook(secret);
const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
const verificationKey = createHmac("sha256", key).update("wev-v1").digest();

const app = express();
app.post("/zenith", express.raw({ type: "application/json" }), (req, res) => {
  const event = wh.verify(req.body, req.headers); // lanza si la firma o la hora no son válidas
  const challenge = req.get("webhook-challenge");
  if (challenge) {
    // Verificación del endpoint (zen webhook verify): no es una entrega.
    const answer = createHmac("sha256", verificationKey).update(challenge).digest("base64");
    res.set("webhook-challenge-response", `v1,${answer}`).sendStatus(204);
    return;
  }
  // Deduplica por req.headers["webhook-id"]: no cambia entre reintentos.
  res.sendStatus(204);
});
```

- **Verificación del endpoint:** un endpoint nuevo empieza sin verificar y no recibe nada hasta que
  `zen webhook verify` le manda una petición firmada con la cabecera `webhook-challenge`, que no es una entrega. El
  receptor responde 2xx con `webhook-challenge-response: v1,base64(HMAC(HMAC(clave, "wev-v1"), desafío))`, donde
  `clave` son los bytes del secreto (`whsec_…` decodificado). Así lo define la extensión `endpoint-verification` de
  Standard Webhooks. Un receptor que no contesta el desafío no pasa la verificación. Cambiar la URL del endpoint lo
  devuelve a sin verificar.
- **Responder rápido:** el receptor debe responder 2xx en menos de 15 s y hacer el trabajo después.
- **Retirar un endpoint:** 410 Gone lo desactiva al momento.
- **Throttling:** 429, 502, 503 o 504 con `retry-after` (segundos o fecha) retrasan el siguiente intento como mínimo
  hasta esa hora; lo que pida más allá de 24 h se recorta a 24 h. Nunca lo adelantan respecto al calendario.

### Reintentos

| Qué                  | Cómo                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Calendario           | Un intento inmediato y nueve reintentos: 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h y 24 h, con ±10 % de variación. Unas 75 h en total |
| Fallo                | Cualquier respuesta que no sea 2xx, incluidas las redirecciones, que no se siguen                                                          |
| Mensaje agotado      | Queda `failed`; `zen webhook redeliver` o `recover` lo vuelven a mandar                                                                    |
| Endpoint desactivado | Tras 5 mensajes agotados seguidos, o con un 410. Se emite el evento `webhook.endpoint.disabled`                                            |

Los mensajes viven en la base de datos (`ZenithWebhookMessage`): sobreviven a un reinicio y varias instancias se
reparten las entregas sin duplicarlas.

### Producción

| Variable                          | Para qué                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `WEBHOOK_SECRETS_KEY`             | Cifra los secretos de los endpoints en la base. Igual en todas las réplicas. Sin ella se guardan en claro y se avisa |
| `ZENITH_WEBHOOKS_ALLOW_PRIVATE=1` | Solo desarrollo: permite `http` y destinos privados (localhost)                                                      |
| `ZENITH_WEBHOOKS_VERIFY=0`        | Los endpoints nuevos empiezan activos, sin pasar la verificación                                                     |

**Protección SSRF de Zenith:**

- solo `https`;
- todas las direcciones del host tienen que ser públicas: fuera loopback, redes privadas, link-local y metadatos
  de nube;
- sin redirecciones;
- 15 s por intento.

**Para eliminar el riesgo de DNS rebinding:** las entregas deben salir por un proxy de salida que filtre destinos
(por ejemplo smokescreen) en una subred propia, y publicar las IP de salida para que los receptores las puedan
admitir.

## Cloud Code Hooks (Parse Server)

```bash
H=(-H "X-Parse-Application-Id: $ZENITH_APP_ID" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" -H "content-type: application/json")
curl -X POST "${H[@]}" -d '{"functionName":"score","url":"https://hooks.example.com/score"}' \
  http://localhost:1337/hooks/functions
curl -X POST "${H[@]}" -d '{"className":"GameScore","triggerName":"beforeSave","url":"https://hooks.example.com/gs"}' \
  http://localhost:1337/hooks/triggers
curl -X PUT "${H[@]}" -d '{"__op":"Delete"}' http://localhost:1337/hooks/functions/score
```

Una función registrada en `/hooks/functions` no tiene validador, así que solo la llama la master key, igual que una
función de `Zen.Cloud.define` sin validador. Un cliente con sesión o con API key recibe la misma respuesta que ante
una función que no existe. Si la misma función existe en Cloud Code, el hook la sustituye hasta que se borra.

**El receptor:**

- recibe `POST` con `{ functionName, params, master, user, … }` o `{ triggerName, object, original, … }`;
- responde `{ "success": … }` o `{ "error": { "code": 141, "error": "…" } }`;
- en `beforeSave`, un objeto en `success` cambia el objeto antes de guardarlo.

**Triggers soportados:** `beforeSave`, `afterSave`, `beforeDelete`, `afterDelete`, `beforeFind` y `afterFind`.

| Variable                                          | Para qué                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------- |
| `PARSE_SERVER_WEBHOOK_KEY` o `ZENITH_WEBHOOK_KEY` | Se envía en `X-Parse-Webhook-Key`, como en Parse Server                           |
| `ZENITH_HOOKS_SECRET` (`whsec_…`)                 | Firma cada llamada con Standard Webhooks; el receptor la verifica como un webhook |

Respecto a Parse Server:

- el cuerpo no lleva credenciales ni las cabeceras del cliente;
- las llamadas tienen tiempo límite y protección SSRF;
- un hook `after*` que falla no deshace la operación.

## Cloud Code en el proceso: validadores y triggers de `Zen.Cloud`

```ts
// Solo master (por defecto, ADR-013): sin validador, o con solo `fields`.
Zen.Cloud.define("recalculate", async () => {/* … */});

// Usuarios con sesión, y API keys con functions:invoke; los params se validan como en Parse.
Zen.Cloud.define("comment", async (req) => {/* … */}, {
  requireUser: true,
  fields: { text: { required: true, type: "string" }, tone: { options: ["neutral", "formal"], default: "neutral" } },
});

// Cualquiera, sin sesión.
Zen.Cloud.define("status", () => "ok", { public: true });

// Triggers.
Zen.Cloud.beforeSave("Todo", (req) => {
  const todo = req.object as Record<string, unknown>; // req.object es de solo lectura en su tipo
  if (!todo.title) throw new Error("title is required"); // → 400 { code: 142, error: "title is required" }
  todo.slug = String(todo.title).toLowerCase(); // se guarda
}, { requireUser: true, fields: { owner: { constant: true } } });

// Un error con su código de Parse.
Zen.Cloud.define("reserve", async () => {
  throw Object.assign(new Error("No seats left"), { code: 141 }); // → 400 { code: 141, error: "No seats left" }
}, { requireUser: true });
```

**Validadores** (`traits/cloud/validator.ts`) con la semántica de Parse Server:

- La master key se salta el validador, salvo con `validateMasterKey: true`.
- Comprueban `requireMaster`, `requireUser`, `requireAnyUserRoles` y `requireAllUserRoles`.
- `fields` admite `required`, `type`, `default`, `options` (lista o función) y `constant`. En un update, un campo
  `constant` recupera su valor original.
- Si falla, la respuesta es 400 con `code: 142` y el texto "Validation failed. …".

**Quién puede llamar a una función** es una decisión de Zenith (ADR-013):

- solo master por defecto;
- `requireUser` o roles la abren a usuarios;
- `public: true`, a cualquiera.

Una función inexistente responde como una cerrada.

**Errores:**

- Un error lanzado en un `before*` o en `afterFind` llega al cliente como 400 / 142 con su mensaje. Un `ZenithError`
  conserva su código.
- Una función que lanza un error con `code` entero responde 400 con ese código; sin `code`, con 141. Lo más claro
  es lanzar un `ZenithError`, que el paquete exporta junto a `ZenithErrorCode`:
  `throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "…")`.
- La función recibe un segundo argumento, el `response` de Parse Server 2 (`CloudFunctionResponse`), y
  `CloudFunctionHandler` lo declara, así que un manejador de dos parámetros pasa `deno check`:
  - `response.error(código, mensaje)` o `response.error(mensaje)` (código 141) lanzan el error;
  - `response.success(valor)` fija el resultado, y gana a lo que devuelva la función;
  - se sigue pudiendo llamar como función, `response(código, mensaje)`, como hasta ahora.

  Solo cuentan mientras la función corre: tiene que devolver o esperar su trabajo. Un `success` o un `error` desde
  un callback que la función no esperó llega tarde; se registra en el log y se ignora.
- Un fallo en `afterSave`/`afterDelete` se registra en el log y no se devuelve, porque el objeto ya está guardado.

**Qué triggers corren:**

| Triggers                                                                            | Dónde corren                                                             |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `beforeSave`, `afterSave`, `beforeFind`, `afterFind`, `beforeDelete`, `afterDelete` | CRUD de `/classes`                                                       |
| `beforeSaveFile`, `afterSaveFile`, `beforeDeleteFile`, `afterDeleteFile`            | almacenamiento de archivos                                               |
| `beforeLogin`, `afterLogin`, `beforeLogout`, `afterLogout`                          | engine-auth (ver abajo)                                                  |
| `beforeConnect`, `beforeSubscribe`, `afterLiveQueryEvent`, `onLiveQueryEvent`       | LiveQuery ([LiveQuery](./13-livequery.md))                               |
| `beforeWatch`, `beforePublish`, `onStreamEvent`                                     | salas de medios ([Medios en tiempo real](./11-medios-en-tiempo-real.md)) |

`beforeLogin` corre después de comprobar las credenciales y antes de crear la sesión. Si rechaza el login, se revoca
también lo que engine-auth ya había emitido. El logout no se bloquea nunca.

`onLiveQueryEvent` y `onStreamEvent` solo observan: corren después del hecho, no frenan el socket y lo que lanzan
se registra en el log. `onLiveQueryEvent` era antes un alias de `afterLiveQueryEvent`; ahora recibe los eventos del
servidor de LiveQuery, como en Parse Server.

`beforePasswordResetRequest` se registra, pero todavía no corre: `/requestPasswordReset` responde 501 hasta que
engine-auth ofrezca el reseteo, y al registrarlo se avisa en el log. Correrá antes de pedir el reseteo, y si lanza lo
rechazará, como `beforeLogin`.

Funcionan igual en `zen dev` y en una app compilada, porque se leen del registro global en el momento de ejecutarse.

## Clases definidas desde Cloud Code

`Zen.Cloud.defineSchema` declara los campos de una clase; un plugin (el de e-commerce, por ejemplo) declara así las
suyas:

```ts
Zen.Cloud.defineSchema("Ticket", {
  title: { type: "String", required: true },
  status: { type: "String", defaultValue: "open" },
}, {
  // Opcional: sin `clp`, la clase es solo de la master key.
  clp: {
    find: { requiresAuthentication: true },
    get: { requiresAuthentication: true },
    create: { requiresAuthentication: true },
  },
});
```

- **`Zen.DB.insert`** aplica los valores por defecto y responde 142 si falta un campo requerido.
- **`Zen.DB.update` y `updateIf`** responden 142 si la escritura vacía un campo requerido (lo pone a `null` o lo
  borra con `{__op: "Delete"}`). Los campos que no toca no se comprueban.
- **`/schemas`** lista la clase (con `definedBy: "cloud"`) y `GET /schemas/:className` la devuelve. Un campo o una
  CLP que se añada por `/schemas` se guarda en `_SCHEMA`, y desde entonces manda lo guardado.
- **El CRUD (`/classes`, `/batch`) y LiveQuery** conocen la clase. Sin `clp`, cada operación queda cerrada a los
  usuarios, igual que antes, cuando la clase no existía para ellos. Con la master key, al crear se aplican los
  valores por defecto y se exigen los requeridos, como en cualquier clase de `/schemas`.
- **Si se define dos veces con campos distintos**, avisa en el log y gana la última.
- **Si la clase es de una pieza del motor**, el arranque falla con un `SchemaConflictError` que dice de qué pieza
  es: renombra tu clase o apaga esa pieza en `features`. Ver la sección siguiente.

## Clases de las piezas del motor

Las piezas que guardan datos propios (CRM, ERP, colaboración, espacio de trabajo, vistas, favoritos y etiquetas,
notificaciones, blog y foro, webhooks, correo y calendario) registran sus clases en el esquema al arrancar, con
`defineTraitSchema` de la capacidad `schema`:

- **`/schemas`** las lista con `definedBy: "trait:<pieza>"` (por ejemplo `trait:ZenithCRMTrait` para `Contact`).
- **Por `/classes`, `/batch` y LiveQuery** están cerradas a todo el que no traiga la master key. Sus datos se leen y
  se escriben por las rutas de cada pieza (`/zen/crm/*`, `/zen/erp/*`…), que no cambian; las del CRM, el ERP, el
  calendario y el correo comprueban un ACL por registro
  ([Registros de negocio con ACL](./04-acceso-y-api-keys.md#registros-de-negocio-con-acl)). Una pieza puede abrir una
  clase con su propia CLP; hoy ninguna lo hace. Una CLP guardada con `POST` o `PUT /schemas/:className` manda sobre la
  de la pieza, como con cualquier clase de código.
- **Una clase, un dueño.** Si dos piezas, o una pieza y `Zen.Cloud.defineSchema` (tu Cloud Code o un plugin), definen
  la misma clase, el arranque falla y el mensaje nombra a los dos. Antes compartían la colección sin avisar.
- **`/zen/metadata`** no deja crear un objeto personalizado con el nombre de una clase de una pieza.

Antes de este cambio las piezas llamaban a un `cloud.defineSchema` que no existe, así que sus clases no estaban en
`/schemas`. Para un cliente sin master key apenas cambia nada: `/classes` ya rechazaba una clase sin definir. Lo
que se cierra es el caso de `allowClientClassCreation: true` con la colección aún vacía, en el que el primer cliente
que escribía en, por ejemplo, `Note` creaba la clase abierta a todos sobre los datos de una pieza.

Los traits de CRM y ERP aplican además sus propias definiciones al crear (contactos, leads, tratos, productos,
órdenes, facturas, empleados, auditoría): los valores por defecto se rellenan y un requerido que falta es un 142. Al
actualizar no se validan.

### Las órdenes del ERP están en `ErpOrder`

El ERP y el plugin de e-commerce usaban los dos la clase `Order`, con modelos que no encajan (el ERP exige `type` e
`items`; la tienda, `paymentMethod` y `shippingAddress`), y el `afterSave("Order")` de la tienda corría sobre las
órdenes del ERP. Decidí mover el ERP a su propia clase, `ErpOrder`, y no la tienda, porque las órdenes del ERP solo
se alcanzan por `/zen/erp/orders`, donde el nombre de la clase no se ve, mientras que `Order` es el nombre que usan
los clientes de la tienda, sus triggers y su migración de `ownerId`.

La migración `erp_001_order_class` mueve las órdenes del ERP que ya estén en `Order`:

- **Cuáles:** las de `type` `purchase` o `sale` sin `paymentMethod` ni `shippingAddress`. Una orden de la tienda no
  se toca.
- **Con el mismo `objectId`**, así que las entradas de `ERP_Audit` y los eventos siguen apuntando a la orden.
- **Se puede repetir:** copia cada orden solo si `ErpOrder` no la tiene y después la borra de `Order`; una ejecución
  cortada a medias termina en la siguiente.
- **Se puede revertir:** `zen migrate rollback` devuelve a `Order` todas las de `ErpOrder`, también las creadas
  después, para que la versión anterior del motor las vea.

La pieza ERP la registra sola cuando las migraciones están compuestas: el servidor la aplica al arrancar, y en un
proyecto aparece en `zen migrate status` y se aplica con `zen migrate run`. También se exporta como
`erpOrderClassMigration`. Está probada con una base en memoria (`tests/unit/erp-migrations.test.ts`) y contra
MongoDB (`tests/integration/billing-metering-mongo.test.ts`). Un trigger de tu Cloud Code sobre las órdenes del ERP
tiene que usar ahora `beforeSave("ErpOrder")` o `afterSave("ErpOrder")`.

`Zen.API.defineRoute` sirve una ruta HTTP de la app con las mismas reglas que las del motor
([Acceso y API keys](./04-acceso-y-api-keys.md)):

```ts
Zen.API.defineRoute({
  method: "POST",
  path: "/reports/:id/approve",
  access: "user", // sin `access`, la ruta es solo master
  scope: "functions:invoke", // sin `scope`, una ruta `user` rechaza las API keys
  security: { requireRoles: ["managers"] }, // además, uno de estos roles (la master key pasa)
  handler: (req, ctx) => Response.json({ id: ctx.params.id, by: ctx.user.objectId }),
});
```

- `access` es `public`, `user` o `master`, y deniega por defecto: sin declararlo, la ruta es `master`.
- `security.requireRoles` exige uno de esos roles al usuario (401 sin sesión, 403 sin el rol).
- `security.requireApiKey` exige venir con una API key. Antes se describía como «el nombre de la cabecera o el
  valor»; ahora cualquier valor que no sea `false` pide una API key de Zenith.
- El `handler` recibe la `Request` y el contexto del router: `ctx.params` (los de la ruta), `ctx.user` (con
  `roles`) y `ctx.master`.

`express.get/post/put/delete` de la capacidad `cloud` es un atajo de lo mismo: el tercer argumento lleva `access`,
`scope`, `requireRoles` y `requireApiKey`, y el manejador recibe `{ params, query, user, master, request }`
(`params` es el cuerpo JSON en `POST` y `PUT`, más los parámetros de la ruta). Lo que devuelve sale como JSON, o tal
cual si es una `Response`.

Hasta ahora, ni `defineRoute` ni `express` servían nada: guardaban las rutas en listas que nadie leía. Decidí
unirlas en lugar de retirar `express`, porque las dos ya prometían lo mismo y basta con que el router las monte con
sus reglas.

Cómo se sirven:

- Después de todas las rutas del motor, así que una ruta propia nunca tapa una del motor: si coinciden, gana la del
  motor.
- Para todas las apps del proceso, como `Zen.Cloud.define`.
- Se leen al construir el servidor: una ruta definida después del arranque no se sirve hasta reiniciar.
- Definir otra vez el mismo método y ruta sustituye a la anterior.
- Aparecen en `/openapi.json` con la etiqueta `Custom`; `_openapi` permite darles `summary` y `description`.
