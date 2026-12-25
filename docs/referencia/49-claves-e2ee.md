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

| Operación                                                                 | Ruta                        | Acceso  |
| ------------------------------------------------------------------------- | --------------------------- | ------- |
| [Publica la clave pública de un dispositivo del usuario](#post-e2ee-keys) | `POST /e2ee/keys`           | Usuario |
| [Revoca una clave del usuario](#delete-e2ee-keys-keyid)                   | `DELETE /e2ee/keys/{keyId}` | Usuario |
| [Lista las claves públicas activas de un usuario](#get-e2ee-keys-userid)  | `GET /e2ee/keys/{userId}`   | Usuario |

## Publica la clave pública de un dispositivo del usuario {#post-e2ee-keys}

`POST /e2ee/keys`

**Acceso:** usuario con sesión.

Cuerpo: `{ publicKey: SPKI base64 | JWK (o, para X-Wing y MLDSA65-Ed25519, la clave cruda en base64url sin relleno), algorithm, deviceId? }`. Sustituye la clave anterior de ese dispositivo.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                                                                                                   | Requerido | Descripción |
| ----------- | ---------------------------------------------------------------------------------------------------------------------- | --------- | ----------- |
| `publicKey` |                                                                                                                        | Sí        | JSON        |
| `algorithm` | `"ECDH-P256" \| "ECDH-P384" \| "ECDSA-P256" \| "ECDSA-P384" \| "X25519" \| "Ed25519" \| "X-Wing" \| "MLDSA65-Ed25519"` | Sí        |             |
| `deviceId`  | `string`                                                                                                               | No        |             |
| `userId`    | `string`                                                                                                               | No        |             |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `keyId`, `userId`, `deviceId`, `algorithm`, `publicKey`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/e2ee/keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"publicKey":"<publicKey>","algorithm":"ECDH-P256"}'
```

## Revoca una clave del usuario {#delete-e2ee-keys-keyid}

`DELETE /e2ee/keys/{keyId}`

**Acceso:** usuario con sesión.

Para un dispositivo perdido.

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `keyId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/e2ee/keys/<keyId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las claves públicas activas de un usuario {#get-e2ee-keys-userid}

`GET /e2ee/keys/{userId}`

**Acceso:** usuario con sesión.

Una por dispositivo; publicKey es la más reciente.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `userId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `userId`, `publicKey`, `keys`, `keys[].keyId`, `keys[].userId`, `keys[].deviceId`, `keys[].algorithm`, `keys[].publicKey`, `keys[].createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/e2ee/keys/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
