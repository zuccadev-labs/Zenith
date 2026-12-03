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

| Operación                                | Ruta             | Acceso  |
| ---------------------------------------- | ---------------- | ------- |
| [WebSocket de LiveQuery](#get-livequery) | `GET /livequery` | Pública |

## WebSocket de LiveQuery {#get-livequery}

`GET /livequery`

**Acceso:** pública, sin credenciales.

Pasa a WebSocket y habla el protocolo Parse LiveQuery: connect, subscribe, update, unsubscribe; eventos create, enter, update, leave, delete. Cada evento se filtra por la CLP de la clase y la ACL del objeto para el suscriptor.

**Parámetros**

| Nombre  | En       | Tipo     | Requerido |
| ------- | -------- | -------- | --------- |
| `appId` | consulta | `string` | No        |

**Respuestas**

- `101`: Switching to WebSocket.
- `426`: Not a WebSocket upgrade.
