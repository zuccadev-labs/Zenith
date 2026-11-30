# Media



## `GET /media/{roomId}`
**Media room signaling (WebSocket)**

Upgrade to a WebSocket: join with a user session, then offers, answers and ICE candidates are relayed only to their target in the same room. peer_joined and peer_left announce the members.

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `roomId` | path | string | ✅ |  |
| `appId` | query | string | — |  |

### Respuestas
- **101**: Switching to WebSocket
- **400**: Invalid room id
- **426**: Not a WebSocket upgrade

---
