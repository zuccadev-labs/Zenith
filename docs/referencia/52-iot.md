---
title: "IoT (API)"
sidebar_label: "IoT"
description: "Dispositivos, tokens MQTT, autenticación y autorización para EMQX, y telemetría."
tipo: referencia
sidebar_position: 52
generado: zen generate docs
---

# IoT

Dispositivos, tokens MQTT, autenticación y autorización para EMQX, y telemetría.

:::note
Pieza opcional: estas rutas se montan con `features.iot: true` en `zen.config.ts`.
:::

| Operación                                                                               | Ruta                                 | Acceso  |
| --------------------------------------------------------------------------------------- | ------------------------------------ | ------- |
| [Lista las alertas de los dispositivos](#get-iot-alerts)                                | `GET /iot/alerts`                    | Master  |
| [Lista los dispositivos IoT registrados](#get-iot-devices)                              | `GET /iot/devices`                   | Master  |
| [Registra un dispositivo IoT](#post-iot-devices)                                        | `POST /iot/devices`                  | Master  |
| [Emite un token MQTT nuevo para un dispositivo](#post-iot-devices-deviceid-token)       | `POST /iot/devices/{deviceId}/token` | Master  |
| [Autoriza los topics MQTT de un dispositivo](#post-iot-mqtt-acl)                        | `POST /iot/mqtt/acl`                 | Pública |
| [Autentica un dispositivo MQTT](#post-iot-mqtt-auth)                                    | `POST /iot/mqtt/auth`                | Pública |
| [Recibe la telemetría que llega al broker MQTT](#post-iot-mqtt-message)                 | `POST /iot/mqtt/message`             | Pública |
| [Lista las reglas de alerta](#get-iot-rules)                                            | `GET /iot/rules`                     | Master  |
| [Crea una regla de alerta](#post-iot-rules)                                             | `POST /iot/rules`                    | Master  |
| [Cambia una regla de alerta](#put-iot-rules-objectid)                                   | `PUT /iot/rules/{objectId}`          | Master  |
| [Borra una regla de alerta y resuelve sus alertas abiertas](#delete-iot-rules-objectid) | `DELETE /iot/rules/{objectId}`       | Master  |
| [Recibe telemetría](#post-iot-telemetry-deviceid)                                       | `POST /iot/telemetry/{deviceId}`     | Master  |

## Lista las alertas de los dispositivos {#get-iot-alerts}

`GET /iot/alerts`

**Acceso:** master key.

**Parámetros**

| Nombre     | En       | Tipo      | Requerido |
| ---------- | -------- | --------- | --------- |
| `deviceId` | consulta | `string`  | No        |
| `ruleId`   | consulta | `string`  | No        |
| `status`   | consulta | `string`  | No        |
| `severity` | consulta | `string`  | No        |
| `limit`    | consulta | `integer` | No        |
| `skip`     | consulta | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].deviceId`, `results[].rule`, `results[].ruleId`, `results[].message`, `results[].measurement`, `results[].value`, `results[].triggeredAt`, `results[].resolvedAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].severity`, `results[].status`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/iot/alerts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los dispositivos IoT registrados {#get-iot-devices}

`GET /iot/devices`

**Acceso:** master key.

**Parámetros**

| Nombre  | En       | Tipo      | Requerido |
| ------- | -------- | --------- | --------- |
| `limit` | consulta | `integer` | No        |
| `skip`  | consulta | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `devices`, `devices[].objectId`, `devices[].deviceId`, `devices[].name`, `devices[].type`, `devices[].metadata`, `devices[].lastSeen`, `devices[].createdAt`, `devices[].updatedAt`, `devices[].ACL`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/iot/devices" \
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

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido | Descripción |
| ---------- | -------- | --------- | ----------- |
| `deviceId` | `string` | Sí        |             |
| `name`     | `string` | Sí        |             |
| `type`     | `string` | Sí        |             |
| `metadata` |          | No        | JSON        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `deviceId`, `name`, `type`, `metadata`, `lastSeen`, `createdAt`, `updatedAt`, `ACL`, `deviceToken`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/iot/devices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"deviceId":"<deviceId>","name":"<name>","type":"<type>"}'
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

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `deviceId`, `deviceToken`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/iot/devices/<deviceId>/token" \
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

- `200`: correcto. Campos: `result`, `is_superuser`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/iot/mqtt/acl" \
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

- `200`: correcto. Campos: `result`, `is_superuser`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/iot/mqtt/auth" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Recibe la telemetría que llega al broker MQTT {#post-iot-mqtt-message}

`POST /iot/mqtt/message`

**Acceso:** pública, sin credenciales.

Para una regla de EMQX con salida HTTP: `{topic, payload}`, con el topic zenith/telemetry/`{namespace}`/`{deviceId}`, que EMQX ya comprobó contra /iot/mqtt/acl. Pide la cabecera Zen-MQTT-Secret.

**Cuerpo** (`application/json`)

| Nombre    | Tipo     | Requerido | Descripción                           |
| --------- | -------- | --------- | ------------------------------------- |
| `topic`   | `string` | Sí        |                                       |
| `payload` |          | Sí        | SenML o JSON, como valor o como texto |

**Respuestas**

- `200`: correcto. Campos: `ingested`, `measurements`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/iot/mqtt/message" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"topic":"<topic>","payload":"<payload>"}'
```

## Lista las reglas de alerta {#get-iot-rules}

`GET /iot/rules`

**Acceso:** master key.

**Parámetros**

| Nombre     | En       | Tipo      | Requerido |
| ---------- | -------- | --------- | --------- |
| `deviceId` | consulta | `string`  | No        |
| `limit`    | consulta | `integer` | No        |
| `skip`     | consulta | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].deviceId`, `results[].measurement`, `results[].threshold`, `results[].enabled`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].comparison`, `results[].severity`, `results[].notify`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/iot/rules" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea una regla de alerta {#post-iot-rules}

`POST /iot/rules`

**Acceso:** master key.

Se mira con cada lectura. La alerta se abre cuando la medida cumple la regla y se resuelve cuando deja de cumplirla.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                                         | Requerido | Descripción                      |
| ------------- | -------------------------------------------- | --------- | -------------------------------- |
| `name`        | `string`                                     | Sí        |                                  |
| `deviceId`    | `string`                                     | Sí        | Un dispositivo, o `*` para todos |
| `measurement` | `string`                                     | Sí        |                                  |
| `comparison`  | `">" \| ">=" \| "<" \| "<=" \| "==" \| "!="` | Sí        |                                  |
| `threshold`   | `number`                                     | Sí        |                                  |
| `severity`    | `"info" \| "warning" \| "critical"`          | No        |                                  |
| `notify`      | `string[]`                                   | No        | Ids de usuario                   |
| `enabled`     | `boolean`                                    | No        |                                  |

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `deviceId`, `measurement`, `threshold`, `enabled`, `createdAt`, `updatedAt`, `ACL`, `comparison`, `severity`, `notify`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/iot/rules" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","deviceId":"<deviceId>","measurement":"<measurement>","comparison":">","threshold":0}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia una regla de alerta {#put-iot-rules-objectid}

`PUT /iot/rules/{objectId}`

**Acceso:** master key.

Sus alertas abiertas se resuelven; la siguiente lectura decide de nuevo.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre        | Tipo                                         | Requerido | Descripción                      |
| ------------- | -------------------------------------------- | --------- | -------------------------------- |
| `name`        | `string`                                     | No        |                                  |
| `deviceId`    | `string`                                     | No        | Un dispositivo, o `*` para todos |
| `measurement` | `string`                                     | No        |                                  |
| `comparison`  | `">" \| ">=" \| "<" \| "<=" \| "==" \| "!="` | No        |                                  |
| `threshold`   | `number`                                     | No        |                                  |
| `severity`    | `"info" \| "warning" \| "critical"`          | No        |                                  |
| `notify`      | `string[]`                                   | No        | Ids de usuario                   |
| `enabled`     | `boolean`                                    | No        |                                  |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `deviceId`, `measurement`, `threshold`, `enabled`, `createdAt`, `updatedAt`, `ACL`, `comparison`, `severity`, `notify`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/iot/rules/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra una regla de alerta y resuelve sus alertas abiertas {#delete-iot-rules-objectid}

`DELETE /iot/rules/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/iot/rules/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Recibe telemetría {#post-iot-telemetry-deviceid}

`POST /iot/telemetry/{deviceId}`

**Acceso:** master key.

Recibe telemetría (SenML o JSON)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `deviceId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre         | Tipo      | Requerido | Descripción                                |
| -------------- | --------- | --------- | ------------------------------------------ |
| `timestamp`    | `integer` | No        | Milisegundos desde 1970; ahora por defecto |
| `measurements` | `object`  | Sí        |                                            |

O `object[]` (SenML).

**Respuestas**

- `200`: correcto. Campos: `ingested`, `measurements`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/iot/telemetry/<deviceId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"measurements":{}}'
```

:::info
La master key solo se acepta desde localhost.
:::
