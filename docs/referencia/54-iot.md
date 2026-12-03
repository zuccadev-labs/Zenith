---
title: "IoT (API)"
sidebar_label: "IoT"
description: "Dispositivos, tokens MQTT, autenticación y autorización para EMQX, y telemetría."
tipo: referencia
sidebar_position: 54
generado: zen generate docs
---

# IoT

Dispositivos, tokens MQTT, autenticación y autorización para EMQX, y telemetría.

:::note
Pieza opcional: estas rutas se montan con `features.iot: true` en `zen.config.ts`.
:::

| Operación                                                               | Ruta                                 | Acceso  |
| ----------------------------------------------------------------------- | ------------------------------------ | ------- |
| [List all registered IoT devices](#get-iot-devices)                     | `GET /iot/devices`                   | Master  |
| [Register a new IoT device](#post-iot-devices)                          | `POST /iot/devices`                  | Master  |
| [Issue a new MQTT token for a device](#post-iot-devices-deviceid-token) | `POST /iot/devices/{deviceId}/token` | Master  |
| [MQTT topic authorization of a device](#post-iot-mqtt-acl)              | `POST /iot/mqtt/acl`                 | Pública |
| [MQTT authentication of a device](#post-iot-mqtt-auth)                  | `POST /iot/mqtt/auth`                | Pública |
| [Ingest telemetry](#post-iot-telemetry-deviceid)                        | `POST /iot/telemetry/{deviceId}`     | Master  |

## List all registered IoT devices {#get-iot-devices}

`GET /iot/devices`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/iot/devices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Register a new IoT device {#post-iot-devices}

`POST /iot/devices`

**Acceso:** master key.

The response carries `deviceToken`, the device's MQTT password, only this once: Zenith keeps its hash.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/iot/devices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Issue a new MQTT token for a device {#post-iot-devices-deviceid-token}

`POST /iot/devices/{deviceId}/token`

**Acceso:** master key.

The previous token stops working. The new one is returned only this once.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `deviceId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/iot/devices/<deviceId>/token" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## MQTT topic authorization of a device {#post-iot-mqtt-acl}

`POST /iot/mqtt/acl`

**Acceso:** pública, sin credenciales.

MQTT topic authorization of a device (EMQX HTTP authorizer)

EMQX sends `{username, topic, action}`. A device may publish to zenith/`{telemetry,status,alerts}`/`{namespace}`/`{deviceId}` and subscribe to zenith/commands/`{namespace}`/`{deviceId}`. Requires the Zen-MQTT-Secret header.

**Cuerpo** (`application/json`)

| Nombre     | Tipo                       | Requerido |
| ---------- | -------------------------- | --------- |
| `username` | `string`                   | No        |
| `topic`    | `string`                   | No        |
| `action`   | `"publish" \| "subscribe"` | No        |
| `clientid` | `string`                   | No        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/iot/mqtt/acl" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## MQTT authentication of a device {#post-iot-mqtt-auth}

`POST /iot/mqtt/auth`

**Acceso:** pública, sin credenciales.

MQTT authentication of a device (EMQX HTTP authenticator)

EMQX sends `{username, password, clientid}`: deviceId and device token. Answers `{"result": "allow" | "deny" | "ignore"}`; ignore when the username is not a device. Requires the Zen-MQTT-Secret header.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `username` | `string` | No        |
| `password` | `string` | No        |
| `clientid` | `string` | No        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/iot/mqtt/auth" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Ingest telemetry {#post-iot-telemetry-deviceid}

`POST /iot/telemetry/{deviceId}`

**Acceso:** master key.

Ingest telemetry (SenML or JSON)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `deviceId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/iot/telemetry/<deviceId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::
