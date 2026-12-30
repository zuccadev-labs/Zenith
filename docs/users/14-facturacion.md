---
description: "La pieza billing: clientes, suscripciones, uso medido y facturas en Stripe, y el webhook de Stripe con su firma."
tipo: guia
---

# Facturación con Stripe

Para cobrar con Stripe enciendes `features.saas` y pones la clave de Stripe y el secreto del webhook en el entorno.
La pieza `billing` crea clientes y suscripciones, mide el uso de cada usuario y recibe los eventos de Stripe con su
firma verificada.

## Configuración

```ts title="zen.config.ts"
export default { appId: "miapp", features: { saas: true } };
```

| Variable                | Qué es                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| `STRIPE_API_KEY`        | La clave secreta: `sk_live_…`, `sk_test_…` o una restringida `rk_…`                                |
| `STRIPE_WEBHOOK_SECRET` | El secreto del endpoint del webhook (`whsec_…`); varios, separados por comas, durante una rotación |
| `STRIPE_METER_EVENTS`   | Opcional. Qué métricas de uso van a qué medidor de Stripe                                          |

`STRIPE_METER_EVENTS` tiene la forma `api_requests=api_calls,bandwidth_bytes=bandwidth`: la métrica de Zenith a la
izquierda y el medidor de Stripe a la derecha.

- **En producción**, el servidor no arranca si falta `STRIPE_API_KEY` o `STRIPE_WEBHOOK_SECRET`.
- **En desarrollo** lo avisa en el log y deja la facturación apagada: sus rutas responden 503. Para probar, usa una
  clave `sk_test_…` de tu cuenta y `stripe listen --forward-to`.

## Rutas

| Ruta                          | Acceso | Qué hace                                                               |
| ----------------------------- | ------ | ---------------------------------------------------------------------- |
| `POST /billing/customers`     | master | Crea el cliente en Stripe (`userId`, `email`, `name`)                  |
| `POST /billing/subscriptions` | master | Suscribe un cliente a un precio (`customerId`, `priceId`, `trialDays`) |
| `POST /billing/webhook`       | public | Recibe los eventos de Stripe; lo autentica la firma                    |

Zenith guarda el cliente en `_BillingCustomer` y la suscripción en `_BillingSubscription`.

```bash title="curl"
curl -X POST http://localhost:1409/billing/customers \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId": "<objectId>", "email": "ana@example.com", "name": "Ana"}'
```

### Desde el panel del negocio

Con la pieza `admin`, el equipo lleva las suscripciones con su sesión y los permisos de las licencias, sin la master
key. Aquí se habla de personas (`userId`) y no de clientes de Stripe: si la persona no lo era, Zenith la da de alta.

| Ruta                                                               | Permiso           | Qué hace                                                 |
| ------------------------------------------------------------------ | ----------------- | -------------------------------------------------------- |
| `GET /admin/billing/subscriptions`                                 | `licenses:read`   | Las del espejo, con nombres (`status`, `userId`, página) |
| `GET /admin/billing/subscriptions/<id>/invoices`                   | `licenses:read`   | Las 24 últimas facturas de esa persona                   |
| `GET /admin/billing/prices`                                        | `licenses:read`   | Los precios recurrentes y activos de tu cuenta           |
| `GET /admin/billing/people?q=`                                     | `licenses:manage` | A quién suscribir: 20 personas, con su nombre y su email |
| `POST /admin/billing/subscriptions`                                | `licenses:manage` | `{ userId, priceId, trialDays }`; 409 si ya la tiene     |
| `POST /admin/billing/subscriptions/<id>/cancel`                    | `licenses:manage` | Al final del periodo pagado, sin devolver dinero         |
| `POST /admin/billing/subscriptions/<id>/price`                     | `licenses:manage` | `{ priceId }`: pasa a otro precio                        |
| `POST /admin/billing/subscriptions/<id>/invoices/<factura>/refund` | `payments:refund` | `{ amount, refunded }`: devuelve dinero                  |

**Cambiar de precio** es inmediato. La diferencia por los días que quedan se cobra al momento o, si el precio nuevo es
menor, queda como saldo de la persona en Stripe para sus siguientes facturas. Si la tarjeta falla, responde 402 y la
suscripción se queda como estaba. Responde 409 si la persona ya paga ese precio o la suscripción terminó. Una suscripción
con varios precios se cambia en Stripe.

**Devolver** hace una nota de crédito en Stripe, y el dinero vuelve a la tarjeta con la que se pagó. La suscripción
sigue. `amount` va en la unidad menor de la moneda (`950` son 9,50 €) y `refunded` es el `amountRefunded` que viste en la
factura: si entre tanto se devolvió algo, responde 409 y no devuelve nada, así que repetir la llamada no paga dos veces.
`amountRefunded` solo cuenta las notas de crédito. Si devolviste el pago directamente desde Stripe, no sale ahí, y es
Stripe quien rechaza devolverlo otra vez.

Las pantallas: [Clientes y dinero](./64-clientes-y-dinero.md#suscripciones). Un adaptador de pagos propio puede no tener
`listPrices`, `listSubscriptions`, `cancelSubscription`, `changePrice` o `refundInvoice`: la lista de precios sale vacía, una suscripción a medias solo se
conoce por el webhook, y las otras tres acciones responden 501.

### Errores de Stripe

Un error de Stripe llega con su mensaje y, en `provider`, su `type`, su `code` y el id de la petición de Stripe. El
estado HTTP dice quién tiene la culpa:

| Stripe responde                          | Zenith responde |
| ---------------------------------------- | --------------- |
| 402 (tarjeta rechazada)                  | 402             |
| 400, 404 (datos de la petición)          | 400, 404        |
| 401, 403 (clave mala o sin permisos)     | 502             |
| 429                                      | 503             |
| 5xx                                      | 502             |
| Sin respuesta (red o 20 s sin contestar) | 504             |

Un 401 o 403 de Stripe es un 502 porque es un fallo de configuración del servidor, no de quien llama.

## El cliente de Stripe

Zenith habla con la API REST de Stripe directamente, sin el SDK de npm:

- **Versión fija.** Cada petición lleva `Stripe-Version: 2025-09-30.clover`, así que actualizar la versión de tu
  cuenta no cambia lo que recibe Zenith.
- **Reintentos seguros.** Cada `POST` lleva una `Idempotency-Key`. Un error de red, un 409, un 429 o un 5xx se
  reintentan dos veces con la misma clave, así que un reintento nunca crea un segundo cliente ni un segundo cobro.
  Si Stripe manda `Stripe-Should-Retry`, manda él.
- **Uso medido.** `billing.recordUsage(customerId, eventName, quantity)` envía un evento de medidor
  (`/v1/billing/meter_events`); los `usage records` de versiones antiguas de la API no se usan.
- **Cobro único.** `charge` confirma un PaymentIntent fuera de sesión con el método de pago por defecto del cliente
  (`invoice_settings.default_payment_method`). Si no tiene, falla con `no_default_payment_method`.

`billing` es la capacidad que expone la pieza en el `engine` que devuelve `createZenithApp`.

## El uso de cada petición

Con `features.saas`, el servidor cuenta cada petición de un usuario con sesión, por app y por usuario: una
`api_requests` y el tamaño de la respuesta en `bandwidth_bytes` (su `Content-Length`, o 1 KB para un 200 sin él).
Las peticiones sin usuario (anónimas, con la master key o con una API key sin sesión) no se cuentan aquí.

Para contar también las API keys y los tokens OAuth, por cliente y micro-app, y facturar con un CSV, está la pieza
`metering` ([Micro-apps](./20-micro-apps.md#3-consumo-y-facturación)). Las dos pueden ir encendidas a la vez:
`billing` informa a Stripe del uso de cada usuario y `metering` lleva el consumo de cada cliente.

1. **Durante la petición** solo se suma en memoria: la petición no espera a la base.
2. **Cada 10 s** lo acumulado se escribe en `_UsageWindow`, un documento por app, usuario, métrica y hora, con un
   incremento atómico. Todas las réplicas suman en el mismo documento. Si la escritura falla, se reintenta en la
   siguiente.
3. **Cada minuto**, las ventanas ya cerradas van a Stripe en lotes de 100, como eventos de medidor con la diferencia
   desde el último envío. Un reintento, o dos réplicas que envían la misma ventana, mandan el mismo evento, y Stripe
   se queda con uno.

| Caso                                                   | Qué pasa                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| La métrica no está en `STRIPE_METER_EVENTS`            | Se cuenta y no se envía (`skipped: "no_meter"`)                    |
| El usuario no tiene `_BillingCustomer`                 | Se cuenta y no se envía (`skipped: "no_customer"`)                 |
| Stripe rechaza el evento (un 4xx que no es 409 ni 429) | Se reintenta; a los 5 rechazos se abandona (`skipped: "rejected"`) |
| Error de red o 5xx de Stripe                           | Va en el siguiente ciclo, con el mismo identificador               |
| La ventana tiene más de 35 días                        | No se envía: Stripe no la acepta (`skipped: "too_old"`)            |
| Sin `STRIPE_API_KEY` (desarrollo)                      | Se cuenta en `_UsageWindow` y no se envía nada                     |

Un evento abandonado guarda el último error en `lastError`. `_UsageWindow` empieza por `_`: por `/classes` solo la
lee la master key.

### Cuotas

Zenith no sabe qué plan tiene cada usuario, así que por defecto no limita nada. Tú decides el límite con
`setQuotaPolicy`: recibe una métrica y un usuario y devuelve el límite por ventana, o nada si no tiene.

```ts
engine.billing.setQuotaPolicy(({ appId, userId, metric }) => {
  if (metric !== "api_requests") return undefined;
  return planOf(appId, userId) === "free" ? 1_000 : undefined; // por hora
});
```

Un usuario que llega al límite de su ventana recibe 429 con el código 155 antes de que corra la ruta. Entre réplicas,
el límite puede pasarse por lo que cada una cuente en un intervalo de escritura. Si la comprobación falla porque la
base no responde, la petición sigue.

El tamaño de la ventana, los intervalos y los medidores se cambian con
`billing.configureMetering({ windowMs, flushIntervalMs, reportIntervalMs, meterEvents })`.

## El webhook

En el panel de Stripe, el endpoint es `https://<tu-servidor>/<montaje>/billing/webhook?appId=<tu-app>`. Stripe no
manda la cabecera `X-Parse-Application-Id`: si varias apps comparten montaje, sin `?appId=` cada entrega recibe un 403.
Por cada entrega:

1. **La firma, lo primero.** Stripe manda `Stripe-Signature: t=<segundos>,v1=<hex>[,v1=…]`. Zenith calcula
   HMAC-SHA256 de `"<t>.<cuerpo crudo>"` con el secreto, lo compara en tiempo constante con cada `v1` y exige que
   `t` esté a menos de 300 s de su reloj. Si no cuadra, responde 400 sin leer el cuerpo como JSON.
2. **Una vez por evento.** El `id` del evento queda en `_BillingEvent`; un `id` repetido se contesta 200 con
   `duplicate: true` sin ejecutar nada. Si dos entregas del mismo evento llegan a la vez, en cualquier réplica, una
   lo trata y la otra recibe 409: Stripe la repite, y así no se pierde si la primera falla.
3. **Tu código.** `billing.onEvent(tipo, handler)` registra un handler (`"*"` para todos). Si lanza, la respuesta es
   500, el evento no se marca y Stripe lo vuelve a entregar.

```ts
engine.billing.onEvent("invoice.paid", async (event) => {
  const invoice = event.data?.object as { customer: string };
  // marcar la cuenta del cliente como al día…
});
```

:::tip

Escribe el handler para que repetirlo no haga daño: si falla a medias, o el proceso muere antes de anotar el evento,
Stripe lo entrega otra vez y se ejecuta desde el principio.

:::

## Suscripciones activas

Zenith guarda un espejo de cada suscripción en `_BillingSubscription`: `subscriptionId`, `customerId`, `userId`,
`status`, `priceIds`, `currentPeriodEnd` y `cancelAtPeriodEnd` (ya no se renovará). Lo escribe al crearla con `POST /billing/subscriptions` y con cada
evento `customer.subscription.*` del webhook, antes de tus handlers, así que un handler ya ve el estado nuevo.

```ts
await engine.billing.hasActiveSubscription(userId); // true | false
await engine.billing.hasActiveSubscription(userId, { priceIds: ["price_premium"] });
```

Cuenta como activa una suscripción en `active` o `trialing` cuyo periodo no ha terminado. El `userId` sale del
`_BillingCustomer` del cliente o, si la suscripción se creó fuera de Zenith, de su `metadata.userId`. La pieza
`blogForum` lo usa para los posts premium.

Stripe no promete el orden de sus eventos: uno más viejo que llega tarde no cambia el espejo, y una suscripción
cancelada no vuelve a constar como activa.

Para que el espejo siga a Stripe, el endpoint del webhook tiene que recibir `customer.subscription.created`,
`customer.subscription.updated` y `customer.subscription.deleted`.

:::note[¿Por qué un espejo?]

Leo el espejo y no pregunto a Stripe en cada lectura: un post premium se lee muchas más veces de las que cambia una
suscripción, y el webhook ya trae cada cambio firmado.

:::

:::caution

El 2026-12-24 pasé la pieza por la API real de Stripe en modo de prueba: clientes, cobros, tarjeta rechazada,
suscripciones, facturas, uso medido y sus eventos (`tests/integration/billing-stripe-real.test.ts`, con
`ZENITH_TEST_STRIPE_KEY`). Los eventos los leí de su API y los firmé yo: falta que Stripe llame a un servidor público.
El uso enviado tarda alrededor de un minuto en verse en Stripe.

:::

## Relacionado

- [Piezas](./10-piezas.md): `features.saas`.
- [Producción](./13-produccion.md#variables-de-entorno).
- Código: `zenith-backend/src/adapters/billing/stripe.adapter.ts`.
