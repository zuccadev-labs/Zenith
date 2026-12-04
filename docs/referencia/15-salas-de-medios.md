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

| Operación                                               | Ruta                  | Acceso  |
| ------------------------------------------------------- | --------------------- | ------- |
| [Señalización de una sala de medios](#get-media-roomid) | `GET /media/{roomId}` | Pública |

## Señalización de una sala de medios {#get-media-roomid}

`GET /media/{roomId}`

**Acceso:** pública, sin credenciales.

Señalización de una sala de medios (WebSocket)

Pasa a WebSocket: se entra con una sesión de usuario y luego las ofertas, respuestas y candidatos ICE se reenvían solo a su destinatario en la misma sala. peer_joined y peer_left anuncian a los miembros.

**Parámetros**

| Nombre   | En       | Tipo     | Requerido |
| -------- | -------- | -------- | --------- |
| `roomId` | ruta     | `string` | Sí        |
| `appId`  | consulta | `string` | No        |

**Respuestas**

- `101`: Switching to WebSocket.
- `400`: Invalid room id.
- `426`: Not a WebSocket upgrade.
