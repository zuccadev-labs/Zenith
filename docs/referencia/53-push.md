---
title: "Push (API)"
sidebar_label: "Push"
description: "Enviar notificaciones push."
tipo: referencia
sidebar_position: 53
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

Como en Parse: channels y/o where sobre \_Installation, y data. Además, roles y segments (listas de 1 a 50 nombres) limitan el envío a las instalaciones cuyo user tiene uno de esos roles (también heredados) o está en uno de esos segmentos; solos, envían a todas las instalaciones de esos usuarios. segments necesita la pieza segmentation.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/push" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
