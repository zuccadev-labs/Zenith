---
title: "Límite de peticiones (API)"
sidebar_label: "Límite de peticiones"
description: "Consultar y reiniciar el contador de peticiones de una clave."
tipo: referencia
sidebar_position: 20
generado: zen generate docs
---

# Límite de peticiones

Consultar y reiniciar el contador de peticiones de una clave.

| Operación                                                              | Ruta                      | Acceso |
| ---------------------------------------------------------------------- | ------------------------- | ------ |
| [Requests counted for a key in the current minute](#get-ratelimit-key) | `GET /ratelimit/{key}`    | Master |
| [Reset the count of a key](#delete-ratelimit-key)                      | `DELETE /ratelimit/{key}` | Master |

## Requests counted for a key in the current minute {#get-ratelimit-key}

`GET /ratelimit/{key}`

**Acceso:** master key.

Requests counted for a key in the current minute (`api:<ip>`, `auth:<ip>`, `key:<id>`)

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `key`  | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/ratelimit/<key>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Reset the count of a key {#delete-ratelimit-key}

`DELETE /ratelimit/{key}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `key`  | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/ratelimit/<key>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
