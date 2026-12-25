---
title: "Límite de peticiones (API)"
sidebar_label: "Límite de peticiones"
description: "Consultar y reiniciar el contador de peticiones de una clave."
tipo: referencia
sidebar_position: 19
generado: zen generate docs
---

# Límite de peticiones

Consultar y reiniciar el contador de peticiones de una clave.

| Operación                                                                    | Ruta                      | Acceso |
| ---------------------------------------------------------------------------- | ------------------------- | ------ |
| [Peticiones contadas para una clave en el minuto actual](#get-ratelimit-key) | `GET /ratelimit/{key}`    | Master |
| [Pone a cero la cuenta de una clave](#delete-ratelimit-key)                  | `DELETE /ratelimit/{key}` | Master |

## Peticiones contadas para una clave en el minuto actual {#get-ratelimit-key}

`GET /ratelimit/{key}`

**Acceso:** master key.

Claves: `api:<ip>`, `auth:<ip>`, `key:<id>`.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `key`  | ruta | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/ratelimit/<key>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Pone a cero la cuenta de una clave {#delete-ratelimit-key}

`DELETE /ratelimit/{key}`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `key`  | ruta | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/ratelimit/<key>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
