---
title: "Salas de medios (API)"
sidebar_label: "Salas de medios"
description: "Señalización de salas de medios por WebSocket."
tipo: referencia
sidebar_position: 15
generado: zen generate docs
---

# Salas de medios

Señalización de salas de medios por WebSocket.

| Operación                                 | Ruta                  | Acceso  |
| ----------------------------------------- | --------------------- | ------- |
| [Media room signaling](#get-media-roomid) | `GET /media/{roomId}` | Pública |

## Media room signaling {#get-media-roomid}

`GET /media/{roomId}`

**Acceso:** pública, sin credenciales.

Media room signaling (WebSocket)

Upgrade to a WebSocket: join with a user session, then offers, answers and ICE candidates are relayed only to their target in the same room. peer_joined and peer_left announce the members.

**Parámetros**

| Nombre   | En       | Tipo     | Requerido |
| -------- | -------- | -------- | --------- |
| `roomId` | ruta     | `string` | Sí        |
| `appId`  | consulta | `string` | No        |

**Respuestas**

- `101`: Switching to WebSocket.
- `400`: Invalid room id.
- `426`: Not a WebSocket upgrade.
