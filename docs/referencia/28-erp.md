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

| Operación                                                                      | Ruta                                         | Acceso  |
| ------------------------------------------------------------------------------ | -------------------------------------------- | ------- |
| [Lista los empleados](#get-zen-erp-employees)                                  | `GET /zen/erp/employees`                     | Master  |
| [Registra un empleado](#post-zen-erp-employees)                                | `POST /zen/erp/employees`                    | Master  |
| [Stock de un producto](#get-zen-erp-inventory-productid-stock)                 | `GET /zen/erp/inventory/{productId}/stock`   | Master  |
| [Movimientos del stock](#get-zen-erp-inventory-movements)                      | `GET /zen/erp/inventory/movements`           | Master  |
| [Lista las facturas](#get-zen-erp-invoices)                                    | `GET /zen/erp/invoices`                      | Usuario |
| [Crea una factura](#post-zen-erp-invoices)                                     | `POST /zen/erp/invoices`                     | Master  |
| [Lee una factura](#get-zen-erp-invoices-objectid)                              | `GET /zen/erp/invoices/{objectId}`           | Usuario |
| [Actualiza una factura](#put-zen-erp-invoices-objectid)                        | `PUT /zen/erp/invoices/{objectId}`           | Master  |
| [Lista los pedidos](#get-zen-erp-orders)                                       | `GET /zen/erp/orders`                        | Usuario |
| [Crea un pedido](#post-zen-erp-orders)                                         | `POST /zen/erp/orders`                       | Master  |
| [Lee un pedido](#get-zen-erp-orders-objectid)                                  | `GET /zen/erp/orders/{objectId}`             | Usuario |
| [Actualiza un pedido](#put-zen-erp-orders-objectid)                            | `PUT /zen/erp/orders/{objectId}`             | Master  |
| [Completa un pedido](#post-zen-erp-orders-orderid-fulfill)                     | `POST /zen/erp/orders/{orderId}/fulfill`     | Master  |
| [Lista los productos](#get-zen-erp-products)                                   | `GET /zen/erp/products`                      | Master  |
| [Crea un producto](#post-zen-erp-products)                                     | `POST /zen/erp/products`                     | Master  |
| [Lee un producto](#get-zen-erp-products-objectid)                              | `GET /zen/erp/products/{objectId}`           | Master  |
| [Actualiza un producto](#put-zen-erp-products-objectid)                        | `PUT /zen/erp/products/{objectId}`           | Master  |
| [Borra un producto](#delete-zen-erp-products-objectid)                         | `DELETE /zen/erp/products/{objectId}`        | Master  |
| [Ajusta el stock de un producto a mano](#post-zen-erp-products-objectid-stock) | `POST /zen/erp/products/{objectId}/stock`    | Master  |
| [Pasa unidades de un almacén a otro](#post-zen-erp-products-objectid-transfer) | `POST /zen/erp/products/{objectId}/transfer` | Master  |
| [Lista los almacenes](#get-zen-erp-warehouses)                                 | `GET /zen/erp/warehouses`                    | Master  |
| [Crea un almacén](#post-zen-erp-warehouses)                                    | `POST /zen/erp/warehouses`                   | Master  |
| [Lee un almacén](#get-zen-erp-warehouses-objectid)                             | `GET /zen/erp/warehouses/{objectId}`         | Master  |
| [Cambia un almacén](#put-zen-erp-warehouses-objectid)                          | `PUT /zen/erp/warehouses/{objectId}`         | Master  |
| [Lo que hay en un almacén](#get-zen-erp-warehouses-objectid-stock)             | `GET /zen/erp/warehouses/{objectId}/stock`   | Master  |

## Lista los empleados {#get-zen-erp-employees}

`GET /zen/erp/employees`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].email`, `results[].role`, `results[].department`, `results[].salary`, `results[].currency`, `results[].startDate`, `results[].status`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/employees" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Registra un empleado {#post-zen-erp-employees}

`POST /zen/erp/employees`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre       | Tipo                 | Requerido |
| ------------ | -------------------- | --------- |
| `name`       | `string`             | Sí        |
| `email`      | `string`             | Sí        |
| `role`       | `string`             | Sí        |
| `department` | `string`             | Sí        |
| `salary`     | `number`             | Sí        |
| `currency`   | `string`             | No        |
| `startDate`  | `string (date-time)` | Sí        |
| `status`     | `string`             | No        |

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `email`, `role`, `department`, `salary`, `currency`, `startDate`, `status`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/erp/employees" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","email":"<email>","role":"<role>","department":"<department>","salary":0,"startDate":"<startDate>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Stock de un producto {#get-zen-erp-inventory-productid-stock}

`GET /zen/erp/inventory/{productId}/stock`

**Acceso:** master key.

Retorna stock global y desglose por almacén, incluyendo alerta de stock bajo.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `productId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `productId`, `productName`, `globalStock`, `minStockQty`, `isLowStock`, `warehouseBreakdown`, `warehouseBreakdown[].product`, `warehouseBreakdown[].warehouse`, `warehouseBreakdown[].warehouseName`, `warehouseBreakdown[].status`, `warehouseBreakdown[].isDefault`, `warehouseBreakdown[].quantity`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/inventory/<productId>/stock" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Movimientos del stock {#get-zen-erp-inventory-movements}

`GET /zen/erp/inventory/movements`

**Acceso:** master key.

Cada entrada, salida, ajuste y traspaso, el más reciente primero: qué, cuánto, de dónde a dónde, quién (sin user, la master key), cuándo y por qué.

**Parámetros**

| Nombre        | En       | Tipo     | Requerido |
| ------------- | -------- | -------- | --------- |
| `productId`   | consulta | `string` | No        |
| `warehouseId` | consulta | `string` | No        |
| `orderId`     | consulta | `string` | No        |
| `type`        | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].product`, `results[].productName`, `results[].qty`, `results[].change`, `results[].from`, `results[].to`, `results[].order`, `results[].reason`, `results[].user`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/inventory/movements" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista las facturas {#get-zen-erp-invoices}

`GET /zen/erp/invoices`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].number`, `results[].series`, `results[].seq`, `results[].customer`, `results[].account`, `results[].order`, `results[].currency`, `results[].notes`, `results[].lines`, `results[].subtotal`, `results[].tax`, `results[].total`, `results[].status`, `results[].dueDate`, `results[].paidAt`, `results[].paidAmount`, `results[].refundedAmount`, `results[].waivedAmount`, `results[].lastPayment`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].pendingAmount`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/invoices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una factura {#post-zen-erp-invoices}

`POST /zen/erp/invoices`

**Acceso:** master key.

Nace como borrador, sin número: toma el siguiente de su serie al pasar a sent. Los totales se calculan automáticamente.

**Cuerpo** (`application/json`)

| Nombre           | Tipo                 | Requerido | Descripción           |
| ---------------- | -------------------- | --------- | --------------------- |
| `number`         | `string`             | No        |                       |
| `series`         | `string`             | No        |                       |
| `seq`            | `number`             | No        |                       |
| `customer`       | `object`             | No        | Un puntero a \\_User  |
| `account`        | `object`             | No        | Un puntero a Account  |
| `order`          | `object`             | No        | Un puntero a ErpOrder |
| `currency`       | `string`             | No        |                       |
| `notes`          | `string`             | No        |                       |
| `lines`          | `unknown[]`          | Sí        |                       |
| `subtotal`       | `number`             | No        |                       |
| `tax`            | `number`             | No        |                       |
| `total`          | `number`             | No        |                       |
| `status`         | `string`             | No        |                       |
| `dueDate`        | `string (date-time)` | No        |                       |
| `paidAt`         | `string (date-time)` | No        |                       |
| `paidAmount`     | `number`             | No        |                       |
| `refundedAmount` | `number`             | No        |                       |
| `waivedAmount`   | `number`             | No        |                       |
| `lastPayment`    | `string`             | No        |                       |

**Respuestas**

- `201`: creado. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `createdAt`, `updatedAt`, `ACL`, `pendingAmount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/erp/invoices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"lines":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee una factura {#get-zen-erp-invoices-objectid}

`GET /zen/erp/invoices/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `createdAt`, `updatedAt`, `ACL`, `pendingAmount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/invoices/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza una factura {#put-zen-erp-invoices-objectid}

`PUT /zen/erp/invoices/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre           | Tipo                 | Requerido | Descripción           |
| ---------------- | -------------------- | --------- | --------------------- |
| `number`         | `string`             | No        |                       |
| `series`         | `string`             | No        |                       |
| `seq`            | `number`             | No        |                       |
| `customer`       | `object`             | No        | Un puntero a \\_User  |
| `account`        | `object`             | No        | Un puntero a Account  |
| `order`          | `object`             | No        | Un puntero a ErpOrder |
| `currency`       | `string`             | No        |                       |
| `notes`          | `string`             | No        |                       |
| `lines`          | `unknown[]`          | No        |                       |
| `subtotal`       | `number`             | No        |                       |
| `tax`            | `number`             | No        |                       |
| `total`          | `number`             | No        |                       |
| `status`         | `string`             | No        |                       |
| `dueDate`        | `string (date-time)` | No        |                       |
| `paidAt`         | `string (date-time)` | No        |                       |
| `paidAmount`     | `number`             | No        |                       |
| `refundedAmount` | `number`             | No        |                       |
| `waivedAmount`   | `number`             | No        |                       |
| `lastPayment`    | `string`             | No        |                       |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `createdAt`, `updatedAt`, `ACL`, `pendingAmount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/erp/invoices/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los pedidos {#get-zen-erp-orders}

`GET /zen/erp/orders`

**Acceso:** usuario con sesión.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].status`, `results[].customer`, `results[].supplier`, `results[].number`, `results[].series`, `results[].seq`, `results[].account`, `results[].vendor`, `results[].warehouse`, `results[].currency`, `results[].notes`, `results[].items`, `results[].subtotal`, `results[].tax`, `results[].total`, `results[].expectedAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/orders" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un pedido {#post-zen-erp-orders}

`POST /zen/erp/orders`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                   | Requerido | Descripción                                          |
| ----------- | ---------------------- | --------- | ---------------------------------------------------- |
| `type`      | `"purchase" \| "sale"` | Sí        |                                                      |
| `items`     | `unknown[]`            | Sí        |                                                      |
| `warehouse` | `object`               | No        | Un puntero a Warehouse: de dónde sale o a cuál entra |

**Respuestas**

- `201`: creado. Campos: `objectId`, `type`, `status`, `customer`, `supplier`, `number`, `series`, `seq`, `account`, `vendor`, `warehouse`, `currency`, `notes`, `items`, `subtotal`, `tax`, `total`, `expectedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/erp/orders" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"type":"purchase","items":[]}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un pedido {#get-zen-erp-orders-objectid}

`GET /zen/erp/orders/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `status`, `customer`, `supplier`, `number`, `series`, `seq`, `account`, `vendor`, `warehouse`, `currency`, `notes`, `items`, `subtotal`, `tax`, `total`, `expectedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/orders/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza un pedido {#put-zen-erp-orders-objectid}

`PUT /zen/erp/orders/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre       | Tipo                 | Requerido | Descripción            |
| ------------ | -------------------- | --------- | ---------------------- |
| `type`       | `string`             | No        |                        |
| `status`     | `string`             | No        |                        |
| `customer`   | `object`             | No        | Un puntero a \\_User   |
| `supplier`   | `object`             | No        | Un puntero a \\_User   |
| `number`     | `string`             | No        |                        |
| `series`     | `string`             | No        |                        |
| `seq`        | `number`             | No        |                        |
| `account`    | `object`             | No        | Un puntero a Account   |
| `vendor`     | `object`             | No        | Un puntero a Supplier  |
| `warehouse`  | `object`             | No        | Un puntero a Warehouse |
| `currency`   | `string`             | No        |                        |
| `notes`      | `string`             | No        |                        |
| `items`      | `unknown[]`          | No        |                        |
| `subtotal`   | `number`             | No        |                        |
| `tax`        | `number`             | No        |                        |
| `total`      | `number`             | No        |                        |
| `expectedAt` | `string (date-time)` | No        |                        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `status`, `customer`, `supplier`, `number`, `series`, `seq`, `account`, `vendor`, `warehouse`, `currency`, `notes`, `items`, `subtotal`, `tax`, `total`, `expectedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/erp/orders/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Completa un pedido {#post-zen-erp-orders-orderid-fulfill}

`POST /zen/erp/orders/{orderId}/fulfill`

**Acceso:** master key.

Una venta deduce inventario; una compra lo suma, en el almacén del pedido (warehouse) o, sin él, en el principal. Valida stock suficiente ANTES de modificar (integridad transaccional). Requiere estado 'approved'.

**Parámetros**

| Nombre    | En   | Tipo     | Requerido |
| --------- | ---- | -------- | --------- |
| `orderId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `success`, `message`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/erp/orders/<orderId>/fulfill" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los productos {#get-zen-erp-products}

`GET /zen/erp/products`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].sku`, `results[].name`, `results[].description`, `results[].salePrice`, `results[].costPrice`, `results[].stockQty`, `results[].stockElsewhere`, `results[].lastMovement`, `results[].minStockQty`, `results[].category`, `results[].barcode`, `results[].unit`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/products" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea un producto {#post-zen-erp-products}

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

- `201`: creado. Campos: `objectId`, `sku`, `name`, `description`, `salePrice`, `costPrice`, `stockQty`, `stockElsewhere`, `lastMovement`, `minStockQty`, `category`, `barcode`, `unit`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/erp/products" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"<sku>","name":"<name>","salePrice":0}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un producto {#get-zen-erp-products-objectid}

`GET /zen/erp/products/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `sku`, `name`, `description`, `salePrice`, `costPrice`, `stockQty`, `stockElsewhere`, `lastMovement`, `minStockQty`, `category`, `barcode`, `unit`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza un producto {#put-zen-erp-products-objectid}

`PUT /zen/erp/products/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `sku`         | `string` | No        |
| `name`        | `string` | No        |
| `description` | `string` | No        |
| `salePrice`   | `number` | No        |
| `costPrice`   | `number` | No        |
| `stockQty`    | `number` | No        |
| `minStockQty` | `number` | No        |
| `category`    | `string` | No        |
| `barcode`     | `string` | No        |
| `unit`        | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `sku`, `name`, `description`, `salePrice`, `costPrice`, `stockQty`, `stockElsewhere`, `lastMovement`, `minStockQty`, `category`, `barcode`, `unit`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Borra un producto {#delete-zen-erp-products-objectid}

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
curl -X DELETE "http://localhost:1409/zen/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Ajusta el stock de un producto a mano {#post-zen-erp-products-objectid-stock}

`POST /zen/erp/products/{objectId}/stock`

**Acceso:** master key.

Suma o quita unidades (un recuento, una pérdida, una devolución) en un almacén; sin warehouseId, en el principal. Nunca deja menos de cero: responde 409. Queda como movimiento, con su motivo.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido |
| ------------- | -------- | --------- |
| `change`      | `number` | Sí        |
| `reason`      | `string` | Sí        |
| `warehouseId` | `string` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `sku`, `name`, `description`, `salePrice`, `costPrice`, `stockQty`, `stockElsewhere`, `lastMovement`, `minStockQty`, `category`, `barcode`, `unit`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/erp/products/xWMyZ4YYGX/stock" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"change":0,"reason":"<reason>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Pasa unidades de un almacén a otro {#post-zen-erp-products-objectid-transfer}

`POST /zen/erp/products/{objectId}/transfer`

**Acceso:** master key.

En una sola escritura: o pasan todas o ninguna, y el total no cambia. Si no hay bastantes responde 409. El de destino tiene que estar activo.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre            | Tipo     | Requerido |
| ----------------- | -------- | --------- |
| `fromWarehouseId` | `string` | Sí        |
| `toWarehouseId`   | `string` | Sí        |
| `qty`             | `number` | Sí        |
| `reason`          | `string` | Sí        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `productId`, `stockQty`, `warehouses`, `warehouses[].product`, `warehouses[].warehouse`, `warehouses[].warehouseName`, `warehouses[].status`, `warehouses[].isDefault`, `warehouses[].quantity`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/erp/products/xWMyZ4YYGX/transfer" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"fromWarehouseId":"<fromWarehouseId>","toWarehouseId":"<toWarehouseId>","qty":0,"reason":"<reason>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los almacenes {#get-zen-erp-warehouses}

`GET /zen/erp/warehouses`

**Acceso:** master key.

Vacía mientras no crees el primero.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].code`, `results[].address`, `results[].manager`, `results[].status`, `results[].isDefault`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/warehouses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea un almacén {#post-zen-erp-warehouses}

`POST /zen/erp/warehouses`

**Acceso:** master key.

Con el primero nace también el principal (objectId main), que se queda con todo el stock que ya había.

**Cuerpo** (`application/json`)

| Nombre    | Tipo                     | Requerido |
| --------- | ------------------------ | --------- |
| `name`    | `string`                 | Sí        |
| `code`    | `string \| null`         | No        |
| `address` | `string \| null`         | No        |
| `status`  | `"active" \| "inactive"` | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `code`, `address`, `manager`, `status`, `isDefault`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/erp/warehouses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee un almacén {#get-zen-erp-warehouses-objectid}

`GET /zen/erp/warehouses/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `code`, `address`, `manager`, `status`, `isDefault`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/warehouses/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia un almacén {#put-zen-erp-warehouses-objectid}

`PUT /zen/erp/warehouses/{objectId}`

**Acceso:** master key.

Uno inactive no recibe unidades ni vende las que tiene; se vacía con traspasos. El principal siempre está activo.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre    | Tipo                     | Requerido |
| --------- | ------------------------ | --------- |
| `name`    | `string`                 | No        |
| `code`    | `string \| null`         | No        |
| `address` | `string \| null`         | No        |
| `status`  | `"active" \| "inactive"` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `code`, `address`, `manager`, `status`, `isDefault`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/erp/warehouses/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lo que hay en un almacén {#get-zen-erp-warehouses-objectid-stock}

`GET /zen/erp/warehouses/{objectId}/stock`

**Acceso:** master key.

Los productos con unidades en él. Acepta where, order, limit, skip y count, sobre los campos del producto. Necesita MongoDB.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].productId`, `results[].sku`, `results[].name`, `results[].unit`, `results[].quantity`, `results[].total`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/erp/warehouses/xWMyZ4YYGX/stock" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
