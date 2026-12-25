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

|                                   | Proveedor `local` (por defecto)            | Proveedor `workerd` (experimental)                            |
| --------------------------------- | ------------------------------------------ | ------------------------------------------------------------- |
| Dónde corre                       | En el proceso de Zenith                    | En uno o más procesos de workerd                              |
| Estado                            | Un archivo SQLite por celda en `cells.dir` | Disco del nodo; con varios, un bucket (S3, GCS o Azure)       |
| Escritor único                    | Por proceso (no compartir `dir`)           | Por clúster, con arriendo y _failover_                        |
| Capacidades de Zenith en la celda | Sí, por `env` (IA, herramientas…)          | Solo `env` y `vars` (los _service bindings_ están pendientes) |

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
- Un evento que espera otra cosa (`fetch`, un temporizador, otra celda) deja entrar al siguiente, como en workerd y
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

| Campo                    | Por defecto                                          | Qué hace                                                                                                            |
| ------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `provider`               | `local`                                              | `local` o `workerd` (este necesita `workerd.experimental: true`)                                                    |
| `dir`                    | `ZENITH_CELLS_DIR` o `.zenith/cells`, más `/<appId>` | Carpeta de las bases SQLite (`local`)                                                                               |
| `maxResidentCells`       | 1000                                                 | Celdas en memoria. Al llegar al tope hiberna la inactiva usada hace más tiempo; si no hay ninguna, la llamada falla |
| `maxStorageBytesPerCell` | 256 MiB                                              | Tamaño máximo de la base de una celda. Una escritura que lo pasa falla                                              |
| `hibernateAfterMs`       | 60 000                                               | Inactividad antes de hibernar                                                                                       |
| `blockTimeoutMs`         | 30 000                                               | Tope de `blockConcurrencyWhile()`. Si lo pasa, la celda se reinicia                                                 |
| `alarmRetries`           | 6                                                    | Reintentos de una alarma que lanza                                                                                  |
| `alarmRetryBaseMs`       | 2000                                                 | Espera antes del primer reintento; se dobla en cada uno                                                             |
| `vars`                   |                                                      | Variables que recibe cada celda en `env`                                                                            |
| `kv`                     |                                                      | Espacios `KVNamespace` (`local`), cada uno sobre una celda                                                          |
| `queues`                 |                                                      | Productores `Queue` (`local`), sobre la cola de trabajos                                                            |
| `workerd.url`            |                                                      | URL del listener de workerd, o del proxy que tenga delante. `https`, o `http` solo hacia localhost                  |
| `workerd.timeoutMs`      | 30 000                                               | Tope de cada llamada a workerd. Si lo pasa, la ruta responde 504 `timeout`                                          |
| `workerd.tokenEnv`       | `ZENITH_CELLS_TOKEN`                                 | Variable de entorno con el token                                                                                    |
| `workerd.token`          |                                                      | El token en la configuración. Mejor `tokenEnv`, para que no quede en el código                                      |
| `workerd.experimental`   |                                                      | Tiene que ser `true`                                                                                                |

`workerd.url` tiene que ser `https` porque cada llamada lleva el token; con `http` solo se aceptan `localhost` y las
direcciones de loopback, y cualquier otra URL detiene el arranque.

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

Los agentes propios se registran donde arrancas el motor, en cada réplica. Cloud Code no tiene una función para ello.

```ts title="main.ts"
const { engine } = await createZenithApp(config);

engine.adkAgents?.registerAgent({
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
   });
   ```

   Escribe `wrangler.json`, `zenith-entry.js` (envuelve cada clase como subclase de `DurableObject`, porque workerd
   solo acepta RPC en esas), `zenith-router.js` y una copia de cada módulo. No cambies `name` ni el nombre de una
   clase con datos: forman parte del id, y las celdas aparecerían vacías.

   Los módulos `.js` y `.mjs` corren tal cual. Los de TypeScript, y los que importan otros (`bundle: true`), necesitan
   `esbuild`, que instalas tú: workerd lo busca en `WORKERD_ESBUILD`, en `node_modules` y en el `PATH`.

3. **Arrancar workerd** con tu supervisor (systemd, Kubernetes…):

   ```bash
   # ZENITH_CELLS_TOKEN llega en el entorno, desde tu gestor de secretos (openssl rand -hex 32)
   "$WORKERD_BIN" serve ./cells-workerd -s http=127.0.0.1:8787 --data-dir /var/lib/zenith-cells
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
- **`deleteAll()`:** no borra la alarma.
- **KV:** las lecturas son consistentes (un solo escritor), y `cacheTtl` y el mínimo de 60 s de `expirationTtl` no
  se aplican.
- **Queue:** lotes de un mensaje, y `attempts` siempre vale 1.

**Del proveedor `workerd`:**

- El RPC viaja como JSON: sin `Map`, `Date` ni binarios.
- `newUniqueId()` es `newUniqueIdAsync()`.
- El id hexadecimal de un nombre lo calcula workerd (`resolveId`).
- KV y Queue no están cableados.
- **Escrituras:** cada una espera al disco, y las de una misma celda van en fila. Con un disco saturado, 50 a la vez
  llegaron a pasar de los 30 s de `workerd.timeoutMs`.
- **WebSockets:** `Zen.Cells` no los abre (501 `unsupported`). Una celda puede aceptarlos con `WebSocketPair`, que el
  proveedor `local` no tiene, si el cliente se conecta directamente al _router_ con el token. Ese token abre todas las
  celdas, así que nunca llega a un navegador.
- Si workerd no responde, o no alcanza la celda, la ruta contesta 502 `remote`; si tarda más que `workerd.timeoutMs`,
  504 `timeout`. Un token que workerd rechaza también es 502: es un fallo de la configuración del servidor, no de
  quien llama.
- **Aislamiento:** workerd avisa de que no es un _sandbox_ reforzado. Las celdas siguen siendo código de confianza.

## Lo que no he comprobado

- El clúster contra S3, R2, GCS o Azure. Con RustFS 1.1.0 sí: el 2026-12-24, con dos nodos en una máquina, maté al
  dueño de una celda y el otro la retomó en 18 s con todas las escrituras confirmadas.
- Nodos en máquinas distintas, cortes de red entre ellos, más de dos nodos y Kubernetes.
- El empaquetado con `esbuild` (TypeScript o módulos con imports).
- macOS, Windows y ARM: solo lo he corrido en Linux x86-64.

## Relacionado

- [ADR-019](../investigations/adr/19-cells.md): por qué celdas y por qué con la API de Durable Objects.
- [ADR-025](../investigations/adr/25-cells-on-workerd.md): por qué workerd en lugar de celld.
- [Pruebas](../development/02-pruebas.md): cómo se prueban las celdas.
- Código: `zenith-backend/src/traits/cells/`.
