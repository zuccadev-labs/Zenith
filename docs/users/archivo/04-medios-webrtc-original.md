---
description: "La primera versión de la guía de medios WebRTC: interceptar la señalización en Cloud Code y una sala de vídeo con un SDK de React que no existe."
tipo: guia
estado: histórica
---

# Integración de medios WebRTC y resiliencia

> **Archivado el 2026-11-26.** Usa paquetes (`@zenith/core`, `@zenith/react-sdk`) y una API de medios que no
> existen. Lo vigente: [Medios en tiempo real](../11-medios-en-tiempo-real.md).

Describía la arquitectura, la integración y las prácticas para comunicación en tiempo real (WebRTC) con las Cloud
Functions de Zenith y un SDK de React.

El diseño incluía reconexión con backoff exponencial, gestión del ciclo de vida de los peers y señalización
ciega a través de una Selective Forwarding Unit (SFU), para que el servidor no viera el contenido de los medios
(SFrame estricto).

## 1. Infraestructura en la nube (interceptar en el backend)

El orquestador de medios (`SFrameSignalingTrait`) separa responsabilidades: la señalización WebRTC se resuelve sola,
y los eventos importantes del ciclo de vida suben al motor de Cloud Functions.

Así la lógica de negocio, el control de acceso y la auditoría se escriben sin tocar la capa de transporte en
tiempo real.

### Ejemplo: control de acceso desde Cloud Functions

Para interceptar los eventos de señalización WebRTC y aplicar reglas de negocio (por ejemplo, limitar las salas
premium), se registra un manejador con `ZenithCloud.onStreamEvent`.

```typescript
// zenith-backend/src/cloud/main.ts
import { ZenithCloud } from "@zenith/core";

/**
 * Intercepts WebRTC signaling events before they are broadcasted to the room.
 */
ZenithCloud.onStreamEvent("signal_received", async (request) => {
  const { roomId, senderId, ctx } = request;

  // Retrieve the authenticated user context
  const user = await ctx.user();

  if (!user) {
    throw new Error("Unauthorized: Access denied to media room.");
  }

  // Implement Business Logic: Enforce premium role requirements
  if (roomId.startsWith("premium-") && user.get("role") !== "premium") {
    // Throwing an error aborts the SDP exchange, effectively
    // preventing the WebRTC connection from being established.
    throw new Error("Forbidden: Subscription required for premium rooms.");
  }

  console.log(`[Security Audit] Media signaling authorized for ${user.get("username")} in room ${roomId}`);
});
```

## 2. SDK de cliente (integración en el frontend)

El SDK de React oculta la negociación de `RTCPeerConnection`, la cola de candidatos ICE, el manejo de los tokens
criptográficos y la reconexión del WebSocket.

Basta con llamar al hook `useZenithMedia` y conectar los streams que devuelve al DOM.

### Ejemplo: una sala de vídeo que aguanta cortes de red

```tsx
// frontend/src/components/EnterpriseVideoRoom.tsx
import React, { useEffect } from "react";
import { useZenithMedia, useZenithUser } from "@zenith/react-sdk";

interface VideoRoomProps {
  roomId: string;
}

export const EnterpriseVideoRoom: React.FC<VideoRoomProps> = ({ roomId }) => {
  const { user } = useZenithUser();

  // 1. Initialize the Zenith Media SDK Hook
  const {
    join,
    leave,
    localStream,
    remoteStreams,
    connectionState,
    toggleAudio,
    isAudioEnabled,
  } = useZenithMedia({
    roomId: roomId,
    userId: user?.id,
    username: user?.get("username"),
    mode: "strict_sframe", // Enforces End-to-End Encryption (E2EE)
    audio: true,
    video: true,
  });

  // 2. Automate Room Lifecycle
  useEffect(() => {
    join().catch((err) => console.error("Failed to join room:", err.message));

    // Ensure hardware tracks are released and memory is cleared on unmount
    return () => leave();
  }, [join, leave]);

  // 3. Render the UI Elements
  return (
    <div className="video-room-container">
      <h2>Room: {roomId}</h2>

      {/* Network Resiliency Indicator */}
      {connectionState === "reconnecting" && (
        <div className="alert-warning">
          ⚠️ Network instability detected. Restoring secure connection...
        </div>
      )}

      <div className="video-grid">
        {/* Local Hardware Stream */}
        {localStream && (
          <div className="video-card local-video">
            <video
              autoPlay
              playsInline
              muted // Always mute local video to prevent feedback loops
              ref={(el) => {
                if (el) el.srcObject = localStream;
              }}
            />
            <p>You (Microphone {isAudioEnabled ? "ON" : "OFF"})</p>
          </div>
        )}

        {/* Dynamic Remote Streams Mapping */}
        {remoteStreams.map(([peerId, meta]) => (
          <div key={peerId} className="video-card remote-video">
            <video
              autoPlay
              playsInline
              ref={(el) => {
                if (el) el.srcObject = meta.stream;
              }}
            />
            <p>Participant: {meta.username || peerId}</p>
          </div>
        ))}
      </div>

      {/* Hardware Controls */}
      <div className="controls">
        <button onClick={() => toggleAudio(!isAudioEnabled)}>
          {isAudioEnabled ? "Mute Microphone" : "Unmute Microphone"}
        </button>
        <button onClick={leave}>
          Disconnect
        </button>
      </div>
    </div>
  );
};
```

## Puntos clave de la arquitectura

1. **Liberar el hardware:** `leave()` detiene todas las `MediaStreamTrack`. Así no hay fugas de memoria y el
   indicador del dispositivo (el LED de la webcam) se apaga en el acto, como exige la privacidad del usuario.
2. **Reconexión con backoff exponencial:** si se cae el WebSocket, el SDK reintenta en silencio con backoff
   exponencial (hasta 30 segundos). Mientras tanto, `connectionState` vale `reconnecting` y la interfaz puede
   reaccionar sin que el desarrollador haga nada.
3. **Sin peers fantasma:** cuando un peer se cae y vuelve de golpe, el SDK limpia y sustituye: destruye los
   `RTCPeerConnection` viejos para que no quede una pantalla en negro.
