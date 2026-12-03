---
title: "Especificación (API)"
sidebar_label: "Especificación"
description: "La especificación OpenAPI del servidor y su vista Swagger."
tipo: referencia
sidebar_position: 17
generado: zen generate docs
---

# Especificación

La especificación OpenAPI del servidor y su vista Swagger.

| Operación                         | Ruta                | Acceso  |
| --------------------------------- | ------------------- | ------- |
| [OpenAPI Spec](#get-openapi-json) | `GET /openapi.json` | Pública |
| [Swagger UI](#get-swagger)        | `GET /swagger`      | Pública |

## OpenAPI Spec {#get-openapi-json}

`GET /openapi.json`

**Acceso:** pública, sin credenciales.

OpenAPI Spec (JSON)

Returns the full OpenAPI v3.1 spec for this Zenith instance.

**Respuestas**

- `200`: OpenAPI JSON spec.

```bash
curl "http://localhost:1337/openapi.json" \
  -H "X-Parse-Application-Id: miapp"
```

## Swagger UI {#get-swagger}

`GET /swagger`

**Acceso:** pública, sin credenciales.

Interactive Swagger documentation UI.

**Respuestas**

- `200`: HTML Swagger UI.

```bash
curl "http://localhost:1337/swagger" \
  -H "X-Parse-Application-Id: miapp"
```
