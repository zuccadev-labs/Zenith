---
description: "Lo que hay hoy de medios en Zenith: streams HLS, señalización SFrame, claves E2EE y la sala WebRTC del SDK, que aún no tiene servidor."
tipo: explicacion
---

# ¿Qué hay hoy de vídeo, audio y streaming?

Hay rutas de streams HLS y, con la pieza `e2eeMedia`, claves E2EE y salas SFrame, todas solo para la master key. La
sala WebRTC del SDK de cliente (`ZenithMediaRoom`, `useZenithMedia`) todavía no tiene servidor que la atienda: hoy no
sirve para construir una videollamada.

## Contexto

Quería que una app pudiera hacer llamadas cifradas de extremo a extremo con el mismo backend que guarda sus datos.
El diseño está a medias: hay piezas en el motor y en el SDK, pero no están conectadas entre sí.

## Cómo funciona

| Pieza | Qué expone | Acceso |
|---|---|---|
| `mediaStream` (encendida por defecto) | `POST /streams/:channelId/start`, `POST /streams/:channelId/stop`, `GET /streams/:channelId/manifest.m3u8` | `master` |
| `e2eeMedia` (apagada por defecto; `features.e2ee_media`) | `POST /e2ee/keys`, `GET /e2ee/keys/:userId`, `POST /sframe/rooms`, `POST /sframe/rooms/:roomId/join`, `POST /sframe/rooms/:roomId/rotate` | `master`: las rutas no declaran acceso |
| SDK de cliente | `ZenithMediaRoom` y, en React, `useZenithMedia({ roomId, userId, username, mode, audio, video })`. `mode` es `strict_sframe` (cifrado en el cliente) o `hop_by_hop`, que el hook pasa a la sala como `e2eeMode: "off"`: sin cifrado de extremo a extremo. `username` es el nombre que se muestra | Abre `<serverURL en ws>/media/<sala>?appId=…` |
| Cloud Code | `Zen.Cloud.onStreamEvent`, `beforePublish`, `beforeWatch` | Se registran, pero no se ejecutan |

## Límites

- **La sala del SDK no conecta.** El servidor de la imagen (`zenith-backend/src/mod.ts`) entrega los WebSocket de
  `/media/` a `engine.handleWebSocket`, y ningún trait lo aporta: la conexión recibe 400 con
  `{"code":107,"error":"WebSocket endpoint not found or disabled."}`. En un proyecto de `zen dev` o `zen compile` la
  petición llega al router HTTP, que no tiene ninguna ruta `/media/`.
- **No hay SFU conectado.** La señalización SFrame existe como rutas, pero no hay un servidor de medios detrás.
- **Los triggers de medios no corren.** `onStreamEvent`, `beforePublish` y `beforeWatch` avisan en el log al
  registrarse.

Todo está anotado en [Lo que falta](../development/10-lo-que-falta.md). La versión anterior de este documento,
que describía un marco de medios completo, está en el [archivo](./archivo/04-medios-webrtc-original.md).

## Lo que no he comprobado

- Las rutas de `e2eeMedia` con la pieza encendida.

## Para seguir

- [Piezas y motores](./05-piezas-y-motores.md): encender `e2eeMedia`.
