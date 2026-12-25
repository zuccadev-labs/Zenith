---
title: "Administración (API)"
sidebar_label: "Administración"
description: "Clientes, licencias, consumo y usuarios para quien tiene el rol de administrador (pieza admin), sin la master key."
tipo: referencia
sidebar_position: 62
generado: zen generate docs
---

# Administración

Clientes, licencias, consumo y usuarios para quien tiene el rol de administrador (pieza admin), sin la master key.

:::note
Pieza opcional: estas rutas se montan con `features.admin: true` en `zen.config.ts`.
:::

| Operación                                                                                                | Ruta                                                | Acceso  |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| [Lista las apps del catálogo con sus releases](#get-admin-apps)                                          | `GET /admin/apps`                                   | Usuario |
| [Crea una app en el catálogo](#post-admin-apps)                                                          | `POST /admin/apps`                                  | Usuario |
| [Cambia una app del catálogo](#put-admin-apps)                                                           | `PUT /admin/apps`                                   | Usuario |
| [Crea una release](#post-admin-apps-releases)                                                            | `POST /admin/apps/releases`                         | Usuario |
| [Publica una release y cambia su despliegue, versión mínima o notas](#put-admin-apps-releases-releaseid) | `PUT /admin/apps/releases/{releaseId}`              | Usuario |
| [Retira una release](#delete-admin-apps-releases-releaseid)                                              | `DELETE /admin/apps/releases/{releaseId}`           | Usuario |
| [Lista los equipos de todos los usuarios, por cliente, usuario o app](#get-admin-devices)                | `GET /admin/devices`                                | Usuario |
| [Manda a un equipo una orden de actualización de una app](#post-admin-devices-deviceobjectid-update)     | `POST /admin/devices/{deviceObjectId}/update`       | Usuario |
| [Lista las licencias](#get-admin-licenses)                                                               | `GET /admin/licenses`                               | Usuario |
| [Da una licencia](#post-admin-licenses)                                                                  | `POST /admin/licenses`                              | Usuario |
| [Cambia, suspende o revoca una licencia](#put-admin-licenses-id)                                         | `PUT /admin/licenses/{id}`                          | Usuario |
| [Lista las micro-apps y sus planes](#get-admin-licenses-apps)                                            | `GET /admin/licenses/apps`                          | Usuario |
| [Quién soy](#get-admin-me)                                                                               | `GET /admin/me`                                     | Usuario |
| [Lee un plan](#get-admin-plans-app-plan)                                                                 | `GET /admin/plans/{app}/{plan}`                     | Usuario |
| [Cambia los límites de un plan](#put-admin-plans-app-plan)                                               | `PUT /admin/plans/{app}/{plan}`                     | Usuario |
| [Devuelve un plan a lo declarado](#delete-admin-plans-app-plan)                                          | `DELETE /admin/plans/{app}/{plan}`                  | Usuario |
| [Lista los roles, sus permisos y sus usuarios](#get-admin-roles)                                         | `GET /admin/roles`                                  | Usuario |
| [Crea un rol personalizado](#post-admin-roles)                                                           | `POST /admin/roles`                                 | Usuario |
| [Cambia los permisos o la descripción de un rol](#put-admin-roles-role)                                  | `PUT /admin/roles/{role}`                           | Usuario |
| [Borra un rol personalizado](#delete-admin-roles-role)                                                   | `DELETE /admin/roles/{role}`                        | Usuario |
| [Da un rol a un usuario](#post-admin-roles-role-users)                                                   | `POST /admin/roles/{role}/users`                    | Usuario |
| [Quita un rol a un usuario](#delete-admin-roles-role-users-userid)                                       | `DELETE /admin/roles/{role}/users/{userId}`         | Usuario |
| [Lista los clientes](#get-admin-tenants)                                                                 | `GET /admin/tenants`                                | Usuario |
| [Crea un cliente](#post-admin-tenants)                                                                   | `POST /admin/tenants`                               | Usuario |
| [Lee un cliente](#get-admin-tenants-tenantid)                                                            | `GET /admin/tenants/{tenantId}`                     | Usuario |
| [Cambia o suspende un cliente](#put-admin-tenants-tenantid)                                              | `PUT /admin/tenants/{tenantId}`                     | Usuario |
| [Lista los usuarios de un cliente](#get-admin-tenants-tenantid-members)                                  | `GET /admin/tenants/{tenantId}/members`             | Usuario |
| [Añade un usuario a un cliente](#post-admin-tenants-tenantid-members)                                    | `POST /admin/tenants/{tenantId}/members`            | Usuario |
| [Quita un usuario de un cliente](#delete-admin-tenants-tenantid-members-userid)                          | `DELETE /admin/tenants/{tenantId}/members/{userId}` | Usuario |
| [Consumo por cliente y micro-app](#get-admin-usage)                                                      | `GET /admin/usage`                                  | Usuario |
| [Consumo en CSV, para facturar](#get-admin-usage-csv)                                                    | `GET /admin/usage.csv`                              | Usuario |
| [Lista y busca usuarios](#get-admin-users)                                                               | `GET /admin/users`                                  | Usuario |
| [Lee un usuario](#get-admin-users-objectid)                                                              | `GET /admin/users/{objectId}`                       | Usuario |
| [Sesiones abiertas de un usuario](#get-admin-users-objectid-sessions)                                    | `GET /admin/users/{objectId}/sessions`              | Usuario |
| [Cierra una sesión de un usuario](#delete-admin-users-objectid-sessions-sid)                             | `DELETE /admin/users/{objectId}/sessions/{sid}`     | Usuario |
| [Cierra todas las sesiones de un usuario](#post-admin-users-objectid-sessions-revoke)                    | `POST /admin/users/{objectId}/sessions/revoke`      | Usuario |

## Lista las apps del catálogo con sus releases {#get-admin-apps}

`GET /admin/apps`

**Acceso:** usuario con sesión.

Con el permiso apps:read (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una app en el catálogo {#post-admin-apps}

`POST /admin/apps`

**Acceso:** usuario con sesión.

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                   | Requerido | Descripción      |
| ------------- | ---------------------- | --------- | ---------------- |
| `appId`       | `string`               | Sí        |                  |
| `name`        | `string`               | Sí        |                  |
| `kind`        | `string`               | Sí        |                  |
| `description` | `string`               | No        |                  |
| `repository`  | `string`               | No        | Una URL https:// |
| `channels`    | `"stable" \| "beta"[]` | No        |                  |
| `tags`        | `string[]`             | No        |                  |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"appId":"<appId>","name":"<name>","kind":"<kind>"}'
```

## Cambia una app del catálogo {#put-admin-apps}

`PUT /admin/apps`

**Acceso:** usuario con sesión.

Cambia una app del catálogo (appId en el cuerpo)

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                   | Requerido | Descripción      |
| ------------- | ---------------------- | --------- | ---------------- |
| `appId`       | `string`               | Sí        |                  |
| `name`        | `string`               | No        |                  |
| `kind`        | `string`               | No        |                  |
| `description` | `string`               | No        |                  |
| `repository`  | `string`               | No        | Una URL https:// |
| `channels`    | `"stable" \| "beta"[]` | No        |                  |
| `tags`        | `string[]`             | No        |                  |
| `active`      | `boolean`              | No        |                  |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"appId":"<appId>"}'
```

## Crea una release {#post-admin-apps-releases}

`POST /admin/apps/releases`

**Acceso:** usuario con sesión.

Crea una release (borrador, o publicada con publish: true)

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Cuerpo** (`application/json`)

| Nombre           | Tipo                 | Requerido | Descripción                   |
| ---------------- | -------------------- | --------- | ----------------------------- |
| `appId`          | `string`             | Sí        |                               |
| `version`        | `string`             | Sí        | 1.2.3                         |
| `platform`       | `string`             | Sí        | linux-x64, o any              |
| `channel`        | `"stable" \| "beta"` | No        |                               |
| `artifactUrl`    | `string`             | Sí        | https:// o una referencia OCI |
| `sha256`         | `string`             | Sí        |                               |
| `size`           | `integer`            | No        |                               |
| `signature`      | `string`             | No        |                               |
| `signingKeyId`   | `string`             | No        |                               |
| `publish`        | `boolean`            | No        |                               |
| `rolloutPercent` | `integer`            | No        |                               |
| `minVersion`     | `string`             | No        |                               |
| `notes`          | `string`             | No        |                               |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/apps/releases" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"appId":"<appId>","version":"<version>","platform":"<platform>","artifactUrl":"<artifactUrl>","sha256":"<sha256>"}'
```

## Publica una release y cambia su despliegue, versión mínima o notas {#put-admin-apps-releases-releaseid}

`PUT /admin/apps/releases/{releaseId}`

**Acceso:** usuario con sesión.

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `releaseId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre           | Tipo      | Requerido |
| ---------------- | --------- | --------- |
| `rolloutPercent` | `integer` | No        |
| `minVersion`     | `string`  | No        |
| `notes`          | `string`  | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/apps/releases/<releaseId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Retira una release {#delete-admin-apps-releases-releaseid}

`DELETE /admin/apps/releases/{releaseId}`

**Acceso:** usuario con sesión.

Retira una release (yank: no se borra)

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `releaseId` | ruta | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/apps/releases/<releaseId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los equipos de todos los usuarios, por cliente, usuario o app {#get-admin-devices}

`GET /admin/devices`

**Acceso:** usuario con sesión.

Con el permiso devices:read (RBAC). Ejecuta la pieza devices sobre los equipos de todos los usuarios.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/devices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Manda a un equipo una orden de actualización de una app {#post-admin-devices-deviceobjectid-update}

`POST /admin/devices/{deviceObjectId}/update`

**Acceso:** usuario con sesión.

Con el permiso devices:manage (RBAC). Ejecuta la pieza devices sobre los equipos de todos los usuarios.

**Parámetros**

| Nombre           | En   | Tipo     | Requerido |
| ---------------- | ---- | -------- | --------- |
| `deviceObjectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                 | Requerido |
| ----------- | -------------------- | --------- |
| `appId`     | `string`             | Sí        |
| `channel`   | `"stable" \| "beta"` | No        |
| `version`   | `string`             | No        |
| `releaseId` | `string`             | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/devices/<deviceObjectId>/update" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"appId":"<appId>"}'
```

## Lista las licencias {#get-admin-licenses}

`GET /admin/licenses`

**Acceso:** usuario con sesión.

Con el permiso licenses:read (RBAC); ejecuta GET /licenses.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].tenantId`, `results[].app`, `results[].plan`, `results[].limits`, `results[].unlimited`, `results[].status`, `results[].startsAt`, `results[].expiresAt`, `results[].createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/licenses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Da una licencia {#post-admin-licenses}

`POST /admin/licenses`

**Acceso:** usuario con sesión.

Con el permiso licenses:manage (RBAC); ejecuta POST /licenses.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                   | Requerido | Descripción                              |
| ----------- | -------------------------------------- | --------- | ---------------------------------------- |
| `tenantId`  | `string`                               | Sí        |                                          |
| `app`       | `string`                               | Sí        |                                          |
| `plan`      | `string`                               | Sí        |                                          |
| `limits`    | `object`                               | No        | Cada límite con su número; null lo quita |
| `unlimited` | `boolean`                              | No        |                                          |
| `status`    | `"active" \| "suspended" \| "revoked"` | No        |                                          |
| `startsAt`  | `string \| null (date-time)`           | No        | null la quita                            |
| `expiresAt` | `string \| null (date-time)`           | No        | null la quita                            |

**Respuestas**

- `201`: creado. Campos: `objectId`, `tenantId`, `app`, `plan`, `limits`, `unlimited`, `status`, `startsAt`, `expiresAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/licenses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"<tenantId>","app":"<app>","plan":"<plan>"}'
```

## Cambia, suspende o revoca una licencia {#put-admin-licenses-id}

`PUT /admin/licenses/{id}`

**Acceso:** usuario con sesión.

Con el permiso licenses:manage (RBAC); ejecuta PUT /licenses/:id.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                   | Requerido | Descripción                              |
| ----------- | -------------------------------------- | --------- | ---------------------------------------- |
| `plan`      | `string`                               | No        |                                          |
| `limits`    | `object`                               | No        | Cada límite con su número; null lo quita |
| `unlimited` | `boolean`                              | No        |                                          |
| `status`    | `"active" \| "suspended" \| "revoked"` | No        |                                          |
| `startsAt`  | `string \| null (date-time)`           | No        | null la quita                            |
| `expiresAt` | `string \| null (date-time)`           | No        | null la quita                            |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `tenantId`, `app`, `plan`, `limits`, `unlimited`, `status`, `startsAt`, `expiresAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/licenses/<id>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista las micro-apps y sus planes {#get-admin-licenses-apps}

`GET /admin/licenses/apps`

**Acceso:** usuario con sesión.

Con el permiso licenses:read (RBAC); ejecuta GET /licenses/apps.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].functions`, `results[].limitsSchema`, `results[].plans`, `results[].declaredPlans`, `results[].overrides`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/licenses/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Quién soy {#get-admin-me}

`GET /admin/me`

**Acceso:** usuario con sesión.

Quién soy: mis roles y mis permisos efectivos

Para cualquier sesión de usuario (nunca una API key); superadmin → ["\*"].

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/me" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un plan {#get-admin-plans-app-plan}

`GET /admin/plans/{app}/{plan}`

**Acceso:** usuario con sesión.

Lee un plan: declarado, cambio del operador, efectivo y clientes afectados

Con el permiso licenses:read (RBAC); ejecuta GET /plans/:app/:plan.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia los límites de un plan {#put-admin-plans-app-plan}

`PUT /admin/plans/{app}/{plan}`

**Acceso:** usuario con sesión.

Con el permiso plans:manage (RBAC); ejecuta PUT /plans/:app/:plan.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido | Descripción                              |
| -------- | -------- | --------- | ---------------------------------------- |
| `limits` | `object` | Sí        | Cada límite con su número; null lo quita |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`, `before`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"limits":{}}'
```

## Devuelve un plan a lo declarado {#delete-admin-plans-app-plan}

`DELETE /admin/plans/{app}/{plan}`

**Acceso:** usuario con sesión.

Con el permiso plans:manage (RBAC); ejecuta DELETE /plans/:app/:plan.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`, `before`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los roles, sus permisos y sus usuarios {#get-admin-roles}

`GET /admin/roles`

**Acceso:** usuario con sesión.

Con el permiso roles:read (RBAC). superadmin nunca.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/roles" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un rol personalizado {#post-admin-roles}

`POST /admin/roles`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Cuerpo** (`application/json`)

| Nombre        | Tipo       | Requerido |
| ------------- | ---------- | --------- |
| `name`        | `string`   | Sí        |
| `description` | `string`   | No        |
| `permissions` | `string[]` | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/roles" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Cambia los permisos o la descripción de un rol {#put-admin-roles-role}

`PUT /admin/roles/{role}`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `role` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre        | Tipo       | Requerido |
| ------------- | ---------- | --------- |
| `description` | `string`   | No        |
| `permissions` | `string[]` | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/roles/<role>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un rol personalizado {#delete-admin-roles-role}

`DELETE /admin/roles/{role}`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `role` | ruta | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/roles/<role>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Da un rol a un usuario {#post-admin-roles-role-users}

`POST /admin/roles/{role}/users`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `role` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `userId` | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/roles/<role>/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

## Quita un rol a un usuario {#delete-admin-roles-role-users-userid}

`DELETE /admin/roles/{role}/users/{userId}`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `role`   | ruta | `string` | Sí        |                        |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/roles/<role>/users/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los clientes {#get-admin-tenants}

`GET /admin/tenants`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /tenants.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].tenantId`, `results[].name`, `results[].status`, `results[].oauth`, `results[].oauth.issuer`, `results[].oauth.audience`, `results[].oauth.scopes`, `results[].oauth.claims`, `results[].oauth.claims.teams`, `results[].oauth.claims.roles`, `results[].metadata`, `results[].createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un cliente {#post-admin-tenants}

`POST /admin/tenants`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta POST /tenants.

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
curl -X POST "http://localhost:1409/admin/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"<tenantId>","name":"<name>"}'
```

## Lee un cliente {#get-admin-tenants-tenantid}

`GET /admin/tenants/{tenantId}`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /tenants/:tenantId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `name`, `status`, `oauth`, `oauth.issuer`, `oauth.audience`, `oauth.scopes`, `oauth.claims`, `oauth.claims.teams`, `oauth.claims.roles`, `metadata`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia o suspende un cliente {#put-admin-tenants-tenantid}

`PUT /admin/tenants/{tenantId}`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta PUT /tenants/:tenantId.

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
curl -X PUT "http://localhost:1409/admin/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista los usuarios de un cliente {#get-admin-tenants-tenantid-members}

`GET /admin/tenants/{tenantId}/members`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /tenants/:tenantId/members.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].userId`, `results[].role`, `results[].accepted`, `results[].createdAt`, `results[].username`, `results[].email`, `results[].missing`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Añade un usuario a un cliente {#post-admin-tenants-tenantid-members}

`POST /admin/tenants/{tenantId}/members`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta POST /tenants/:tenantId/members.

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
curl -X POST "http://localhost:1409/admin/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

## Quita un usuario de un cliente {#delete-admin-tenants-tenantid-members-userid}

`DELETE /admin/tenants/{tenantId}/members/{userId}`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta DELETE /tenants/:tenantId/members/:userId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `tenantId` | ruta | `string` | Sí        |                        |
| `userId`   | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/tenants/<tenantId>/members/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Consumo por cliente y micro-app {#get-admin-usage}

`GET /admin/usage`

**Acceso:** usuario con sesión.

Con el permiso usage:read (RBAC); ejecuta GET /metering/usage.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/usage" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Consumo en CSV, para facturar {#get-admin-usage-csv}

`GET /admin/usage.csv`

**Acceso:** usuario con sesión.

Con el permiso usage:read (RBAC); ejecuta GET /metering/usage.csv.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/usage.csv" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista y busca usuarios {#get-admin-users}

`GET /admin/users`

**Acceso:** usuario con sesión.

Con el permiso users:read (RBAC); ejecuta GET /classes/:className.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un usuario {#get-admin-users-objectid}

`GET /admin/users/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso users:read (RBAC); ejecuta GET /classes/:className/:objectId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. El objeto, con los campos de su clase. Campos: `objectId`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/users/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Sesiones abiertas de un usuario {#get-admin-users-objectid-sessions}

`GET /admin/users/{objectId}/sessions`

**Acceso:** usuario con sesión.

Con el permiso users:read (RBAC); ejecuta GET /account/users/:objectId/sessions.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].sid`, `results[].current`, `results[].clientId`, `results[].provider`, `results[].amr`, `results[].parentSid`, `results[].createdAt`, `results[].lastSeenAt`, `results[].expiresAt`, `results[].expiresAt.__type`, `results[].expiresAt.iso`, `results[].objectId`, `results[].installationId`, `results[].app`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/users/xWMyZ4YYGX/sessions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra una sesión de un usuario {#delete-admin-users-objectid-sessions-sid}

`DELETE /admin/users/{objectId}/sessions/{sid}`

**Acceso:** usuario con sesión.

Con el permiso users:manage (RBAC); ejecuta DELETE /account/users/:objectId/sessions/:sid.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `sid`      | ruta | `string` | Sí        |                        |

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/users/xWMyZ4YYGX/sessions/<sid>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra todas las sesiones de un usuario {#post-admin-users-objectid-sessions-revoke}

`POST /admin/users/{objectId}/sessions/revoke`

**Acceso:** usuario con sesión.

Con el permiso users:manage (RBAC); ejecuta POST /account/users/:objectId/sessions/revoke.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/users/xWMyZ4YYGX/sessions/revoke" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
