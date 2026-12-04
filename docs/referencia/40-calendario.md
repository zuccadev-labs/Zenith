---
title: "Calendario (API)"
sidebar_label: "Calendario"
description: "Canales de calendario, eventos, huecos y reservas, conflictos y feeds iCal."
tipo: referencia
sidebar_position: 40
generado: zen generate docs
---

# Calendario

Canales de calendario, eventos, huecos y reservas, conflictos y feeds iCal.

| Operación                                                                                 | Ruta                                                        | Acceso  |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------- |
| [Lista los canales de calendario](#get-zen-calendar-channels)                             | `GET /zen/calendar/channels`                                | Usuario |
| [Crea un canal de calendario](#post-zen-calendar-channels)                                | `POST /zen/calendar/channels`                               | Usuario |
| [Lista los huecos disponibles](#get-zen-calendar-channels-channelid-slots)                | `GET /zen/calendar/channels/{channelId}/slots`              | Usuario |
| [Crea un hueco de disponibilidad](#post-zen-calendar-channels-channelid-slots)            | `POST /zen/calendar/channels/{channelId}/slots`             | Usuario |
| [Borra un canal de calendario](#delete-zen-calendar-channels-objectid)                    | `DELETE /zen/calendar/channels/{objectId}`                  | Usuario |
| [Sincroniza ya un canal de calendario](#post-zen-calendar-channels-objectid-sync)         | `POST /zen/calendar/channels/{objectId}/sync`               | Usuario |
| [Detecta conflictos de horario](#post-zen-calendar-conflicts)                             | `POST /zen/calendar/conflicts`                              | Usuario |
| [Lista los eventos](#get-zen-calendar-events)                                             | `GET /zen/calendar/events`                                  | Usuario |
| [Crea un evento y lo envía al proveedor](#post-zen-calendar-events)                       | `POST /zen/calendar/events`                                 | Usuario |
| [Lee un evento](#get-zen-calendar-events-objectid)                                        | `GET /zen/calendar/events/{objectId}`                       | Usuario |
| [Actualiza un evento](#put-zen-calendar-events-objectid)                                  | `PUT /zen/calendar/events/{objectId}`                       | Usuario |
| [Cancela un evento](#delete-zen-calendar-events-objectid)                                 | `DELETE /zen/calendar/events/{objectId}`                    | Usuario |
| [Feed iCal de un canal](#get-zen-calendar-ics-channel-channelid)                          | `GET /zen/calendar/ics/channel/{channelId}`                 | Usuario |
| [Feed iCal de un registro del CRM](#get-zen-calendar-ics-record-targetclassname-targetid) | `GET /zen/calendar/ics/record/{targetClassName}/{targetId}` | Usuario |
| [Reserva un hueco](#post-zen-calendar-slots-objectid-book)                                | `POST /zen/calendar/slots/{objectId}/book`                  | Master  |

## Lista los canales de calendario {#get-zen-calendar-channels}

`GET /zen/calendar/channels`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/calendar/channels" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un canal de calendario {#post-zen-calendar-channels}

`POST /zen/calendar/channels`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/calendar/channels" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los huecos disponibles {#get-zen-calendar-channels-channelid-slots}

`GET /zen/calendar/channels/{channelId}/slots`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `channelId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/calendar/channels/<channelId>/slots" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/calendar/channels/<channelId>/slots" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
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
curl -X DELETE "http://localhost:1337/zen/calendar/channels/xWMyZ4YYGX" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/calendar/channels/xWMyZ4YYGX/sync" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Detecta conflictos de horario {#post-zen-calendar-conflicts}

`POST /zen/calendar/conflicts`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/calendar/conflicts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los eventos {#get-zen-calendar-events}

`GET /zen/calendar/events`

**Acceso:** usuario con sesión.

Lista los eventos (filtros: from, to, targetId, status)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/calendar/events" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un evento y lo envía al proveedor {#post-zen-calendar-events}

`POST /zen/calendar/events`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/calendar/events" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un evento {#get-zen-calendar-events-objectid}

`GET /zen/calendar/events/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/calendar/events/xWMyZ4YYGX" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/calendar/events/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cancela un evento {#delete-zen-calendar-events-objectid}

`DELETE /zen/calendar/events/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/calendar/events/xWMyZ4YYGX" \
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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/calendar/ics/channel/<channelId>" \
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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/calendar/ics/record/<targetClassName>/<targetId>" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/calendar/slots/xWMyZ4YYGX/book" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
