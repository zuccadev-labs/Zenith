---
description: "LiveQuery en Zenith: suscribirse a una consulta por WebSocket y recibir los cambios, filtrados por ACL y CLP."
tipo: guia
---

# LiveQuery

Con LiveQuery tu app se suscribe a una consulta y el servidor le avisa en cuanto un objeto entra, cambia o sale de
ella, sin preguntar cada pocos segundos. Habla el protocolo de LiveQuery de Parse por un WebSocket en `/livequery`,
así que sirven el SDK de Zenith y los de Parse.

## Suscribirse

Con la sesión iniciada, el SDK abre el socket y manda la sesión al conectar y en cada suscripción.

```ts title="SDK"
import { LiveQueryClient, Zenith, ZenithQuery } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "miapp", serverURL: "http://localhost:1409" });
// después de ZenithUser.logIn(…)

const sub = LiveQueryClient.subscribe(new ZenithQuery("Todo").equalTo("done", false));
sub.on("create", (todo) => console.log("nueva", todo.get("title")));
sub.on("update", (todo) => console.log("cambió", todo.id));
sub.on("leave", (todo) => console.log("ya no está pendiente", todo.id));
sub.on("error", (code, error) => console.error(code, error));
```

| Evento   | Cuándo                                               |
| -------- | ---------------------------------------------------- |
| `create` | Se crea un objeto que cumple la consulta             |
| `enter`  | Un objeto que no la cumplía pasa a cumplirla         |
| `update` | Un objeto que la cumple cambia y la sigue cumpliendo |
| `leave`  | Un objeto que la cumplía deja de cumplirla           |
| `delete` | Se borra un objeto que la cumplía                    |

En el ejemplo, marcar una tarea como hecha llega como `leave`.

### Con el SDK de Parse para JS

El SDK de Parse abre el socket en la dirección que le des, sin cabeceras, así que el App ID va en la dirección:

```ts title="SDK de Parse"
Parse.liveQueryServerURL = "wss://api.ejemplo.com/livequery?appId=miapp";

const sub = await new Parse.Query("Todo").equalTo("done", false).subscribe(sessionToken);
sub.on("leave", (todo) => console.log("ya no está pendiente", todo.id));
```

Los cinco eventos llegan igual que con el SDK de Zenith (probado con `parse` 8.7.0).

## Quién ve qué

LiveQuery nunca enseña algo que `GET /classes` no enseñaría al mismo usuario. Cada evento se comprueba, para cada
suscriptor, contra el CLP de la clase y el ACL del objeto.

- Un archivo llega con su `url` firmada solo a quien puede leerlo; los demás reciben su nombre.
- Con `engineAuth.mfa`, una sesión a la que le falta el segundo factor no conecta (209).
- Hace falta una sesión de usuario: sin ella, `connect` funciona, pero `subscribe` responde 209.
- La clase tiene que existir en el esquema y su CLP permitir `find`; si no, 119.
- Una sesión limitada a una micro-app (el traspaso con `app`) solo se suscribe a las clases que su app declara en
  `classes`; otra clase responde 119
  ([LiveQuery con una sesión limitada](./04-usuarios-y-sesiones.md#livequery-con-una-sesión-limitada)).
- Las clases que empiezan por `_` son de la master key, que va en las cabeceras de la petición del WebSocket y solo
  vale desde localhost.
- `where` admite los mismos operadores que en [Consultas](./03-consultas.md), también los geográficos, menos `$text` (102).
- `$regex` solo admite texto literal, con `^` al principio o `$` al final si quieres: lo que generan
  `startsWith`, `endsWith` y `contains` de los SDK. `$options` solo puede ser `i`. Una expresión con clases,
  cuantificadores o grupos se rechaza al suscribirse (102), porque el servidor la evaluaría con cada escritura. Un
  campo de más de 1000 caracteres no coincide nunca. `matches()` con una expresión regular de verdad sigue
  funcionando en `find`, que la resuelve la base de datos.
- Una API key se suscribe sin sesión si tiene los scopes `data:subscribe` y `data:read` (`data:*` y `*` los cubren;
  uno solo no basta). Va en las cabeceras de la petición del WebSocket (`Authorization: Bearer sk_…`), así que sirve a
  un agente o a un servidor, no a un navegador. Ve lo que `/classes` enseña a una key: objetos sin ACL, o cuyo ACL da
  `*` o su cliente (`tenant:<id>`). Sin esos scopes, `subscribe` responde 119. Una key revocada o caducada cierra su socket en la
  siguiente comprobación (código 4001), como una sesión que termina. Una key con el scope `*` cuenta como master.
- Una sesión mandada junto a una API key (en `connect` o en `subscribe`) no salta los scopes de la key, igual que en
  REST: la key sigue necesitando `data:subscribe` y `data:read`, o `subscribe` responde 119. Una clave de dispositivo
  (`dk_…`) nunca lleva la sesión de una persona: `connect` con `sessionToken` responde 119 y cierra el socket (4003).
  Una key de un cliente tampoco abre otro cliente, con sesión o sin ella (119).

### Clientes

Con la pieza `multiTenant`, una conexión pertenece a un cliente:

- El de la petición del WebSocket: el de su API key, o el de `Zen-Tenant-Id` (miembro comprobado, o master).
- O el que nombra `connect` con `tenantId` (`{op: "connect", sessionToken, tenantId: "acme"}`), que es lo que puede
  mandar un navegador. El SDK de Zenith manda el de `Zenith.setTenant` o `initialize({ tenantId })`. El usuario tiene que ser miembro, la key tiene que ser de ese cliente y el cliente tiene que
  existir y no estar suspendido; si no, `error` (119, o 101 si no existe) y el socket se cierra con 4003.

En una clase declarada del cliente (`Zen.Cloud.defineSchema("Plan", {…}, { tenantScoped: true })`), un objeto llega
solo a las conexiones de su `tenantId`. Una conexión sin cliente no recibe ninguno, y un objeto sin `tenantId` solo lo
ve la master key. La master key lo ve todo si no eligió cliente, y solo el suyo si lo eligió. En cualquier otra clase, `tenantId` es un campo más y solo
filtra el ACL, como antes de los clientes. En una conexión de un cliente, el suscriptor tiene también las entradas
`tenant:<id>` de ese cliente ([Seguridad](./05-seguridad.md#los-miembros-de-un-cliente-tenant)), y otra sesión que se
suscribe en ella tiene que ser miembro también. Un objeto que pasa a otro cliente sale con `leave`, sin sus campos
nuevos.

Al quitar un miembro (`DELETE /t/<id>/members/<userId>` o `/tenants/<id>/members/<userId>`), sus sockets en ese
cliente se cierran al momento con el error 119 (código 4003), y sus suscripciones en conexiones de otros se borran.
El aviso pasa por el reparto entre réplicas; sin reparto, las demás réplicas lo notan en la siguiente comprobación de
sesiones (cada 5 minutos). En esa comprobación, un cliente suspendido o borrado cierra también sus sockets (4003),
los de sus keys incluidos. Sin la pieza `multiTenant`, `tenantId` es un campo más y `connect` no puede nombrar un
cliente.

**El operador.** Un `superadmin` (de `_Role`) que no es miembro puede mirar un cliente si lo pide: `connect` con
`tenantId` y `actAsOperator: true`, o la cabecera `Zen-Act-As-Operator: 1` en la petición del WebSocket. Cada intento
deja una línea `tenant.act_as_operator` con `url.path: /livequery` y la IP del cliente (`client.ip`). Ve los objetos de ese cliente que su ACL le
deja, sin las entradas `tenant:<id>`, y si deja de ser `superadmin` su socket se cierra en la siguiente comprobación.

**Cierres que no se reintentan.** 4001 (sesión terminada o key revocada) y 4003 (no puede estar en ese cliente) son
definitivos: el SDK de Zenith no reconecta solo después de ellos, porque las mismas credenciales serían rechazadas
otra vez. La siguiente `subscribe()` abre un socket nuevo.

`original`, el objeto antes del cambio, solo llega si el suscriptor podía leerlo. Con `keys`, el objeto llega solo con
esos campos, más `objectId`, `createdAt` y `updatedAt`.

Con `watch` (`query.watch("likes")` en el SDK de Parse) solo llegan los cambios que tocan alguno de esos campos, y las altas que
traen alguno. `enter`, `leave` y `delete` llegan siempre. Un campo que la clase te oculta nunca avisa de que ha cambiado.

## El protocolo

Si no usas el SDK, estos son los mensajes:

| Paso                | El cliente manda                                                                      | El servidor responde                                 |
| ------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Conectar            | `{op: "connect", applicationId, sessionToken, tenantId?, actAsOperator?}`             | `{op: "connected", clientId}`                        |
| Suscribirse         | `{op: "subscribe", requestId, query: {className, where, keys, watch}, sessionToken?}` | `{op: "subscribed", requestId}` o `{op: "error", …}` |
| Cambiar la consulta | `{op: "update", requestId, query}`                                                    | `{op: "subscribed", requestId}`                      |
| Dejarlo             | `{op: "unsubscribe", requestId}`                                                      | `{op: "unsubscribed", requestId}`                    |
| Eventos             |                                                                                       | `{op, clientId, requestId, object, original?}`       |

Un `sessionToken` que no vale al conectar cierra el socket con el error 209.

## Cloud Code en LiveQuery

| Trigger               | Qué puede hacer                                                              |
| --------------------- | ---------------------------------------------------------------------------- |
| `beforeConnect`       | Rechazar la conexión                                                         |
| `beforeSubscribe`     | Rechazar la suscripción o cambiar `request.query` (por clase)                |
| `afterLiveQueryEvent` | No mandar un evento (`request.sendEvent = false`) o cambiar `request.object` |
| `onLiveQueryEvent`    | Observar el servidor: conexiones, suscripciones y errores                    |

La consulta que devuelve `beforeSubscribe` pasa otra vez por las comprobaciones de `where`.

```ts
Zen.Cloud.onLiveQueryEvent(({ event, clients, subscriptions }) => {
  Zen.Logger.info(`livequery ${event}`, { clients, subscriptions });
});
```

`onLiveQueryEvent` recibe `ws_connect`, `ws_disconnect`, `connect`, `subscribe` (también al cambiar una suscripción),
`unsubscribe`, `connect_error` y `subscribe_error`, con `clients` y `subscriptions` de este proceso, `clientId`,
`sessionToken`, `useMasterKey`, `installationId`, `user` y, según el evento, `requestId`, `className` o `error`. Solo
observa: no frena el socket y lo que lanza se registra en el log. Para filtrar eventos de objetos, usa
`afterLiveQueryEvent`.

## De dónde salen los eventos

De las escrituras por `/classes`, `/batch` y `Zen.DB` en Cloud Code. Lo que una pieza del motor escribe directamente
en la base no genera eventos.

## Varias réplicas

Cada réplica manda al momento sus propias escrituras a sus sockets. Para que lleguen también a los clientes de las
demás, usa el reparto (_fan-out_) por MongoDB:

```ts
// zen.config.ts
liveQuery: { fanout: "mongo" },
```

| `liveQuery.fanout` | Qué hace                                                             | Por defecto         |
| ------------------ | -------------------------------------------------------------------- | ------------------- |
| `local`            | Nada sale del proceso                                                | Fuera de producción |
| `mongo`            | Cada escritura se apunta en `_LiveQueryEvent` y las réplicas la leen | En producción       |

`ZENITH_LIVEQUERY_FANOUT=local|mongo` manda sobre la configuración. No necesitas Redis ni NATS: el canal es la base de
datos que las réplicas ya comparten.

- `_LiveQueryEvent` es una colección _capped_ (de tamaño fijo) de 64 MiB que cada réplica lee con un cursor
  _tailable_ (que espera documentos nuevos); MongoDB borra sola las entradas más viejas.
- Cada entrada lleva el objeto entero, con sus datos personales (un correo de `_User`, por ejemplo). Por eso solo
  dura minutos: cada réplica borra cada minuto las de más de `liveQuery.eventTtlSeconds` (600 s, 10 minutos, por
  defecto; 30 como mínimo). MongoDB no admite un índice TTL en una colección _capped_, así que el borrado lo hace el
  motor, con un índice en `t`, la fecha de la entrada.
- Cada réplica vuelve a filtrar con el CLP y el ACL de sus suscriptores.
- Cuesta una inserción por escritura en las clases que se escriben, haya o no suscriptores.
- Si ya existe una colección `_LiveQueryEvent` que no es _capped_, el arranque se detiene: bórrala o conviértela
  (`convertToCapped`).

:::note[Diferente de Parse]

Como Parse Server sobre Redis, la entrega es «como mucho una vez»: si el cursor de una réplica se cae y la colección
da la vuelta antes de que vuelva, esos eventos se pierden. Al reconectar relee los últimos 5 segundos, así que los
relojes de las réplicas tienen que coincidir dentro de ese margen (NTP).

:::

## Límites

| Qué                            | Límite                                             |
| ------------------------------ | -------------------------------------------------- |
| Conexiones de un usuario       | 100 por réplica; la siguiente, error 303           |
| Conexiones de una dirección    | 1000 por réplica (429); cada red IPv6 /64 es una   |
| Suscripciones por conexión     | 100                                                |
| Tamaño de un mensaje           | 64 KiB                                             |
| Mensajes                       | 200 cada 10 s                                      |
| Tiempo para mandar `connect`   | 10 s                                               |
| Socket que no contesta al ping | Se cierra a los 60 s                               |
| Comprobación de sesiones       | Cada 5 minutos; una sesión cerrada corta su socket |
| Buscar palabras                | No (`$text`)                                       |

Medido el 2026-12-25 en un PC, con clientes y servidor en la misma máquina, y un solo proceso, con 65 a 85 escrituras por segundo
salvo donde se indica:

| Conexiones | Cada escritura llega a | Retraso (95 %) | Peor caso | Memoria del proceso |
| ---------- | ---------------------- | -------------- | --------- | ------------------- |
| 3000       | 10                     | 9 ms           | 12 ms     | 380 MB              |
| 3000       | 3000 (3 por segundo)   | 50 ms          | 57 ms     | 460 MB              |
| 9000       | 10                     | 12 ms          | 15 ms     | 620 MB              |

No se perdió ningún evento. Por internet se suma el retraso de la red.

:::caution

El SDK de Parse para iOS no se ha probado contra este servidor. El de Android, sí, en un emulador.

:::

## Relacionado

- [Canales y presencia](./36-canales-y-presencia.md): mensajes entre clientes que no se guardan, por este mismo socket.
- [Seguridad](./05-seguridad.md): ACL y CLP.
- [Cloud Code](./07-cloud-code.md): los triggers.
- [Medios en tiempo real](./12-medios-en-tiempo-real.md): la sala de vídeo, sobre el mismo tipo de socket.
- Código: `zenith-backend/src/traits/realtime/`.
