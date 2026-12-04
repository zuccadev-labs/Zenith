---
title: "API keys (API)"
sidebar_label: "API keys"
description: "Crear, listar, revocar y rotar las API keys de la app."
tipo: referencia
sidebar_position: 3
generado: zen generate docs
---

# API keys

Crear, listar, revocar y rotar las API keys de la app.

| Operación                                                                 | Ruta                             | Acceso |
| ------------------------------------------------------------------------- | -------------------------------- | ------ |
| [Lista las API keys de la app](#get-zen-api-keys)                         | `GET /zen/api-keys`              | Master |
| [Crea una API key](#post-zen-api-keys)                                    | `POST /zen/api-keys`             | Master |
| [Revoca una API key](#post-zen-api-keys-id-revoke)                        | `POST /zen/api-keys/{id}/revoke` | Master |
| [Rota una API key con un periodo de gracia](#post-zen-api-keys-id-rotate) | `POST /zen/api-keys/{id}/rotate` | Master |

## Lista las API keys de la app {#get-zen-api-keys}

`GET /zen/api-keys`

**Acceso:** master key.

Solo sus hashes.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/api-keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea una API key {#post-zen-api-keys}

`POST /zen/api-keys`

**Acceso:** master key.

La clave en claro se devuelve una sola vez. El scope \* pide allowedIps y un expiresIn de 90 días como máximo (ADR-015). Con tenantId, la key es de ese cliente y no admite \* (ADR-022).

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/api-keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Revoca una API key {#post-zen-api-keys-id-revoke}

`POST /zen/api-keys/{id}/revoke`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/api-keys/<id>/revoke" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Rota una API key con un periodo de gracia {#post-zen-api-keys-id-rotate}

`POST /zen/api-keys/{id}/rotate`

**Acceso:** master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/api-keys/<id>/rotate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
