---
title: "Clientes (API)"
sidebar_label: "Clientes"
description: "Los clientes de un Zenith compartido, sus miembros, su OAuth y las API keys que administran ellos mismos."
tipo: referencia
sidebar_position: 56
generado: zen generate docs
---

# Clientes

Los clientes de un Zenith compartido, sus miembros, su OAuth y las API keys que administran ellos mismos.

:::note
Pieza opcional: estas rutas se montan con `features.multiTenant: true` en `zen.config.ts`.
:::

| Operación                                                                   | Ruta                                          | Acceso  |
| --------------------------------------------------------------------------- | --------------------------------------------- | ------- |
| [Lista las API keys de un cliente](#get-t-tenantid-keys)                    | `GET /t/{tenantId}/keys`                      | Pública |
| [Crea una API key del cliente](#post-t-tenantid-keys)                       | `POST /t/{tenantId}/keys`                     | Pública |
| [Revoca una API key del cliente](#delete-t-tenantid-keys-keyid)             | `DELETE /t/{tenantId}/keys/{keyId}`           | Pública |
| [Lista los miembros de un cliente](#get-t-tenantid-members)                 | `GET /t/{tenantId}/members`                   | Pública |
| [Añade un usuario existente a un cliente](#post-t-tenantid-members)         | `POST /t/{tenantId}/members`                  | Pública |
| [Cambia el rol de un miembro de un cliente](#put-t-tenantid-members-userid) | `PUT /t/{tenantId}/members/{userId}`          | Pública |
| [Quita un miembro de un cliente](#delete-t-tenantid-members-userid)         | `DELETE /t/{tenantId}/members/{userId}`       | Pública |
| [Lista los clientes](#get-tenants)                                          | `GET /tenants`                                | Master  |
| [Crea un cliente](#post-tenants)                                            | `POST /tenants`                               | Master  |
| [Lee un cliente](#get-tenants-tenantid)                                     | `GET /tenants/{tenantId}`                     | Master  |
| [Cambia un cliente](#put-tenants-tenantid)                                  | `PUT /tenants/{tenantId}`                     | Master  |
| [Lista los usuarios de un cliente](#get-tenants-tenantid-members)           | `GET /tenants/{tenantId}/members`             | Master  |
| [Añade un usuario a un cliente](#post-tenants-tenantid-members)             | `POST /tenants/{tenantId}/members`            | Master  |
| [Quita un usuario de un cliente](#delete-tenants-tenantid-members-userid)   | `DELETE /tenants/{tenantId}/members/{userId}` | Master  |

## Lista las API keys de un cliente {#get-t-tenantid-keys}

`GET /t/{tenantId}/keys`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. Nunca devuelve el hash.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/t/<tenantId>/keys" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/t/<tenantId>/keys" \
  -H "X-Parse-Application-Id: miapp"
```

## Revoca una API key del cliente {#delete-t-tenantid-keys-keyid}

`DELETE /t/{tenantId}/keys/{keyId}`

**Acceso:** pública, sin credenciales.

Efecto inmediato. La última key con tenant:admin no se puede revocar (409).

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |
| `keyId`    | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/t/<tenantId>/keys/<keyId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista los miembros de un cliente {#get-t-tenantid-members}

`GET /t/{tenantId}/members`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. userId, role y, si el usuario existe, username y email.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/t/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp"
```

## Añade un usuario existente a un cliente {#post-t-tenantid-members}

`POST /t/{tenantId}/members`

**Acceso:** pública, sin credenciales.

Con una key del cliente con scope tenant:admin. userId o email (uno de los dos) y role (member por defecto). 404 si el usuario no existe, 409 si ya es miembro.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/t/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp"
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

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/t/<tenantId>/members/<userId>" \
  -H "X-Parse-Application-Id: miapp"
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

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/t/<tenantId>/members/<userId>" \
  -H "X-Parse-Application-Id: miapp"
```

## Lista los clientes {#get-tenants}

`GET /tenants`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/tenants" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/tenants/<tenantId>" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los usuarios de un cliente {#get-tenants-tenantid-members}

`GET /tenants/{tenantId}/members`

**Acceso:** master key.

userId, role y, si el usuario existe, username y email (missing: true si ya no existe). Hasta 1000.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/tenants/<tenantId>/members" \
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

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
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

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/tenants/<tenantId>/members/<userId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
