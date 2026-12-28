---
description: "Las llamadas de más de 16 personas pasan por un servidor de medios del cliente, y el primero que se admite es LiveKit."
tipo: adr
estado: aceptada
fecha: 2026-12-25
---

# ADR-026 — Las llamadas grandes pasan por un LiveKit del cliente

## Contexto

En las salas de Zenith cada persona se conecta con todas las demás (una malla), y por eso caben 16. Para más hace falta
un servidor que reciba el audio y el vídeo de cada uno una vez y lo reenvíe: un SFU.

Dos condiciones venían dadas. Zenith ni escribe un SFU ni lo lleva dentro: se conecta al que el cliente opera o
contrata. Y es una pieza apagada por defecto: sin ella, las salas siguen siendo la malla de siempre.

## Decisión

1. **LiveKit primero**, en una pieza `mediaSfu`. `SfuProvider` es la interfaz para conectar otro; probado solo está
   LiveKit.
2. **La sala sigue siendo `/media/:roomId`.** Zenith decide quién entra con las reglas de siempre y solo entonces firma
   un token de un minuto para esa sala, esa conexión y lo que puede enviar. La clave no sale del servidor.
3. **El socket de Zenith manda.** Quien está en LiveKit sin una conexión viva en Zenith, sale. Hace falta porque LiveKit
   renueva por su cuenta el token de quien está dentro y, instalado por ti, no puede revocarlo: quitar a alguien no le
   impide volver con el que tenía.
4. **Moderar pasa por Zenith**, nunca con un permiso de administración en el navegador. Así queda guardado, vale en
   todas las réplicas y sigue valiendo si la persona vuelve.
5. **Los nombres de las salas son un HMAC** de app, cliente y sala con un secreto de la base de datos. Dos clientes, o
   dos Zenith que compartan LiveKit, no coinciden ni se adivinan.
6. **Sin servidor de medios no hay sala.** No se cae a una malla: con 100 personas no funcionaría.
7. **El cifrado de extremo a extremo es el de `livekit-client`**, con una clave que la app da al SDK (2026-12-28; antes se
   rechazaba). La clave no pasa por ninguna ruta: Zenith solo sabe si cada uno dice que cifra. Con eso separa a quien cifra de
   quien no y puede exigirlo en un proyecto o en una sala. Comprobarlo no puede, y la guía lo dice. El SDK no se fía de
   LiveKit: no reproduce una pista que LiveKit anuncie en claro. Un SDK anterior a la 0.11.0 que pide `strict_sframe` se
   sigue rechazando, porque enviaría en claro.
8. **Graba el Egress de LiveKit, en el bucket de los archivos del proyecto** (2026-12-28). Al terminar, el vídeo es un `_File`:
   leerlo, compartirlo y borrarlo ya tenía sus permisos, y no hay un segundo sitio con los suyos. El estado va en
   `_MediaRecording`, y cualquier réplica puede seguirlo; de dos que empiezan a la vez, solo una crea la fila y solo esa llama a
   Egress. Zenith le da a LiveKit las credenciales del bucket, porque Egress no acepta una URL firmada para subir. Por eso no se
   graban las salas del LiveKit propio de un cliente. Una sala cifrada tampoco: el grabador no tiene la clave.
9. **`livekit-client` es una dependencia opcional**, detrás de una entrada propia del SDK. Un `import()` en la entrada
   principal habría roto la compilación con webpack de quien no la tiene instalada.

## Opciones consideradas

Según la documentación oficial o el código de cada proyecto, el 2026-12-25. «No comparado» es lo que no miré porque la
opción ya había quedado fuera por otra razón:

| Opción                  | Licencia               | Token firmado por tu servidor                | Quitar y silenciar por API  | Avisos firmados       | Grabación                   | Cifrado de extremo a extremo |
| ----------------------- | ---------------------- | -------------------------------------------- | --------------------------- | --------------------- | --------------------------- | ---------------------------- |
| **LiveKit** 1.14.1      | Apache-2.0             | Sí, JWT HS256                                | Sí                          | Sí                    | Egress, otro servicio       | Sí, en el cliente            |
| Janus (VideoRoom)       | GPL-3.0                | Sí, propio, y lo comparten los demás plugins | Sí; quitar no impide volver | No, eventos sin firma | `.mjr`, se convierte aparte | Sí, en el cliente            |
| mediasoup               | ISC                    | No hay: lo escribes tú                       | Lo escribes tú              | No                    | No                          | Lo escribes tú               |
| Jitsi                   | Apache-2.0             | Sí, JWT                                      | No comparado                | No comparado          | Jibri                       | No comparado                 |
| Cloudflare Realtime SFU | Solo servicio          | Sin salas ni participantes                   | No                          | No                    | No comparado                | No comparado                 |
| OpenVidu 3.10           | Apache-2.0 (comunidad) | Como LiveKit                                 | Como LiveKit                | Como LiveKit          | Como LiveKit                | Como LiveKit                 |

- **LiveKit** es un contenedor, tiene SDK para navegador, iOS, Android, Flutter, React Native y otros, y todo lo que
  Zenith necesita es HTTP y JSON: el servidor no añade ninguna dependencia.
- **mediasoup** es una librería de Node, no un servidor: usarla era escribir el nuestro.
- **Janus** sirve, pero sin avisos firmados habría que consultarle sin parar.
- **Jitsi** son cuatro contenedores como mínimo y una aplicación entera.
- **Cloudflare** no se puede instalar.
- **OpenVidu** se anuncia compatible con las API de LiveKit, así que debería valer con este mismo proveedor. No lo he
  probado.
- **ion-sfu** no publica versiones desde 2021.

## Consecuencias

- Quien quiera llamadas grandes opera un servidor más, con sus puertos UDP abiertos y su TLS, o lo contrata.
- Cada cliente de un proyecto puede traer el suyo.
- Entre que alguien pierde la sesión o deja de ser miembro y su salida pasan hasta `recheckSeconds` (10 por defecto).
  Quitar, silenciar y cerrar son inmediatos.
- Quien quiera grabar opera también Egress y un Redis, y tiene sus archivos en un bucket.
- `beforePublish` corre una vez, al entrar, y no por cada oferta: no hay ofertas que ver.

## Lo que no he comprobado

Está en la [guía](../../users/12-medios-en-tiempo-real.md#límites): redes distintas, TURN tras un NAT real, móviles,
Safari y Firefox. Tampoco LiveKit Cloud, varios nodos de LiveKit ni OpenVidu.

## Referencias

- [LiveKit](https://docs.livekit.io): tokens, RoomService, webhooks, Egress y cifrado
- [Janus, plugin VideoRoom](https://github.com/meetecho/janus-gateway/blob/master/src/plugins/janus_videoroom.c), [mediasoup](https://mediasoup.org),
  [Jitsi](https://jitsi.github.io/handbook/), [Cloudflare Realtime](https://developers.cloudflare.com/realtime/sfu/),
  [OpenVidu](https://openvidu.io/latest/docs/)
- Guía de uso: [Llamadas de más de 16 personas](../../users/12-medios-en-tiempo-real.md#llamadas-de-más-de-16-personas)
