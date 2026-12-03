---
title: "Piezas en caliente (API)"
sidebar_label: "Piezas en caliente"
description: "Las piezas cargadas y su estado; encenderlas o apagarlas sin reiniciar."
tipo: referencia
sidebar_position: 19
generado: zen generate docs
---

# Piezas en caliente

Las piezas cargadas y su estado; encenderlas o apagarlas sin reiniciar.

| Operación                                                                  | Ruta                     | Acceso |
| -------------------------------------------------------------------------- | ------------------------ | ------ |
| [Loaded features and whether each one is on](#get-zen-features)            | `GET /zen/features`      | Master |
| [Turn a loaded feature on or off without restarting](#put-zen-features-id) | `PUT /zen/features/{id}` | Master |

## Loaded features and whether each one is on {#get-zen-features}

`GET /zen/features`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/features" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Turn a loaded feature on or off without restarting {#put-zen-features-id}

`PUT /zen/features/{id}`

**Acceso:** master key.

Turn a loaded feature on or off without restarting. Its routes answer 404 while it is off

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre    | Tipo      | Requerido |
| --------- | --------- | --------- |
| `enabled` | `boolean` | Sí        |

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/features/<id>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'
```

:::info
La master key solo se acepta desde localhost.
:::
