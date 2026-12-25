---
title: "Eventos (API)"
sidebar_label: "Eventos"
description: "Emitir eventos de dominio y reproducir el registro de eventos."
tipo: referencia
sidebar_position: 51
generado: zen generate docs
---

# Eventos

Emitir eventos de dominio y reproducir el registro de eventos.

:::note
Pieza opcional: estas rutas se montan con `features.events: true` en `zen.config.ts`.
:::

| Operación                                              | Ruta                 | Acceso |
| ------------------------------------------------------ | -------------------- | ------ |
| [Emite un evento de dominio propio](#post-events-emit) | `POST /events/emit`  | Master |
| [Lee el registro de eventos](#get-events-replay)       | `GET /events/replay` | Master |

## Emite un evento de dominio propio {#post-events-emit}

`POST /events/emit`

**Acceso:** master key.

Responde cuando el evento está guardado y sus suscriptores de esta réplica han terminado.

**Cuerpo** (`application/json`)

| Nombre    | Tipo     | Requerido |
| --------- | -------- | --------- |
| `event`   | `string` | Sí        |
| `payload` |          | No        |

**Respuestas**

- `200`: correcto. Campos: `emitted`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/events/emit" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"event":"<event>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee el registro de eventos {#get-events-replay}

`GET /events/replay`

**Acceso:** master key.

Del más antiguo al más nuevo, hasta `limit` (10000 por defecto y como mucho). `from` y `to` son milisegundos Unix o fechas ISO 8601.

**Parámetros**

| Nombre      | En       | Tipo      | Requerido |
| ----------- | -------- | --------- | --------- |
| `eventName` | consulta | `string`  | No        |
| `from`      | consulta | `string`  | No        |
| `to`        | consulta | `string`  | No        |
| `limit`     | consulta | `integer` | No        |
| `skip`      | consulta | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `events`, `events[].objectId`, `events[].event`, `events[].payload`, `events[].timestamp`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/events/replay" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
