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

| Operación                                                                         | Ruta                                 | Acceso  |
| --------------------------------------------------------------------------------- | ------------------------------------ | ------- |
| [Lista los dispositivos IoT registrados](#get-iot-devices)                        | `GET /iot/devices`                   | Master  |
| [Registra un dispositivo IoT](#post-iot-devices)                                  | `POST /iot/devices`                  | Master  |
| [Emite un token MQTT nuevo para un dispositivo](#post-iot-devices-deviceid-token) | `POST /iot/devices/{deviceId}/token` | Master  |
| [Autoriza los topics MQTT de un dispositivo](#post-iot-mqtt-acl)                  | `POST /iot/mqtt/acl`                 | Pública |
| [Autentica un dispositivo MQTT](#post-iot-mqtt-auth)                              | `POST /iot/mqtt/auth`                | Pública |
| [Recibe telemetría](#post-iot-telemetry-deviceid)                                 | `POST /iot/telemetry/{deviceId}`     | Master  |

## Lista los dispositivos IoT registrados {#get-iot-devices}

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

## Registra un dispositivo IoT {#post-iot-devices}

`POST /iot/devices`

**Acceso:** master key.

La respuesta trae `deviceToken`, la contraseña MQTT del dispositivo, solo esta vez: Zenith guarda su hash.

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

## Emite un token MQTT nuevo para un dispositivo {#post-iot-devices-deviceid-token}

`POST /iot/devices/{deviceId}/token`

**Acceso:** master key.

El token anterior deja de valer. El nuevo se devuelve solo esta vez.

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

## Autoriza los topics MQTT de un dispositivo {#post-iot-mqtt-acl}

`POST /iot/mqtt/acl`

**Acceso:** pública, sin credenciales.

Autorizador HTTP de EMQX. EMQX envía `{username, topic, action}`. Un dispositivo puede publicar en zenith/`{telemetry,status,alerts}`/`{namespace}`/`{deviceId}` y suscribirse a zenith/commands/`{namespace}`/`{deviceId}`. Pide la cabecera Zen-MQTT-Secret.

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

## Autentica un dispositivo MQTT {#post-iot-mqtt-auth}

`POST /iot/mqtt/auth`

**Acceso:** pública, sin credenciales.

Autenticador HTTP de EMQX. EMQX envía `{username, password, clientid}`: el deviceId y el token del dispositivo. Responde `{"result": "allow" | "deny" | "ignore"}`; ignore cuando el username no es un dispositivo. Pide la cabecera Zen-MQTT-Secret.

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

## Recibe telemetría {#post-iot-telemetry-deviceid}

`POST /iot/telemetry/{deviceId}`

**Acceso:** master key.

Recibe telemetría (SenML o JSON)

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
