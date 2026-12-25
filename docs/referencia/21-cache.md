---
title: "Caché (API)"
sidebar_label: "Caché"
description: "Leer e invalidar valores de la caché."
tipo: referencia
sidebar_position: 21
generado: zen generate docs
---

# Caché

Leer e invalidar valores de la caché.

| Operación                                           | Ruta                  | Acceso |
| --------------------------------------------------- | --------------------- | ------ |
| [Lee un valor de la caché](#get-cache-key)          | `GET /cache/{key}`    | Master |
| [Invalida una clave de la caché](#delete-cache-key) | `DELETE /cache/{key}` | Master |

## Lee un valor de la caché {#get-cache-key}

`GET /cache/{key}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `key`  | ruta | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/cache/<key>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Invalida una clave de la caché {#delete-cache-key}

`DELETE /cache/{key}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `key`  | ruta | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/cache/<key>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
