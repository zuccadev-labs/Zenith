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

| Operación                          | Ruta               | Acceso  |
| ---------------------------------- | ------------------ | ------- |
| [Rechazado](#get-login)            | `GET /login`       | Pública |
| [Inicia sesión](#post-login)       | `POST /login`      | Pública |
| [Cierra la sesión](#post-logout)   | `POST /logout`     | Pública |
| [Sesión actual](#get-sessions-me)  | `GET /sessions/me` | Pública |
| [Registra un usuario](#post-users) | `POST /users`      | Pública |
| [Usuario actual](#get-users-me)    | `GET /users/me`    | Pública |

## Rechazado {#get-login}

`GET /login`

**Acceso:** pública, sin credenciales.

Las credenciales van con POST /login.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/login" \
  -H "X-Parse-Application-Id: miapp"
```

## Inicia sesión {#post-login}

`POST /login`

**Acceso:** pública, sin credenciales.

Con username o email y password.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/login" \
  -H "X-Parse-Application-Id: miapp"
```

## Cierra la sesión {#post-logout}

`POST /logout`

**Acceso:** pública, sin credenciales.

Cierra también la sesión de engine-auth.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/logout" \
  -H "X-Parse-Application-Id: miapp"
```

## Sesión actual {#get-sessions-me}

`GET /sessions/me`

**Acceso:** pública, sin credenciales.

Sesión actual (Parse Server)

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/sessions/me" \
  -H "X-Parse-Application-Id: miapp"
```

## Registra un usuario {#post-users}

`POST /users`

**Acceso:** pública, sin credenciales.

Crea la cuenta de engine-auth y el perfil de Parse.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/users" \
  -H "X-Parse-Application-Id: miapp"
```

## Usuario actual {#get-users-me}

`GET /users/me`

**Acceso:** pública, sin credenciales.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/users/me" \
  -H "X-Parse-Application-Id: miapp"
```
