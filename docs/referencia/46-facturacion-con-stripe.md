---
title: "Facturación con Stripe (API)"
sidebar_label: "Facturación con Stripe"
description: "Clientes, suscripciones y el webhook de Stripe."
tipo: referencia
sidebar_position: 46
generado: zen generate docs
---

# Facturación con Stripe

Clientes, suscripciones y el webhook de Stripe.

:::note
Pieza opcional: estas rutas se montan con `features.saas: true` en `zen.config.ts`.
:::

| Operación                                                                | Ruta                          | Acceso  |
| ------------------------------------------------------------------------ | ----------------------------- | ------- |
| [Crea un cliente de Stripe para un usuario](#post-billing-customers)     | `POST /billing/customers`     | Master  |
| [Suscribe un cliente de Stripe a un precio](#post-billing-subscriptions) | `POST /billing/subscriptions` | Master  |
| [Recibe los eventos del webhook de Stripe](#post-billing-webhook)        | `POST /billing/webhook`       | Pública |

## Crea un cliente de Stripe para un usuario {#post-billing-customers}

`POST /billing/customers`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `userId` | `string` | Sí        |
| `email`  | `string` | No        |
| `name`   | `string` | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/billing/customers" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Suscribe un cliente de Stripe a un precio {#post-billing-subscriptions}

`POST /billing/subscriptions`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre       | Tipo      | Requerido | Descripción         |
| ------------ | --------- | --------- | ------------------- |
| `customerId` | `string`  | Sí        |                     |
| `priceId`    | `string`  | Sí        | El precio de Stripe |
| `trialDays`  | `integer` | No        |                     |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/billing/subscriptions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"customerId":"<customerId>","priceId":"<priceId>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Recibe los eventos del webhook de Stripe {#post-billing-webhook}

`POST /billing/webhook`

**Acceso:** pública, sin credenciales.

Comprueba la cabecera Stripe-Signature.

**Cuerpo** (`application/json`)

El evento, tal como Stripe lo firma.

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/billing/webhook" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```
