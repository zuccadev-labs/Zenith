---
title: "Clientes (API)"
sidebar_label: "Clientes"
description: "Los clientes de un Zenith compartido, sus miembros, su OAuth y las API keys que administran ellos mismos."
tipo: referencia
sidebar_position: 54
generado: zen generate docs
---

# Clientes

Los clientes de un Zenith compartido, sus miembros, su OAuth y las API keys que administran ellos mismos.

:::note
Pieza opcional: estas rutas se montan con `features.multiTenant: true` en `zen.config.ts`.
:::

| Operación                                                                                | Ruta                                                  | Acceso  |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------- |
| [Lista las invitaciones pendientes de un cliente](#get-t-tenantid-invitations)           | `GET /t/{tenantId}/invitations`                       | Pública |
| [Revoca una invitación de un cliente](#delete-t-tenantid-invitations-invitationid)       | `DELETE /t/{tenantId}/invitations/{invitationId}`     | Pública |
| [Lista las API keys de un cliente](#get-t-tenantid-keys)                                 | `GET /t/{tenantId}/keys`                              | Pública |
| [Crea una API key del cliente](#post-t-tenantid-keys)                                    | `POST /t/{tenantId}/keys`                             | Pública |
| [Revoca una API key del cliente](#delete-t-tenantid-keys-keyid)                          | `DELETE /t/{tenantId}/keys/{keyId}`                   | Pública |
| [Lista los miembros de un cliente](#get-t-tenantid-members)                              | `GET /t/{tenantId}/members`                           | Pública |
| [Invita a alguien a un cliente](#post-t-tenantid-members)                                | `POST /t/{tenantId}/members`                          | Pública |
| [Cambia el rol de un miembro de un cliente](#put-t-tenantid-members-userid)              | `PUT /t/{tenantId}/members/{userId}`                  | Pública |
| [Quita un miembro de un cliente](#delete-t-tenantid-members-userid)                      | `DELETE /t/{tenantId}/members/{userId}`               | Pública |
| [Lista los clientes](#get-tenants)                                                       | `GET /tenants`                                        | Master  |
| [Crea un cliente](#post-tenants)                                                         | `POST /tenants`                                       | Master  |
| [Lee un cliente](#get-tenants-tenantid)                                                  | `GET /tenants/{tenantId}`                             | Master  |
| [Cambia un cliente](#put-tenants-tenantid)                                               | `PUT /tenants/{tenantId}`                             | Master  |
| [Borra un cliente](#delete-tenants-tenantid)                                             | `DELETE /tenants/{tenantId}`                          | Master  |
| [Lista los usuarios de un cliente](#get-tenants-tenantid-members)                        | `GET /tenants/{tenantId}/members`                     | Master  |
| [Añade un usuario a un cliente](#post-tenants-tenantid-members)                          | `POST /tenants/{tenantId}/members`                    | Master  |
| [Quita un usuario de un cliente](#delete-tenants-tenantid-members-userid)                | `DELETE /tenants/{tenantId}/members/{userId}`         | Master  |
| [Lista mis invitaciones a clientes](#get-zen-tenant-invitations)                         | `GET /zen/tenant-invitations`                         | Usuario |
| [Acepta una invitación a un cliente](#post-zen-tenant-invitations-invitationid-accept)   | `POST /zen/tenant-invitations/{invitationId}/accept`  | Usuario |
| [Rechaza una invitación a un cliente](#post-zen-tenant-invitations-invitationid-decline) | `POST /zen/tenant-invitations/{invitationId}/decline` | Usuario |

## Lista las invitaciones pendientes de un cliente {#get-t-tenantid-invitations}

`GET /t/{tenantId}/invitations`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. invitationId, email, role, expiresAt e invitedBy.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].invitationId`, `results[].email`, `results[].role`, `results[].expiresAt`, `results[].invitedBy`, `results[].createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/t/<tenantId>/invitations" \
  -H "X-Parse-Application-Id: miapp"
```

## Revoca una invitación de un cliente {#delete-t-tenantid-invitations-invitationid}

`DELETE /t/{tenantId}/invitations/{invitationId}`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido |
| -------------- | ---- | -------- | --------- |
| `tenantId`     | ruta | `string` | Sí        |
| `invitationId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/t/<tenantId>/invitations/<invitationId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista las API keys de un cliente {#get-t-tenantid-keys}

`GET /t/{tenantId}/keys`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. Incluye las claves de dispositivo de sus miembros (kind: device, ownerId, device, app). Nunca devuelve el hash.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].prefix`, `results[].env`, `results[].appId`, `results[].scopes`, `results[].name`, `results[].createdAt`, `results[].createdBy`, `results[].lastUsedAt`, `results[].expiresAt`, `results[].revokedAt`, `results[].revokedBy`, `results[].revokedReason`, `results[].rotatedFrom`, `results[].rotationExpiresAt`, `results[].allowedIps`, `results[].rateLimit`, `results[].rateLimit.requestsPerMinute`, `results[].metadata`, `results[].tenantId`, `results[].kind`, `results[].ownerId`, `results[].device`, `results[].device.name`, `results[].device.platform`, `results[].app`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/t/<tenantId>/keys" \
  -H "X-Parse-Application-Id: miapp"
```

## Crea una API key del cliente {#post-t-tenantid-keys}

`POST /t/{tenantId}/keys`

**Acceso:** pública, sin credenciales.

name, scopes (dentro de los de quien la crea, nunca \*), metadata y expiresIn. La clave en claro se devuelve una sola vez.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre      | Tipo       | Requerido | Descripción               |
| ----------- | ---------- | --------- | ------------------------- |
| `name`      | `string`   | Sí        |                           |
| `scopes`    | `string[]` | No        |                           |
| `metadata`  | `object`   | No        |                           |
| `expiresIn` | `string`   | No        | 90d, 24h… o una fecha ISO |

**Respuestas**

- `201`: creado. Campos: `key`, `record`, `record.id`, `record.prefix`, `record.env`, `record.appId`, `record.scopes`, `record.name`, `record.createdAt`, `record.createdBy`, `record.lastUsedAt`, `record.expiresAt`, `record.revokedAt`, `record.revokedBy`, `record.revokedReason`, `record.rotatedFrom`, `record.rotationExpiresAt`, `record.allowedIps`, `record.rateLimit`, `record.rateLimit.requestsPerMinute`, `record.metadata`, `record.tenantId`, `record.kind`, `record.ownerId`, `record.device`, `record.device.name`, `record.device.platform`, `record.app`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/t/<tenantId>/keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Revoca una API key del cliente {#delete-t-tenantid-keys-keyid}

`DELETE /t/{tenantId}/keys/{keyId}`

**Acceso:** pública, sin credenciales.

Efecto inmediato; también una clave de dispositivo de un miembro. La última key con tenant:admin no se puede revocar (409).

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |
| `keyId`    | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/t/<tenantId>/keys/<keyId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista los miembros de un cliente {#get-t-tenantid-members}

`GET /t/{tenantId}/members`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. userId y role; username y email solo de quienes entraron aceptando una invitación.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].userId`, `results[].role`, `results[].accepted`, `results[].createdAt`, `results[].username`, `results[].email`, `results[].missing`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/t/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp"
```

## Invita a alguien a un cliente {#post-t-tenantid-members}

`POST /t/{tenantId}/members`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin: email y role (member por defecto). Responde 202 con la invitación, exista o no una cuenta con ese email; el usuario la acepta con su sesión en /zen/tenant-invitations. Con la master key, userId añade a un usuario directamente.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido | Descripción                       |
| -------- | -------- | --------- | --------------------------------- |
| `email`  | `string` | No        | A quién se invita                 |
| `userId` | `string` | No        | Con la master key, sin invitación |
| `role`   | `string` | No        |                                   |

**Respuestas**

- `201`: creado. Campos: `userId`, `role`.
- `202`: aceptado. Campos: `invitationId`, `role`, `expiresAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/t/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Cambia el rol de un miembro de un cliente {#put-t-tenantid-members-userid}

`PUT /t/{tenantId}/members/{userId}`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. role. El último miembro con un rol de ownerRoles no deja de serlo (409).

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |
| `userId`   | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre | Tipo     | Requerido |
| ------ | -------- | --------- |
| `role` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `userId`, `role`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/t/<tenantId>/members/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"role":"<role>"}'
```

## Quita un miembro de un cliente {#delete-t-tenantid-members-userid}

`DELETE /t/{tenantId}/members/{userId}`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. Cierra sus conexiones de LiveQuery en ese cliente. El último miembro con un rol de ownerRoles no se puede quitar (409).

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |
| `userId`   | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/t/<tenantId>/members/<userId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista los clientes {#get-tenants}

`GET /tenants`

**Acceso:** master key.

**Parámetros**

| Nombre   | En       | Tipo      | Requerido | Descripción                |
| -------- | -------- | --------- | --------- | -------------------------- |
| `q`      | consulta | `string`  | No        | Busca en el id y el nombre |
| `status` | consulta | `string`  | No        |                            |
| `limit`  | consulta | `integer` | No        | Por defecto: `1000`.       |
| `skip`   | consulta | `integer` | No        | Por defecto: `0`.          |
| `count`  | consulta | `"1"`     | No        |                            |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].tenantId`, `results[].name`, `results[].status`, `results[].oauth`, `results[].oauth.issuer`, `results[].oauth.audience`, `results[].oauth.scopes`, `results[].oauth.claims`, `results[].oauth.claims.teams`, `results[].oauth.claims.roles`, `results[].metadata`, `results[].createdAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea un cliente {#post-tenants}

`POST /tenants`

**Acceso:** master key.

tenantId, name, y opcionalmente status, oauth y metadata (ADR-022).

**Cuerpo** (`application/json`)

| Nombre               | Tipo                      | Requerido | Descripción                           |
| -------------------- | ------------------------- | --------- | ------------------------------------- |
| `tenantId`           | `string`                  | Sí        |                                       |
| `name`               | `string`                  | Sí        |                                       |
| `status`             | `"active" \| "suspended"` | No        |                                       |
| `oauth`              | `object`                  | No        |                                       |
| `oauth.issuer`       | `string`                  | Sí        | El proveedor de identidad del cliente |
| `oauth.audience`     | `string`                  | No        |                                       |
| `oauth.scopes`       | `string[]`                | No        |                                       |
| `oauth.claims`       | `object`                  | No        |                                       |
| `oauth.claims.teams` | `string`                  | No        |                                       |
| `oauth.claims.roles` | `string`                  | No        |                                       |
| `metadata`           | `object`                  | No        |                                       |

**Respuestas**

- `201`: creado. Campos: `tenantId`, `name`, `status`, `oauth`, `oauth.issuer`, `oauth.audience`, `oauth.scopes`, `oauth.claims`, `oauth.claims.teams`, `oauth.claims.roles`, `metadata`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"<tenantId>","name":"<name>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un cliente {#get-tenants-tenantid}

`GET /tenants/{tenantId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `name`, `status`, `oauth`, `oauth.issuer`, `oauth.audience`, `oauth.scopes`, `oauth.claims`, `oauth.claims.teams`, `oauth.claims.roles`, `metadata`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia un cliente {#put-tenants-tenantid}

`PUT /tenants/{tenantId}`

**Acceso:** master key.

name, status (active o suspended), oauth y metadata.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre               | Tipo                      | Requerido | Descripción                           |
| -------------------- | ------------------------- | --------- | ------------------------------------- |
| `name`               | `string`                  | No        |                                       |
| `status`             | `"active" \| "suspended"` | No        |                                       |
| `oauth`              | `object`                  | No        |                                       |
| `oauth.issuer`       | `string`                  | Sí        | El proveedor de identidad del cliente |
| `oauth.audience`     | `string`                  | No        |                                       |
| `oauth.scopes`       | `string[]`                | No        |                                       |
| `oauth.claims`       | `object`                  | No        |                                       |
| `oauth.claims.teams` | `string`                  | No        |                                       |
| `oauth.claims.roles` | `string`                  | No        |                                       |
| `metadata`           | `object`                  | No        |                                       |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `name`, `status`, `oauth`, `oauth.issuer`, `oauth.audience`, `oauth.scopes`, `oauth.claims`, `oauth.claims.teams`, `oauth.claims.roles`, `metadata`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un cliente {#delete-tenants-tenantid}

`DELETE /tenants/{tenantId}`

**Acceso:** master key.

Irreversible. Con la pieza fieldEncryption destruye antes sus claves de datos (RGPD art. 17); después revoca sus keys y borra sus miembros, invitaciones y su registro. Con eraseData=true borra también sus objetos de las clases tenantScoped, sus archivos y su contenido del CMS; sin él quedan, con los campos sensibles a null, y remaining dice cuántos.

**Parámetros**

| Nombre      | En       | Tipo      | Requerido | Descripción                         |
| ----------- | -------- | --------- | --------- | ----------------------------------- |
| `tenantId`  | ruta     | `string`  | Sí        |                                     |
| `eraseData` | consulta | `boolean` | No        | true para borrar también sus datos. |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `deleted`, `keysRevoked`, `members`, `shred`, `erased`, `remaining`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los usuarios de un cliente {#get-tenants-tenantid-members}

`GET /tenants/{tenantId}/members`

**Acceso:** master key.

userId, role y, si el usuario existe, username y email (missing: true si ya no existe).

**Parámetros**

| Nombre     | En       | Tipo      | Requerido | Descripción          |
| ---------- | -------- | --------- | --------- | -------------------- |
| `tenantId` | ruta     | `string`  | Sí        |                      |
| `limit`    | consulta | `integer` | No        | Por defecto: `1000`. |
| `skip`     | consulta | `integer` | No        | Por defecto: `0`.    |
| `count`    | consulta | `"1"`     | No        |                      |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].userId`, `results[].role`, `results[].accepted`, `results[].createdAt`, `results[].username`, `results[].email`, `results[].missing`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Añade un usuario a un cliente {#post-tenants-tenantid-members}

`POST /tenants/{tenantId}/members`

**Acceso:** master key.

userId y role.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `userId` | `string` | Sí        |
| `role`   | `string` | No        |

**Respuestas**

- `201`: creado. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Quita un usuario de un cliente {#delete-tenants-tenantid-members-userid}

`DELETE /tenants/{tenantId}/members/{userId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |
| `userId`   | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/tenants/<tenantId>/members/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista mis invitaciones a clientes {#get-zen-tenant-invitations}

`GET /zen/tenant-invitations`

**Acceso:** usuario con sesión.

Las invitaciones pendientes al email del usuario, solo si lo tiene verificado (emailVerified: false si no).

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].invitationId`, `results[].tenantId`, `results[].tenantName`, `results[].role`, `results[].expiresAt`, `emailVerified`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/tenant-invitations" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Acepta una invitación a un cliente {#post-zen-tenant-invitations-invitationid-accept}

`POST /zen/tenant-invitations/{invitationId}/accept`

**Acceso:** usuario con sesión.

Con la sesión del usuario invitado y su email verificado e igual al invitado. 404 si no es suya o caducó.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido |
| -------------- | ---- | -------- | --------- |
| `invitationId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `tenantName`, `role`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/tenant-invitations/<invitationId>/accept" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Rechaza una invitación a un cliente {#post-zen-tenant-invitations-invitationid-decline}

`POST /zen/tenant-invitations/{invitationId}/decline`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido |
| -------------- | ---- | -------- | --------- |
| `invitationId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `tenantId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/tenant-invitations/<invitationId>/decline" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
