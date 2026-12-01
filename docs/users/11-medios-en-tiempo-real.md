---
description: "Lo que hay hoy de medios en Zenith: la sala WebRTC del SDK con su señalización, streams HLS, señalización SFrame y claves E2EE."
tipo: explicacion
---

# ¿Qué hay hoy de vídeo, audio y streaming?

La sala WebRTC del SDK de cliente (`ZenithMediaRoom`, `useZenithMedia`) ya tiene servidor: Zenith hace la
señalización por WebSocket en `/media/:roomId` y el audio y el vídeo van directamente entre los navegadores. Además
hay rutas de streams HLS y, con la pieza `e2eeMedia`, claves E2EE y salas SFrame, todas solo para la master key.

## Contexto

Quería que una app pudiera hacer llamadas con el mismo backend que guarda sus datos. La primera parte que funciona es
la sala: varios usuarios con sesión entran en una sala, se ven y se oyen. El servidor solo presenta a unos con otros;
nunca toca los medios.

## Cómo funciona

| Pieza | Qué expone | Acceso |
|---|---|---|
| `mediaStream` (encendida por defecto) | `GET /media/:roomId` (WebSocket de la sala), `POST /streams/:channelId/start`, `POST /streams/:channelId/stop`, `GET /streams/:channelId/manifest.m3u8` | La sala pide una sesión de usuario al entrar; las rutas de streams, `master` |
| `e2eeMedia` (apagada por defecto; `features.e2ee_media`) | `POST /e2ee/keys`, `GET /e2ee/keys/:userId`, `POST /sframe/rooms`, `POST /sframe/rooms/:roomId/join`, `POST /sframe/rooms/:roomId/rotate` | `master`: las rutas no declaran acceso |
| SDK de cliente | `ZenithMediaRoom` y, en React, `useZenithMedia({ roomId, userId, username, mode, audio, video })`. `mode` es `strict_sframe` (cifrado en el cliente) o `hop_by_hop`, que el hook pasa a la sala como `e2eeMode: "off"`: sin cifrado de extremo a extremo. `username` es el nombre que se muestra | Abre `<serverURL en ws>/media/<sala>?appId=…&sessionToken=…` |
| Cloud Code | `Zen.Cloud.beforeWatch` decide quién entra en una sala, `beforePublish` qué ofertas y respuestas pasan, y `onStreamEvent` se entera de lo que ocurre | Los tres corren en la sala (ver abajo) |

**La sala, paso a paso:**

1. El cliente abre el WebSocket y manda `{type: "join", sessionToken, username, e2eeMode}`. La sesión puede ir
   también en la URL (así la manda el SDK) o en la cabecera de sesión. Sin una sesión válida el socket se cierra
   (error 355 o 209): el identificador de cada participante es el `objectId` de su usuario, nunca uno que elija el
   cliente.
2. El servidor responde `{type: "joined", participantId, participants}` y avisa a los demás con
   `{type: "peer_joined", participantId, username}`. Ellos mandan su oferta al recién llegado.
3. Cada `{type: "offer" | "answer" | "candidate", target, …}` llega solo a `target`, y solo si está en la misma sala,
   como `{type: "standard_signal", senderId, payload}` (`e2ee_signal` si quien la manda entró con
   `e2eeMode: "strict_sframe"`).
4. Al salir alguien, los demás reciben `{type: "peer_left", participantId}`. Si el mismo usuario entra otra vez (otra
   pestaña, una reconexión), su socket nuevo sustituye al anterior.

**Quién entra en qué sala.** Cualquier usuario con sesión de la app, salvo que Cloud Code diga otra cosa:

```ts
Zen.Cloud.beforeWatch(async (request) => {
  // request.roomId, request.user, request.master. Lanzar un error rechaza la entrada.
  if (!request.master && !(await esMiembro(request.user!.objectId, request.roomId))) {
    throw new Error("No estás invitado a esta sala.");
  }
});
```

Sin ese trigger, el nombre de la sala es lo único que la protege: conviene que sea difícil de adivinar.

**Qué publica cada uno.** En una malla no hay un «stream» que se crea en el servidor: cada oferta y cada respuesta
describe lo que su emisor manda a un participante concreto. Por eso decidí que `beforePublish` corra antes de
reenviar cada `offer` y cada `answer` (los candidatos ICE pasan sin él):

```ts
Zen.Cloud.beforePublish(async (request) => {
  // request.roomId, request.participantId (quien la manda), request.target, request.type ("offer" | "answer"),
  // request.sdp, request.user, request.master.
  if (!(await puedeEmitir(request.user!.objectId, request.roomId))) {
    throw new Error("En esta sala solo escuchas."); // no se reenvía; el emisor recibe {type: "error", code: 355}
  }
  // Cambiar request.sdp cambia lo que recibe el destino (por ejemplo, para limitar el ancho de banda).
});
```

Un `beforePublish` que lanza descarta esa señal y le manda el error al emisor, cuyo socket sigue abierto.

**Qué pasa en la sala.** `onStreamEvent` se entera, después, de `join`, `leave` y `publish` (una oferta o respuesta
reenviada):

```ts
Zen.Cloud.onStreamEvent((request) => {
  // request.event, request.roomId, request.participantId, request.participants (miembros después del evento),
  // request.target y request.type en `publish`, request.user, request.master.
  Zen.Logger.info(`${request.event} en ${request.roomId}`, { participants: request.participants });
});
```

Solo observa: no frena el socket, y lo que lance se registra en el log sin cambiar nada.

## Límites

- **Malla, no SFU.** Cada participante se conecta con todos los demás, así que la sala admite 16 como máximo; más
  allá, el ancho de banda de cada navegador no da. No hay un servidor de medios que reenvíe.
- **STUN, sin TURN.** El SDK usa el STUN público de Google. Detrás de algunas redes (NAT simétrico, redes de empresa)
  dos navegadores no llegan a verse sin un servidor TURN, y Zenith no trae uno.
- **Una réplica.** Las salas viven en el proceso: con varias réplicas, dos participantes solo se encuentran si están
  conectados a la misma.
- **Topes por socket:** mensajes de hasta 64 KiB, 200 mensajes cada 10 s, 10 s para mandar `join`, 1000 salas por
  proceso. El servidor hace ping solo y cierra el socket que no contesta en 60 s.
- **`beforePublish` no ve los medios**, solo la descripción de sesión que los anuncia. Dos participantes que se
  pasan la señalización por otro canal no pasan por él.

Lo pendiente está en [Lo que falta](../development/10-lo-que-falta.md). La versión anterior de este documento,
que describía un marco de medios completo, está en el [archivo](./archivo/04-medios-webrtc-original.md).

## Lo que no he comprobado

- Una llamada real entre navegadores contra este servidor: las pruebas comprueban la señalización con WebSockets
  reales, no WebRTC.
- Las rutas de `e2eeMedia` con la pieza encendida.

## Para seguir

- [LiveQuery](./13-livequery.md): cambios de datos en tiempo real, por el mismo tipo de socket.
- [Piezas y motores](./05-piezas-y-motores.md): encender `e2eeMedia`.
