---
description: "Mensajes entre los clientes conectados y lista de quién está, por el mismo WebSocket de LiveQuery: reglas, SDK, protocolo, réplicas y límites."
tipo: guia
---

# ¿Cómo mando mensajes entre clientes y sé quién está conectado?

Con un canal. Quien entra recibe lo que otros mandan (un mensaje de chat, un cursor que se mueve) y ve la lista de
quién más está. Va por el WebSocket de [LiveQuery](./08-livequery.md), con la pieza `realtime`, que viene encendida.

Un canal no guarda nada: quien no está conectado se pierde el mensaje. Si tiene que quedar, crea un objeto y usa
LiveQuery.

## Abrir un canal

Todos los canales están cerrados hasta que una regla en Cloud Code dice quién entra:

```ts title="cloud/main.ts"
// Cualquiera con sesión.
Zen.Channels.define("recepcion", { join: "user" });

// Solo los miembros de la sala: `match` es lo que ocupa el lugar del *.
Zen.Channels.define("sala:*", {
  join: async ({ match, user }) =>
    !!user &&
    !!(await Zen.DB.findOne("Sala", { where: { objectId: match, miembros: user.objectId } }, { useMasterKey: true })),
});

// Todos escuchan, solo el servidor habla, y nadie ve a los demás.
Zen.Channels.define("avisos", { join: "user", broadcast: false, presence: false });
```

| Opción      | Qué dice                                                    | Por defecto            |
| ----------- | ----------------------------------------------------------- | ---------------------- |
| `join`      | Quién entra: recibe los mensajes y ve quién está            | Obligatoria            |
| `broadcast` | Quién de los que están puede mandar                         | Todos los que están    |
| `presence`  | Si los miembros se ven entre ellos                          | `true`                 |
| `app`       | La micro-app cuyas sesiones limitadas también pueden usarlo | Ninguna: responden 119 |

`join` y `broadcast` admiten `"user"` (cualquiera con sesión), `"role:<nombre>"`, `false` (nadie salvo el servidor) o
una función que recibe `{ channel, match, action, user, tenantId, apiKeyId, clientId }` y devuelve `true` para dejar
pasar. La función de `broadcast` se ejecuta con cada mensaje: que sea rápida.

Si varias reglas sirven para un nombre, gana el nombre exacto y después el prefijo más largo. Un canal sin regla y uno
que te rechaza responden igual (119), para no decir cuáles existen.

## Usarlo desde el SDK

```ts title="SDK"
import { LiveQueryClient } from "@zuccadev-labs/zenith-client";

const sala = LiveQueryClient.channel("sala:42", { state: { nombre: "Ana" } });
sala.onMessage("chat", (texto, de) => console.log(de.userId, texto));
sala.on("sync", (miembros) => pintar(miembros));
sala.on("error", (codigo, mensaje) => console.error(codigo, mensaje));

await sala.ready();
await sala.send("chat", "hola"); // llega a los demás; con { self: true }, también a ti
await sala.setState({ nombre: "Ana", escribiendo: true });
sala.leave();
```

- **`members`** es la lista de quién está. Cada uno es una conexión (`clientId`), así que una persona con dos pestañas
  sale dos veces con el mismo `userId`. `sync` avisa de cualquier cambio; `join`, `leave` y `update`, de cada uno.
- **`send`** termina cuando el servidor acepta el mensaje. Rechaza si no estás en el canal o la regla no te deja.
- **Al volver la conexión**, el SDK entra otra vez solo, con el último `state`. Los mensajes de ese rato no llegan.
- **`error`** es definitivo para ese canal: el SDK no insiste. Para probar otra vez, llama a `channel()` de nuevo.

## Mandar desde el servidor

```ts title="Cloud Code"
await Zen.Channels.broadcast("avisos", "mantenimiento", { minutos: 5 });
const quienes = await Zen.Channels.members("sala:42");
```

Fuera de Cloud Code, con la master key: `POST /zen/channels/broadcast` con `{ channel, event, payload, tenantId? }` y
`GET /zen/channels/members?channel=sala:42`.

## Quién puede

- Hace falta una sesión, como para suscribirse; sin ella, 209. Una API key necesita `data:subscribe` y `data:read`
  para entrar y `data:write` para mandar, y solo pasa por una regla con función: `"user"` y `"role:…"` piden una
  persona. La master key entra en cualquier canal.
- En cada comprobación de sesiones (5 minutos), la regla `join` se aplica otra vez. A quien ya no deja pasar, el
  servidor lo saca y se lo dice. Una sesión cerrada corta el socket entero.
- **Clientes** (pieza `multiTenant`): los canales de una conexión son los de su cliente. `sala:42` de `acme` y
  `sala:42` de `globex` no se ven, y la función recibe `tenantId`. Desde el servidor, nómbralo con `tenantId`.
- El `userId` de un mensaje lo pone el servidor. `state` y `payload` son del cliente: no te fíes de ellos para dar
  permisos.

## El protocolo

Son mensajes de Zenith sobre la conexión de LiveQuery, después de `connect`; los SDK de Parse no los usan.

| El cliente manda                                                        | El servidor responde                                            |
| ----------------------------------------------------------------------- | --------------------------------------------------------------- |
| `{op: "channel_join", requestId, channel, state?}`                      | `{op: "channel_joined", requestId, channel, clientId, members}` |
| `{op: "channel_leave", requestId, channel}`                             | `{op: "channel_left", requestId, channel}`                      |
| `{op: "channel_broadcast", requestId?, channel, event, payload, self?}` | `{op: "channel_sent", requestId, channel}`, si hay `requestId`  |
| `{op: "channel_state", requestId?, channel, state}`                     | `{op: "channel_sent", requestId, channel}`, si hay `requestId`  |

Sin pedirlo llegan `{op: "channel_message", channel, event, payload, clientId?, userId?}` (sin los dos últimos si habló
el servidor) y `{op: "channel_presence", channel, action, members}`, con `action` `join`, `leave` o `update`. Si la
regla deja de dejarte pasar, `channel_left` trae `code` y `error`. Un rechazo es un `error` con su `requestId`.

## Varias réplicas

Sigue a [`liveQuery.fanout`](./08-livequery.md#varias-réplicas): con `mongo`, que es lo normal en producción, un canal
es el mismo en todas. Los mensajes pasan por `_ChannelEvent`, una colección _capped_ de 16 MiB que se vacía al minuto,
y los miembros están en `_ChannelPresence`. Si una réplica muere, los suyos salen de la lista en menos de un minuto; si
se para con orden, al momento.

Cada mensaje cuesta una inserción en MongoDB, haya o no otra réplica escuchando. Para algo muy frecuente, como un
cursor, manda unas pocas posiciones por segundo.

## Límites

| Qué                     | Límite         | Al pasarlo          |
| ----------------------- | -------------- | ------------------- |
| Canales por conexión    | 50             | 303                 |
| Miembros con `presence` | 1000           | 303                 |
| `payload` de un mensaje | 32 KiB         | 116                 |
| `state`                 | 4 KiB          | 116                 |
| Mensajes de la conexión | 200 cada 10 s  | Se cierra el socket |
| Nombre del canal        | 128 caracteres | 112                 |

Los cuatro primeros se cambian en `liveQuery.channels` (`maxChannelsPerConnection`, `maxMembers`, `maxPayloadBytes` y
`maxStateBytes`); el mensaje entero no puede pasar de 64 KiB. El de mensajes cuenta todo lo que manda la conexión,
suscripciones incluidas.

## Lo que no he comprobado

- El retraso y la memoria con miles de personas en un canal. Está probado con pocos clientes, en una réplica y en dos.

## Relacionado

- [LiveQuery](./08-livequery.md): los cambios de los objetos guardados.
- [Medios en tiempo real](./12-medios-en-tiempo-real.md): audio y vídeo.
- Código: `zenith-backend/src/traits/realtime/channels.ts` y `zenith-backend/src/core/channel-rules.ts`.
