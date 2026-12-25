---
title: "Salas SFrame (API)"
sidebar_label: "Salas SFrame"
description: "Salas con cifrado SFrame: crearlas, unirse y rotar sus claves."
tipo: referencia
sidebar_position: 50
generado: zen generate docs
---

# Salas SFrame

Salas con cifrado SFrame: crearlas, unirse y rotar sus claves.

:::note
Pieza opcional: estas rutas se montan con `features.e2ee_media: true` en `zen.config.ts`.
:::

| Operación                                                                    | Ruta                                 | Acceso |
| ---------------------------------------------------------------------------- | ------------------------------------ | ------ |
| [Crea una sala SFrame con cifrado selectivo](#post-sframe-rooms)             | `POST /sframe/rooms`                 | Master |
| [Entra en una sala SFrame](#post-sframe-rooms-roomid-join)                   | `POST /sframe/rooms/{roomId}/join`   | Master |
| [Rota todas las claves de una sala SFrame](#post-sframe-rooms-roomid-rotate) | `POST /sframe/rooms/{roomId}/rotate` | Master |

## Crea una sala SFrame con cifrado selectivo {#post-sframe-rooms}

`POST /sframe/rooms`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre            | Tipo      | Requerido |
| ----------------- | --------- | --------- |
| `roomId`          | `string`  | Sí        |
| `maxParticipants` | `integer` | No        |
| `keyRotationSec`  | `integer` | No        |

**Respuestas**

- `201`: creado. Campos: `roomId`, `maxParticipants`, `keyRotationSec`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/sframe/rooms" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"roomId":"<roomId>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Entra en una sala SFrame {#post-sframe-rooms-roomid-join}

`POST /sframe/rooms/{roomId}/join`

**Acceso:** master key.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `roomId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `userId` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `roomId`, `userId`, `keyId`, `participants`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/sframe/rooms/<roomId>/join" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Rota todas las claves de una sala SFrame {#post-sframe-rooms-roomid-rotate}

`POST /sframe/rooms/{roomId}/rotate`

**Acceso:** master key.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `roomId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `rotated`, `newKeys`, `newKeys[].userId`, `newKeys[].keyId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/sframe/rooms/<roomId>/rotate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
