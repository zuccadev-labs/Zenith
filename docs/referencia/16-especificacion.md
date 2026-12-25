---
title: "Especificación (API)"
sidebar_label: "Especificación"
description: "La especificación OpenAPI del servidor y su vista Swagger."
tipo: referencia
sidebar_position: 16
generado: zen generate docs
---

# Especificación

La especificación OpenAPI del servidor y su vista Swagger.

| Operación                                   | Ruta                | Acceso  |
| ------------------------------------------- | ------------------- | ------- |
| [Especificación OpenAPI](#get-openapi-json) | `GET /openapi.json` | Pública |
| [Swagger UI](#get-swagger)                  | `GET /swagger`      | Pública |

## Especificación OpenAPI {#get-openapi-json}

`GET /openapi.json`

**Acceso:** pública, sin credenciales.

Especificación OpenAPI (JSON)

La especificación OpenAPI 3.1 completa de esta instancia de Zenith.

**Respuestas**

- `200`: OpenAPI JSON spec.

```bash
curl "http://localhost:1409/openapi.json" \
  -H "X-Parse-Application-Id: miapp"
```

## Swagger UI {#get-swagger}

`GET /swagger`

**Acceso:** pública, sin credenciales.

Documentación interactiva con Swagger UI.

**Respuestas**

- `200`: HTML Swagger UI. `text/html`.

```bash
curl "http://localhost:1409/swagger" \
  -H "X-Parse-Application-Id: miapp"
```
