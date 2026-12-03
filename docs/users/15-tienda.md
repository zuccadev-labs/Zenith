---
description: "El plugin de e-commerce: carritos de usuarios e invitados, reglas de impuestos y envío por país, tipos de cambio, checkout sin sobreventa y la migración de ownerId."
tipo: guia
---

# ¿Cómo monto una tienda con el plugin de e-commerce?

Instalando `installEcommercePlugin` desde el código cloud y cargando, con la master key, una regla de impuestos y
envío por cada país donde vendas (y un tipo de cambio si el carrito y el destino usan monedas distintas). El plugin
define las clases (`Catalog`, `ProductListing`, `Cart`, `Order`, `Discount`, `Review`, `StoreCountryRule` y
`StoreExchangeRate`) y las funciones `store_*`, que los clientes llaman directamente por `/functions/:name`.

`Order` es solo de la tienda. Las órdenes de compra y venta del ERP están en su propia clase, `ErpOrder`
([Clases de las piezas del motor](./06-webhooks-y-hooks.md#clases-de-las-piezas-del-motor)); antes compartían
`Order`, y el `afterSave` de la tienda corría sobre ellas. Los productos (`Product`) siguen siendo los del ERP.

```ts
// cloud/main.ts
import { installEcommercePlugin } from "@zuccadev-labs/zenith";
installEcommercePlugin(Zen);
```

## Funciones

| Función                                       | Acceso por HTTP | Quién pasa dentro                  | Qué hace                                                            |
| --------------------------------------------- | --------------- | ---------------------------------- | ------------------------------------------------------------------- |
| `store_addToCart`                             | `public`        | Usuario o invitado con `sessionId` | Añade un producto; crea el carrito si no hay uno activo             |
| `store_getCart`                               | `public`        | Dueño del carrito                  | El carrito por `cartId`, o el activo de la sesión o del `sessionId` |
| `store_removeFromCart`                        | `public`        | Dueño del carrito                  | Quita un producto                                                   |
| `store_applyDiscount`                         | `public`        | Dueño del carrito                  | Aplica un código de `Discount`                                      |
| `store_quote`                                 | `public`        | Dueño del carrito                  | Impuesto, envío y total para un destino, sin crear la orden         |
| `store_checkout`                              | `public`        | Dueño del carrito                  | Reserva el stock y crea la `Order`                                  |
| `store_getOrdersByUser`                       | `user`          | El usuario de la sesión            | Sus órdenes                                                         |
| `store_searchProducts`, `store_productRating` | `public`        | Cualquiera                         | Catálogo y valoraciones                                             |
| `store_setCountryRule`                        | `master`        | Master                             | Crea o cambia la regla de un país                                   |
| `store_setExchangeRate`                       | `master`        | Master                             | Crea o cambia un tipo de cambio                                     |

«Acceso por HTTP» es lo que deja pasar `/functions/:name` según el validador con que el plugin define cada función
([Webhooks y Cloud Code Hooks](./06-webhooks-y-hooks.md)). Las del comprador son `public` porque un invitado no
tiene sesión: la función identifica a quien llama (el usuario de la sesión, nunca un `userId` de los parámetros, o
el `sessionId` del invitado) y solo le deja tocar su carrito; un carrito con dueño solo lo toca ese dueño, comparando
`ownerId`. Las del operador llevan `requireMaster`: ni un usuario ni una API key las pasan, tampoco desde Cloud Code
sin la master key. Una API key sin usuario llega a las funciones `public` como un invitado.

Por dentro, el plugin lee y escribe con la master key: ya comprobó quién llama, y una ACL o una clase cerrada no
deben dejar una reserva de stock a medias. `store_searchProducts` devuelve a un comprador solo los campos públicos
del producto (`name`, `sku`, `description`, `salePrice`, `currency`, `category`, `unit`, `stockQty`), nunca el
precio de coste, y como mucho 100 por página.

Hasta esta versión el plugin definía las funciones sin validador, así que por HTTP solo las llamaba la master key y
cada proyecto tenía que envolverlas en funciones propias. Esas funciones propias siguen funcionando; ya no hacen
falta.

## Invitados: el `sessionId`

Un carrito de invitado no tiene usuario: lo identifica el `sessionId` que manda el cliente, así que ese valor es el
secreto del carrito. El servidor rechaza (401) un `sessionId` de menos de 16 caracteres al crear el carrito, y
después solo deja tocarlo a quien manda el mismo valor.

El cliente lo genera una vez, al azar, y lo guarda:

```ts
const sessionId = localStorage.getItem("cartSession") ?? crypto.randomUUID();
localStorage.setItem("cartSession", sessionId);
await ZenithCloud.run("store_addToCart", { productId, qty: 1, sessionId });
```

`crypto.randomUUID()` da 36 caracteres con 122 bits aleatorios. Nunca un contador, la hora o el id del dispositivo:
quien adivine el valor entra en el carrito. El SDK de cliente no trae funciones de tienda, así que esto lo hace tu
app. Un carrito guardado con un `sessionId` más corto que 16 caracteres (de antes de esta regla) ya no se abre con
él: solo la master key lo alcanza.

## Reglas por país

No hay tasas por defecto: los impuestos cambian por ley y por negocio, y prefiero que el checkout se niegue a que
cobre un impuesto supuesto. Sin una regla activa para el destino, `store_checkout` y `store_quote` responden 400:

```json
{
  "code": 102,
  "error": "Store does not sell to 'MX': no active country rule (the operator loads one with store_setCountryRule)."
}
```

Cada regla se carga con la master key, desde la máquina del servidor (la master key solo vale desde localhost):

```bash
curl -X POST http://localhost:1337/functions/store_setCountryRule \
  -H "X-Parse-Application-Id: $ZENITH_APP_ID" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "content-type: application/json" \
  -d '{"code": "ES", "currency": "EUR", "taxName": "IVA", "taxRate": 21, "taxIncluded": true,
       "shippingFlat": 4.95, "freeShippingFrom": 50}'
```

| Campo                              | Qué es                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `code`                             | ISO 3166: un país (`ES`) o una subdivisión (`US-CA`). La subdivisión gana si la dirección trae `region` |
| `currency`                         | ISO 4217, la moneda en que se vende allí                                                                |
| `decimals`                         | Decimales de esa moneda, de 0 a 4 (2 por defecto; 0 para CLP o JPY)                                     |
| `taxName`, `taxRate`               | Nombre y porcentaje del impuesto, de 0 a 100                                                            |
| `taxIncluded`                      | El precio ya lo incluye: se desglosa en vez de sumarse                                                  |
| `taxableShipping`                  | El envío también paga impuesto                                                                          |
| `shippingFlat`, `freeShippingFrom` | Envío fijo y subtotal desde el que es gratis (sin valor, nunca lo es)                                   |
| `isActive`                         | `false` deja de vender allí sin borrar la regla                                                         |

Volver a llamarla con el mismo `code` actualiza la regla. Las tasas reales de cada país son dato de negocio: las
tienes que cargar tú, y revisarlas cuando cambien.

## Monedas distintas: tipos de cambio

El carrito tiene una sola moneda, la de su primer producto. Si el destino vende en otra, el checkout necesita un tipo
de cambio activo que haya cargado el operador; no hay una fuente de tipos de cambio automática.

```bash
curl -X POST http://localhost:1337/functions/store_setExchangeRate \
  -H "X-Parse-Application-Id: $ZENITH_APP_ID" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "content-type: application/json" -d '{"from": "USD", "to": "EUR", "rate": 0.9235}'
```

`1 from = rate to`. Volver a llamarla con el mismo par lo actualiza; `isActive: false` lo desactiva. Sin tipo
activo, la venta se rechaza con un 400 que dice qué par falta.

La regla de redondeo:

1. Cada precio unitario se convierte y se redondea a los `decimals` de la regla del destino, **mitad hacia arriba**
   (9,235 → 9,24).
2. Cada línea es cantidad × precio unitario convertido; el subtotal es la suma de las líneas.
3. El descuento se convierte una vez, con el mismo redondeo.
4. Impuesto, envío y total se calculan sobre eso, ya en la moneda del destino (`freeShippingFrom` también está en
   esa moneda).

La `Order` queda en la moneda del destino, con sus líneas convertidas y, en `exchange`, el par, el tipo y su
`rateUpdatedAt`. `store_quote` devuelve lo mismo. El carrito no cambia: sigue en su moneda.

Decidí convertir por precio unitario y no el subtotal entero porque así cada línea de la orden cuadra con su precio:
cantidad × precio da el importe de la línea, como en una factura. Mantener los tipos al día (por ejemplo, con un job
que llame a `store_setExchangeRate`) es cosa del operador.

## Checkout sin sobreventa

El checkout reclama el carrito y reserva el stock con `updateIf` (`stockQty >= qty`): dos compras de la última unidad
no la venden dos veces, y si algo falla después se devuelve lo reservado y el carrito vuelve a estar activo. Funciona
sobre MongoDB, SurrealDB y ScyllaDB; con ScyllaDB, `updateIf` es una transacción ligera y solo está probado con un
cliente simulado ([ScyllaDB como base de datos](./05-piezas-y-motores.md#scylladb-como-base-de-datos)).

## Datos anteriores: la migración de `ownerId`

El dueño de un carrito o de una orden se compara por `ownerId`. Los documentos escritos antes de ese cambio solo
tienen el puntero `user`: hasta migrarlos, solo la master key llega a esos carritos y sus dueños no ven esas
órdenes. `ecommerceOwnerIdMigration` copia el id del puntero (o del `_p_user` de Parse Server) a `ownerId` en `Cart`
y `Order`:

```ts
// migrations/20261201000000_ecommerce_owner_id.ts
import { ecommerceOwnerIdMigration } from "@zuccadev-labs/zenith";
export const { up, down } = ecommerceOwnerIdMigration;
```

```bash
zen migrate run        # aplica las pendientes
zen migrate rollback   # la revierte
```

- **Se puede repetir:** solo escribe donde falta `ownerId`, con una actualización condicional, así que no pisa un
  `ownerId` que el plugin haya puesto mientras tanto.
- **Se puede revertir:** marca lo que rellena con `_ownerIdMigrated: true`, y `down` quita `ownerId` solo de esos
  documentos.
- Lee cada clase entera, en páginas de 500, antes de escribir. Los carritos de invitado no tienen dueño y se quedan
  como están.

## Cómo está probado

`tests/unit/ecommerce-plugin.test.ts` y `tests/unit/ecommerce-migrations.test.ts`, con una base en memoria;
`tests/integration/ecommerce-adapters.test.ts`, con MongoDB real (concurrencia, migración y checkout con conversión)
y con SurrealDB si está disponible.
