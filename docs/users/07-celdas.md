---
description: "Celdas (Durable Objects): actores con SQLite propio para el estado de una sola cosa; proveedores local y celld."
tipo: guia
---

# ¿Dónde guardo el estado que pertenece a una sola cosa?

En una celda. La decisión está en [ADR-019](../investigations/adr/19-cells.md) y el código, en
`zenith-backend/src/traits/cells/`.

Una **celda** es un actor de un solo hilo con su propia base de datos SQLite, al que se llega por nombre o por id.
Tiene la API de los Durable Objects de Cloudflare, que también implementa [celld](https://celld.dev). Úsala para
el estado que pertenece a una sola cosa: una conversación con un agente, una sala, un limitador, la ejecución de un
flujo.

|                                   | Proveedor `local` (por defecto)            | Proveedor `celld` (experimental)                              |
| --------------------------------- | ------------------------------------------ | ------------------------------------------------------------- |
| Dónde corre                       | En el proceso de Zenith                    | En una flota celld (uno o más nodos)                          |
| Estado                            | Un archivo SQLite por celda en `cells.dir` | El bucket de la flota (S3, GCS o Azure)                       |
| Escritor único                    | Por proceso (no compartir `dir`)           | Por flota, con época de _fencing_ y _failover_                |
| Capacidades de Zenith en la celda | Sí, por `env` (IA, herramientas…)          | Solo `env` y `vars` (los _service bindings_ están pendientes) |

## Escribir una celda

Una clase normal con constructor `(ctx, env)` es la forma más portable: corre igual en Zenith, en celld y en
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
  - cualquier otro método público es RPC. Los argumentos y resultados se copian con `structuredClone`;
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
- **`alarm({ retryCount, isRetry })`:** si lanza, se reintenta con espera exponencial: 2 s, 4 s… hasta
  `alarmRetries` veces (6 por defecto).

### El modelo de concurrencia

Una celda recibe un evento a la vez:

- Las llamadas a `storage` son síncronas por dentro, así que un `get` seguido de un `put` no se entrelaza con otro
  evento.
- Un evento que espera otra cosa (`fetch`, un temporizador, otra celda) deja entrar al siguiente, como en celld y
  Cloudflare.
- Para que un leer-modificar-escribir abarque una espera, se usa `blockConcurrencyWhile`, o una cola en memoria si
  dura más de 30 s, como hacen las sesiones de agentes.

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
    vars: { REGION: "eu" },
  },
};
```

| Campo                    | Por defecto                                          | Qué hace                                                                                                                                                                                                               |
| ------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`               | `local`                                              | `local` o `celld` (este necesita `celld.experimental: true`)                                                                                                                                                           |
| `dir`                    | `ZENITH_CELLS_DIR` o `.zenith/cells`, más `/<appId>` | Carpeta de las bases SQLite (`local`)                                                                                                                                                                                  |
| `maxResidentCells`       | 1000                                                 | Celdas en memoria. Al llegar al tope hiberna la inactiva usada hace más tiempo; si no hay ninguna, la llamada falla                                                                                                    |
| `maxStorageBytesPerCell` | 256 MiB                                              | Tamaño máximo de la base de una celda. Una escritura que lo pasa falla                                                                                                                                                 |
| `hibernateAfterMs`       | 60 000                                               | Inactividad antes de hibernar                                                                                                                                                                                          |
| `blockTimeoutMs`         | 30 000                                               | Tope de `blockConcurrencyWhile()`. Si lo pasa, la celda se reinicia                                                                                                                                                    |
| `alarmRetries`           | 6                                                    | Reintentos de una alarma que lanza                                                                                                                                                                                     |
| `alarmRetryBaseMs`       | 2000                                                 | Espera antes del primer reintento; se dobla en cada uno                                                                                                                                                                |
| `vars`                   |                                                      | Variables que recibe cada celda en `env`                                                                                                                                                                               |
| `kv`                     |                                                      | Espacios `KVNamespace` (`local`), cada uno sobre una celda                                                                                                                                                             |
| `queues`                 |                                                      | Productores `Queue` (`local`), sobre la cola de trabajos                                                                                                                                                               |
| `celld.url`              |                                                      | URL del listener de Workers (o del ingress) de la flota. Tiene que ser `https`: con `http` solo se aceptan `localhost` y las direcciones de loopback, porque cada llamada lleva el token. Otra URL detiene el arranque |
| `celld.timeoutMs`        | 30 000                                               | Tope de cada llamada a celld. Si lo pasa, la ruta responde 504 `timeout`                                                                                                                                               |
| `celld.tokenEnv`         | `ZENITH_CELLS_TOKEN`                                 | Variable de entorno con el token                                                                                                                                                                                       |
| `celld.token`            |                                                      | El token en la configuración. Mejor `tokenEnv`, para que no quede en el código                                                                                                                                         |
| `celld.experimental`     |                                                      | Tiene que ser `true`                                                                                                                                                                                                   |

Los consumidores de cola se registran desde Cloud Code con `Zen.Cells.consume("EMAILS", async (batch, env) => { … })`.
Como `Zen.Cells.define`, vale para todas las apps del servidor, también las que arrancan después, y uno posterior
para la misma cola sustituye al anterior. Corre sobre la cola de trabajos de cada app: una app sin la pieza `queue`
avisa en el log y deja los mensajes en la cola. Los traits y el `engine` que devuelve `createZenithApp` tienen
además `consume()` en la capacidad `cells`, solo para esa app. Los mensajes sin `ack` (porque el consumidor lanza o
llama a `retry()`) vuelven a la cola de trabajos con su espera.

## Administración (solo master key)

| Ruta                                         | Qué hace                                                                               |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /zen/cells`                             | Proveedor, clases, celdas residentes, activaciones, hibernaciones y alarmas pendientes |
| `GET /zen/cells/:binding`                    | Celdas de una clase que existen (`local`)                                              |
| `POST /zen/cells/:binding/:name/rpc/:method` | `{ "args": [...] }`: llama a un método de la celda `:name`                             |
| `POST /zen/cells/:binding/:name/hibernate`   | Hiberna la celda ya, si está inactiva                                                  |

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

```ts
adkAgents.registerAgent({
  id: "notes_helper",
  name: "Notes helper",
  description: "Answers about the caller's own notes",
  systemPrompt: "…",
  tools: [],
  model: "gemini-2.0-flash",
  provider: "gemini",
  isBuiltin: false,
  userAccess: true,
});
```

`userAccess` está apagado por defecto, y los agentes que trae Zenith (`crm_assistant` y los demás) no lo llevan: sus
herramientas leen el CRM entero con el acceso del servidor, y abrirlos dejaría a cualquier usuario leer los
contactos y los deals de todos a través del modelo. Un agente para usuarios necesita herramientas que miren
`ctx.user` y filtren por él. `POST /zen/agents/:agentId/run`, `GET /zen/agents` y `GET /zen/agents/:agentId` siguen
siendo solo master. Las API keys no entran en estas rutas: una key representa un servicio, no al usuario dueño de
la sesión.

## Proveedor celld (experimental)

1. **Instalar celld** fuera del sistema y verificar su procedencia:

   ```bash
   gh release download v0.6.3 --repo denoland/celld -p 'celld-x86_64-unknown-linux-gnu.gz'
   gh attestation verify celld-x86_64-unknown-linux-gnu.gz --repo denoland/celld
   gunzip celld-x86_64-unknown-linux-gnu.gz && chmod +x celld-x86_64-unknown-linux-gnu
   ```

   `celld deploy` y `celld dev` necesitan `esbuild` en el `PATH`.

2. **Generar el proyecto.** Cada clase va en un módulo autocontenido:

   ```ts
   import { celldDeploy, generateCelldProject } from "@zuccadev-labs/zenith";
   await generateCelldProject({
     name: "miapp",
     outDir: "./celld",
     classes: [{ className: "Room", binding: "ROOMS", module: "./cells/room.js" }],
   });
   ```

   Escribe estos archivos:
   - `wrangler.json`, con los bindings y la migración `new_sqlite_classes`;
   - `zenith-entry.js`, que envuelve cada clase como subclase de `DurableObject`, porque celld y Cloudflare solo
     aceptan RPC en esas;
   - `zenith-router.js`;
   - una copia de cada módulo.

3. **Desplegar:** `celldDeploy({ projectDir: "./celld", bucket: "s3://…" })` ejecuta `celld deploy`. Los nodos se
   arrancan con `celld --bucket …` (ver la documentación de celld). `ZENITH_CELLS_TOKEN` debe llegar a los nodos
   como variable del Worker. No va en `vars`, porque `vars` se guarda en el bucket.

4. **Usarlo desde Zenith:**

   ```ts
   cells: {
     provider: "celld",
     celld: { url: "https://cells.interno:8080", tokenEnv: "ZENITH_CELLS_TOKEN", experimental: true },
   }
   ```

   `Zen.Cells.get("ROOMS", "sala-1").post(…)` viaja por HTTP al _router_, que exige el token.

Para desarrollo, `startCelldDev({ projectDir, port, token })` arranca `celld dev` con el token en `.dev.vars`
(modo 0600).

## Diferencias

**Del proveedor `local` respecto a celld y Cloudflare:**

- **Durabilidad:** es la del disco local (WAL con `synchronous=FULL`). No hay bucket ni réplicas. `sync()` vuelve
  enseguida.
- **Isolate:** el código de las celdas comparte isolate con Zenith. Las celdas son código de confianza.
- **Faltan:** WebSockets hibernables, facets, _stubs_ como argumentos de RPC, jurisdicciones y la coalescencia
  automática de escrituras sin `await`. Cada `put` es atómico por sí mismo; para agrupar escrituras se usa
  `transactionSync`.
- **`sql.exec`:** rechaza `ATTACH`, `VACUUM INTO`, los PRAGMA que no sean de lectura del esquema y las tablas
  `_cf_*`/`_zc_*`.
- **`deleteAll()`:** no borra la alarma.
- **KV:** las lecturas son consistentes (un solo escritor), y `cacheTtl` y el mínimo de 60 s de `expirationTtl` no
  se aplican.
- **Queue:** lotes de un mensaje, y `attempts` siempre vale 1.

**Del proveedor `celld`:**

- El RPC viaja como JSON: sin `Map`, `Date` ni binarios.
- `newUniqueId()` es `newUniqueIdAsync()`.
- El id hexadecimal de un nombre lo calcula celld (`resolveId`).
- KV y Queue no están cableados.
- Si celld no responde, la ruta contesta 502 `remote`; si tarda más que `celld.timeoutMs`, 504 `timeout`. Un
  token que celld rechaza también es 502: es un fallo de la configuración del servidor, no de quien llama. Antes
  estos casos salían como 400 `bad_request`.

## Pruebas

Las pruebas de las celdas y cómo se ejecutan están en [Pruebas](../development/02-pruebas.md).
