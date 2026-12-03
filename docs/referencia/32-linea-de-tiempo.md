---
title: "Línea de tiempo (API)"
sidebar_label: "Línea de tiempo"
description: "La actividad de un registro: notas, tareas, comentarios, adjuntos y actividades."
tipo: referencia
sidebar_position: 32
generado: zen generate docs
---

# Línea de tiempo

La actividad de un registro: notas, tareas, comentarios, adjuntos y actividades.

| Operación                                                               | Ruta                                       | Acceso  |
| ----------------------------------------------------------------------- | ------------------------------------------ | ------- |
| [Timeline unificado de un record](#get-zen-timeline-classname-objectid) | `GET /zen/timeline/{className}/{objectId}` | Usuario |

## Timeline unificado de un record {#get-zen-timeline-classname-objectid}

`GET /zen/timeline/{className}/{objectId}`

**Acceso:** usuario con sesión.

Timeline unificado de un record (Notes/Tasks/Comments/Attachments/Activities)

**Parámetros**

| Nombre      | En       | Tipo      | Requerido | Descripción            |
| ----------- | -------- | --------- | --------- | ---------------------- |
| `className` | ruta     | `string`  | Sí        | Ejemplo: `GameScore`.  |
| `objectId`  | ruta     | `string`  | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `limit`     | consulta | `integer` | No        | Por defecto: `20`.     |
| `skip`      | consulta | `integer` | No        | Por defecto: `0`.      |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/timeline/GameScore/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
