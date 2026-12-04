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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/sframe/rooms" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/sframe/rooms/<roomId>/join" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/sframe/rooms/<roomId>/rotate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
