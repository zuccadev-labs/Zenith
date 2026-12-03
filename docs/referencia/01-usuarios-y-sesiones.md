---
title: "Usuarios y sesiones (API)"
sidebar_label: "Usuarios y sesiones"
description: "Registro, inicio y cierre de sesión, la sesión y el usuario actuales."
tipo: referencia
sidebar_position: 1
generado: zen generate docs
---

# Usuarios y sesiones

Registro, inicio y cierre de sesión, la sesión y el usuario actuales.

| Operación                           | Ruta               | Acceso  |
| ----------------------------------- | ------------------ | ------- |
| [Refused](#get-login)               | `GET /login`       | Pública |
| [Log in](#post-login)               | `POST /login`      | Pública |
| [Log out](#post-logout)             | `POST /logout`     | Pública |
| [Current session](#get-sessions-me) | `GET /sessions/me` | Pública |
| [Sign up](#post-users)              | `POST /users`      | Pública |
| [Current user](#get-users-me)       | `GET /users/me`    | Pública |

## Refused {#get-login}

`GET /login`

**Acceso:** pública, sin credenciales.

Refused: send the credentials with POST /login

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/login" \
  -H "X-Parse-Application-Id: miapp"
```

## Log in {#post-login}

`POST /login`

**Acceso:** pública, sin credenciales.

Log in (username or email, password)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/login" \
  -H "X-Parse-Application-Id: miapp"
```

## Log out {#post-logout}

`POST /logout`

**Acceso:** pública, sin credenciales.

Log out (ends the engine-auth session too)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/logout" \
  -H "X-Parse-Application-Id: miapp"
```

## Current session {#get-sessions-me}

`GET /sessions/me`

**Acceso:** pública, sin credenciales.

Current session (Parse Server)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/sessions/me" \
  -H "X-Parse-Application-Id: miapp"
```

## Sign up {#post-users}

`POST /users`

**Acceso:** pública, sin credenciales.

Sign up (engine-auth account + Parse profile)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/users" \
  -H "X-Parse-Application-Id: miapp"
```

## Current user {#get-users-me}

`GET /users/me`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/users/me" \
  -H "X-Parse-Application-Id: miapp"
```
