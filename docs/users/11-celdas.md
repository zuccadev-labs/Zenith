---
description: "Celdas (Durable Objects): actores con SQLite propio para el estado de una sola cosa; proveedores local y workerd."
tipo: guia
---

# Celdas

Una celda guarda el estado que pertenece a una sola cosa: una conversación con un agente, una sala de chat, un
limitador o la ejecución de un flujo. Es un pequeño actor con su propia base de datos SQLite, al que llegas por
nombre.

Una **celda** atiende un evento a la vez (un actor de un solo hilo), así que no tienes que pensar en bloqueos. Tiene
la API de los Durable Objects de Cloudflare, la misma que implementa [workerd](https://github.com/cloudflare/workerd),
de modo que una clase escrita para Zenith corre igual en los tres.

|                                   | Proveedor `local` (por defecto)            | Proveedor `workerd` (experimental)                          |
| --------------------------------- | ------------------------------------------ | ----------------------------------------------------------- |
| Dónde corre                       | En el proceso de Zenith                    | En uno o más procesos de workerd                            |
| Estado                            | Un archivo SQLite por celda en `cells.dir` | Disco del nodo; con varios, un bucket (S3, GCS o Azure)     |
| Escritor único                    | Por proceso (no compartir `dir`)           | Por clúster, con arriendo y _failover_                      |
| Capacidades de Zenith en la celda | `cells.grants`, en su propio proceso       | `cells.grants`, por HTTP con una credencial de cada llamada |

## Escribir una celda

Una clase normal con constructor `(ctx, env)` es la forma más portable: corre igual en Zenith, en workerd y en
Cloudflare. El ejemplo solo usa `ctx`.

```ts
// cloud/main.ts
import { type DurableObjectState, Zen } from "@zuccadev-labs/zenith";

export class Room {
  constructor(private ctx: DurableObjectState) {
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS msgs (at INTEGER, user TEXT, text TEXT)");
  }
  async post(user: string, text: string): Promise<number> {
    this.ctx.storage.sql.exec("INSERT INTO msgs VALUES (?, ?, ?)", Date.now(), user, text);
    const n = ((await this.ctx.storage.get<number>("count")) ?? 0) + 1;
    await this.ctx.storage.put("count", n);
    if (n === 1) await this.ctx.storage.setAlarm(Date.now() + 24 * 3600_000); // limpieza diaria
    return n;
  }
  recent(limit = 20) {
    return this.ctx.storage.sql.exec("SELECT * FROM msgs ORDER BY at DESC LIMIT ?", limit).toArray();
  }
  async alarm() {
    this.ctx.storage.sql.exec("DELETE FROM msgs WHERE at < ?", Date.now() - 7 * 24 * 3600_000);
    await this.ctx.storage.setAlarm(Date.now() + 24 * 3600_000);
  }
}

Zen.Cells.define("Room", Room, { binding: "ROOMS" });

Zen.Cloud.define("postMessage", async (req) => {
  if (!req.user) throw new Error("login required"); // una API key pasa requireUser, pero no es un usuario
  const room = Zen.Cells.get<Room>("ROOMS", String(req.params.room));
  return await room.post(req.user.objectId, String(req.params.text));
}, { requireUser: true });
```

`requireUser: true` hace falta: una función sin validador solo la llama la master key, y con la master key no hay
`req.user`. El nombre de la celda no es una credencial; quién puede escribir en ella lo decide la función.
`Zen.Cells.get<Room>` tipa el _stub_: `room.post` se comprueba contra la clase.

También se puede extender `DurableObject`, que Zenith exporta: guarda `this.ctx` y `this.env`.

### La API

- **`env.ROOMS`** (`DurableObjectNamespace`):
  - `idFromName(nombre)` e `idFromString(hex)`; `idFromString` rechaza ids de otro espacio;
  - `newUniqueId()`;
  - `get(id)` y `getByName(nombre)`, que devuelven el _stub_.
- **El _stub_:**
  - `fetch(request)` llega al manejador `fetch()` de la celda;
  - cualquier otro método público es RPC. Los argumentos y resultados se copian: fechas, bytes, `Map`, `Set` y `bigint`
    llegan como salieron, igual en los dos proveedores. Una función, un ciclo o una `RegExp` es un `TypeError`;
  - un error llega como `Error` con el mismo `name`, `message` y `code`. Compara esos campos, no la clase: en workerd
    `instanceof RangeError` es falso;
  - los métodos que empiezan por `_` no son llamables.
- **`ctx.storage`:**
  - `get`, `put`, `delete` y `list` (`prefix`, `start`, `startAfter`, `end`, `reverse`, `limit`), y `deleteAll`;
  - `kv.get`, `kv.put`, `kv.delete` y `kv.list`, síncronos;
  - `sql.exec(query, ...bindings)`, con `toArray()`, `one()`, `raw()`, `columnNames`, `rowsRead`, `rowsWritten` y
    `databaseSize`;
  - `transaction(async txn => …)` y `transactionSync(() => …)`, que se pueden anidar;
  - `getAlarm`, `setAlarm` y `deleteAlarm`;
  - `sync()`.
- **`ctx.blockConcurrencyWhile(fn)`:** ningún otro evento entra hasta que `fn` termina. Límite: 30 s.
- **`ctx.waitUntil(promesa)`** y **`ctx.abort()`**.
- **`ctx.upgradeWebSocket(request)`:** acepta un WebSocket ([abajo](#websockets)).
- **`alarm({ retryCount, isRetry })`:** si lanza, se reintenta con espera exponencial: 2 s, 4 s… hasta
  `alarmRetries` veces (6 por defecto).

### El modelo de concurrencia

Una celda recibe un evento a la vez:

- Las llamadas a `storage` son síncronas por dentro, así que un `get` seguido de un `put` no se entrelaza con otro
  evento.
- Un evento que espera otra cosa (`fetch`, un temporizador, otra celda) deja entrar al siguiente, como en workerd y
  Cloudflare.
- Para que un leer-modificar-escribir abarque una espera, se usa `blockConcurrencyWhile`, o una cola en memoria si
  dura más de 30 s, como hacen las sesiones de agentes.

### ¿Como quién corre una celda?

Cada llamada corre como quien la hizo: la app, el usuario y el cliente de la petición, aunque la celda ya esté
atendiendo a otro. Una llamada desde un job o fuera de una petición es del servidor.

Una **alarma** corre como el servidor, dentro del cliente de la llamada que la programó. Nunca como el usuario que la
programó: puede saltar un mes después de que perdiera el acceso.

## Lo que Zenith da a una celda

Una celda pide lo que necesita por su nombre en `env`, y lo recibe solo si la configuración se lo concede. El mismo
código corre en los dos proveedores con el mismo resultado:

```ts
// zen.config.ts
cells: {
  grants: { // por el binding de cada clase
    ROOMS: ["db", "ai", "function:notify", "kv:CACHE", "queue:EMAILS", "r2:FILES", "d1:SHOP", "workflow:ORDER"],
  },
}
```

```ts
export class Room {
  constructor(private ctx: DurableObjectState, private env: CellEnv) {}
  async close() {
    const { text } = await this.env.AI.chat("Resume esta conversación: …");
    await this.env.DB.insert("Summary", { room: this.ctx.id.name, text });
    await this.env.FUNCTIONS.run("notify", { room: this.ctx.id.name });
    await this.env.EMAILS.send({ room: this.ctx.id.name });
  }
}
```

| Concesión           | En `env`                   | Qué hace                                                                                                                                                     |
| ------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `db`                | `DB`                       | `find`, `findOne`, `count`, `insert`, `update`, `updateIf`, `increment` y `delete`, como `Zen.DB`: ACL, CLP y triggers de quien llama                        |
| `db:server`         | `DB` con `useMasterKey`    | Deja pasar `{ useMasterKey: true }` como última opción de esas llamadas. Sin ella, 119                                                                       |
| `ai`                | `AI`                       | `chat`, `run`, `rag`, `embed` y [`stream`](#la-respuesta-del-modelo-a-trozos), como `Zen.AI`. `run` recibe nombres de herramientas registradas, no funciones |
| `function:<nombre>` | `FUNCTIONS.run(nombre, …)` | Ejecuta esa Cloud Function como quien llama. Como `Zen.Cloud.run`, no pasa por su validador                                                                  |
| `agents`            | `AGENT_RUNTIME`            | Un turno de un agente, para una clase como `AgentSessionCell`                                                                                                |
| `kv:<NOMBRE>`       | `<NOMBRE>`                 | Un `KVNamespace`                                                                                                                                             |
| `queue:<NOMBRE>`    | `<NOMBRE>`                 | Un productor `Queue` sobre la cola de trabajos                                                                                                               |
| `r2:<NOMBRE>`       | `<NOMBRE>`                 | Un [`R2Bucket`](#archivos-r2) sobre la pieza `storage`. Con `r2:<NOMBRE>/<prefijo>`, solo las claves que empiezan por ese prefijo                            |
| `d1:<NOMBRE>`       | `<NOMBRE>`                 | Una [`D1Database`](#bases-sql-d1), una base SQLite por cliente                                                                                               |
| `workflow:<NOMBRE>` | `<NOMBRE>`                 | Un [`Workflow`](#workflows): crear instancias y manejarlas                                                                                                   |

- **Sin concesiones no hay nada.** En `local`, una clase que no aparece en `grants` conserva lo que recibía antes: los
  espacios de `kv`, las colas de `queues` y los `vars`. En workerd, solo los `vars`. Un nombre mal escrito detiene el
  arranque.
- **Un cliente no llega a lo de otro.** En las clases `tenantScoped`, `env.DB` ve y escribe solo las filas del cliente de
  la llamada, también con `db:server` y en una alarma. Cada cliente tiene su propio espacio KV con las mismas claves, su
  cuota de IA y sus mensajes: el consumidor corre en el cliente que envió (`message.tenantId`).
- **Sin cliente** (una app sin `multiTenant`, o una llamada del servidor), una alarma o `db:server` ven todas las filas,
  como un job.
- **Clases del motor:** de las que empiezan por `_`, `env.DB` solo llega a `_User` y `_Role`. Para otra, usa una función.
- **Consultas:** los operadores de `where` de `/classes`; 100 objetos por defecto y 1000 como máximo.
- **Límite de IA:** cuenta en el del usuario que llama (`aiConfig.limits`), y la celda no puede quitárselo. Una alarma
  es trabajo del servidor y no cuenta.
- **Cinco minutos:** la identidad de una llamada caduca a los 5 minutos (`cells.identityMs`); después `env` responde 401
  (código 212). La de un [WebSocket](#la-identidad-de-un-websocket) se renueva mientras quien lo abrió siga en pie.

### La respuesta del modelo a trozos

`env.AI.stream(mensajes, opciones)` devuelve un `ReadableStream` con los eventos de `Zen.AI.stream`:
`{ type: "text", text }` por trozo y, al final, `{ type: "done", reply }` con la respuesta entera. Toma las opciones de
`chat`. Se recorre o se conecta a otra cosa:

```ts
// A un WebSocket
for await (const e of this.env.AI.stream(pregunta)) {
  if (e.type === "text") socket.send(e.text);
}

// A una respuesta: quien llama a fetch() de la celda la lee según llega
const bytes = new TextEncoder();
const texto = new TransformStream({
  transform: (e, c) => e.type === "text" && c.enqueue(bytes.encode(e.text)),
});
return new Response(this.env.AI.stream(pregunta).pipeThrough(texto));
```

- **Un método RPC sigue devolviendo un valor entero.** Los trozos salen de la celda por `fetch()` o por un WebSocket.
- **Ritmo:** el modelo se pide con la primera lectura, y cada trozo cuando la celda lo lee. Una celda lenta frena al
  proveedor, salvo lo que guardan los búferes de la red. Con Claude no lo frena: su SDK lee la respuesta entera, y lo que
  sobra espera en la memoria de Zenith.
- **Cancelar:** salir del bucle, `cancel()` o que se vaya quien lee la respuesta aborta la llamada al proveedor. En
  workerd, si se va quien lee la respuesta, se nota al enviarle el trozo siguiente.
- **Errores:** antes del primer trozo, el mismo error que `chat`. Después, un `CellError` con `code` `remote`. Un corte
  también es `remote`, nunca un final normal, y la llamada no se repite.
- **Límites:** 5 minutos, contando lo que tarda la celda en leer (`timeout`), y 8 Mi caracteres de eventos en JSON
  (`capacity`).

### Archivos (R2)

`env.FILES`, con la concesión `r2:FILES`, es el `R2Bucket` de Cloudflare: `head`, `get`, `put`, `delete`, `list` y las
subidas por partes. Los contenidos van a donde guarda los suyos la pieza `storage` (la carpeta o el bucket S3 de
[Archivos](./06-archivos.md)), y lo que se sabe de cada objeto, a la clase `_CellObject`:

```ts
await this.env.FILES.put(`facturas/${id}.pdf`, request.body, {
  httpMetadata: { contentType: "application/pdf" },
  onlyIf: { etagDoesNotMatch: "*" }, // solo si no existe
});
const factura = await this.env.FILES.get(`facturas/${id}.pdf`, { range: request.headers });
```

- **Quién llega a qué:** cada app, cliente y bucket tiene sus propias claves. Una clave es un texto y nunca una ruta de
  la carpeta o del bucket S3, así que `..` no sale de ningún sitio. Con `r2:FILES/publico/`, cualquier clave de fuera, y un
  `list` sin ese prefijo, responden 119. En Cloud Code, `Zen.Cells.env().FILES` es el bucket entero.
- **Tamaño:** los contenidos no se cargan en memoria. Un `put()` o una parte admiten `cells.maxObjectBytes` (100 MiB);
  si lo pasan, `storage_limit` y no se guarda nada. Para más, hasta 10 000 partes, todas iguales menos la última y de
  5 MiB como mínimo. Una subida sin completar se borra a los 7 días, cuando empieza otra.
- **Escrituras a la vez:** gana una entera, y `onlyIf` se comprueba en el momento de escribir, también con varias
  réplicas. Un `put()` cortado no cambia el objeto.
- **En workerd** un `put()` tiene 5 minutos para enviar su contenido y no se repite si se corta. Sube
  `workerd.timeoutMs`, que limita la llamada entera a la celda.
- **Base de datos:** hace falta MongoDB. ScyllaDB y SurrealDB no tienen borrados condicionales, y cada operación responde
  `unsupported` sin guardar nada.
- **Copias:** la pieza `backup` no copia los objetos: usa las herramientas de tu almacenamiento y de MongoDB.

Respecto a Cloudflare: `put()` admite además un _stream_ sin longitud conocida. No hay `ssecKey`, clases de
almacenamiento (`storageClass`), notificaciones, reglas de ciclo de vida ni URLs firmadas o públicas: una opción que
no existe lanza un `CellError`, no se ignora.

### Al borrar un cliente

Borrar un cliente con sus datos borra también lo suyo en las celdas: sus objetos R2, bases D1, instancias de workflows y
claves KV. Lo que guarden tus propias clases lo borras tú.

- **Si algo falla,** el borrado se detiene con un error y conserva el registro de lo que queda: vuelve a pedirlo.
- **Si quitaste una concesión,** en `local` se borra igual. En `workerd` hace falta que el proyecto tenga la clase: si no, el
  error dice qué falta (una concesión `d1:` o `kv:`, o el workflow). Vuelve a generar el proyecto con ella, arráncalo y
  repite.
- **KV en `workerd`:** se borran los espacios que la configuración declara en ese momento. Si quitaste una
  concesión `kv:`, sus entradas se quedan y nada lo avisa: declárala otra vez antes de borrar el cliente.
- **En `local` con varias réplicas,** solo se borra lo que guarda la que atiende la petición: cada una tiene sus celdas.

### Bases SQL (D1)

`env.SHOP`, con la concesión `d1:SHOP`, es el `D1Database` de Cloudflare: `prepare`, `bind`, `first`, `all`, `run`, `raw`,
`batch` y `exec`.

```ts
await this.env.SHOP.exec("CREATE TABLE IF NOT EXISTS pedidos (id INTEGER PRIMARY KEY, total REAL)");
const [alta, suma] = await this.env.SHOP.batch([ // o las dos o ninguna
  this.env.SHOP.prepare("INSERT INTO pedidos (total) VALUES (?)").bind(12.5),
  this.env.SHOP.prepare("SELECT sum(total) AS total FROM pedidos"),
]);
```

- **Dónde vive:** cada base es una celda interna con su SQLite, una por app, cliente y nombre. Escribe solo esa celda, da
  igual cuántas celdas o réplicas llamen. Con varias réplicas usa el proveedor `workerd`: en `local`, como el resto de las
  celdas, cada proceso tiene las suyas.
- **Quién llega:** las clases con la concesión, y Cloud Code con `Zen.Cells.env().SHOP`. Cada llamada pasa por Zenith, que
  la comprueba. Un cliente no puede nombrar la base de otro.
- **`batch()`** es una transacción. **`exec()`** no: ejecuta cada línea como una sentencia, se para en la que falla y
  conserva las anteriores.
- **Si se corta** una escritura en workerd, se repite con el mismo id y se hace una sola vez.
- **Límites:** 100 000 bytes por sentencia, 100 parámetros, 1000 sentencias en un `batch()`, 1 MB por llamada y 1 MiB por
  respuesta. Una escritura que devuelve más con `RETURNING` tampoco se hace. En `local` la base ocupa como mucho
  `cells.maxStorageBytesPerCell`.
- **Errores:** `CellError` `bad_request` con el texto de D1 (`D1_ERROR: …`, `D1_EXEC_ERROR: …`, `D1_TYPE_ERROR: …`).
- **Copias:** la pieza `backup` no copia las bases: copia la carpeta de las
  celdas, o el almacenamiento de workerd.

Respecto a Cloudflare: no hay `withSession()`, `dump()`, réplicas de lectura, _Time Travel_ ni migraciones de `wrangler`;
los dos primeros lanzan `unsupported`. En `local`, `meta.rows_read` cuenta las filas devueltas, no las recorridas.

### Workflows

Un proceso de varios pasos que sobrevive a un reinicio, con la API de Cloudflare Workflows. Se declara como una clase con
`run(event, step)`:

```ts
import { NonRetryableError, WorkflowEntrypoint } from "@zuccadev-labs/zenith";

class Order extends WorkflowEntrypoint {
  async run(event, step) {
    const cobro = await step.do("cobrar", { retries: { limit: 3, delay: "10 seconds" } }, async () => {
      return await this.env.FUNCTIONS.run("charge", event.payload);
    });
    const firma = await step.waitForEvent("firma", { type: "firmado", timeout: "3 days" });
    await step.sleep("margen", "1 hour");
    await step.do("avisar", () => this.env.FUNCTIONS.run("notify", { cobro, firma: firma.payload }));
    return cobro;
  }
}
Zen.Cells.defineWorkflow("Order", Order, { binding: "ORDER" });

// En Cloud Code, o en una celda con la concesión workflow:ORDER, como this.env.ORDER
const pedido = await Zen.Cells.workflow("ORDER").create({ id: "pedido-17", params: { total: 12.5 } });
await pedido.sendEvent({ type: "firmado", payload: { por: "ana" } });
const { status, output, error } = await pedido.status();
```

- **Qué se repite:** cada vez que la instancia despierta, `run()` empieza de nuevo y los pasos terminados devuelven lo que
  dieron. Lo que está fuera de un `step.do` se repite: pon ahí todo lo que tenga efectos.
- **Si el servidor se cae,** la instancia sigue sola desde el último paso terminado. El intento cortado cuenta como fallido:
  con `retries: { limit: 0 }` ese paso falla y no se repite.
- **Reintentos:** por defecto 5, a los 10 s y el doble cada vez, y 10 minutos por intento. `delay` admite una función.
  Un error que se llame `NonRetryableError` no se reintenta.
- **Instancias:** `create`, `createBatch`, `get` y `deleteBatch`; y en cada una `status`, `pause`, `resume`, `restart`
  (también desde un paso), `terminate`, `sendEvent` y `delete`. `pause` espera a que terminen los pasos empezados.
- **Quién la ejecuta:** el servidor, en el cliente que la creó, con las concesiones de `cells.grants.ORDER`. Un cliente no ve
  las instancias de otro.
- **Límites:** 1 MiB por resultado, por evento y por llamada; 10 000 pasos; 100 instancias por lote; 5 años por espera. Lo
  terminado se borra a los 7 días, o a los que diga `retention` (30 como máximo).
- **En `local`,** el acceso a Zenith dentro de un paso dura 5 minutos. Entre pasos se renueva.

Respecto a Cloudflare no hay `rollback`, `subscribe()`, un _stream_ como resultado de un paso ni límite de instancias
simultáneas. Los tres primeros lanzan `unsupported`.

### Tareas programadas (cron)

```ts
cells: { crons: { REPORTS: ["0 6 * * MON"], ORDER: ["*/15 * * * *"] } } // por binding; cinco campos, en UTC
```

A un workflow le crea una instancia, con `event.schedule`. A una clase de celdas le llama a
`scheduled({ cron, scheduledTime })` en su celda `cron`. Corre como el servidor, sin cliente.

- **Con varias réplicas** se dispara una vez. En `workerd` lo asegura la única celda que lleva los horarios; en `local`,
  un registro en la base.
- **Tras una parada** se dispara una vez por horario, aunque se hayan pasado varias. Si el servidor cae a mitad, se repite:
  un workflow no se duplica, pero `scheduled()` puede correr dos veces.
- **Si `scheduled()` lanza,** queda en el log y no se reintenta. Para reintentos, usa un workflow.
- **Para quitarlos todos en `workerd`,** deja `crons: {}` un arranque: sin la opción, nadie avisa a la celda.

### WebSockets

```ts
// En la celda
async fetch(request: Request) {
  const { response, socket } = this.ctx.upgradeWebSocket(request);
  socket.addEventListener("message", (e) => socket.send(`eco: ${e.data}`));
  return response;
}

// En Cloud Code
const r = await Zen.Cells.get("ROOMS", "sala-1").fetch("http://celda/", { headers: { upgrade: "websocket" } });
r.webSocket.addEventListener("message", (e) => console.log(e.data));
r.webSocket.accept(); // lo que llegó antes se entrega ahora
r.webSocket.send("hola");
```

Los bytes llegan como `ArrayBuffer`. Si la celda contesta otra cosa que un 101, `fetch` devuelve esa respuesta, sin
`webSocket`. Se cierra con 1000 o un código de 3000 a 4999. Una celda `local` con un WebSocket abierto no hiberna.

#### La identidad de un WebSocket

Un WebSocket que abres desde Zenith dura más que los 5 minutos de una llamada. Cada 2 minutos Zenith vuelve a comprobar a
quien lo abrió y, si sigue en pie, da a la celda una identidad nueva por otros 5. La celda no hace nada y no recibe nunca
la sesión.

| Qué encuentra Zenith                                                          | Qué pasa con el WebSocket        | Qué recibe la celda de `env`                   |
| ----------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| La sesión, el usuario, sus roles y su sitio en el cliente siguen igual        | Sigue abierto                    | Lo de siempre                                  |
| La sesión se cerró, se revocó o caducó, o el usuario ya no existe             | Se cierra con 4001               | 401, código 209                                |
| Cambiaron sus roles, sus grupos o su papel en el cliente, o este se suspendió | Se cierra con 4003               | 403, código 119, y el motivo                   |
| La base o engine-auth no contestan                                            | Sigue abierto; se vuelve a mirar | Lo de siempre hasta los 5 minutos; después 212 |

- **Los dos extremos oyen `close`** con ese código y el motivo. La celda puede guardar su estado en ese momento, pero ya
  no llamar a Zenith. Si tu código une el WebSocket de un navegador con el de la celda, cierra también el del navegador:
  con 4003 puede volver a entrar y tendrá sus roles nuevos; con 4001 tiene que iniciar sesión.
- **Cuánto tarda en notarse:** 2 minutos, y hasta 30 segundos más con un cliente suspendido. Baja `cells.identityMs` para
  que sea antes: se mira a los 2/5 de ese tiempo, con unas cuatro lecturas de la base por WebSocket y vez.
- **Sin usuario** (un job, o la llamada de alguien sin sesión) no hay nada que revocar y se renueva; solo se mira que el
  cliente siga activo.
- **No se renueva** lo que abre una API key, un dispositivo o un token OAuth de un cliente, ni el WebSocket de una celda con
  otra: su identidad termina a los 5 minutos y el WebSocket sigue abierto.

## Configuración

```ts
// zen.config.ts
export default {
  appId: "miapp",
  features: { cells: true }, // activa por defecto
  cells: {
    dir: "/var/lib/zenith/cells", // por defecto ZENITH_CELLS_DIR o .zenith/cells (más /<appId>)
    maxResidentCells: 1000,
    maxStorageBytesPerCell: 256 * 1024 * 1024,
    hibernateAfterMs: 60_000,
    kv: ["CACHE"], // env.CACHE: KVNamespace (una celda por espacio)
    queues: ["EMAILS"], // env.EMAILS: Queue, sobre la cola de trabajos
    grants: { ROOMS: ["db", "kv:CACHE"] }, // lo que recibe cada clase
    vars: { REGION: "eu" },
  },
};
```

| Campo                    | Por defecto                                          | Qué hace                                                                                                                  |
| ------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `provider`               | `local`                                              | `local` o `workerd` (este necesita `workerd.experimental: true`)                                                          |
| `dir`                    | `ZENITH_CELLS_DIR` o `.zenith/cells`, más `/<appId>` | Carpeta de las bases SQLite (`local`)                                                                                     |
| `maxResidentCells`       | 1000                                                 | Celdas en memoria. Al llegar al tope hiberna la inactiva usada hace más tiempo; si no hay ninguna, la llamada falla       |
| `maxStorageBytesPerCell` | 256 MiB                                              | Tamaño máximo de la base de una celda. Una escritura que lo pasa falla                                                    |
| `hibernateAfterMs`       | 60 000                                               | Inactividad antes de hibernar                                                                                             |
| `blockTimeoutMs`         | 30 000                                               | Tope de `blockConcurrencyWhile()`. Si lo pasa, la celda se reinicia                                                       |
| `alarmRetries`           | 6                                                    | Reintentos de una alarma que lanza                                                                                        |
| `alarmRetryBaseMs`       | 2000                                                 | Espera antes del primer reintento; se dobla en cada uno                                                                   |
| `limits`                 | ninguno                                              | [Cuántas peticiones acepta cada clase](#límites-y-métricas-por-clase) en un minuto                                        |
| `identityMs`             | 300 000                                              | Cuánto dura la identidad de una llamada sin volver a comprobarla. 5 minutos es también el máximo                          |
| `vars`                   |                                                      | Variables que recibe cada celda en `env`                                                                                  |
| `grants`                 |                                                      | Lo que recibe cada clase de Zenith ([arriba](#lo-que-zenith-da-a-una-celda))                                              |
| `crons`                  |                                                      | Tareas programadas, por binding ([arriba](#tareas-programadas-cron))                                                      |
| `maxObjectBytes`         | 100 MiB                                              | Contenido máximo de un `put()` o de una parte en un bucket `r2:`                                                          |
| `kv`                     |                                                      | Espacios `KVNamespace`, cada uno sobre una celda, para Cloud Code y las clases `local` sin `grants`                       |
| `queues`                 |                                                      | Productores `Queue` para lo mismo, sobre la cola de trabajos                                                              |
| `workerd.url`            |                                                      | URL del listener de workerd, o del proxy que tenga delante. `https`, o `http` solo hacia localhost                        |
| `workerd.timeoutMs`      | 30 000                                               | Tope de cada llamada a workerd (en `fetch()`, hasta que empieza la respuesta). Si lo pasa, la ruta responde 504 `timeout` |
| `workerd.tokenEnv`       | `ZENITH_CELLS_TOKEN`                                 | Variable de entorno con el token                                                                                          |
| `workerd.token`          |                                                      | El token en la configuración. Mejor `tokenEnv`, para que no quede en el código                                            |
| `workerd.experimental`   |                                                      | Tiene que ser `true`                                                                                                      |

`workerd.url` tiene que ser `https` porque cada llamada lleva el token; con `http` solo se aceptan `localhost` y las
direcciones de loopback, y cualquier otra URL detiene el arranque.

Los consumidores de cola se registran desde Cloud Code con `Zen.Cells.consume("EMAILS", async (batch, env) => { … })`.
Como `Zen.Cells.define`, vale para todas las apps del servidor, también las que arrancan después, salvo que lo registre el
`cloud` de una app ([Varias apps](./76-varias-apps.md)): entonces es solo suyo. Uno posterior para la misma cola sustituye al
anterior. Corre sobre la cola de trabajos de cada app: una app sin la pieza `queue`
avisa en el log y deja los mensajes en la cola. Los traits y el `engine` que devuelve `createZenithApp` tienen
además `consume()` en la capacidad `cells`, solo para esa app. Los mensajes sin `ack` (porque el consumidor lanza o
llama a `retry()`) vuelven a la cola de trabajos con su espera.

## Límites y métricas por clase

`cells.limits` dice cuántas peticiones acepta una clase en un minuto, entre todas sus celdas o cada una:

```ts
cells: {
  limits: {
    SALA: { requestsPerMinute: 6000, requestsPerMinutePerCell: 120 },
  },
}
```

- **Al pasarse**, la llamada falla antes de llegar a la celda: 429, código 155, con la clase, el límite y los segundos que
  faltan. Lo rechazado por el límite de una celda no gasta el de su clase.
- **Entre réplicas:** se cuenta donde diga `rateLimit.store`. Con `mongo`, el valor en producción, el límite es uno para todas
  y cada llamada a esa clase hace una escritura más por límite. Si Mongo no contesta, cada réplica cuenta por su cuenta.
- **Es una petición** cada llamada a un método o `fetch()` que Zenith hace a una celda, también la que abre un WebSocket. No
  lo son lo que una celda pide a otra, sus alarmas ni los mensajes de un WebSocket: no pasan por Zenith en `workerd`, y
  `local` cuenta lo mismo.
- **La clase** se escribe con su _binding_. Con límites, dos llamadas que haces a la vez sin esperar la primera pueden llegar
  en otro orden.

La pieza `observability` publica, con límites o sin ellos:

| Métrica                                 | Etiquetas                                                             |
| --------------------------------------- | --------------------------------------------------------------------- |
| `zenith_cells_requests_total`           | `class`, `kind` (`rpc`, `fetch`), `result` (`ok`, `error`, `limited`) |
| `zenith_cells_request_duration_seconds` | `class`                                                               |

El nombre de una celda nunca es una etiqueta: habría una serie por sala o por usuario. Una clase que la configuración y el
código no nombran sale como `other`. Para saber qué celda pide más, usa un límite por celda y el error que da.

**La CPU no se mide.** La duración es tiempo de reloj, e incluye esperar a la base o al modelo. En `local` todas las celdas
comparten el hilo de Zenith y Deno no dice cuánto usó cada una; workerd no publica la CPU de una llamada y su límite de CPU es
del servicio de Cloudflare. Para verla, mira la del proceso de workerd.

## Administración (solo master key)

| Ruta                                         | Qué hace                                                                               |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /zen/cells`                             | Proveedor, clases, celdas residentes, activaciones, hibernaciones y alarmas pendientes |
| `GET /zen/cells/:binding`                    | Celdas de una clase que existen (`local`)                                              |
| `POST /zen/cells/:binding/:name/rpc/:method` | `{ "args": [...] }`: llama a un método de la celda `:name`                             |
| `POST /zen/cells/:binding/:name/hibernate`   | Hiberna la celda ya, si está inactiva                                                  |

`POST /zen/cells/bindings` no es de administración: es por donde vuelven las celdas de workerd, y responde 401 a quien
no trae la [credencial de una llamada](#la-vuelta-a-zenith).

Si algo falla, la respuesta lleva el número de Parse en `code` y la palabra del `CellError` en `reason`: una celda que no
existe es `{ "code": 101, "reason": "not_found", "error": "…" }`. Dentro del código, `CellError.code` sigue siendo la palabra.

## Agentes

Con `cells` activa, cada sesión de `ZenithADKAgents` es la celda `ZenithAgentSession` (binding `AGENT_SESSIONS`,
nombre = `sessionId`):

```bash
curl -X POST $Z/zen/agents/crm_assistant/sessions -H "X-Parse-Master-Key: …"          # → objectId
curl -X POST $Z/zen/agents/crm_assistant/sessions/$SID/messages -d '{"input":"hola"}' …  # un turno
curl $Z/zen/agents/crm_assistant/sessions/$SID/messages …                                # historial
```

- **Historial:** el modelo recibe el historial de la sesión en cada turno (los últimos 50 mensajes).
- **Orden:** los turnos de una sesión van en orden y de uno en uno; las sesiones distintas corren en paralelo.
- **Agente:** la sesión queda ligada a su agente.
- **Compatibilidad:** `POST /zen/agents/:agentId/run` con `sessionId` toma el mismo camino.

### Sesiones de usuarios

Las tres rutas de sesiones son `user`: un usuario con sesión puede crear las suyas y hablar en ellas, pero solo con
un agente registrado con `userAccess: true`, y solo en las sesiones que creó él (`ADKSession.userId`). La sesión de
otro, o la de otro agente, responde 404, así que no se sabe si existe. La master key llega a todas.

Regístralo al cargar Cloud Code, en cada réplica:

```ts
Zen.Agents.registerAgent({
  id: "notes_helper",
  name: "Notes helper",
  description: "Answers about the caller's own notes",
  systemPrompt: "…",
  tools: [],
  isBuiltin: false,
  userAccess: true,
});
```

`userAccess` está apagado por defecto, y los agentes que trae Zenith (`crm_assistant` y los demás) no lo llevan: sus
prompts están escritos para el equipo, no para un cliente. Un agente para usuarios necesita herramientas que actúen con
sus permisos ([Agentes](./45-agentes.md)). `POST /zen/agents/:agentId/run`, `GET /zen/agents` y `GET /zen/agents/:agentId` siguen
siendo solo master. Las API keys no entran en estas rutas: una key representa un servicio, no al usuario dueño de
la sesión.

## Proveedor workerd (experimental)

[workerd](https://github.com/cloudflare/workerd) es el runtime de Cloudflare Workers, con licencia Apache-2.0. Con este
proveedor las celdas corren en uno o más procesos de workerd y Zenith las llama por HTTP. Sustituye a `celld`, cuyo
repositorio se archivó el 2026-12-10 para unirse a workerd ([ADR-025](../investigations/adr/25-cells-on-workerd.md)).

1. **Instalar workerd.** Zenith no lo descarga nunca. La versión probada es la de `WORKERD_VERSION`:

   ```bash
   mkdir workerd && cd workerd && npm init -y
   npm install --ignore-scripts --save-exact workerd@1.20261217.1
   npm audit signatures # firmas y procedencia de los paquetes
   export WORKERD_BIN=$PWD/node_modules/@cloudflare/workerd-linux-64/bin/workerd
   ```

   Usa el ejecutable del paquete de tu plataforma, no `node_modules/.bin/workerd`: con `--ignore-scripts` ese es un
   script de Node que lanza otro proceso, y las señales de parada no le llegan. `startWorkerd` lo rechaza.

2. **Generar el proyecto.** Cada clase va en un módulo autocontenido:

   ```ts
   import { generateWorkerdProject } from "@zuccadev-labs/zenith";
   await generateWorkerdProject({
     name: "miapp",
     outDir: "./cells-workerd",
     classes: [{ className: "Room", binding: "ROOMS", module: "./cells/room.js" }],
     grants: { ROOMS: ["db", "ai", "kv:CACHE"] }, // las mismas que en cells.grants
     zenithURL: "http://127.0.0.1:1409", // cómo llega workerd a Zenith: https, o http solo en loopback
     agentSessions: true, // si la app usa sesiones de agentes
   });
   ```

   Escribe `wrangler.json`, `zenith-entry.js` (envuelve cada clase en un `DurableObject`, porque workerd solo acepta RPC
   en esos), `zenith-router.js`, `zenith-runtime.js` y una copia de cada módulo. Genera el proyecto de nuevo cada vez que
   actualices Zenith: las dos partes hablan el mismo formato. No cambies `name` ni el nombre de una
   clase con datos: forman parte del id, y las celdas aparecerían vacías.

   Los workflows van en `workflows`, con la misma forma que `classes`, y `crons: true` hace falta con `cells.crons`.

   Los módulos `.js` y `.mjs` corren tal cual. Los de TypeScript, y los que importan otros (`bundle: true`), necesitan
   `esbuild`, que instalas tú: workerd lo busca en `WORKERD_ESBUILD`, en `node_modules` y en el `PATH`.

   Con una concesión que no sea `kv:` escribe además `workerd.capnp`, porque workerd no deja llamar a direcciones
   privadas y ese archivo abre solo la de Zenith. Ahí los módulos tienen que ser `.js` ya empaquetados
   (`esbuild --bundle --format=esm`). El estado es el mismo con un archivo que con el otro.

3. **Arrancar workerd** con tu supervisor (systemd, Kubernetes…):

   ```bash
   # ZENITH_CELLS_TOKEN llega en el entorno, desde tu gestor de secretos (openssl rand -hex 32)
   "$WORKERD_BIN" serve ./cells-workerd -s http=127.0.0.1:8787 --data-dir /var/lib/zenith-cells
   # Si el proyecto tiene workerd.capnp:
   "$WORKERD_BIN" serve ./cells-workerd/workerd.capnp -s http=127.0.0.1:8787 -d do-storage=/var/lib/zenith-cells
   ```

   Sin `ZENITH_CELLS_TOKEN` workerd no arranca. El token no se escribe en el proyecto ni va en los argumentos. Una
   parada con `SIGTERM` espera a las conexiones abiertas, y un WebSocket sin cerrar puede retenerla sin límite: el
   supervisor tiene que matar el proceso pasado un plazo.

4. **Usarlo desde Zenith:**

   ```ts
   cells: {
     provider: "workerd",
     workerd: { url: "http://127.0.0.1:8787", tokenEnv: "ZENITH_CELLS_TOKEN", experimental: true },
   }
   ```

   `Zen.Cells.get("ROOMS", "sala-1").post(…)` viaja por HTTP al _router_, que exige el token. Este listener no tiene
   TLS: si workerd está en otra máquina, pon delante un proxy con `https`.

Para desarrollo, `startWorkerd({ projectDir, port, token })` arranca un nodo en `127.0.0.1`. Comprueba la versión del
ejecutable (`anyVersion: true` lo evita) y solo le pasa `PATH`, `HOME`, `TMPDIR`, las variables `WORKERD_*` y las que
le des en `env`, no el resto del entorno de Zenith.

### La vuelta a Zenith

Zenith firma, para cada llamada a una celda, una credencial con la app, el cliente y el usuario, y una firma por cada
clase con concesiones. Caduca a los 5 minutos, o a los `cells.identityMs`, y solo vale en `POST /zen/cells/bindings` y en
`POST /zen/cells/bindings/stream`, la de los contenidos de R2. No es
[`Zen-Internal-Token`](./05-seguridad.md#acceso-master-por-red), que da acceso master a todas las rutas.

- **Lo que decide es `cells.grants` de Zenith**, no el proyecto generado: con una concesión solo en el proyecto, la
  llamada responde 119.
- **La clave de la firma** sale de la master key de la app, así que todas las réplicas la tienen. Al cambiar la master
  key, las alarmas programadas antes dejan de poder llamar a Zenith (401) hasta que otra llamada las programe.
- **Una alarma** no viene de ninguna llamada. La celda guarda la app y el cliente de quien la programó, firmados por
  Zenith, y el proyecto lo firma además con `ZENITH_CELLS_TOKEN` en el momento, por un minuto. Los relojes de las dos
  máquinas tienen que ir a la par.
- **Si se corta:** las llamadas de `DB` y de las colas se repiten hasta 3 veces con el mismo id, y Zenith las hace una
  sola vez aunque conteste otra réplica. Las de `AI`, `FUNCTIONS` y `AGENT_RUNTIME` no se repiten.
- **Si Zenith no responde,** la celda recibe un `CellError` con `code` `remote`, o `timeout` a los 30 s (120 s en `AI`,
  `FUNCTIONS` y `AGENT_RUNTIME`). Una escritura que falla así pudo llegar a hacerse.
- **`workerd.timeoutMs`** limita la llamada entera a la celda, con lo que ella espere al modelo: con agentes o IA, sube
  los 30 s por defecto. De un `fetch()` limita lo que tarda en empezar la respuesta, no su cuerpo.
- **Tamaño:** cada llamada lleva como mucho 1 MiB. Los bytes van en base64, así que ocupan un tercio más. Los contenidos
  de R2 van por su propia ruta, tal cual y en trozos.

Lo que cuesta, medido en una máquina compartida (Linux x86-64, MongoDB, workerd y Zenith en ella, y un modelo de
mentira que contesta al instante; mediana y percentil 95):

| Llamada                                 | Mediana | p95    |
| --------------------------------------- | ------- | ------ |
| A una celda que no llama a Zenith       | 0,9 ms  | 2,2 ms |
| A una celda que hace un `DB.findOne`    | 4,7 ms  | 7,3 ms |
| El mismo `Zen.DB.findOne` en Cloud Code | 0,7 ms  | 1,2 ms |
| A una celda que hace un `DB.insert`     | 6,8 ms  | 9,7 ms |
| A una celda que hace un `AI.chat`       | 5,5 ms  | 8,7 ms |

Es decir, una vuelta a Zenith añade entre 2 y 6 ms, según la carga de la máquina, a lo que tarde la base o el modelo.

### Varios nodos

El clúster es experimental **en el propio workerd**. Los nodos comparten un bucket (`s3://`, `gs://` o `az://`) y cada
celda la atiende uno solo; cualquiera de ellos reenvía la llamada a su dueño. Cada nodo arranca el mismo proyecto:

```bash
# En el entorno, desde tu gestor de secretos: ZENITH_CELLS_TOKEN, WORKERD_CLUSTER_KEY (openssl rand -hex 32, la misma
# en todos), AWS_ACCESS_KEY_ID y AWS_SECRET_ACCESS_KEY
export WORKERD_CLUSTER_BUCKET=s3://mi-bucket/celdas AWS_ENDPOINT_URL=https://s3.example.com AWS_REGION=auto
"$WORKERD_BIN" serve --experimental ./cells-workerd -s http=127.0.0.1:8787 \
  --cluster-addr 10.0.0.1:7000 --data-dir /var/lib/zenith-cells
```

- **Topología:** un workerd junto a cada réplica de Zenith, en su loopback, evita el proxy con `https`: Zenith llama
  al suyo y el clúster encuentra la celda.
- **Red:** el tráfico entre nodos (`--cluster-addr`) va autenticado con la clave, pero sin cifrar. Solo en una red
  privada o dentro de WireGuard. `GET /ready` en esa dirección responde 200 cuando el nodo sirve.
- **Confianza:** la clave del clúster o escribir en el bucket dan control total sobre todas las celdas.
- **Si un nodo muere** de golpe, sus celdas no responden hasta que caduca su arriendo: medí entre 18 y 20 s. Mientras
  tanto las llamadas fallan con 502 `remote`. Con `SIGTERM` el nodo cede sus celdas, y medí 0,2 s.
- **Un nodo que pierde su arriendo** (una pausa larga, el bucket inalcanzable) termina con código 1: el supervisor
  tiene que volver a arrancarlo.
- **Una llamada que falla con `remote` o `timeout`** pudo llegar a ejecutarse. Zenith no la repite: repítela tú si el
  método es idempotente.

### Pasar de celld

`cells.provider: "celld"` detiene el arranque con un error que dice qué usar. No lo ignoro con un aviso, como a las
piezas retiradas, porque volver a `local` abriría celdas vacías, unas distintas en cada réplica. Un bloque
`cells.celld` que sobra, con otro proveedor, solo avisa. Cambia `generateCelldProject` por `generateWorkerdProject`,
`CelldCellsClient` por `WorkerdCellsClient` y `startCelldDev` por `startWorkerd`; `celldDeploy` desaparece, porque cada
nodo sirve el proyecto de su disco. El estado que haya en el bucket de celld no se traslada.

## Diferencias

**Del proveedor `local` respecto a workerd y Cloudflare:**

- **Durabilidad:** es la del disco local (WAL con `synchronous=FULL`). No hay bucket ni réplicas. `sync()` vuelve
  enseguida.
- **Isolate:** el código de las celdas comparte isolate con Zenith. Las celdas son código de confianza.
- **Faltan:** WebSockets hibernables, facets, _stubs_ como argumentos de RPC, jurisdicciones y la coalescencia
  automática de escrituras sin `await`. Cada `put` es atómico por sí mismo; para agrupar escrituras se usa
  `transactionSync`.
- **`sql.exec`:** rechaza `ATTACH`, `VACUUM INTO`, los PRAGMA que no sean de lectura del esquema y las tablas
  `_cf_*`/`_zc_*`.
- **`sql.exec` en una transacción:** rechaza `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` y `RELEASE`. workerd los rechaza
  siempre.
- **`deleteAll()`:** no borra la alarma.
- **`sql.exec` y los bytes:** una columna BLOB sale como `Uint8Array`; en workerd y Cloudflare, como `ArrayBuffer`.
- **`WebSocketPair`:** no existe. Usa `ctx.upgradeWebSocket`, que funciona en los dos proveedores.

**De los dos proveedores respecto a Cloudflare:**

- **KV:** las lecturas son consistentes (un solo escritor), y `cacheTtl` y el mínimo de 60 s de `expirationTtl` no
  se aplican.
- **Queue:** lotes de un mensaje, y `attempts` siempre vale 1.

**Del proveedor `workerd`:**

- El constructor de la celda corre con la primera llamada que recibe, no antes.
- Desde Zenith, `newUniqueId()` es `newUniqueIdAsync()`; dentro de una celda es el normal.
- El id hexadecimal de un nombre lo calcula workerd (`resolveId`).
- **Escrituras:** cada una espera al disco, y las de una misma celda van en fila. Con un disco saturado, 50 a la vez
  llegaron a pasar de los 30 s de `workerd.timeoutMs`.
- **`ZENITH_CELLS_TOKEN`** abre todas las celdas, así que nunca llega a un navegador. Para un WebSocket de un usuario,
  acéptalo en Zenith y ábrelo desde ahí con la celda.
- Si workerd no responde, o no alcanza la celda, la ruta contesta 502 `remote`; si tarda más que `workerd.timeoutMs`,
  504 `timeout`. Un token que workerd rechaza también es 502: es un fallo de la configuración del servidor, no de
  quien llama.
- **Aislamiento:** workerd avisa de que no es un _sandbox_ reforzado. Las celdas siguen siendo código de confianza.

## Lo que no he comprobado

- workerd y Zenith en máquinas distintas, ni `zenithURL` con `https`: comprobé que workerd acepta esa configuración, no
  una llamada por ella.
- `workerd.capnp` en un clúster.
- El clúster contra S3, R2, GCS o Azure. Con RustFS 1.1.0 sí: el 2026-12-24, con dos nodos en una máquina, maté al
  dueño de una celda y el otro la retomó en 18 s con todas las escrituras confirmadas.
- R2 con los contenidos en S3: las pruebas de las celdas usan la carpeta. El almacenamiento S3 tiene las suyas en
  `storage`.
- Workflows y cron en un clúster de workerd: con un nodo sí, matándolo a mitad de un paso.
- Nodos en máquinas distintas, cortes de red entre ellos, más de dos nodos y Kubernetes.
- El empaquetado con `esbuild` (TypeScript o módulos con imports).
- macOS, Windows y ARM: solo lo he corrido en Linux x86-64.

## Relacionado

- [ADR-019](../investigations/adr/19-cells.md): por qué celdas y por qué con la API de Durable Objects.
- [ADR-025](../investigations/adr/25-cells-on-workerd.md): por qué workerd en lugar de celld.
- [Pruebas](../development/02-pruebas.md): cómo se prueban las celdas.
- Código: `zenith-backend/src/traits/cells/`.
