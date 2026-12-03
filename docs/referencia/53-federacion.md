---
title: "Federación (API)"
sidebar_label: "Federación"
description: "Los pares conocidos y las rondas de gossip entre servidores."
tipo: referencia
sidebar_position: 53
generado: zen generate docs
---

# Federación

Los pares conocidos y las rondas de gossip entre servidores.

:::note
Pieza opcional: estas rutas se montan con `features.federation: true` en `zen.config.ts`.
:::

| Operación                                                           | Ruta                      | Acceso |
| ------------------------------------------------------------------- | ------------------------- | ------ |
| [Lanza una ronda de gossip](#post-federation-gossip)                | `POST /federation/gossip` | Master |
| [Lista los nodos conocidos de la federación](#get-federation-peers) | `GET /federation/peers`   | Master |

## Lanza una ronda de gossip {#post-federation-gossip}

`POST /federation/gossip`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/federation/gossip" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los nodos conocidos de la federación {#get-federation-peers}

`GET /federation/peers`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/federation/peers" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
