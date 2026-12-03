---
description: "LiveQuery en Zenith: suscribirse a una consulta por WebSocket y recibir los cambios, filtrados por ACL y CLP."
tipo: guia
---

# ¿Cómo recibo en la app los cambios de una clase en tiempo real?

Con LiveQuery: la app abre un WebSocket en `/livequery`, se suscribe a una consulta y el servidor le manda cada
objeto que entra, cambia o sale de esa consulta. Habla el protocolo de LiveQuery de Parse, así que sirven el SDK de
cliente de Zenith y los SDK de Parse. Cada evento pasa por las mismas reglas que `GET /classes`: el CLP de la clase
y el ACL del objeto, comprobados para quien está suscrito.

## Contexto

Lo escribí para que una app no tenga que preguntar cada pocos segundos si algo cambió. La regla que me puse es que
LiveQuery no puede enseñar nada que `/classes` no enseñaría al mismo usuario: si Ana guarda una nota sin ACL, es solo
suya, y Bob no se entera de que existe ni por el WebSocket.

## Cómo funciona

```ts
import { LiveQueryClient, Zenith, ZenithQuery } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "miapp", serverURL: "http://localhost:1337" });
// Con la sesión iniciada (ZenithUser.logIn): el SDK la manda en `connect` y en cada `subscribe`.
const sub = LiveQueryClient.subscribe(new ZenithQuery("Message").equalTo("room", "general"));
sub.on("create", (msg) => console.log("nuevo", msg.get("text")));
sub.on("update", (msg) => console.log("cambió", msg.id));
sub.on("error", (code, error) => console.error(code, error));
```

| Paso                | Qué manda el cliente                                                           | Qué responde el servidor                                                                                  |
| ------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Conectar            | `{op: "connect", applicationId, sessionToken}`                                 | `{op: "connected", clientId}`. Un `sessionToken` que no vale cierra el socket (error 209)                 |
| Suscribirse         | `{op: "subscribe", requestId, query: {className, where, keys}, sessionToken?}` | `{op: "subscribed", requestId}` o `{op: "error", requestId, code, error}`                                 |
| Cambiar la consulta | `{op: "update", requestId, query}`                                             | `subscribed`                                                                                              |
| Dejarlo             | `{op: "unsubscribe", requestId}`                                               | `{op: "unsubscribed", requestId}`                                                                         |
| Eventos             |                                                                                | `{op, clientId, requestId, object, original?}` con `op` = `create`, `enter`, `update`, `leave` o `delete` |

Un objeto que cumple la consulta antes y después de guardarse llega como `update`; solo después, como `enter`; solo
antes, como `leave`. `original` (el objeto antes del cambio) solo va si quien está suscrito podía leerlo. Con
`keys`, el objeto llega solo con esos campos más `objectId`, `createdAt` y `updatedAt`.

**Quién puede suscribirse a qué.** Lo mismo que en `GET /classes/:className`:

- hace falta una sesión de usuario; sin ella, `connect` funciona pero `subscribe` responde 209;
- las clases que empiezan por `_` son solo de la master key (119), que va en las cabeceras de la petición del
  WebSocket y, como en HTTP, solo vale desde localhost;
- la clase tiene que existir en el esquema y su CLP tiene que permitir `find` (119);
- `where` admite los operadores de `/classes` menos los geográficos (102).

**Cloud Code.** `Zen.Cloud.beforeConnect` puede rechazar la conexión, `beforeSubscribe` (por clase) puede rechazar la
suscripción o cambiar `request.query`, y `afterLiveQueryEvent` corre antes de mandar cada evento: con
`request.sendEvent = false` no se manda, y puede cambiar `request.object`. Lo que devuelve `beforeSubscribe` vuelve a
pasar por las comprobaciones de `where`.

`Zen.Cloud.onLiveQueryEvent` observa el servidor, como en Parse Server: recibe `ws_connect`, `ws_disconnect`,
`connect`, `subscribe` (también al cambiar una suscripción con `update`), `unsubscribe`, `connect_error` y
`subscribe_error`, con `clients` y `subscriptions` (los de este proceso, después del evento), `clientId`,
`sessionToken`, `useMasterKey`, `installationId`, `user` y, según el evento, `requestId`, `className` o `error`. No
frena el socket, y lo que lanza solo se registra en el log.

```ts
Zen.Cloud.onLiveQueryEvent(({ event, clients, subscriptions }) => {
  Zen.Logger.info(`livequery ${event}`, { clients, subscriptions });
});
```

Antes, `onLiveQueryEvent` era un alias de `afterLiveQueryEvent`. Ya no: quien lo usaba para filtrar eventos de
objetos tiene que pasar a `afterLiveQueryEvent`.

**De dónde salen los eventos.** De las escrituras de `/classes`, `/batch` y `Zen.DB` (Cloud Code): las tres avisan a
LiveQuery después de guardar. Un trait que escribe directamente en la base no genera eventos.

## Varias réplicas

Cada réplica manda sus propias escrituras a sus sockets al momento, y el _fan-out_ las lleva a las demás:

| `liveQuery.fanout` | Qué hace                                                                                                                                   | Cuándo                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `local`            | Nada sale del proceso                                                                                                                      | Una réplica, o desarrollo. Por defecto fuera de producción                                  |
| `mongo`            | Cada escritura se apunta en `_LiveQueryEvent`, una colección _capped_ de la base de la app, y cada réplica la lee con un cursor _tailable_ | Varias réplicas. Por defecto en producción (`--mode=production` o `ZENITH_MODE=production`) |

```ts
// zen.config.ts
liveQuery: { fanout: "mongo" },
```

`ZENITH_LIVEQUERY_FANOUT=local|mongo` manda sobre la configuración. No hace falta Redis ni NATS: el bus es la base
que las réplicas ya comparten. La colección ocupa 64 MiB como máximo y MongoDB borra sola las entradas más viejas.
Cada réplica vuelve a filtrar los eventos que le llegan con el CLP y el ACL de sus suscriptores, igual que los
suyos.

- **Entrega como mucho una vez**, como Parse Server sobre Redis: si el cursor de una réplica se cae y la colección
  da la vuelta antes de que vuelva, esos eventos no llegan. Al reconectar, el cursor relee los últimos 5 segundos y
  descarta los que ya trató, así que los relojes de las réplicas tienen que coincidir dentro de ese margen (NTP).
- **Una colección `_LiveQueryEvent` que ya existe y no es _capped_** para el arranque: se borra o se convierte
  (`convertToCapped`).
- Cuesta una inserción por escritura en las clases que se escriben, haya o no suscriptores.

## Límites

- **Varias réplicas, solo con `fanout: "mongo"`.** Con `local`, un cliente solo se entera de lo que se escribe en
  la réplica a la que está conectado.
- **Escrituras directas en la base.** Lo que un trait escribe sin pasar por el CRUD ni por `Zen.DB` no genera
  eventos.
- **Topes por conexión:** 100 suscripciones, mensajes de hasta 64 KiB y 200 mensajes cada 10 s; un socket que no
  manda `connect` en 10 s se cierra. El servidor hace ping solo y cierra el socket que no contesta en 60 s, y vuelve a
  comprobar las sesiones cada 5 minutos: una sesión cerrada corta su socket.
- **Las API keys** no sirven para suscribirse, salvo una con el scope `*`, que cuenta como master.
- **Geo.** `$nearSphere`, `$within` y las distancias no se pueden usar en una suscripción.

## Lo que no he comprobado

- Los SDK de Parse para Android e iOS contra este servidor; sí el de cliente de Zenith.
- LiveQuery con muchas conexiones a la vez: los topes de arriba están pensados, no medidos.
- El fan-out de MongoDB con mucho tráfico de escritura; sí con dos réplicas de la misma app contra MongoDB 9
  (`tests/integration/realtime-e2e.test.ts`).

## Para seguir

- [Acceso y API keys](./04-acceso-y-api-keys.md): ACL, CLP y quién llama a qué.
- [Webhooks y Cloud Code Hooks](./06-webhooks-y-hooks.md): los triggers.
- [Medios en tiempo real](./11-medios-en-tiempo-real.md): la sala de vídeo del SDK, que usa el mismo tipo de socket.
