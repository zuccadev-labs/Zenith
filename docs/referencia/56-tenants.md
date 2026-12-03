---
title: "Tenants (API)"
sidebar_label: "Tenants"
description: "Crear, listar y consultar tenants."
tipo: referencia
sidebar_position: 56
generado: zen generate docs
---

# Tenants

Crear, listar y consultar tenants.

:::note
Pieza opcional: estas rutas se montan con `features.multiTenant: true` en `zen.config.ts`.
:::

| Operación                                      | Ruta                      | Acceso |
| ---------------------------------------------- | ------------------------- | ------ |
| [List all tenants](#get-tenants)               | `GET /tenants`            | Master |
| [Create a new tenant](#post-tenants)           | `POST /tenants`           | Master |
| [Get a specific tenant](#get-tenants-tenantid) | `GET /tenants/{tenantId}` | Master |

## List all tenants {#get-tenants}

`GET /tenants`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Create a new tenant {#post-tenants}

`POST /tenants`

**Acceso:** master key.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Get a specific tenant {#get-tenants-tenantid}

`GET /tenants/{tenantId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
