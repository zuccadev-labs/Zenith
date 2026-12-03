---
title: "ERP (API)"
sidebar_label: "ERP"
description: "Productos, stock, pedidos, facturas y empleados."
tipo: referencia
sidebar_position: 28
generado: zen generate docs
---

# ERP

Productos, stock, pedidos, facturas y empleados.

| Operación                                                    | Ruta                                       | Acceso  |
| ------------------------------------------------------------ | ------------------------------------------ | ------- |
| [Listar Empleados ERP](#get-zen-erp-employees)               | `GET /zen/erp/employees`                   | Master  |
| [Registrar Empleado ERP](#post-zen-erp-employees)            | `POST /zen/erp/employees`                  | Master  |
| [Stock por Producto](#get-zen-erp-inventory-productid-stock) | `GET /zen/erp/inventory/{productId}/stock` | Master  |
| [Listar Facturas ERP](#get-zen-erp-invoices)                 | `GET /zen/erp/invoices`                    | Usuario |
| [Crear Factura ERP](#post-zen-erp-invoices)                  | `POST /zen/erp/invoices`                   | Master  |
| [Obtener Factura por ID](#get-zen-erp-invoices-objectid)     | `GET /zen/erp/invoices/{objectId}`         | Usuario |
| [Actualizar Factura ERP](#put-zen-erp-invoices-objectid)     | `PUT /zen/erp/invoices/{objectId}`         | Master  |
| [Listar Órdenes ERP](#get-zen-erp-orders)                    | `GET /zen/erp/orders`                      | Usuario |
| [Crear Orden ERP](#post-zen-erp-orders)                      | `POST /zen/erp/orders`                     | Master  |
| [Obtener Orden por ID](#get-zen-erp-orders-objectid)         | `GET /zen/erp/orders/{objectId}`           | Usuario |
| [Actualizar Orden ERP](#put-zen-erp-orders-objectid)         | `PUT /zen/erp/orders/{objectId}`           | Master  |
| [Cumplir Orden ERP](#post-zen-erp-orders-orderid-fulfill)    | `POST /zen/erp/orders/{orderId}/fulfill`   | Master  |
| [Listar Productos ERP](#get-zen-erp-products)                | `GET /zen/erp/products`                    | Master  |
| [Crear Producto ERP](#post-zen-erp-products)                 | `POST /zen/erp/products`                   | Master  |
| [Obtener Producto por ID](#get-zen-erp-products-objectid)    | `GET /zen/erp/products/{objectId}`         | Master  |
| [Actualizar Producto ERP](#put-zen-erp-products-objectid)    | `PUT /zen/erp/products/{objectId}`         | Master  |
| [Eliminar Producto ERP](#delete-zen-erp-products-objectid)   | `DELETE /zen/erp/products/{objectId}`      | Master  |

## Listar Empleados ERP {#get-zen-erp-employees}

`GET /zen/erp/employees`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/erp/employees" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Registrar Empleado ERP {#post-zen-erp-employees}

`POST /zen/erp/employees`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre       | Tipo | Requerido |
| ------------ | ---- | --------- |
| `name`       |      | Sí        |
| `email`      |      | Sí        |
| `role`       |      | Sí        |
| `department` |      | Sí        |
| `salary`     |      | Sí        |
| `startDate`  |      | Sí        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/erp/employees" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","email":"<email>","role":"<role>","department":"<department>","salary":"<salary>","startDate":"<startDate>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Stock por Producto {#get-zen-erp-inventory-productid-stock}

`GET /zen/erp/inventory/{productId}/stock`

**Acceso:** master key.

Retorna stock global y desglose por almacén, incluyendo alerta de stock bajo.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `productId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/erp/inventory/<productId>/stock" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Listar Facturas ERP {#get-zen-erp-invoices}

`GET /zen/erp/invoices`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/erp/invoices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Factura ERP {#post-zen-erp-invoices}

`POST /zen/erp/invoices`

**Acceso:** master key.

El número se autogenera si no se provee. Los totales se calculan automáticamente.

**Cuerpo** (`application/json`)

| Nombre     | Tipo | Requerido |
| ---------- | ---- | --------- |
| `customer` |      | Sí        |
| `lines`    |      | Sí        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/erp/invoices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"customer":"<customer>","lines":"<lines>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Obtener Factura por ID {#get-zen-erp-invoices-objectid}

`GET /zen/erp/invoices/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/erp/invoices/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Factura ERP {#put-zen-erp-invoices-objectid}

`PUT /zen/erp/invoices/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/erp/invoices/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Listar Órdenes ERP {#get-zen-erp-orders}

`GET /zen/erp/orders`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/erp/orders" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Orden ERP {#post-zen-erp-orders}

`POST /zen/erp/orders`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre  | Tipo                   | Requerido |
| ------- | ---------------------- | --------- |
| `type`  | `"purchase" \| "sale"` | Sí        |
| `items` | `unknown[]`            | Sí        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/erp/orders" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"type":"purchase","items":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Obtener Orden por ID {#get-zen-erp-orders-objectid}

`GET /zen/erp/orders/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/erp/orders/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Orden ERP {#put-zen-erp-orders-objectid}

`PUT /zen/erp/orders/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/erp/orders/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cumplir Orden ERP {#post-zen-erp-orders-orderid-fulfill}

`POST /zen/erp/orders/{orderId}/fulfill`

**Acceso:** master key.

Deduce inventario. Valida stock suficiente ANTES de modificar (integridad transaccional). Requiere estado 'approved'.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `orderId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/erp/orders/<orderId>/fulfill" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Listar Productos ERP {#get-zen-erp-products}

`GET /zen/erp/products`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/erp/products" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crear Producto ERP {#post-zen-erp-products}

`POST /zen/erp/products`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `sku`         | `string` | Sí        |
| `name`        | `string` | Sí        |
| `salePrice`   | `number` | Sí        |
| `description` | `string` | No        |

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/erp/products" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"<sku>","name":"<name>","salePrice":0}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Obtener Producto por ID {#get-zen-erp-products-objectid}

`GET /zen/erp/products/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualizar Producto ERP {#put-zen-erp-products-objectid}

`PUT /zen/erp/products/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Eliminar Producto ERP {#delete-zen-erp-products-objectid}

`DELETE /zen/erp/products/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1337/zen/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
