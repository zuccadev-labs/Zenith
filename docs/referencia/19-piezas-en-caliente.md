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

| Operación                                                  | Ruta                     | Acceso |
| ---------------------------------------------------------- | ------------------------ | ------ |
| [Piezas cargadas y si están encendidas](#get-zen-features) | `GET /zen/features`      | Master |
| [Enciende o apaga una pieza cargada](#put-zen-features-id) | `PUT /zen/features/{id}` | Master |

## Piezas cargadas y si están encendidas {#get-zen-features}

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

## Enciende o apaga una pieza cargada {#put-zen-features-id}

`PUT /zen/features/{id}`

**Acceso:** master key.

Sin reiniciar. Sus rutas responden 404 mientras está apagada.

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
