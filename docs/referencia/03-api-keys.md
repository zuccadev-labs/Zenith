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

| Operación                                                                 | Ruta                             | Acceso  |
| ------------------------------------------------------------------------- | -------------------------------- | ------- |
| [Lista las API keys de la app](#get-zen-api-keys)                         | `GET /zen/api-keys`              | Usuario |
| [Crea una API key](#post-zen-api-keys)                                    | `POST /zen/api-keys`             | Usuario |
| [Revoca una API key](#post-zen-api-keys-id-revoke)                        | `POST /zen/api-keys/{id}/revoke` | Usuario |
| [Rota una API key con un periodo de gracia](#post-zen-api-keys-id-rotate) | `POST /zen/api-keys/{id}/rotate` | Usuario |

## Lista las API keys de la app {#get-zen-api-keys}

`GET /zen/api-keys`

**Acceso:** usuario con sesión o API key con el scope `keys:manage`.

Solo sus hashes. Con la master key, todas; con una key con keys:manage, ella misma y las que creó.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/api-keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una API key {#post-zen-api-keys}

`POST /zen/api-keys`

**Acceso:** usuario con sesión o API key con el scope `keys:manage`.

La clave en claro se devuelve una sola vez. Los scopes \* y keys:manage piden allowedIps y un expiresIn de 90 días como máximo (ADR-015, ADR-024). Con tenantId, la key es de ese cliente y no admite \* (ADR-022). Una key con keys:manage crea keys dentro de sus scopes, de su lista de IP y de su caducidad, nunca \*, keys:\* ni keys:manage.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/api-keys" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Revoca una API key {#post-zen-api-keys-id-revoke}

`POST /zen/api-keys/{id}/revoke`

**Acceso:** usuario con sesión o API key con el scope `keys:manage`.

Revoca también las keys que ella creó con keys:manage. Una key con keys:manage revoca solo las suyas o a sí misma.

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
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Rota una API key con un periodo de gracia {#post-zen-api-keys-id-rotate}

`POST /zen/api-keys/{id}/rotate`

**Acceso:** usuario con sesión o API key con el scope `keys:manage`.

Una key con keys:manage rota solo las que creó, nunca a sí misma, y la nueva no caduca después que ella.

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
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
