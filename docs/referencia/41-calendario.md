---
title: "Calendario (API)"
sidebar_label: "Calendario"
description: "Canales de calendario, eventos, huecos y reservas, conflictos y feeds iCal."
tipo: referencia
sidebar_position: 41
generado: zen generate docs
---

# Calendario

Canales de calendario, eventos, huecos y reservas, conflictos y feeds iCal.

| Operación                                                                                                      | Ruta                                                        | Acceso  |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------- |
| [Lista los canales de calendario](#get-zen-calendar-channels)                                                  | `GET /zen/calendar/channels`                                | Usuario |
| [Crea un canal de calendario](#post-zen-calendar-channels)                                                     | `POST /zen/calendar/channels`                               | Usuario |
| [Lista los huecos disponibles](#get-zen-calendar-channels-channelid-slots)                                     | `GET /zen/calendar/channels/{channelId}/slots`              | Usuario |
| [Crea un hueco de disponibilidad](#post-zen-calendar-channels-channelid-slots)                                 | `POST /zen/calendar/channels/{channelId}/slots`             | Usuario |
| [Actualiza un canal de calendario](#put-zen-calendar-channels-objectid)                                        | `PUT /zen/calendar/channels/{objectId}`                     | Usuario |
| [Borra un canal de calendario](#delete-zen-calendar-channels-objectid)                                         | `DELETE /zen/calendar/channels/{objectId}`                  | Usuario |
| [Sincroniza ya un canal de calendario](#post-zen-calendar-channels-objectid-sync)                              | `POST /zen/calendar/channels/{objectId}/sync`               | Usuario |
| [Empieza a conectar un calendario de Google](#post-zen-calendar-channels-connect)                              | `POST /zen/calendar/channels/connect`                       | Usuario |
| [Termina la conexión con lo que el proveedor devolvió a tu página](#post-zen-calendar-channels-connect-finish) | `POST /zen/calendar/channels/connect/finish`                | Usuario |
| [Detecta conflictos de horario](#post-zen-calendar-conflicts)                                                  | `POST /zen/calendar/conflicts`                              | Usuario |
| [Lista los eventos](#get-zen-calendar-events)                                                                  | `GET /zen/calendar/events`                                  | Usuario |
| [Crea un evento y lo envía al proveedor](#post-zen-calendar-events)                                            | `POST /zen/calendar/events`                                 | Usuario |
| [Lee un evento](#get-zen-calendar-events-objectid)                                                             | `GET /zen/calendar/events/{objectId}`                       | Usuario |
| [Actualiza un evento](#put-zen-calendar-events-objectid)                                                       | `PUT /zen/calendar/events/{objectId}`                       | Usuario |
| [Cancela un evento](#delete-zen-calendar-events-objectid)                                                      | `DELETE /zen/calendar/events/{objectId}`                    | Usuario |
| [Feed iCal de un canal](#get-zen-calendar-ics-channel-channelid)                                               | `GET /zen/calendar/ics/channel/{channelId}`                 | Usuario |
| [Feed iCal de un registro del CRM](#get-zen-calendar-ics-record-targetclassname-targetid)                      | `GET /zen/calendar/ics/record/{targetClassName}/{targetId}` | Usuario |
| [Reserva un hueco](#post-zen-calendar-slots-objectid-book)                                                     | `POST /zen/calendar/slots/{objectId}/book`                  | Master  |

## Lista los canales de calendario {#get-zen-calendar-channels}

`GET /zen/calendar/channels`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].email`, `results[].provider`, `results[].status`, `results[].timezone`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/calendar/channels" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un canal de calendario {#post-zen-calendar-channels}

`POST /zen/calendar/channels`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre         | Tipo                                                      | Requerido | Descripción            |
| -------------- | --------------------------------------------------------- | --------- | ---------------------- |
| `name`         | `string`                                                  | No        |                        |
| `email`        | `string`                                                  | Sí        |                        |
| `provider`     | `"google" \| "outlook" \| "caldav" \| "ical" \| "custom"` | Sí        |                        |
| `timezone`     | `string`                                                  | No        |                        |
| `syncInterval` | `integer`                                                 | No        |                        |
| `calendarId`   | `string \| null`                                          | No        |                        |
| `url`          | `string \| null`                                          | No        |                        |
| `credentials`  |                                                           | No        | JSON                   |
| `workspaceId`  | `string \| null`                                          | No        |                        |
| `ACL`          |                                                           | No        | JSON                   |
| `ownerId`      | `string`                                                  | No        | Solo con la master key |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `email`, `provider`, `status`, `timezone`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calendar/channels" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"<email>","provider":"google"}'
```

## Lista los huecos disponibles {#get-zen-calendar-channels-channelid-slots}

`GET /zen/calendar/channels/{channelId}/slots`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `channelId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].channelId`, `results[].startAt`, `results[].endAt`, `results[].duration`, `results[].isBooked`, `results[].title`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/calendar/channels/<channelId>/slots" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un hueco de disponibilidad {#post-zen-calendar-channels-channelid-slots}

`POST /zen/calendar/channels/{channelId}/slots`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `channelId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre       | Tipo                 | Requerido |
| ------------ | -------------------- | --------- |
| `startAt`    | `string (date-time)` | Sí        |
| `endAt`      | `string (date-time)` | Sí        |
| `duration`   | `integer`            | No        |
| `title`      | `string`             | No        |
| `bufferMins` | `integer`            | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `channelId`, `startAt`, `endAt`, `duration`, `isBooked`, `title`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calendar/channels/<channelId>/slots" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"startAt":"<startAt>","endAt":"<endAt>"}'
```

## Actualiza un canal de calendario {#put-zen-calendar-channels-objectid}

`PUT /zen/calendar/channels/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre         | Tipo             | Requerido | Descripción |
| -------------- | ---------------- | --------- | ----------- |
| `name`         | `string`         | No        |             |
| `timezone`     | `string`         | No        |             |
| `syncInterval` | `integer`        | No        |             |
| `calendarId`   | `string \| null` | No        |             |
| `url`          | `string \| null` | No        |             |
| `credentials`  |                  | No        | JSON        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `provider`, `status`, `timezone`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/calendar/channels/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un canal de calendario {#delete-zen-calendar-channels-objectid}

`DELETE /zen/calendar/channels/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/calendar/channels/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Sincroniza ya un canal de calendario {#post-zen-calendar-channels-objectid-sync}

`POST /zen/calendar/channels/{objectId}/sync`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `synced`, `created`, `updated`, `removed`, `skipped`, `more`, `busy`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calendar/channels/xWMyZ4YYGX/sync" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Empieza a conectar un calendario de Google {#post-zen-calendar-channels-connect}

`POST /zen/calendar/channels/connect`

**Acceso:** usuario con sesión.

Empieza a conectar un calendario de Google: la dirección donde la persona da permiso

**Cuerpo** (`application/json`)

| Nombre        | Tipo                      | Requerido |
| ------------- | ------------------------- | --------- |
| `provider`    | `"google" \| "microsoft"` | Sí        |
| `redirectURI` | `string`                  | Sí        |
| `channelId`   | `string`                  | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `url`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calendar/channels/connect" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"provider":"google","redirectURI":"<redirectURI>"}'
```

## Termina la conexión con lo que el proveedor devolvió a tu página {#post-zen-calendar-channels-connect-finish}

`POST /zen/calendar/channels/connect/finish`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `state`       | `string` | Sí        |
| `code`        | `string` | Sí        |
| `name`        | `string` | No        |
| `workspaceId` | `string` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `provider`, `status`, `timezone`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calendar/channels/connect/finish" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"state":"<state>","code":"<code>"}'
```

## Detecta conflictos de horario {#post-zen-calendar-conflicts}

`POST /zen/calendar/conflicts`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                 | Requerido |
| ----------- | -------------------- | --------- |
| `channelId` | `string`             | Sí        |
| `startAt`   | `string (date-time)` | Sí        |
| `endAt`     | `string (date-time)` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `hasConflicts`, `conflicts`, `conflicts[].objectId`, `conflicts[].channelId`, `conflicts[].externalId`, `conflicts[].title`, `conflicts[].startAt`, `conflicts[].endAt`, `conflicts[].status`, `conflicts[].isAllDay`, `conflicts[].createdAt`, `conflicts[].updatedAt`, `conflicts[].ACL`, `incomplete`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calendar/conflicts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"channelId":"<channelId>","startAt":"<startAt>","endAt":"<endAt>"}'
```

## Lista los eventos {#get-zen-calendar-events}

`GET /zen/calendar/events`

**Acceso:** usuario con sesión.

Lista los eventos (filtros: from, to, targetId, status)

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].channelId`, `results[].externalId`, `results[].title`, `results[].startAt`, `results[].endAt`, `results[].status`, `results[].isAllDay`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `total`, `incomplete`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/calendar/events" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un evento y lo envía al proveedor {#post-zen-calendar-events}

`POST /zen/calendar/events`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre            | Tipo                                         | Requerido | Descripción |
| ----------------- | -------------------------------------------- | --------- | ----------- |
| `title`           | `string`                                     | Sí        |             |
| `description`     | `string \| null`                             | No        |             |
| `location`        | `string \| null`                             | No        |             |
| `startAt`         | `string (date-time)`                         | Sí        |             |
| `endAt`           | `string (date-time)`                         | Sí        |             |
| `isAllDay`        | `boolean`                                    | No        |             |
| `status`          | `"confirmed" \| "tentative" \| "cancelled"`  | No        |             |
| `attendees`       |                                              | No        | JSON        |
| `targetClassName` | `"Contact" \| "Lead" \| "Deal" \| "Account"` | No        |             |
| `targetId`        | `string \| null`                             | No        |             |
| `recurrence`      | `string \| null`                             | No        |             |
| `meetingUrl`      | `string \| null`                             | No        |             |
| `reminders`       |                                              | No        | JSON        |
| `channelId`       | `string`                                     | Sí        |             |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `channelId`, `externalId`, `title`, `startAt`, `endAt`, `status`, `isAllDay`, `createdAt`, `updatedAt`, `ACL`, `conflictsDetected`, `conflictsIncomplete`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calendar/events" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"channelId":"<channelId>","title":"<title>","startAt":"<startAt>","endAt":"<endAt>"}'
```

## Lee un evento {#get-zen-calendar-events-objectid}

`GET /zen/calendar/events/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `channelId`, `externalId`, `title`, `startAt`, `endAt`, `status`, `isAllDay`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/calendar/events/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza un evento {#put-zen-calendar-events-objectid}

`PUT /zen/calendar/events/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre            | Tipo                                         | Requerido | Descripción |
| ----------------- | -------------------------------------------- | --------- | ----------- |
| `title`           | `string`                                     | No        |             |
| `description`     | `string \| null`                             | No        |             |
| `location`        | `string \| null`                             | No        |             |
| `startAt`         | `string (date-time)`                         | No        |             |
| `endAt`           | `string (date-time)`                         | No        |             |
| `isAllDay`        | `boolean`                                    | No        |             |
| `status`          | `"confirmed" \| "tentative" \| "cancelled"`  | No        |             |
| `attendees`       |                                              | No        | JSON        |
| `targetClassName` | `"Contact" \| "Lead" \| "Deal" \| "Account"` | No        |             |
| `targetId`        | `string \| null`                             | No        |             |
| `recurrence`      | `string \| null`                             | No        |             |
| `meetingUrl`      | `string \| null`                             | No        |             |
| `reminders`       |                                              | No        | JSON        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `channelId`, `externalId`, `title`, `startAt`, `endAt`, `status`, `isAllDay`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/calendar/events/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Cancela un evento {#delete-zen-calendar-events-objectid}

`DELETE /zen/calendar/events/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `success`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/calendar/events/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Feed iCal de un canal {#get-zen-calendar-ics-channel-channelid}

`GET /zen/calendar/ics/channel/{channelId}`

**Acceso:** usuario con sesión.

Feed iCal de un canal (.ics)

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `channelId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. `text/calendar`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/calendar/ics/channel/<channelId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Feed iCal de un registro del CRM {#get-zen-calendar-ics-record-targetclassname-targetid}

`GET /zen/calendar/ics/record/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

Feed iCal de un registro del CRM (.ics)

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. `text/calendar`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/calendar/ics/record/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Reserva un hueco {#post-zen-calendar-slots-objectid-book}

`POST /zen/calendar/slots/{objectId}/book`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre  | Tipo     | Requerido | Descripción   |
| ------- | -------- | --------- | ------------- |
| `email` | `string` | Sí        | Quien reserva |
| `name`  | `string` | No        |               |

**Respuestas**

- `200`: correcto. Campos: `slot`, `slot.objectId`, `slot.channelId`, `slot.startAt`, `slot.endAt`, `slot.duration`, `slot.isBooked`, `slot.title`, `slot.createdAt`, `slot.updatedAt`, `slot.ACL`, `event`, `event.objectId`, `event.channelId`, `event.externalId`, `event.title`, `event.startAt`, `event.endAt`, `event.status`, `event.isAllDay`, `event.createdAt`, `event.updatedAt`, `event.ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/calendar/slots/xWMyZ4YYGX/book" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"<email>"}'
```

:::info
La master key solo se acepta desde localhost.
:::
