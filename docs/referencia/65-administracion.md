---
title: "Administración (API)"
sidebar_label: "Administración"
description: "Clientes, licencias, consumo y usuarios para quien tiene el rol de administrador (pieza admin), sin la master key."
tipo: referencia
sidebar_position: 65
generado: zen generate docs
---

# Administración

Clientes, licencias, consumo y usuarios para quien tiene el rol de administrador (pieza admin), sin la master key.

:::note
Pieza opcional: estas rutas se montan con `features.admin: true` en `zen.config.ts`.
:::

| Operación                                                                       | Ruta                                                | Acceso  |
| ------------------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| [Lista las licencias](#get-admin-licenses)                                      | `GET /admin/licenses`                               | Usuario |
| [Da una licencia](#post-admin-licenses)                                         | `POST /admin/licenses`                              | Usuario |
| [Cambia, suspende o revoca una licencia](#put-admin-licenses-id)                | `PUT /admin/licenses/{id}`                          | Usuario |
| [Lista las micro-apps y sus planes](#get-admin-licenses-apps)                   | `GET /admin/licenses/apps`                          | Usuario |
| [Lista los roles asignables y sus usuarios](#get-admin-roles)                   | `GET /admin/roles`                                  | Usuario |
| [Da un rol asignable a un usuario](#post-admin-roles-role-users)                | `POST /admin/roles/{role}/users`                    | Usuario |
| [Quita un rol asignable a un usuario](#delete-admin-roles-role-users-userid)    | `DELETE /admin/roles/{role}/users/{userId}`         | Usuario |
| [Lista los clientes](#get-admin-tenants)                                        | `GET /admin/tenants`                                | Usuario |
| [Crea un cliente](#post-admin-tenants)                                          | `POST /admin/tenants`                               | Usuario |
| [Lee un cliente](#get-admin-tenants-tenantid)                                   | `GET /admin/tenants/{tenantId}`                     | Usuario |
| [Cambia o suspende un cliente](#put-admin-tenants-tenantid)                     | `PUT /admin/tenants/{tenantId}`                     | Usuario |
| [Lista los usuarios de un cliente](#get-admin-tenants-tenantid-members)         | `GET /admin/tenants/{tenantId}/members`             | Usuario |
| [Añade un usuario a un cliente](#post-admin-tenants-tenantid-members)           | `POST /admin/tenants/{tenantId}/members`            | Usuario |
| [Quita un usuario de un cliente](#delete-admin-tenants-tenantid-members-userid) | `DELETE /admin/tenants/{tenantId}/members/{userId}` | Usuario |
| [Consumo por cliente y micro-app](#get-admin-usage)                             | `GET /admin/usage`                                  | Usuario |
| [Consumo en CSV, para facturar](#get-admin-usage-csv)                           | `GET /admin/usage.csv`                              | Usuario |
| [Lista y busca usuarios](#get-admin-users)                                      | `GET /admin/users`                                  | Usuario |
| [Lee un usuario](#get-admin-users-objectid)                                     | `GET /admin/users/{objectId}`                       | Usuario |

## Lista las licencias {#get-admin-licenses}

`GET /admin/licenses`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /licenses.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/licenses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Da una licencia {#post-admin-licenses}

`POST /admin/licenses`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta POST /licenses.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/admin/licenses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia, suspende o revoca una licencia {#put-admin-licenses-id}

`PUT /admin/licenses/{id}`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta PUT /licenses/:id.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/admin/licenses/<id>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las micro-apps y sus planes {#get-admin-licenses-apps}

`GET /admin/licenses/apps`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /licenses/apps.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/licenses/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los roles asignables y sus usuarios {#get-admin-roles}

`GET /admin/roles`

**Acceso:** usuario con sesión.

Roles asignables (admin.assignableRoles, por defecto developer); nunca superadmin.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/roles" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Da un rol asignable a un usuario {#post-admin-roles-role-users}

`POST /admin/roles/{role}/users`

**Acceso:** usuario con sesión.

Roles asignables (admin.assignableRoles, por defecto developer); nunca superadmin.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `role` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/admin/roles/<role>/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Quita un rol asignable a un usuario {#delete-admin-roles-role-users-userid}

`DELETE /admin/roles/{role}/users/{userId}`

**Acceso:** usuario con sesión.

Roles asignables (admin.assignableRoles, por defecto developer); nunca superadmin.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `role`   | ruta | `string` | Sí        |                        |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/admin/roles/<role>/users/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los clientes {#get-admin-tenants}

`GET /admin/tenants`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /tenants.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un cliente {#post-admin-tenants}

`POST /admin/tenants`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta POST /tenants.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/admin/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un cliente {#get-admin-tenants-tenantid}

`GET /admin/tenants/{tenantId}`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /tenants/:tenantId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia o suspende un cliente {#put-admin-tenants-tenantid}

`PUT /admin/tenants/{tenantId}`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta PUT /tenants/:tenantId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/admin/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los usuarios de un cliente {#get-admin-tenants-tenantid-members}

`GET /admin/tenants/{tenantId}/members`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /tenants/:tenantId/members.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Añade un usuario a un cliente {#post-admin-tenants-tenantid-members}

`POST /admin/tenants/{tenantId}/members`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta POST /tenants/:tenantId/members.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/admin/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Quita un usuario de un cliente {#delete-admin-tenants-tenantid-members-userid}

`DELETE /admin/tenants/{tenantId}/members/{userId}`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta DELETE /tenants/:tenantId/members/:userId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `tenantId` | ruta | `string` | Sí        |                        |
| `userId`   | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/admin/tenants/<tenantId>/members/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Consumo por cliente y micro-app {#get-admin-usage}

`GET /admin/usage`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /metering/usage.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/usage" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Consumo en CSV, para facturar {#get-admin-usage-csv}

`GET /admin/usage.csv`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /metering/usage.csv.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/usage.csv" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista y busca usuarios {#get-admin-users}

`GET /admin/users`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /classes/:className.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un usuario {#get-admin-users-objectid}

`GET /admin/users/{objectId}`

**Acceso:** usuario con sesión.

Para usuarios con el rol de administrador (admin.role); ejecuta GET /classes/:className/:objectId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/admin/users/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
