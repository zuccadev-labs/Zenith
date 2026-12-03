---
title: "Push (API)"
sidebar_label: "Push"
description: "Enviar notificaciones push."
tipo: referencia
sidebar_position: 55
generado: zen generate docs
---

# Push

Enviar notificaciones push.

:::note
Pieza opcional: estas rutas se montan con `features.push: true` en `zen.config.ts`.
:::

| Operación                                 | Ruta         | Acceso |
| ----------------------------------------- | ------------ | ------ |
| [Envía una notificación push](#post-push) | `POST /push` | Master |

## Envía una notificación push {#post-push}

`POST /push`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/push" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
