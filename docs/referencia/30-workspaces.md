---
title: "Workspaces (API)"
sidebar_label: "Workspaces"
description: "Miembros e invitaciones de un workspace."
tipo: referencia
sidebar_position: 30
generado: zen generate docs
---

# Workspaces

Miembros e invitaciones de un workspace.

| Operación                                                                         | Ruta                                            | Acceso  |
| --------------------------------------------------------------------------------- | ----------------------------------------------- | ------- |
| [Invita a un miembro al workspace](#post-zen-workspace-workspaceid-invitations)   | `POST /zen/workspace/{workspaceId}/invitations` | Usuario |
| [Lista los miembros del workspace](#get-zen-workspace-workspaceid-members)        | `GET /zen/workspace/{workspaceId}/members`      | Usuario |
| [Acepta una invitación](#post-zen-workspace-invitations-accept)                   | `POST /zen/workspace/invitations/accept`        | Usuario |
| [Lee un miembro](#get-zen-workspace-members-objectid)                             | `GET /zen/workspace/members/{objectId}`         | Usuario |
| [Actualiza el rol o el estado de un miembro](#put-zen-workspace-members-objectid) | `PUT /zen/workspace/members/{objectId}`         | Usuario |
| [Quita un miembro del workspace](#delete-zen-workspace-members-objectid)          | `DELETE /zen/workspace/members/{objectId}`      | Usuario |

## Invita a un miembro al workspace {#post-zen-workspace-workspaceid-invitations}

`POST /zen/workspace/{workspaceId}/invitations`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido |
| ------------- | ---- | -------- | --------- |
| `workspaceId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre  | Tipo                             | Requerido |
| ------- | -------------------------------- | --------- |
| `email` | `string`                         | Sí        |
| `role`  | `"admin" \| "member" \| "guest"` | No        |

**Respuestas**

- `201`: creado. Campos: `objectId`, `email`, `role`, `workspaceId`, `tokenHash`, `invitedBy`, `expiresAt`, `acceptedAt`, `status`, `createdAt`, `updatedAt`, `ACL`, `inviteUrl`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/workspace/<workspaceId>/invitations" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"<email>"}'
```

## Lista los miembros del workspace {#get-zen-workspace-workspaceid-members}

`GET /zen/workspace/{workspaceId}/members`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido |
| ------------- | ---- | -------- | --------- |
| `workspaceId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].user`, `results[].workspaceId`, `results[].role`, `results[].status`, `results[].invitedBy`, `results[].joinedAt`, `results[].avatarUrl`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/workspace/<workspaceId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Acepta una invitación {#post-zen-workspace-invitations-accept}

`POST /zen/workspace/invitations/accept`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido | Descripción                    |
| -------- | -------- | --------- | ------------------------------ |
| `token`  | `string` | Sí        |                                |
| `userId` | `string` | No        | Con la master key, quien entra |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `user`, `workspaceId`, `role`, `status`, `invitedBy`, `joinedAt`, `avatarUrl`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/workspace/invitations/accept" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"token":"<token>"}'
```

## Lee un miembro {#get-zen-workspace-members-objectid}

`GET /zen/workspace/members/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `user`, `workspaceId`, `role`, `status`, `invitedBy`, `joinedAt`, `avatarUrl`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/workspace/members/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza el rol o el estado de un miembro {#put-zen-workspace-members-objectid}

`PUT /zen/workspace/members/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                    | Requerido |
| ----------- | --------------------------------------- | --------- |
| `role`      | `"admin" \| "member" \| "guest"`        | No        |
| `status`    | `"active" \| "inactive" \| "suspended"` | No        |
| `avatarUrl` | `string`                                | No        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `user`, `workspaceId`, `role`, `status`, `invitedBy`, `joinedAt`, `avatarUrl`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/workspace/members/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Quita un miembro del workspace {#delete-zen-workspace-members-objectid}

`DELETE /zen/workspace/members/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/workspace/members/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
