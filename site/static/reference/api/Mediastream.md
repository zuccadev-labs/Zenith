# Mediastream



## `GET /streams/{channelId}/manifest.m3u8`
**Get HLS manifest for a stream**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `channelId` | path | string | ✅ |  |

### Respuestas
- **200**: HLS manifest
- **404**: No active stream on this channel (code 350)

---

## `POST /streams/{channelId}/start`
**Start a live media stream**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `channelId` | path | string | ✅ |  |

### Respuestas
- **201**: Created
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `POST /streams/{channelId}/stop`
**Stop a live media stream**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `channelId` | path | string | ✅ |  |

### Respuestas
- **200**: Stream stopped
- **404**: No active stream on this channel (code 350)

---
