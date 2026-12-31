---
description: "Contactos, oportunidades y ventas con dueño y equipo, y productos, pedidos y facturas con control de stock, sin escribir las clases."
tipo: guia
---

# ¿Cómo llevo clientes, ventas y pedidos?

Con las piezas `crm` (contactos, leads y deals) y `erp` (productos, pedidos, facturas y empleados). Traen las clases, los
permisos y la lógica que más se repite: puntuar un lead, convertirlo en venta, descontar el stock una sola vez. Si tu
app solo necesita una lista de clientes, una [clase tuya](./02-objetos.md) es más simple.

Las dos vienen encendidas. Para quitarlas: `features: { crm: false, erp: false }`.

## Quién ve qué

| Datos                           | Los crea y cambia                    | Los lee                                 |
| ------------------------------- | ------------------------------------ | --------------------------------------- |
| `Contact`, `Lead`, `Deal`       | El usuario que los crea, y su equipo | Lo mismo                                |
| `ErpOrder`, `Invoice`           | La master key                        | El cliente (y el proveedor) que nombran |
| `Product`, `Employee`, el stock | La master key                        | La master key                           |

- El dueño de un registro es quien lo crea. Lo comparte con su `ACL`, o entero con un equipo escribiendo `workspaceId`
  ([Trabajar en equipo](./66-trabajo-en-equipo.md)). Un registro ajeno responde 404, como si no existiera.
- Estas clases no se leen ni se escriben por `/classes`: solo por sus rutas.
- Una API key no entra: no es una persona a la que pueda pertenecer un contacto.

## Del contacto a la venta

```bash title="Un atajo para las peticiones"
export ZEN=http://localhost:1409 APP=miapp       # TOKEN: el sessionToken del usuario; MASTER_KEY: la master key
pedir() { curl -sS -X "$1" "$ZEN$2" -H "X-Parse-Application-Id: $APP" -H "Content-Type: application/json" "${@:3}"; }
zen()   { pedir "$1" "$2" -H "X-Parse-Session-Token: $TOKEN" ${3:+-d "$3"}; }      # como el usuario
admin() { pedir "$1" "$2" -H "X-Parse-Master-Key: $MASTER_KEY" ${3:+-d "$3"}; }    # como el servidor
```

`CLIENTE` es el `objectId` del usuario que compra, el mismo de `TOKEN` en este ejemplo.

```bash title="Un contacto y su lead"
CONTACTO=$(zen POST /zen/crm/contacts '{
  "name": "Marta Ruiz", "email": "marta@example.com", "company": "Ruiz S. L.", "tags": ["web"]
}' | jq -r .objectId)

LEAD=$(zen POST /zen/crm/leads "{ \"contactId\": \"$CONTACTO\", \"value\": 3000, \"currency\": \"EUR\" }" | jq -r .objectId)
zen POST /zen/crm/leads/$LEAD/qualify
```

`qualify` puntúa el lead por su etapa, su valor y las actividades que tiene, y guarda la nota en `score`:

```json title="Respuesta"
{ "leadId": "6b2e…", "score": 3, "breakdown": { "activityScore": 0, "valueScore": 3, "stageScore": 10 } }
```

```bash title="El lead pasa a ser un deal"
DEAL=$(zen POST /zen/crm/leads/$LEAD/convert '{ "dealTitle": "Web de Ruiz", "stage": "proposal" }' | jq -r .deal.objectId)
zen PUT /zen/crm/deals/$DEAL '{ "stage": "won" }'
zen GET /zen/crm/pipeline/summary
```

`pipeline/summary` agrupa por etapa los deals que puedes leer, con cuántos hay y cuánto suman: es lo que pinta un
tablero. Usa `totals`, que separa las monedas: `totalAmount` y `grandTotal` las suman juntas. Con `?deals=0` no trae los
deals, solo las cuentas.

Las etapas de un lead son fijas (`new`, `contacted`, `qualified`, `proposal`, `negotiation`, `won`, `lost`); las de un deal
son las que tú escribas. Al entrar en `won` o en `lost`, Zenith apunta el momento en `wonAt` o `lostAt`; si el deal vuelve atrás,
lo quita. Para que lo haga, esas dos etapas tienen que llamarse así.

- **Al importar un CSV** (`POST /zen/csv/import/Deal`), un deal que llega en `won` o `lost` lleva la fecha de su columna
  `wonAt` o `lostAt`; sin ella, la de `closeDate` si ya pasó, y si no, la de la importación.
- **Lo que escribes con la master key en `/classes/Deal`** o con `/zen/import/Deal` se guarda como está: ahí las pones tú.

Las listas aceptan `where`, `order`, `limit`, `skip` y `count`, como [las consultas](./03-consultas.md):

```bash
zen GET "/zen/crm/contacts?order=-createdAt&limit=20&count=1&where=$(jq -rn '{company: "Ruiz S. L."} | @uri')"
```

## Un pedido que descuenta el stock

Esto lo hace tu servidor, con la master key:

```bash title="Producto, pedido y entrega"
SILLA=$(admin POST /zen/erp/products '{
  "sku": "SILLA-1", "name": "Silla", "salePrice": 80, "stockQty": 5, "minStockQty": 2
}' | jq -r .objectId)

PEDIDO=$(admin POST /zen/erp/orders "{
  \"type\": \"sale\",
  \"customer\": { \"__type\": \"Pointer\", \"className\": \"_User\", \"objectId\": \"$CLIENTE\" },
  \"items\": [{
    \"product\": { \"__type\": \"Pointer\", \"className\": \"Product\", \"objectId\": \"$SILLA\" },
    \"qty\": 4, \"price\": 80, \"tax\": 21
  }]
}" | jq -r .objectId)

admin PUT /zen/erp/orders/$PEDIDO '{ "status": "approved" }'
admin POST /zen/erp/orders/$PEDIDO/fulfill
admin GET /zen/erp/inventory/$SILLA/stock
```

- Zenith calcula `subtotal`, `tax` y `total`: aquí 320, 67.2 y 387.2. `tax` es el porcentaje de cada línea.
- `fulfill` solo vale para un pedido `approved`. Descuenta todo el stock o nada: si falta un producto responde 102 y
  devuelve lo que ya había tomado. Dos peticiones a la vez no lo descuentan dos veces.
- Mientras se mueven sus productos, el pedido está `fulfilling` y no se puede cambiar. Si el servidor muere en ese momento, otra
  réplica, o él mismo al volver, lo termina en minuto y medio como mucho: mueve lo que falta, sin repetir nada, y lo deja
  `fulfilled`. Si ya no hay stock para lo que falta, devuelve lo tomado y el pedido vuelve a `approved`.
- Un rechazo del ERP lleva `reason` además de `code` y `error`, para que tu pantalla lo diga en el idioma de la persona. Si
  falta stock es `not_enough_stock`, con cada producto:

  ```json
  {
    "reason": "not_enough_stock",
    "products": [{ "productId": "…", "name": "Silla", "there": 1, "asked": 4 }],
    "code": 102,
    "error": "Not enough stock:\n'Silla': there are 1, 4 are needed."
  }
  ```

  `there` y `name` son `null` si el producto ya no existe.
- Con `"type": "purchase"`, `fulfill` suma al stock lo comprado.
- Cuando un producto queda en su mínimo o por debajo, sale el evento `ERP.lowStock`, que puede lanzar una
  [automatización](./28-automatizaciones.md).

Los demás `reason` del ERP:

| `reason`             | Qué pasa                                                                     |
| -------------------- | ---------------------------------------------------------------------------- |
| `wrong_state`        | El pedido o la factura está en otro estado (`status`) y ya no admite eso     |
| `order_busy`         | El pedido se está completando en este momento                                |
| `changed_meanwhile`  | Otra petición lo cambió a la vez: vuelve a leerlo                            |
| `over_pending`       | El pago pasa de lo que falta por cobrar (`pending`)                          |
| `over_held`          | La devolución pasa de lo cobrado (`held`)                                    |
| `partly_paid`        | Hay algo cobrado: se devuelve antes de anular la factura                     |
| `number_taken`       | Otro documento tiene ese número (`number`)                                   |
| `series_used`        | La serie ya ha dado un número: su prefijo, su inicio y sus cifras no cambian |
| `prefix_taken`       | Otra serie del mismo tipo usa ese prefijo                                    |
| `sku_taken`          | Otro producto tiene esa referencia (`sku`)                                   |
| `warehouse_inactive` | El almacén (`name`) está desactivado                                         |
| `main_warehouse`     | El almacén principal no se desactiva                                         |

## Varios almacenes

Mientras no crees ninguno, el stock es un solo número y no hay nada que hacer. Con el primero nace también el principal, con
`objectId` `main` y nombre «General», que se queda con todas las unidades que ya había.

```bash title="Un almacén, un traspaso y una venta desde él"
TIENDA=$(admin POST /zen/erp/warehouses '{ "name": "Tienda", "code": "T1" }' | jq -r .objectId)
MESA=$(admin POST /zen/erp/products '{ "sku": "MESA-1", "name": "Mesa", "salePrice": 200, "stockQty": 10 }' |
  jq -r .objectId)

admin POST /zen/erp/products/$MESA/transfer "{
  \"fromWarehouseId\": \"main\", \"toWarehouseId\": \"$TIENDA\", \"qty\": 4, \"reason\": \"Reponer la tienda\"
}"
admin POST /zen/erp/products/$MESA/stock "{ \"change\": -1, \"reason\": \"Rota\", \"warehouseId\": \"$TIENDA\" }"

VENTA=$(admin POST /zen/erp/orders "{
  \"type\": \"sale\",
  \"warehouse\": { \"__type\": \"Pointer\", \"className\": \"Warehouse\", \"objectId\": \"$TIENDA\" },
  \"items\": [{
    \"product\": { \"__type\": \"Pointer\", \"className\": \"Product\", \"objectId\": \"$MESA\" },
    \"qty\": 2, \"price\": 200
  }]
}" | jq -r .objectId)
admin PUT /zen/erp/orders/$VENTA '{ "status": "approved" }'
admin POST /zen/erp/orders/$VENTA/fulfill

admin GET /zen/erp/inventory/$MESA/stock          # 6 en General y 1 en Tienda
admin GET /zen/erp/warehouses/$TIENDA/stock       # lo que hay en la tienda
admin GET "/zen/erp/inventory/movements?productId=$MESA"
```

- **`stockQty` es siempre el total.** Si lo escribes tú en un producto, la diferencia va al principal. No escribas
  `stockElsewhere` ni `lastMovement`: los lleva Zenith.
- **Un traspaso es una sola escritura.** Aunque lleguen muchos a la vez o el servidor muera en medio, las unidades están en
  un sitio o en el otro, nunca en los dos ni en ninguno. Si no hay bastantes, responde 409.
- **Un pedido sin `warehouse`** sale del principal, o entra en él. Solo cuenta lo que hay en su almacén, aunque otro tenga más.
- **Un almacén `inactive`** ni recibe ni vende; vacíalo con traspasos. El principal está siempre activo.
- **Los movimientos** dicen qué se movió, cuánto, de dónde (`from`) a dónde (`to`), cuándo, por qué y quién: `user`, o nadie si
  fue la master key. `type` es `initial`, `adjustment`, `transfer`, `sale`, `purchase` o `undo` (lo que vuelve de una entrega
  que no pudo terminar). `change` es lo que cambia el total: 0 en un traspaso. Fíltralos con `productId`, `warehouseId`,
  `orderId` o `type`. Empiezan con esta versión: el stock de antes no tiene ninguno.

## La factura

```bash title="La factura, y cómo la ve el cliente"
admin POST /zen/erp/invoices "{
  \"customer\": { \"__type\": \"Pointer\", \"className\": \"_User\", \"objectId\": \"$CLIENTE\" },
  \"lines\": [{ \"description\": \"Silla\", \"qty\": 4, \"price\": 80, \"tax\": 21 }]
}"
zen GET /zen/erp/invoices
```

## Un equipo que ve todo

Para que tu personal lleve los registros de todos, con permisos y sin la master key, está el
[panel de ventas y gestión](./61-ventas-y-gestion.md).

## Límites

- **No es un programa de facturación legal.** Numera las facturas al enviarlas, correlativas y sin huecos
  ([series](./61-ventas-y-gestion.md)), pero no las firma ni las presenta a nadie.
- `/zen/erp` no tiene rutas para los cobros (el [panel del negocio](./61-ventas-y-gestion.md) sí, con pagos parciales y devoluciones): marca la factura con `PUT /zen/erp/invoices/<id>` y `{ "status": "paid" }`.
- **La lista de movimientos y lo que hay en un almacén** necesitan MongoDB, que es la base de datos con la que arranca Zenith.
- **Al actualizar varias réplicas**, espera a que todas tengan esta versión para entregar pedidos y para crear el primer almacén: las
  anteriores no conocen `fulfilling` y solo miran el total del stock.
- **Los pedidos que se cortaron con una versión anterior** no se arreglan solos. Están `fulfilled` y sin su apunte
  `ORDER_FULFILLED`, que se escribía al final. Esta consulta de `mongosh` los saca; compara el stock de sus productos con un
  recuento, porque también salen los que se marcaron a mano como entregados:

  ```js
  db.ErpOrder.aggregate([
    { $match: { status: "fulfilled" } },
    {
      $lookup: {
        from: "ERP_Audit",
        let: { id: { $toString: "$_id" } },
        pipeline: [{ $match: { action: "ORDER_FULFILLED", $expr: { $eq: ["$referenceId", "$$id"] } } }],
        as: "end",
      },
    },
    { $match: { end: [] } },
    { $project: { number: 1, type: 1, updatedAt: 1 } },
  ]);
  ```
- **`count=1` cuesta más que la página.** Con 200.000 productos y un millón de movimientos, en un PC ocupado con otras cosas:

  | Lista                       | Una página | Con `count=1`                  |
  | --------------------------- | ---------- | ------------------------------ |
  | Lo que hay en el principal  | 10 a 20 ms | 0,5 a 0,6 s                    |
  | Lo que hay en otro almacén  | 5 a 10 ms  | menos de 0,1 s                 |
  | Movimientos, todos          | 5 a 10 ms  | 0,3 a 0,4 s                    |
  | Los de un almacén o un tipo | 5 a 10 ms  | 1,1 a 1,7 s con más de 500.000 |

## Lo que no he comprobado

- Con muchos datos: `pipeline/summary` lee los deals que puedes ver y los suma en memoria.

## Relacionado

- [Importar desde un CSV](./67-objetos-y-csv.md#importar-un-csv), [Trabajar en equipo](./66-trabajo-en-equipo.md).
- Todas las rutas: [CRM](../referencia/27-crm.md) y [ERP](../referencia/28-erp.md).
