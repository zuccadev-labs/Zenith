# LiveQuery



## `GET /livequery`
**LiveQuery WebSocket (Parse LiveQuery protocol)**

Upgrade to a WebSocket and speak the Parse LiveQuery protocol: connect, subscribe, update, unsubscribe; events create, enter, update, leave, delete. Each event is filtered by the class CLP and the object ACL of the subscriber.

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `appId` | query | string | — |  |

### Respuestas
- **101**: Switching to WebSocket
- **426**: Not a WebSocket upgrade

---
