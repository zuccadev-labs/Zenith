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

| Operación                                                             | Ruta                             | Acceso |
| --------------------------------------------------------------------- | -------------------------------- | ------ |
| [List the app's API keys](#get-zen-api-keys)                          | `GET /zen/api-keys`              | Master |
| [Create an API key](#post-zen-api-keys)                               | `POST /zen/api-keys`             | Master |
| [Revoke an API key](#post-zen-api-keys-id-revoke)                     | `POST /zen/api-keys/{id}/revoke` | Master |
| [Rotate an API key with a grace period](#post-zen-api-keys-id-rotate) | `POST /zen/api-keys/{id}/rotate` | Master |

## List the app's API keys {#get-zen-api-keys}

`GET /zen/api-keys`

**Acceso:** master key.

List the app's API keys (hashes only)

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

## Create an API key {#post-zen-api-keys}

`POST /zen/api-keys`

**Acceso:** master key.

Create an API key; the plaintext is returned once. Scope \* needs allowedIps and expiresIn of at most 90 days (ADR-015)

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

## Revoke an API key {#post-zen-api-keys-id-revoke}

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

## Rotate an API key with a grace period {#post-zen-api-keys-id-rotate}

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
