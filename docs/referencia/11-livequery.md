---
title: "LiveQuery (API)"
sidebar_label: "LiveQuery"
description: "Suscripciones en tiempo real por WebSocket con el protocolo LiveQuery de Parse."
tipo: referencia
sidebar_position: 11
generado: zen generate docs
---

# LiveQuery

Suscripciones en tiempo real por WebSocket con el protocolo LiveQuery de Parse.

| Operación                             | Ruta             | Acceso  |
| ------------------------------------- | ---------------- | ------- |
| [LiveQuery WebSocket](#get-livequery) | `GET /livequery` | Pública |

## LiveQuery WebSocket {#get-livequery}

`GET /livequery`

**Acceso:** pública, sin credenciales.

LiveQuery WebSocket (Parse LiveQuery protocol)

Upgrade to a WebSocket and speak the Parse LiveQuery protocol: connect, subscribe, update, unsubscribe; events create, enter, update, leave, delete. Each event is filtered by the class CLP and the object ACL of the subscriber.

**Parámetros**

| Nombre  | En       | Tipo     | Requerido |
| ------- | -------- | -------- | --------- |
| `appId` | consulta | `string` | No        |

**Respuestas**

- `101`: Switching to WebSocket.
- `426`: Not a WebSocket upgrade.
