---
title: "Colaboración (API)"
sidebar_label: "Colaboración"
description: "Notas, tareas, comentarios y adjuntos vinculados a cualquier registro."
tipo: referencia
sidebar_position: 29
generado: zen generate docs
---

# Colaboración

Notas, tareas, comentarios y adjuntos vinculados a cualquier registro.

| Operación                                                            | Ruta                                                | Acceso  |
| -------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| [Subir Adjunto](#post-zen-attachments)                               | `POST /zen/attachments`                             | Usuario |
| [Eliminar Adjunto](#delete-zen-attachments-objectid)                 | `DELETE /zen/attachments/{objectId}`                | Usuario |
| [Listar Adjuntos](#get-zen-attachments-targetclassname-targetid)     | `GET /zen/attachments/{targetClassName}/{targetId}` | Usuario |
| [Crear Comentario](#post-zen-comments)                               | `POST /zen/comments`                                | Usuario |
| [Editar Comentario](#put-zen-comments-objectid)                      | `PUT /zen/comments/{objectId}`                      | Usuario |
| [Eliminar Comentario](#delete-zen-comments-objectid)                 | `DELETE /zen/comments/{objectId}`                   | Usuario |
| [Listar Comentarios](#get-zen-comments-targetclassname-targetid)     | `GET /zen/comments/{targetClassName}/{targetId}`    | Usuario |
| [Crear Nota](#post-zen-notes)                                        | `POST /zen/notes`                                   | Usuario |
| [Actualizar Nota](#put-zen-notes-objectid)                           | `PUT /zen/notes/{objectId}`                         | Usuario |
| [Eliminar Nota](#delete-zen-notes-objectid)                          | `DELETE /zen/notes/{objectId}`                      | Usuario |
| [Listar Notas de un record](#get-zen-notes-targetclassname-targetid) | `GET /zen/notes/{targetClassName}/{targetId}`       | Usuario |
| [Listar Tareas](#get-zen-tasks)                                      | `GET /zen/tasks`                                    | Usuario |
| [Crear Tarea](#post-zen-tasks)                                       | `POST /zen/tasks`                                   | Usuario |
| [Actualizar Tarea](#put-zen-tasks-objectid)                          | `PUT /zen/tasks/{objectId}`                         | Usuario |
| [Eliminar Tarea](#delete-zen-tasks-objectid)                         | `DELETE /zen/tasks/{objectId}`                      | Usuario |

## Subir Adjunto {#post-zen-attachments}

`POST /zen/attachments`

**Acceso:** usuario con sesión.

Subir Adjunto (multipart)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/attachments" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar Adjunto {#delete-zen-attachments-objectid}

`DELETE /zen/attachments/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/attachments/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Listar Adjuntos {#get-zen-attachments-targetclassname-targetid}

`GET /zen/attachments/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/attachments/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Comentario {#post-zen-comments}

`POST /zen/comments`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/comments" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Editar Comentario {#put-zen-comments-objectid}

`PUT /zen/comments/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/comments/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar Comentario {#delete-zen-comments-objectid}

`DELETE /zen/comments/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/comments/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Listar Comentarios {#get-zen-comments-targetclassname-targetid}

`GET /zen/comments/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/comments/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Nota {#post-zen-notes}

`POST /zen/notes`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/notes" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Nota {#put-zen-notes-objectid}

`PUT /zen/notes/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/notes/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar Nota {#delete-zen-notes-objectid}

`DELETE /zen/notes/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/notes/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Listar Notas de un record {#get-zen-notes-targetclassname-targetid}

`GET /zen/notes/{targetClassName}/{targetId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre            | En   | Tipo     | Requerido |
| ----------------- | ---- | -------- | --------- |
| `targetClassName` | ruta | `string` | Sí        |
| `targetId`        | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/notes/<targetClassName>/<targetId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Listar Tareas {#get-zen-tasks}

`GET /zen/tasks`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/tasks" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Tarea {#post-zen-tasks}

`POST /zen/tasks`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/tasks" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Tarea {#put-zen-tasks-objectid}

`PUT /zen/tasks/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/tasks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar Tarea {#delete-zen-tasks-objectid}

`DELETE /zen/tasks/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/tasks/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
