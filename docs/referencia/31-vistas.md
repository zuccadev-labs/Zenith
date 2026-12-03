---
title: "Vistas (API)"
sidebar_label: "Vistas"
description: "Vistas guardadas con sus filtros, su orden y sus campos."
tipo: referencia
sidebar_position: 31
generado: zen generate docs
---

# Vistas

Vistas guardadas con sus filtros, su orden y sus campos.

| Operación                                                         | Ruta                           | Acceso  |
| ----------------------------------------------------------------- | ------------------------------ | ------- |
| [Listar Vistas por objectType](#get-zen-views)                    | `GET /zen/views`               | Usuario |
| [Crear Vista con configuración completa](#post-zen-views)         | `POST /zen/views`              | Usuario |
| [Obtener Vista con filtros/sorts/fields](#get-zen-views-objectid) | `GET /zen/views/{objectId}`    | Usuario |
| [Actualizar Vista](#put-zen-views-objectid)                       | `PUT /zen/views/{objectId}`    | Usuario |
| [Eliminar Vista](#delete-zen-views-objectid)                      | `DELETE /zen/views/{objectId}` | Usuario |

## Listar Vistas por objectType {#get-zen-views}

`GET /zen/views`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/views" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Vista con configuración completa {#post-zen-views}

`POST /zen/views`

**Acceso:** usuario con sesión.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/views" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Obtener Vista con filtros/sorts/fields {#get-zen-views-objectid}

`GET /zen/views/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/views/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Vista {#put-zen-views-objectid}

`PUT /zen/views/{objectId}`

**Acceso:** usuario con sesión.

Actualizar Vista (sync filters/sorts)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/views/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Eliminar Vista {#delete-zen-views-objectid}

`DELETE /zen/views/{objectId}`

**Acceso:** usuario con sesión.

Eliminar Vista (cascade)

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/views/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
