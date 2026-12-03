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

| Operación                                                                         | Ruta                                                        | Acceso  |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------- |
| [Listar canales de calendario](#get-zen-calendar-channels)                        | `GET /zen/calendar/channels`                                | Usuario |
| [Crear canal de calendario](#post-zen-calendar-channels)                          | `POST /zen/calendar/channels`                               | Usuario |
| [Listar slots disponibles](#get-zen-calendar-channels-channelid-slots)            | `GET /zen/calendar/channels/{channelId}/slots`              | Usuario |
| [Crear slot de disponibilidad](#post-zen-calendar-channels-channelid-slots)       | `POST /zen/calendar/channels/{channelId}/slots`             | Usuario |
| [Eliminar canal](#delete-zen-calendar-channels-objectid)                          | `DELETE /zen/calendar/channels/{objectId}`                  | Usuario |
| [Forzar sync de canal](#post-zen-calendar-channels-objectid-sync)                 | `POST /zen/calendar/channels/{objectId}/sync`               | Usuario |
| [Detectar conflictos de horario](#post-zen-calendar-conflicts)                    | `POST /zen/calendar/conflicts`                              | Usuario |
| [Listar eventos](#get-zen-calendar-events)                                        | `GET /zen/calendar/events`                                  | Usuario |
| [Crear evento](#post-zen-calendar-events)                                         | `POST /zen/calendar/events`                                 | Usuario |
| [Obtener evento](#get-zen-calendar-events-objectid)                               | `GET /zen/calendar/events/{objectId}`                       | Usuario |
| [Actualizar evento](#put-zen-calendar-events-objectid)                            | `PUT /zen/calendar/events/{objectId}`                       | Usuario |
| [Cancelar evento](#delete-zen-calendar-events-objectid)                           | `DELETE /zen/calendar/events/{objectId}`                    | Usuario |
| [Feed iCal completo del canal](#get-zen-calendar-ics-channel-channelid)           | `GET /zen/calendar/ics/channel/{channelId}`                 | Usuario |
| [Feed iCal por record CRM](#get-zen-calendar-ics-record-targetclassname-targetid) | `GET /zen/calendar/ics/record/{targetClassName}/{targetId}` | Usuario |
| [Reservar slot](#post-zen-calendar-slots-objectid-book)                           | `POST /zen/calendar/slots/{objectId}/book`                  | Master  |

## Listar canales de calendario {#get-zen-calendar-channels}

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

## Crear canal de calendario {#post-zen-calendar-channels}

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

## Listar slots disponibles {#get-zen-calendar-channels-channelid-slots}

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

## Crear slot de disponibilidad {#post-zen-calendar-channels-channelid-slots}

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

## Eliminar canal {#delete-zen-calendar-channels-objectid}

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

## Forzar sync de canal {#post-zen-calendar-channels-objectid-sync}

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

## Detectar conflictos de horario {#post-zen-calendar-conflicts}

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

## Listar eventos {#get-zen-calendar-events}

`GET /zen/calendar/events`

**Acceso:** usuario con sesión.

Listar eventos (filtros: from, to, targetId, status)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/calendar/events" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear evento {#post-zen-calendar-events}

`POST /zen/calendar/events`

**Acceso:** usuario con sesión.

Crear evento (+ push al proveedor)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/calendar/events" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Obtener evento {#get-zen-calendar-events-objectid}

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

## Actualizar evento {#put-zen-calendar-events-objectid}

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

## Cancelar evento {#delete-zen-calendar-events-objectid}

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

## Feed iCal completo del canal {#get-zen-calendar-ics-channel-channelid}

`GET /zen/calendar/ics/channel/{channelId}`

**Acceso:** usuario con sesión.

Feed iCal completo del canal (.ics)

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

## Feed iCal por record CRM {#get-zen-calendar-ics-record-targetclassname-targetid}

`GET /zen/calendar/ics/record/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

Feed iCal por record CRM (.ics)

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

## Reservar slot {#post-zen-calendar-slots-objectid-book}

`POST /zen/calendar/slots/{objectId}/book`

**Acceso:** master key.

Reservar slot (appointment booking)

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
