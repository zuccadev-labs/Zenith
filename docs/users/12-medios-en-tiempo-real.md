---
description: "Videollamadas con la sala WebRTC del SDK de cliente y su señalización en Zenith, salas SFrame y el directorio de claves públicas E2EE."
tipo: guia
---

# Medios en tiempo real

Con la sala WebRTC del SDK de cliente, varios usuarios con sesión se ven y se oyen. Zenith solo los presenta por un
WebSocket en `/media/:roomId`; el audio y el vídeo van directamente de un navegador a otro.

## Qué hay

| Pieza                                                    | Qué te da                                                                            | Quién puede usarlo                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `mediaStream` (encendida por defecto)                    | La sala (`GET /media/:roomId`)                                                       | Usuarios con sesión                                    |
| `e2eeMedia` (apagada por defecto; `features.e2ee_media`) | El directorio de claves públicas (`/e2ee/keys`) y las salas SFrame (`/sframe/rooms`) | Las claves, usuarios con sesión; SFrame, la master key |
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

1. El cliente manda `{type: "join", sessionToken, username, e2eeMode}`. La sesión también puede ir en la URL o en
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

En el SDK, `publishPostQuantumKey({publicKey, algorithm, deviceId})` publica la clave que generó el WASM del motor, y
`getPeerPostQuantumKeys(userId, algorithm?)` devuelve los bytes de las claves de otro usuario. `getPeerKeys` sigue
devolviendo solo las que importa WebCrypto. El SDK no guarda la semilla privada: se queda en tu
código, y conviene guardarla envuelta con una clave AES-GCM no extraíble de WebCrypto.

El cifrado de los datos sigue siendo AES-GCM de 256 bits, que ya resiste: lo que cambia es cómo se acuerda la clave.
Ese cifrado ocurre en el navegador. Si lo hiciera el servidor, vería los datos en claro.

:::note

`ZenithE2EE` todavía no está conectado a `ZenithMediaRoom`: la sala no cifra tramas hasta que exista la
transformación SFrame del cliente.

:::

## Límites

- **Malla, no SFU.** Cada participante se conecta con todos los demás, así que una sala admite 16 como máximo. No
  hay un servidor de medios que reenvíe.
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

:::

## Relacionado

- [LiveQuery](./08-livequery.md): cambios de datos en tiempo real, por el mismo tipo de socket.
- [Piezas](./10-piezas.md): encender `e2eeMedia`.
- [Lo que falta](../development/10-lo-que-falta.md).
- [La versión original de este documento](./archivo/04-medios-webrtc-original.md), archivada.
- Código: `zenith-backend/src/traits/media/`.
