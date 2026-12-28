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

| Operación                                                                           | Ruta                                   | Acceso             |
| ----------------------------------------------------------------------------------- | -------------------------------------- | ------------------ |
| [Señalización de una sala de medios](#get-media-roomid)                             | `GET /media/{roomId}`                  | Pública            |
| [Avisos del servidor de medios del proyecto](#post-sfu-webhook)                     | `POST /sfu/webhook`                    | Pública (opcional) |
| [El servidor de medios propio de un cliente](#get-t-tenantid-media-server)          | `GET /t/{tenantId}/media-server`       | Pública (opcional) |
| [Pone el servidor de medios propio de un cliente](#put-t-tenantid-media-server)     | `PUT /t/{tenantId}/media-server`       | Pública (opcional) |
| [Quita el servidor de medios propio de un cliente](#delete-t-tenantid-media-server) | `DELETE /t/{tenantId}/media-server`    | Pública (opcional) |
| [Avisos del servidor de medios propio de un cliente](#post-t-tenantid-sfu-webhook)  | `POST /t/{tenantId}/sfu/webhook`       | Pública (opcional) |
| [Cierra una sala del servidor de medios](#delete-zen-calls-roomid)                  | `DELETE /zen/calls/{roomId}`           | Master (opcional)  |
| [Silencia a una persona, o le devuelve la palabra](#post-zen-calls-roomid-mute)     | `POST /zen/calls/{roomId}/mute`        | Master (opcional)  |
| [Quién está en una sala del servidor de medios](#get-zen-calls-roomid-participants) | `GET /zen/calls/{roomId}/participants` | Master (opcional)  |
| [Empieza a grabar una sala](#post-zen-calls-roomid-recording)                       | `POST /zen/calls/{roomId}/recording`   | Master (opcional)  |
| [Deja de grabar una sala](#delete-zen-calls-roomid-recording)                       | `DELETE /zen/calls/{roomId}/recording` | Master (opcional)  |
| [Las grabaciones de una sala](#get-zen-calls-roomid-recordings)                     | `GET /zen/calls/{roomId}/recordings`   | Master (opcional)  |
| [Saca a una persona de la sala](#post-zen-calls-roomid-remove)                      | `POST /zen/calls/{roomId}/remove`      | Master (opcional)  |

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

## Avisos del servidor de medios del proyecto {#post-sfu-webhook}

`POST /sfu/webhook`

**Acceso:** pública, sin credenciales.

Lo llama el servidor de medios (LiveKit), no tu app. Comprueba la firma, atiende cada aviso una sola vez y saca a quien Zenith no dejó entrar. Con la firma mal, 401 (143).

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre  | En       | Tipo     | Requerido |
| ------- | -------- | -------- | --------- |
| `appId` | consulta | `string` | No        |

**Cuerpo** (`application/json`)

| Nombre  | Tipo     | Requerido |
| ------- | -------- | --------- |
| `id`    | `string` | Sí        |
| `event` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `received`, `duplicate`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/sfu/webhook" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"id":"<id>","event":"<event>"}'
```

## El servidor de medios propio de un cliente {#get-t-tenantid-media-server}

`GET /t/{tenantId}/media-server`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. Nunca devuelve el secreto; `server` es null si usa el del proyecto.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `server`, `server.type`, `server.url`, `server.apiUrl`, `server.apiKey`, `server.updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/t/<tenantId>/media-server" \
  -H "X-Parse-Application-Id: miapp"
```

## Pone el servidor de medios propio de un cliente {#put-t-tenantid-media-server}

`PUT /t/{tenantId}/media-server`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. Antes de guardarlo comprueba que contesta y que acepta la clave. El secreto se guarda cifrado con ZENITH_SFU_SECRETS_KEY.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre      | Tipo     | Requerido |
| ----------- | -------- | --------- |
| `type`      | `string` | No        |
| `url`       | `string` | Sí        |
| `apiUrl`    | `string` | No        |
| `apiKey`    | `string` | Sí        |
| `apiSecret` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `server`, `server.type`, `server.url`, `server.apiUrl`, `server.apiKey`, `server.updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/t/<tenantId>/media-server" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"url":"<url>","apiKey":"<apiKey>","apiSecret":"<apiSecret>"}'
```

## Quita el servidor de medios propio de un cliente {#delete-t-tenantid-media-server}

`DELETE /t/{tenantId}/media-server`

**Acceso:** pública, sin credenciales.

Desde entonces sus salas nuevas usan el del proyecto, si lo hay.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/t/<tenantId>/media-server" \
  -H "X-Parse-Application-Id: miapp"
```

## Avisos del servidor de medios propio de un cliente {#post-t-tenantid-sfu-webhook}

`POST /t/{tenantId}/sfu/webhook`

**Acceso:** pública, sin credenciales.

Como `/sfu/webhook`, con la clave del servidor de ese cliente.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre     | En       | Tipo     | Requerido |
| ---------- | -------- | -------- | --------- |
| `tenantId` | ruta     | `string` | Sí        |
| `appId`    | consulta | `string` | No        |

**Cuerpo** (`application/json`)

| Nombre  | Tipo     | Requerido |
| ------- | -------- | --------- |
| `id`    | `string` | Sí        |
| `event` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `received`, `duplicate`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/t/<tenantId>/sfu/webhook" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"id":"<id>","event":"<event>"}'
```

## Cierra una sala del servidor de medios {#delete-zen-calls-roomid}

`DELETE /zen/calls/{roomId}`

**Acceso:** master key.

Todos salen. La sala se puede volver a abrir.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre     | En       | Tipo     | Requerido |
| ---------- | -------- | -------- | --------- |
| `roomId`   | ruta     | `string` | Sí        |
| `tenantId` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `removed`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/calls/<roomId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Silencia a una persona, o le devuelve la palabra {#post-zen-calls-roomid-mute}

`POST /zen/calls/{roomId}/mute`

**Acceso:** master key.

Le quita en el servidor de medios el permiso de enviar `kinds` (el micrófono por defecto); no puede reactivarlo por su cuenta. Con `muted: false` se lo devuelve.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `roomId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre          | Tipo       | Requerido |
| --------------- | ---------- | --------- |
| `participantId` | `string`   | Sí        |
| `kinds`         | `string[]` | No        |
| `muted`         | `boolean`  | No        |
| `tenantId`      | `string`   | No        |

**Respuestas**

- `200`: correcto. Campos: `publish`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calls/<roomId>/mute" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"participantId":"<participantId>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Quién está en una sala del servidor de medios {#get-zen-calls-roomid-participants}

`GET /zen/calls/{roomId}/participants`

**Acceso:** master key.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre     | En       | Tipo     | Requerido |
| ---------- | -------- | -------- | --------- |
| `roomId`   | ruta     | `string` | Sí        |
| `tenantId` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].participantId`, `results[].username`, `results[].publish`, `results[].muted`, `results[].moderator`, `results[].connected`, `results[].since`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/calls/<roomId>/participants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Empieza a grabar una sala {#post-zen-calls-roomid-recording}

`POST /zen/calls/{roomId}/recording`

**Acceso:** master key.

Necesita `sfu.recording`, el servicio Egress de LiveKit y los archivos en un bucket (`files.s3`). Si ya se está grabando, devuelve esa grabación. `owner` es el usuario que podrá leer y borrar el archivo; sin él, solo la master key. Una sala cifrada de extremo a extremo se rechaza con 403 (119).

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `roomId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `owner`    | `string` | No        |
| `tenantId` | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `recording`, `recording.recordingId`, `recording.status`, `recording.file`, `recording.owner`, `recording.startedAt`, `recording.endedAt`, `recording.size`, `recording.seconds`, `recording.error`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calls/<roomId>/recording" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Deja de grabar una sala {#delete-zen-calls-roomid-recording}

`DELETE /zen/calls/{roomId}/recording`

**Acceso:** master key.

`recording` es null si no se estaba grabando. El archivo tarda en estar listo lo que tarde en subirse.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre     | En       | Tipo     | Requerido |
| ---------- | -------- | -------- | --------- |
| `roomId`   | ruta     | `string` | Sí        |
| `tenantId` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `recording`, `recording.recordingId`, `recording.status`, `recording.file`, `recording.owner`, `recording.startedAt`, `recording.endedAt`, `recording.size`, `recording.seconds`, `recording.error`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/calls/<roomId>/recording" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Las grabaciones de una sala {#get-zen-calls-roomid-recordings}

`GET /zen/calls/{roomId}/recordings`

**Acceso:** master key.

La más reciente primero, 100 como máximo. Las que están listas son archivos: `file` es su nombre en `/files`. Las que fallaron se ven durante un día.

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre     | En       | Tipo     | Requerido |
| ---------- | -------- | -------- | --------- |
| `roomId`   | ruta     | `string` | Sí        |
| `tenantId` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].recordingId`, `results[].status`, `results[].file`, `results[].owner`, `results[].startedAt`, `results[].endedAt`, `results[].size`, `results[].seconds`, `results[].error`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/calls/<roomId>/recordings" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Saca a una persona de la sala {#post-zen-calls-roomid-remove}

`POST /zen/calls/{roomId}/remove`

**Acceso:** master key.

Sale también del servidor de medios. No puede volver en `forSeconds` (600 por defecto; 0, puede volver ya).

:::note
Pieza opcional: se monta con `features.mediaSfu: true` en `zen.config.ts`.
:::

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `roomId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre          | Tipo      | Requerido |
| --------------- | --------- | --------- |
| `participantId` | `string`  | Sí        |
| `forSeconds`    | `integer` | No        |
| `tenantId`      | `string`  | No        |

**Respuestas**

- `200`: correcto. Campos: `removed`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calls/<roomId>/remove" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"participantId":"<participantId>"}'
```

:::info
La master key solo se acepta desde localhost.
:::
