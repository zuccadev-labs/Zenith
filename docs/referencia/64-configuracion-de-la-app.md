---
title: "Configuración de la app (API)"
sidebar_label: "Configuración de la app"
description: "Los parámetros de la app (Parse Config), los que solo ve la master key, y la versión y funciones del servidor."
tipo: referencia
sidebar_position: 64
generado: zen generate docs
---

# Configuración de la app

Los parámetros de la app (Parse Config), los que solo ve la master key, y la versión y funciones del servidor.

| Operación                                                          | Ruta              | Acceso  |
| ------------------------------------------------------------------ | ----------------- | ------- |
| [Lee los parámetros de la app](#get-config)                        | `GET /config`     | Pública |
| [Cambia parámetros de la app](#put-config)                         | `PUT /config`     | Master  |
| [Versión y funciones del servidor, como en Parse](#get-serverinfo) | `GET /serverInfo` | Master  |

## Lee los parámetros de la app {#get-config}

`GET /config`

**Acceso:** pública, sin credenciales.

Lee los parámetros de la app (Parse Config)

Los parámetros solo de master no salen sin la master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/config" \
  -H "X-Parse-Application-Id: miapp"
```

## Cambia parámetros de la app {#put-config}

`PUT /config`

**Acceso:** master key.

Cada parámetro se pone o se borra con `{"__op": "Delete"}`; los demás se quedan.

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/config" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Versión y funciones del servidor, como en Parse {#get-serverinfo}

`GET /serverInfo`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/serverInfo" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
