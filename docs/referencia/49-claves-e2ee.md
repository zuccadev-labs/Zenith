---
title: "Claves E2EE (API)"
sidebar_label: "Claves E2EE"
description: "Claves públicas por dispositivo para el cifrado de extremo a extremo."
tipo: referencia
sidebar_position: 49
generado: zen generate docs
---

# Claves E2EE

Claves públicas por dispositivo para el cifrado de extremo a extremo.

:::note
Pieza opcional: estas rutas se montan con `features.e2ee_media: true` en `zen.config.ts`.
:::

| Operación                                                             | Ruta                        | Acceso  |
| --------------------------------------------------------------------- | --------------------------- | ------- |
| [Publish the caller's public key for a device](#post-e2ee-keys)       | `POST /e2ee/keys`           | Usuario |
| [Revoke one of the caller's keys](#delete-e2ee-keys-keyid)            | `DELETE /e2ee/keys/{keyId}` | Usuario |
| [Active public keys of a user, one per device](#get-e2ee-keys-userid) | `GET /e2ee/keys/{userId}`   | Usuario |

## Publish the caller's public key for a device {#post-e2ee-keys}

`POST /e2ee/keys`

**Acceso:** usuario con sesión.

Publish the caller's public key for a device (`{ publicKey: SPKI base64 | JWK, algorithm, deviceId? }`); rotates that device's previous key

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/e2ee/keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Revoke one of the caller's keys {#delete-e2ee-keys-keyid}

`DELETE /e2ee/keys/{keyId}`

**Acceso:** usuario con sesión.

Revoke one of the caller's keys (a lost device)

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `keyId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/e2ee/keys/<keyId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Active public keys of a user, one per device {#get-e2ee-keys-userid}

`GET /e2ee/keys/{userId}`

**Acceso:** usuario con sesión.

Active public keys of a user, one per device (publicKey: the newest)

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `userId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/e2ee/keys/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
