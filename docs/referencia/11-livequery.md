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

| Operación                                                   | Ruta                           | Acceso  |
| ----------------------------------------------------------- | ------------------------------ | ------- |
| [WebSocket de LiveQuery](#get-livequery)                    | `GET /livequery`               | Pública |
| [Manda un mensaje a un canal](#post-zen-channels-broadcast) | `POST /zen/channels/broadcast` | Master  |
| [Lista quién está en un canal](#get-zen-channels-members)   | `GET /zen/channels/members`    | Master  |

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

## Manda un mensaje a un canal {#post-zen-channels-broadcast}

`POST /zen/channels/broadcast`

**Acceso:** master key.

Lo reciben los clientes que están en el canal, en todas las réplicas. No se guarda. Con `tenantId`, el canal es el de ese cliente.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `channel`  | `string` | Sí        |
| `event`    | `string` | Sí        |
| `payload`  |          | No        |
| `tenantId` | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `sent`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/channels/broadcast" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"channel":"<channel>","event":"<event>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista quién está en un canal {#get-zen-channels-members}

`GET /zen/channels/members`

**Acceso:** master key.

**Parámetros**

| Nombre     | En       | Tipo     | Requerido |
| ---------- | -------- | -------- | --------- |
| `channel`  | consulta | `string` | Sí        |
| `tenantId` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].clientId`, `results[].userId`, `results[].joinedAt`, `results[].state`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/channels/members?channel=<channel>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
