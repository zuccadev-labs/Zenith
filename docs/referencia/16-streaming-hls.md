---
title: "Streaming HLS (API)"
sidebar_label: "Streaming HLS"
description: "Iniciar y detener streams en directo y obtener su manifiesto HLS."
tipo: referencia
sidebar_position: 16
generado: zen generate docs
---

# Streaming HLS

Iniciar y detener streams en directo y obtener su manifiesto HLS.

| Operación                                                                  | Ruta                                     | Acceso |
| -------------------------------------------------------------------------- | ---------------------------------------- | ------ |
| [Lee el manifiesto HLS de un stream](#get-streams-channelid-manifest-m3u8) | `GET /streams/{channelId}/manifest.m3u8` | Master |
| [Inicia un stream en directo](#post-streams-channelid-start)               | `POST /streams/{channelId}/start`        | Master |
| [Detiene un stream en directo](#post-streams-channelid-stop)               | `POST /streams/{channelId}/stop`         | Master |

## Lee el manifiesto HLS de un stream {#get-streams-channelid-manifest-m3u8}

`GET /streams/{channelId}/manifest.m3u8`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `channelId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: HLS manifest.
- `404`: No active stream on this channel (code 350).

```bash
curl "http://localhost:1337/streams/<channelId>/manifest.m3u8" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Inicia un stream en directo {#post-streams-channelid-start}

`POST /streams/{channelId}/start`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `channelId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/streams/<channelId>/start" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Detiene un stream en directo {#post-streams-channelid-stop}

`POST /streams/{channelId}/stop`

**Acceso:** master key.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `channelId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Stream stopped.
- `404`: No active stream on this channel (code 350).

```bash
curl -X POST "http://localhost:1337/streams/<channelId>/stop" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
