---
description: "Videollamadas con la sala WebRTC del SDK de cliente y su señalización en Zenith, salas SFrame y el directorio de claves públicas E2EE."
tipo: guia
---

# Medios en tiempo real

Con la sala WebRTC del SDK de cliente, varios usuarios con sesión se ven y se oyen. Zenith solo los presenta por un
WebSocket en `/media/:roomId`; el audio y el vídeo van directamente de un navegador a otro. Así caben 16 personas. Para
más, conecta un servidor de medios tuyo: [llamadas de más de 16 personas](#llamadas-de-más-de-16-personas).

## Qué hay

| Pieza                                                    | Qué te da                                                                            | Quién puede usarlo                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `mediaStream` (encendida por defecto)                    | La sala (`GET /media/:roomId`)                                                       | Usuarios con sesión                                    |
| `e2eeMedia` (apagada por defecto; `features.e2ee_media`) | El directorio de claves públicas (`/e2ee/keys`) y las salas SFrame (`/sframe/rooms`) | Las claves, usuarios con sesión; SFrame, la master key |
| `mediaSfu` (apagada por defecto)                         | Las mismas salas, con más gente, por un LiveKit tuyo o de cada cliente               | Usuarios con sesión                                    |
| SDK de cliente                                           | `ZenithMediaRoom` y, en React, `useZenithMedia`                                      | Tu app                                                 |
| Cloud Code                                               | `beforeWatch`, `beforePublish` y `onStreamEvent`                                     | Tu servidor                                            |

Zenith no emite vídeo a un público grande: no recibe el vídeo ni lo reparte por HLS. Para eso usa un servicio de
streaming y guarda en Zenith la dirección de la emisión.

Las rutas de SFrame (un cifrado de extremo a extremo de las tramas de vídeo) son
`POST /sframe/rooms`, `POST /sframe/rooms/:roomId/join` y `POST /sframe/rooms/:roomId/rotate`.

## Entrar en una sala

En React, el hook abre la sala con la sesión del usuario:

```tsx title="SDK"
import { useZenithMedia } from "@zuccadev-labs/zenith-client/react";

const media = useZenithMedia({
  roomId: "standup",
  userId,
  username: "Ana",
  mode: "hop_by_hop",
  audio: true,
  video: true,
});
```

`username` es el nombre que ven los demás. `mode` es `strict_sframe` (cifrado en el cliente) o `hop_by_hop`, sin
cifrado de extremo a extremo; el hook lo pasa a la sala como `e2eeMode: "off"`. Por debajo, el SDK abre
`<serverURL en ws>/media/<sala>?appId=…` y manda la sesión en el primer mensaje, nunca en la dirección.

## El protocolo, paso a paso

Si escribes tu propio cliente, la sala habla este protocolo por el WebSocket:

1. El cliente manda `{type: "join", sessionToken, username, e2eeMode, tenantId}`. La sesión también puede ir en la URL o en
   la cabecera de sesión. Sin una sesión válida, el socket se cierra con el error 355 o 209.
2. El servidor responde `{type: "joined", participantId, participants, iceServers}` y avisa a los demás con
   `{type: "peer_joined", participantId, username}`. Ellos mandan su oferta al recién llegado.
3. Cada `{type: "offer" | "answer" | "candidate", target, …}` llega solo a `target`, si está en la misma sala, como
   `{type: "standard_signal", senderId, payload}` (`e2ee_signal` si quien la manda entró con
   `e2eeMode: "strict_sframe"`). Puedes numerar tus ofertas con `offer`; la respuesta repite el número y así se
   descarta la que contesta a una oferta vieja.
4. Al salir alguien, los demás reciben `{type: "peer_left", participantId}`.

El `participantId` es el `objectId` del usuario, nunca uno que elija el cliente. Si el mismo usuario entra otra vez
(otra pestaña, una reconexión), su socket nuevo sustituye al anterior.

Dos ofertas pueden cruzarse cuando ambos empiezan a la vez. El SDK sigue la «negociación perfecta» de WebRTC: cede
quien tiene el `participantId` menor. Si escribes tu cliente, haz lo mismo. Si aún no habíais acordado nada, cede
con una conexión nueva: Chrome, al deshacer su oferta, puede negarse a hacer otra («codec collision») y su cámara no
llegaría.

## Cuando los navegadores no se ven

Para encontrarse, dos navegadores preguntan su dirección a un servidor STUN. Detrás de algunas redes (de empresa, de
móvil) no basta, y hace falta un servidor TURN que reenvíe el audio y el vídeo. Zenith no trae uno: pones el tuyo,
por ejemplo coturn con `use-auth-secret`, y Zenith da a cada persona una credencial propia que caduca.

```ts
createZenithApp({
  // …
  media: {
    iceServers: [{ urls: "stun:stun.example.com:3478" }],
    turn: {
      urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349?transport=tcp"],
      secret: Deno.env.get("TURN_SECRET")!, // el static-auth-secret de coturn
      ttlSeconds: 43200, // 12 horas; de 5 minutos a 2 días
    },
  },
});
```

Llegan en `iceServers` al entrar y el SDK los usa solo (desde la 0.7.0). Con la opción `iceServers` de
`ZenithMediaRoom` mandan los tuyos. Sin nada configurado, el SDK usa el STUN público de Google.

## Con varias réplicas

Dos personas conectadas a servidores distintos se encuentran en la misma sala. Se activa con la misma opción que
[LiveQuery entre réplicas](./08-livequery.md): `liveQuery.fanout: "mongo"` o `ZENITH_LIVEQUERY_FANOUT=mongo`, que es lo
que se usa en modo producción. No necesita Redis: usa la base de datos de la app.

- **Quién está en cada sala** se guarda en `_MediaRoom`, con el nombre que cada uno dio al entrar. El límite de
  personas cuenta las de todos los servidores.
- **Las señales** (con las direcciones de red de los navegadores) pasan por `_MediaSignal` y se borran a los pocos
  minutos. El audio y el vídeo no pasan por ahí.
- **Si un servidor cae**, sus participantes salen de la sala en un minuto como mucho.

Por la API, esas dos clases solo las lee la master key.

## Quién entra en una sala

Por defecto, cualquier usuario con sesión de la app. Con `beforeWatch` decides tú; lanzar un error rechaza la
entrada:

```ts title="cloud/main.ts"
Zen.Cloud.beforeWatch(async (request) => {
  // request.roomId, request.user, request.master
  if (!request.master && !(await isMember(request.user!.objectId, request.roomId))) {
    throw new Error("You are not invited to this room.");
  }
});
```

:::warning

Sin `beforeWatch`, lo único que protege una sala es su nombre. Usa nombres difíciles de adivinar.

:::

### En un proyecto con clientes

Con la pieza `multiTenant`, cada cliente tiene sus salas: `soporte` de un cliente y `soporte` de otro son dos salas, y la
de quien entra sin cliente es otra. El SDK manda el cliente activo (`Zenith.tenantId`, o la opción `tenantId` de la sala).

- **Quién entra:** los miembros de ese cliente, mientras esté activo. A los demás, la sala les responde el error 119 y se
  cierra. Un `tenantId` que no lo es da un 142.
- **Tu código:** `beforeWatch`, `beforePublish` y `onStreamEvent` reciben `tenantId`, ya comprobado. Sin él, la sala no es de
  ningún cliente: recházala en `beforeWatch` si tu app no las usa.

### Quién sale durante la llamada

Cada 10 segundos, Zenith vuelve a mirar a cada persona de la sala. Su socket se cierra, y los demás reciben `peer_left`, si:

| Qué pasó                                                              | Código de cierre |
| --------------------------------------------------------------------- | ---------------- |
| Su sesión terminó: la cerró, caducó o se la quitaste                  | 4001             |
| Ya no es miembro del cliente de la sala, o el cliente está suspendido | 4003             |

Otra réplica puede tardar hasta 30 segundos más en ver que un cliente está suspendido. El SDK no vuelve a entrar solo: avisa con
`onSignalData({ type: "closed", code, reason })`. Si la base de datos o engine-auth no contestan, nadie sale: se mira otra vez
a los 10 segundos.

Medido en un PC, con un solo Zenith, engine-auth y MongoDB: con 1.000 personas en 80 salas, mirar a todas tarda entre 4 y 5
segundos y son 4 consultas a MongoDB por persona, unas 400 por segundo. A engine-auth solo se le pregunta al renovar un token. Con
más de unas 2.000 personas por réplica la ronda tarda más que el intervalo, y la siguiente espera a que acabe.

Una [sesión por cookie](./04-usuarios-y-sesiones.md) sigue aunque su token cambie. Quien entró con un token de acceso de
engine-auth, que no tiene sesión en Zenith, sale cuando caduca; el SDK manda el nuevo cuando se lo das, y tu cliente puede hacerlo
con `{type: "session", sessionToken}`.

## Qué publica cada uno

En una malla, cada oferta y cada respuesta describe lo que su emisor manda a un participante concreto.
`beforePublish` corre antes de reenviar cada `offer` y cada `answer` (los candidatos ICE pasan sin él):

```ts title="cloud/main.ts"
Zen.Cloud.beforePublish(async (request) => {
  // request.roomId, request.participantId (quien la manda), request.target, request.type ("offer" | "answer"),
  // request.sdp, request.user, request.master
  if (!(await canSpeak(request.user!.objectId, request.roomId))) {
    throw new Error("You can only listen in this room.");
  }
  // Cambiar request.sdp cambia lo que recibe el destino (por ejemplo, para limitar el ancho de banda).
});
```

Si lanza, esa señal no se reenvía y el emisor recibe `{type: "error", code: 355}`; su socket sigue abierto.

## Llamadas de más de 16 personas

En una malla cada persona envía su vídeo una vez por cada una de las demás, y con mucha gente ninguna conexión
aguanta. Un servidor de medios (SFU) lo recibe una vez y lo reenvía. Zenith no trae uno: se conecta a un
[LiveKit](https://docs.livekit.io) que instalas o contratas
([por qué LiveKit](../investigations/adr/26-large-calls-livekit.md)).

La app no cambia: `ZenithMediaRoom` y `useZenithMedia` entran igual y reciben los mismos avisos. Quién entra lo sigue
decidiendo Zenith, y solo entonces firma un token de un minuto para esa sala y esa persona.

### Conectar LiveKit

Tres cosas en la configuración de LiveKit: tu clave, que las salas solo las abra Zenith, y a dónde manda sus avisos.

```yaml title="livekit.yaml"
port: 7880
rtc: { tcp_port: 7881, port_range_start: 50000, port_range_end: 60000, use_external_ip: true }
room:
  auto_create: false # sin esto, un token ya usado podría volver a abrir una sala cerrada
keys:
  miclave: "<secreto de 32 caracteres o más>"
webhook:
  api_key: miclave
  urls: ["https://zenith.example.com/sfu/webhook?appId=miapp"]
```

Y en Zenith, la dirección en la configuración y el secreto en el entorno, en `ZENITH_SFU_SECRET`:

```ts
createZenithApp({
  // …
  features: { mediaSfu: true },
  sfu: {
    server: {
      type: "livekit",
      url: "wss://livekit.example.com", // a donde van los navegadores
      apiUrl: "https://livekit.example.com", // a donde llama Zenith; sin ella, la misma
      apiKey: "miclave",
    },
    maxParticipants: 100, // por sala; de 2 a 1000
    recheckSeconds: 10, // cada cuánto se vuelve a mirar quién puede seguir; de 5 a 60
  },
});
```

Una dirección mal escrita o un secreto que falta detienen el arranque. Si `apiUrl` es interna, ábrela con
[`ZENITH_WEBHOOKS_ALLOW_HOSTS`](./05-seguridad.md); si no, Zenith se niega a llamarla. En producción `url` tiene que ser
`wss:`.

En la app, instala `livekit-client` e importa su entrada una vez. La librería solo se descarga al entrar en una de
estas salas, y quien no la usa no la lleva en su paquete:

```ts title="SDK"
import "@zuccadev-labs/zenith-client/livekit";
```

Con varios servidores de Zenith, activa también lo de [varias réplicas](#con-varias-réplicas): sin eso, quien entra por
uno no figura en la lista de los que entran por otro, y el límite de la sala se cuenta por servidor.

### Qué puede hacer cada uno

`beforeWatch` recibe además `transport: "sfu"` y `permissions`, que puedes cambiar:

```ts title="cloud/main.ts"
Zen.Cloud.beforeWatch(async (request) => {
  if (!request.permissions) return; // una sala en malla
  const role = await roleIn(request.roomId, request.user!.objectId);
  if (!role) throw new Error("You are not invited to this room.");
  request.permissions.publish = role === "audience" ? [] : ["audio", "video"]; // vacío: solo escucha
  request.permissions.moderate = role === "host";
  request.permissions.e2ee = request.roomId.startsWith("private-"); // solo entra quien cifra (más abajo)
});
```

`beforePublish` corre una vez, al entrar, con `type: "media"` y sin `sdp`. Si lanza, la persona entra y solo escucha.

Quien modera lo hace desde el SDK; tu servidor, con `Zen.Media` o con las rutas `/zen/calls/:roomId`
(master key):

| SDK (`ZenithMediaRoom`)                 | Cloud Code                                                              | Qué hace                                                            |
| --------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `removeParticipant(id, segundos?)`      | `Zen.Media.remove({roomId, participantId, forSeconds?})`                | La saca y no la deja volver en 10 minutos, o lo que digas           |
| `muteParticipant(id, {kinds?, muted?})` | `Zen.Media.mute({roomId, participantId, kinds?, muted?})`               | Le quita el micrófono (o `kinds`); solo se lo devuelve quien modera |
| `closeRoom()`                           | `Zen.Media.close({roomId})`                                             | Salen todos; la sala se puede volver a abrir                        |
| `startRecording()`, `stopRecording()`   | `Zen.Media.startRecording({roomId, owner?})`, `stopRecording({roomId})` | [Graba la sala](#grabar-la-llamada)                                 |
|                                         | `Zen.Media.participants({roomId})`                                      | Quién está y qué puede enviar                                       |

Todo eso vale en LiveKit, no solo en Zenith, y en cualquier réplica. También sale de LiveKit quien cierra su sesión o
deja de ser miembro del cliente, en `recheckSeconds` como mucho. Si LiveKit no contesta, Zenith lo reintenta hasta que
la persona esté fuera.

Con [sesiones por cookie](./04-usuarios-y-sesiones.md), el SDK manda a la sala cada token que renueva, y la llamada
sigue.

Con más gente, el SDK pide cada vídeo más pequeño. `setRemoteQuality(id, "high" | "medium" | "low" | "off")` elige el
de una persona: grande el de quien habla, `off` el de quien no se ve en pantalla.

### Cifrar la llamada de extremo a extremo

LiveKit descifra el transporte para reenviar, así que quien opera ese servidor puede ver y oír la llamada. Si la app da una
clave al SDK, cada persona cifra lo que envía antes de que salga del navegador, y ni LiveKit ni Zenith pueden leerlo:

```ts title="SDK"
const room = new ZenithMediaRoom({
  roomId: "private-standup",
  e2ee: {
    key: roomKey, // la misma para todos: un texto largo y al azar, o un ArrayBuffer de 16 bytes al azar o más
    worker: () => new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), { type: "module" }),
  },
});
```

En React, la misma opción `e2ee` va en `useZenithMedia`. El cifrado es el de `livekit-client`: AES-GCM en cada trama, dentro
del worker. Hace falta el SDK 0.11.0.

**La clave la repartes tú.** El SDK no la manda a ninguna ruta y Zenith no la guarda. Si se la das a los participantes desde
Cloud Code o en un objeto de tu base de datos, tu servidor la conoce y el cifrado solo te protege de LiveKit. Para que tampoco
la vea tu servidor, mándala cifrada a cada dispositivo con [las claves públicas E2EE](#claves-públicas-e2ee), o ponla en el
fragmento (`#…`) del enlace de invitación.

**Para exigirlo:** `sfu.requireE2ee: true` en todas las salas, o `permissions.e2ee` en `beforeWatch`, sala por sala.

| Qué pasa                                                           | Resultado                                             |
| ------------------------------------------------------------------ | ----------------------------------------------------- |
| Alguien entra sin clave en una sala que la exige                   | `join()` falla con el código 355                      |
| Alguien entra sin clave donde los demás cifran, o al revés         | `join()` falla con el código 355: no se mezclan       |
| Alguien trae otra clave                                            | Entra, pero no ve ni oye a nadie, y nadie a él        |
| Llega algo que no se puede descifrar                               | `onSignalData({ type: "e2ee_error", participantId })` |
| Alguien pide cifrar y la sala es en malla, o su navegador no puede | `join()` falla: nunca se envía en claro               |

Si no exiges el cifrado, decide el primero que entra. Exígelo en las salas que lo necesiten.

:::caution

- **Zenith no puede comprobar que alguien cifra.** Rechaza a quien no dice que lo hace. Un cliente modificado puede decirlo y
  enviar en claro lo suyo: el SDK de los demás no lo reproduce, pero LiveKit sí lo vería. Lo que envían los demás sigue cifrado.
- **Zenith y LiveKit siguen viendo** quién está en cada sala, cuándo, y cuánto audio y vídeo envía.
- **La clave no cambia durante la llamada.** Quien sale de la sala deja de recibir, pero conserva la clave: usa una nueva para
  cada llamada.
- **La app que sirve la página puede leer la clave.** Este cifrado protege del servidor de medios, no de un código cambiado.

:::

### Grabar la llamada

Graba LiveKit, con su servicio [Egress](https://github.com/livekit/egress): un vídeo MP4 con todos en una
cuadrícula. Zenith decide quién graba, avisa a los demás y guarda el resultado como un archivo más. Está apagado. Necesitas:

1. **Egress en marcha**, con la misma clave y el mismo Redis que LiveKit (`redis:` en los dos). Cada grabación abre un Chrome:
   Egress aparta para ella 3 núcleos, salvo que cambies su `cpu_cost`.
2. **Los archivos del proyecto en un bucket** ([`files.s3`](./06-archivos.md#en-un-bucket-s3)). Ahí va la grabación. Egress
   tiene que llegar a ese mismo `endpoint`.
3. **`sfu.recording: true`** en la configuración, y los avisos de LiveKit llegando a `/sfu/webhook`.

```ts title="SDK"
const room = new ZenithMediaRoom({
  roomId: "standup",
  onRecording: (active) => showRecordingNotice(active), // a todos los de la sala
});
await room.join();
if (room.isRecording && !(await askConsent())) room.leave(); // se sabe antes de enviar nada
else await room.publishLocalStream(true, true);

const { file } = await room.startRecording(); // solo quien modera esta sala
await room.stopRecording();
```

**Quién puede:** quien modera esa sala (`permissions.moderate`) y tu servidor, con `Zen.Media` o con
`POST` y `DELETE /zen/calls/:roomId/recording`. `GET /zen/calls/:roomId/recordings` las lista.

**El archivo** está listo un rato después de parar: lo que tarde en subirse. Desde entonces es
[un archivo como los demás](./06-archivos.md):

- Es de quien empezó a grabar. Lo descarga con `GET /zen/files/<file>/url`, lo comparte cambiando su ACL y lo borra con
  `DELETE /zen/files/<file>`, que también lo quita del bucket. A los demás les responde 404.
- Si empieza tu servidor, ponle dueño con `owner`; sin él, solo lo lee la master key.
- `beforeSaveFile` y `afterSaveFile` corren al guardarlo, con `roomId` y `recordingId` en `file.metadata`: ahí te enteras de que
  está listo. `files.maxBytes` no se le aplica.

| Qué pasa                                                        | Resultado                                                                      |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Se pide grabar dos veces, incluso en dos réplicas               | Una sola grabación; la segunda respuesta es la primera                         |
| Se cierra la sala, o se va el último                            | La grabación termina y se guarda; al irse el último, en `recheckSeconds`       |
| Se reinicia Zenith                                              | La grabación sigue, y cualquier réplica la termina                             |
| La sala está [cifrada](#cifrar-la-llamada-de-extremo-a-extremo) | Error 119: solo se grabaría ruido. Tampoco se entra cifrando mientras se graba |
| No hay Egress, o no contesta                                    | Error 100, en 30 segundos como mucho. No queda nada a medias                   |
| No hay `files.s3`, o `sfu.recording` está apagado               | Error 109                                                                      |
| Egress falla a mitad                                            | `status: "failed"` con su motivo en la lista, durante un día, y sin archivo    |

:::caution

- **LiveKit y Egress reciben las credenciales del bucket** en cada grabación. Por eso no se graban las salas del LiveKit propio
  de un cliente (error 119).
- **Las credenciales temporales** (el rol de una máquina en AWS) tienen que seguir valiendo cuando la llamada acaba: Egress
  sube el vídeo al final.
- **Avisar no es pedir permiso.** El SDK dice que se está grabando; el consentimiento que pida la ley es cosa de tu app. Quien
  use un SDK anterior a la 0.11.0 no recibe el aviso.
- **Otro modo de grabar:** si usas Egress por tu cuenta, Zenith no lo echa de la sala y el SDK también avisa.

:::

### Las salas de cada cliente

En un proyecto con clientes (`multiTenant`), el SDK manda el cliente activo al entrar (`Zenith.tenantId`, o la opción
`tenantId`). Funciona como en [las salas en malla](#en-un-proyecto-con-clientes); en LiveKit, además, los nombres de las salas son
imposibles de adivinar, y quien [sale de la sala](#quién-sale-durante-la-llamada) sale también del servidor de medios.

Un cliente puede traer su propio LiveKit, con una key suya con el scope `tenant:admin`:

```bash
curl -X PUT https://zenith.example.com/t/acme/media-server \
  -H "X-Parse-Application-Id: miapp" -H "Authorization: Bearer $KEY_DE_ACME" -H "Content-Type: application/json" \
  -d '{"url":"wss://livekit.acme.example","apiKey":"suclave","apiSecret":"…"}'
```

Zenith comprueba que contesta y que acepta la clave, y guarda el secreto cifrado con `ZENITH_SFU_SECRETS_KEY` (32
caracteres o más, obligatoria para esto). Ninguna ruta lo devuelve. Los avisos de ese LiveKit van a
`/t/acme/sfu/webhook?appId=miapp`. Desde entonces sus salas usan solo el suyo: si se cae, no pasan al del proyecto.

### Cuando algo falla

- **LiveKit no contesta:** `join()` falla con el código 100 y «The media server is not available». Nunca se pasa a la
  malla.
- **Se pidió cifrado con `e2eeMode: "strict_sframe"` y sin clave:** la entrada se rechaza con el código 355. En estas salas
  se cifra [con la opción `e2ee`](#cifrar-la-llamada-de-extremo-a-extremo).
- **La sala terminó para ti:** el SDK llama a `onSignalData` con `{type: "closed", code, reason}` y no vuelve solo. 4001
  es una sesión que acabó; 4002, otra pestaña; 4003, te sacaron; 4006, se cerró la sala.

### Cuánto ha durado

Con la pieza `metering`, los avisos de LiveKit cuentan los segundos que cada persona estuvo conectada, una sola vez:
operación `media:seconds`, en `units` de `GET /metering/usage` y en la última columna del CSV. No son peticiones, así
que no entran en `billable`.

### Lo que cuesta

Una medida de **una sola máquina** (8 núcleos, con otros programas en marcha), el 2026-12-25: 18 personas en una sala,
17 enviando voz y vídeo de 160×120 a 5 imágenes por segundo, durante 20 segundos.

| Quién                               | CPU                  | Memoria     | Red                                       |
| ----------------------------------- | -------------------- | ----------- | ----------------------------------------- |
| LiveKit 1.14.1                      | medio núcleo         | unos 340 MB | unos 32 Mbit/s de salida entre los 18     |
| Los dos servidores de Zenith juntos | menos de 0,1 núcleos | unos 200 MB | solo avisos: el audio y el vídeo no pasan |
| Cada persona, en Chrome             | un cuarto de núcleo  | unos 150 MB | 1,8 Mbit/s de bajada; envía una sola vez  |

Con vídeo de tamaño normal cada persona recibe mucho más. Para dimensionar LiveKit, mide con el tuyo.

## Enterarte de lo que pasa

`onStreamEvent` recibe, después del hecho, cada `join`, `leave` y `publish` (una oferta o respuesta reenviada):

```ts title="cloud/main.ts"
Zen.Cloud.onStreamEvent((request) => {
  // request.event, request.roomId, request.participantId, request.participants (miembros después del evento),
  // request.target y request.type en `publish`, request.user, request.master
  Zen.Logger.info(`${request.event} in ${request.roomId}`, { participants: request.participants });
});
```

Solo observa: no frena el socket, y lo que lanza se registra en el log sin cambiar nada.

## Claves públicas E2EE

`/e2ee/keys` es un directorio de claves públicas para cifrado de extremo a extremo (E2EE): cada dispositivo genera
su par de claves, sube solo la pública y los demás la leen para cifrarle. El servidor nunca ve una clave privada.

```ts title="SDK"
const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
await fetch(`${serverURL}/e2ee/keys`, {
  method: "POST",
  headers: { "X-Parse-Application-Id": "miapp", "X-Parse-Session-Token": token, "Content-Type": "application/json" },
  body: JSON.stringify({
    publicKey: btoa(String.fromCharCode(...new Uint8Array(spki))), // o la JWK pública
    algorithm: "ECDH-P256",
    deviceId: "web",
  }),
});
```

| Ruta                       | Quién                                                     | Qué hace                                               |
| -------------------------- | --------------------------------------------------------- | ------------------------------------------------------ |
| `POST /e2ee/keys`          | El usuario, para sí mismo; la master key, para cualquiera | Publica la clave de un dispositivo                     |
| `GET /e2ee/keys/:userId`   | Cualquier usuario con sesión                              | Las claves activas de ese usuario, una por dispositivo |
| `DELETE /e2ee/keys/:keyId` | Su dueño o la master key                                  | Revoca una clave; la de otro usuario es un 404         |

Al publicar:

- `publicKey` es SPKI en base64 o una JWK pública. Para los algoritmos post-cuánticos es la clave cruda en base64url
  sin relleno.
- `algorithm` es uno de `ECDH-P256`, `ECDH-P384`, `ECDSA-P256`, `ECDSA-P384`, `X25519`, `Ed25519`, `X-Wing` y
  `MLDSA65-Ed25519`.
- `deviceId` vale `default` si no lo mandas. Una clave nueva para el mismo dispositivo jubila la anterior.
- Hay un máximo de 20 dispositivos con clave activa por usuario.

En la respuesta de `GET`, las claves van en `keys` y `publicKey` es la más reciente. El servidor importa cada clave
clásica con WebCrypto para comprobar que es pública y de ese algoritmo, y la guarda en SPKI; las poscuánticas, más
abajo, se comprueban por su tamaño. Rechaza una JWK con miembros
privados, una clave PKCS#8 y cualquier otro campo del cuerpo, así que una clave privada no se guarda ni por descuido.

El SDK de cliente lo hace por ti con `ZenithE2EE`: genera el par con la privada no extraíble, sube la pública,
guarda la privada en IndexedDB cuando el navegador lo tiene, lee las claves de otros, rota y revoca.
`ZenithE2EE.deriveSharedKey` saca una clave AES-GCM compartida con ECDH o X25519 y HKDF-SHA-256. Los detalles están
en el README del SDK.

### Claves post-cuánticas

ECDH y X25519 no resisten a un ordenador cuántico: quien guarde hoy lo cifrado podrá descifrarlo cuando exista uno.
Para eso el directorio acepta dos algoritmos post-cuánticos, que llegan de las features `kem` y `sign` de syncbin:

| `algorithm`       | Para qué                                                              | Clave pública |
| ----------------- | --------------------------------------------------------------------- | ------------- |
| `X-Wing`          | Acordar la clave: X25519 y ML-KEM-768 (draft-connolly-cfrg-xwing-kem) | 1216 bytes    |
| `MLDSA65-Ed25519` | Firmar: ML-DSA-65 y Ed25519 compuestos (RFC 10073)                    | 1984 bytes    |

WebCrypto no tiene ninguno de los dos, así que el servidor no puede importarlos. Comprueba que la clave es base64url
sin relleno y que mide exactamente esos bytes, y la guarda tal cual. Como con las demás, nunca recibe la parte
privada.

Para cifrar mensajes con `X-Wing`, el SDK trae `ZenithPostQuantumE2EE`. Necesita `syncbin-kem`, que está en JSR:

```sh
echo '@jsr:registry=https://npm.jsr.io' >> .npmrc
npm install @jsr/zuccadev-labs__syncbin-kem
```

```ts title="SDK"
import { ZenithPostQuantumE2EE } from "@zuccadev-labs/zenith-client/pq/e2ee";

const e2ee = new ZenithPostQuantumE2EE();
await e2ee.ensureDeviceKey(); // crea y publica la clave de este dispositivo la primera vez

// Un mensaje por cada dispositivo de Luis. Es JSON: guárdalo o mándalo como quieras.
const mensajes = [];
for (const clave of await e2ee.getPeerKeys(luisId)) mensajes.push(await e2ee.encrypt(clave, "hola"));

// En un dispositivo de Luis, con el mensaje que le toca (su `to` es el `kid` de la clave de ese dispositivo).
const texto = new TextDecoder().decode(await e2ee.decrypt(mensaje));
```

- La clave va con un dispositivo propio, `default.xwing`, para no jubilar la clásica. Cuenta entre los 20.
- La privada se guarda en IndexedDB, cifrada con una clave AES-GCM de WebCrypto que no se puede extraer.
- `createDeviceKey()` la cambia. La anterior se queda en el dispositivo para leer lo que ya le mandaron, hasta que
  llames a `forgetKey(kid)`. `revokeDeviceKey()` la retira del directorio.
- Si se borran los datos del navegador, se pierde la privada y lo cifrado para ella ya no se puede leer.
- La página necesita `'wasm-unsafe-eval'` en el `script-src` de su CSP.

:::caution

- **No dice quién mandó el mensaje.** Cualquiera puede cifrar para una clave pública, y `from` es lo que dice quien
  envía.
- **El directorio es del servidor.** Para estar seguro de quién es una clave, compara su `kid` con esa persona por otro
  medio.
- **Quien consiga la clave privada de un dispositivo lee todo lo que se le mandó.**
- `syncbin-kem` sigue un borrador (draft-connolly-cfrg-xwing-kem-11) y no ha pasado una auditoría externa. Está
  probado en Chrome, Firefox y WebKit (el motor de Safari, en Linux); en un Safari de Apple no.

:::

Con otra implementación, `ZenithE2EE.publishPostQuantumKey({publicKey, algorithm, deviceId})` publica una clave cruda y
`getPeerPostQuantumKeys(userId, algorithm?)` devuelve las de otro usuario. `getPeerKeys` de `ZenithE2EE` solo devuelve
las que importa WebCrypto.

El cifrado de los datos sigue siendo AES-GCM de 256 bits, que ya resiste: lo que cambia es cómo se acuerda la clave.
Ese cifrado ocurre en el navegador. Si lo hiciera el servidor, vería los datos en claro.

:::note

`ZenithE2EE` no está conectado a `ZenithMediaRoom`. En una sala con servidor de medios, la clave
[se la das tú](#cifrar-la-llamada-de-extremo-a-extremo). En malla, el SDK no cifra las tramas: solo hay el cifrado del propio
WebRTC, de un navegador a otro.

:::

## Límites

- **16 personas por sala en malla.** Para más hace falta [un servidor de medios](#llamadas-de-más-de-16-personas).
- **Con servidor de medios,** `onStreamEvent` avisa de `join` y `leave`, no de `publish`. Se graba la sala entera, en MP4: ni
  una pista suelta, ni solo el sonido, ni en directo hacia otro sitio.
- **Sin servidor TURN propio.** Zenith da credenciales para el tuyo, pero no trae uno
  ([cuando los navegadores no se ven](#cuando-los-navegadores-no-se-ven)).
- **Una réplica, salvo que lo actives.** Sin `liveQuery.fanout: "mongo"`, dos participantes solo se encuentran si están
  en el mismo servidor ([con varias réplicas](#con-varias-réplicas)).
- **Topes por socket:** mensajes de hasta 64 KiB, 200 mensajes cada 10 s, 10 s para mandar `join` y 1000 salas por
  proceso. El servidor hace ping y cierra el socket que no contesta en 60 s.
- **`beforePublish` no ve los medios**, solo la descripción de sesión que los anuncia.

:::caution

He probado llamadas de cuatro personas entre Chrome 159 y Firefox 153, también con Chrome frenado seis veces, con cámara
y micrófono simulados en una sola máquina. También con todo el tráfico
obligado a pasar por coturn 4.19. No he probado Safari, redes distintas ni las salas SFrame.

Las llamadas por LiveKit 1.14.1 las he probado con 18 personas en Chrome, con cámara y micrófono simulados, dos
servidores de Zenith y todo en una máquina, y con 6 en Firefox 162. No las he probado con redes distintas, con TURN tras
un NAT real, en teléfonos ni en Safari, ni contra LiveKit Cloud o con varios nodos de LiveKit.

El cifrado de extremo a extremo lo he probado en Chrome 159: con la misma clave se ven y se oyen, con otra no, y las tramas
que reenvía LiveKit van cifradas. En Safari, en Firefox, en teléfonos y con las librerías nativas de LiveKit, no.

La grabación la he probado con Egress 1.16.0 y RustFS 1.1.0, con llamadas de menos de un minuto. No la he probado con llamadas
largas, con AWS S3, con credenciales temporales ni con varios Egress.

:::

## Relacionado

- [LiveQuery](./08-livequery.md): cambios de datos en tiempo real, por el mismo tipo de socket.
- [Piezas](./10-piezas.md): encender `e2eeMedia`.
- [Lo que falta](../development/10-lo-que-falta.md).
- [La versión original de este documento](./archivo/04-medios-webrtc-original.md), archivada.
- Código: `zenith-backend/src/traits/media/`.
