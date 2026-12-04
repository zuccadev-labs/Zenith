---
title: "Eventos (API)"
sidebar_label: "Eventos"
description: "Emitir eventos de dominio y reproducir el registro de eventos."
tipo: referencia
sidebar_position: 52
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
| [Reproduce el registro de eventos](#get-events-replay) | `GET /events/replay` | Master |

## Emite un evento de dominio propio {#post-events-emit}

`POST /events/emit`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/events/emit" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Reproduce el registro de eventos {#get-events-replay}

`GET /events/replay`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/events/replay" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
