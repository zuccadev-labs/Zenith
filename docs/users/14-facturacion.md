---
description: "La pieza billing: clientes, suscripciones, uso medido y facturas en Stripe, y el webhook de Stripe con su firma."
tipo: guia
---

# ¿Cómo cobro con Stripe desde Zenith?

Encendiendo `features.saas` con la clave de Stripe y el secreto del webhook en el entorno. La pieza `billing` habla
con la API REST de Stripe directamente (sin el SDK de npm) y recibe sus eventos en `POST /billing/webhook`, que
verifica la firma de Stripe antes de leer nada.

## Configuración

```ts
// zen.config.ts
export default { appId: "crm", features: { saas: true } };
```

| Variable                | Qué es                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `STRIPE_API_KEY`        | La clave secreta (`sk_live_…`, `sk_test_…` o una restringida `rk_…`)                                                   |
| `STRIPE_WEBHOOK_SECRET` | El secreto del endpoint del webhook (`whsec_…`). Durante una rotación, varios separados por comas                      |
| `STRIPE_METER_EVENTS`   | Opcional. Qué métricas de uso se envían a Stripe y con qué medidor: `api_requests=api_calls,bandwidth_bytes=bandwidth` |

- **En producción** (`ZENITH_MODE=production` o `--mode=production`) el servidor no arranca si falta cualquiera
  de las dos. Antes caía en una clave inventada y en una verificación de firma que aceptaba cualquier cosa.
- **En desarrollo** lo avisa en el log y deja la facturación apagada: sus rutas responden 503. No hay un Stripe de
  mentira; para probar, usa una clave `sk_test_…` de tu cuenta y `stripe listen --forward-to`.

## Rutas

| Ruta                          | Acceso | Qué hace                                                                                                                 |
| ----------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------ |
| `POST /billing/customers`     | master | Crea el cliente en Stripe (`userId`, `email`, `name`) y lo guarda en `_BillingCustomer`                                  |
| `POST /billing/subscriptions` | master | Suscribe un cliente a un precio (`customerId`, `priceId`, `trialDays`) y guarda la suscripción en `_BillingSubscription` |
| `POST /billing/webhook`       | public | Recibe los eventos de Stripe; la autenticación es la firma                                                               |

Un error de Stripe sale con su mensaje y, en `provider`, su `type`, su `code` y el id de la petición de Stripe. El
estado HTTP depende de quién tiene la culpa:

| Stripe responde                          | Zenith responde                    |
| ---------------------------------------- | ---------------------------------- |
| 402 (tarjeta rechazada)                  | 402                                |
| 400, 404 (datos de la petición)          | 400, 404                           |
| 401, 403 (clave mala o sin permisos)     | 502: es configuración del servidor |
| 429                                      | 503                                |
| 5xx                                      | 502                                |
| Sin respuesta (red o 20 s sin contestar) | 504                                |

## El cliente de Stripe

`src/adapters/billing/stripe.adapter.ts`:

- **Formato:** cuerpo `application/x-www-form-urlencoded` con la notación de corchetes de Stripe
  (`items[0][price]`), `Authorization: Bearer` y `Stripe-Version` fijada a `2025-09-30.clover`. Una actualización
  de la versión de la cuenta no cambia lo que recibe Zenith.
- **Reintentos:** cada POST lleva una `Idempotency-Key`. Un error de red, un 409, un 429 o un 5xx se reintenta dos
  veces con la misma clave y espera exponencial, así que un reintento no crea un segundo cliente ni un segundo
  cobro. Si Stripe manda `Stripe-Should-Retry`, manda él.
- **Uso medido:** `billing.recordUsage(customerId, eventName, quantity)` envía un evento de medidor
  (`/v1/billing/meter_events`). Los `usage records` de antes no existen en esta versión de la API.
- **Cobro único:** `charge` confirma un PaymentIntent fuera de sesión con el método de pago por defecto del cliente
  (`invoice_settings.default_payment_method`). Si no tiene, falla con `no_default_payment_method`.

## El uso de cada petición

Con `features.saas`, la pieza `billing` aporta la capacidad `billing-metering` y el servidor cuenta cada petición de
un usuario con sesión, por app y por usuario: una `api_requests` y el tamaño de la respuesta en `bandwidth_bytes`
(su `Content-Length`, o 1 KB para un 200 sin él). Las peticiones sin usuario (anónimas, solo con master key o con
una API key sin usuario) no se cuentan. Hasta ahora el servidor llamaba a `consumeQuota`, pero ninguna pieza daba esa
capacidad, así que no se contaba nada.

1. **Durante la petición** solo se suma en memoria; la petición no espera a la base.
2. **Cada 10 s** lo acumulado se escribe en `_UsageWindow`: un documento por app, usuario, métrica y ventana fija de
   una hora, con un incremento atómico. Su id sale de esos cuatro valores, así que todas las réplicas suman en el
   mismo documento. Si la escritura falla, lo acumulado vuelve a la memoria y se escribe en la siguiente.
3. **Cada minuto**, las ventanas ya cerradas con uso sin enviar van a Stripe, en lotes de 100, como un evento de
   medidor con la diferencia desde el último envío. El `identifier` del evento (y su `Idempotency-Key`) es el id de
   la ventana más el total al que la lleva: un reintento tras una caída, o dos réplicas enviando la misma ventana,
   mandan el mismo evento y Stripe se queda con uno.

| Caso                                                   | Qué pasa                                                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| La métrica no está en `STRIPE_METER_EVENTS`            | Se cuenta y no se envía (`skipped: "no_meter"`)                                                              |
| El usuario no tiene `_BillingCustomer`                 | Se cuenta y no se envía (`skipped: "no_customer"`)                                                           |
| Stripe rechaza el evento (un 4xx que no es 409 ni 429) | Se reintenta en los ciclos siguientes; a los 5 rechazos se abandona (`skipped: "rejected"`, con `lastError`) |
| Error de red o 5xx de Stripe                           | La ventana queda pendiente y va en el siguiente ciclo, con el mismo `identifier`                             |
| La ventana tiene más de 35 días                        | No se envía: Stripe no acepta eventos tan viejos (`skipped: "too_old"`)                                      |
| Sin `STRIPE_API_KEY` (desarrollo)                      | Se cuenta en `_UsageWindow` y no se envía nada                                                               |

`_UsageWindow` empieza por `_`: por `/classes` solo la lee la master key.

### Cuotas

El motor no sabe qué plan tiene cada usuario (los límites de `featureflags` son por plan, y nada asigna un plan a un
usuario), así que por defecto no limita nada. Lo dejé como un gancho: `setQuotaPolicy` recibe una función que
devuelve el límite de una métrica por ventana para un usuario, o nada si no tiene límite. Con ella instalada, un
usuario que llegó al límite de `api_requests` de su ventana recibe 429 con el código 155 antes de que corra la ruta.

```ts
const billing = engine.billing;
billing.setQuotaPolicy(({ appId, userId, metric }) => {
  if (metric !== "api_requests") return undefined;
  return planOf(appId, userId) === "free" ? 1_000 : undefined; // por hora
});
```

El uso que se compara es el que MongoDB tenía en la última escritura de esta réplica más lo que aún no ha escrito:
entre réplicas, el límite puede pasarse por lo que cada una cuente en un intervalo de escritura. Si la comprobación
falla (la base no responde), la petición sigue: una caída de la medición no tira la API. El tamaño de la ventana,
los intervalos y los medidores se cambian con
`billing.configureMetering({ windowMs, flushIntervalMs, reportIntervalMs, meterEvents })`.

## El webhook

En el panel de Stripe, el endpoint es `https://<tu-servidor>/<montaje>/billing/webhook`. Por cada entrega:

1. **La firma, lo primero.** Stripe manda `Stripe-Signature: t=<segundos>,v1=<hex>[,v1=…]`. Zenith calcula
   HMAC-SHA256 de `"<t>.<cuerpo crudo>"` con el secreto, lo compara en tiempo constante con cada `v1` y exige que
   `t` esté a menos de 300 s de su reloj. Si no cuadra: 400, sin leer el cuerpo como JSON.
2. **Una vez por evento.** El `id` del evento queda en `_BillingEvent`. Stripe reintenta lo que no recibió con 2xx;
   un `id` repetido se contesta 200 con `duplicate: true` sin volver a ejecutar nada.
3. **Tu código:** `billing.onEvent(tipo, handler)` registra un handler (`"*"` para todos). Si un handler lanza, la
   respuesta es 500, el evento no se marca y Stripe lo vuelve a entregar. Dos entregas simultáneas del mismo evento
   pueden ejecutar el handler dos veces: escríbelo para que repetirlo no haga daño.

```ts
const billing = engine.billing;
billing.onEvent("invoice.paid", async (event) => {
  const invoice = event.data?.object as { customer: string };
  // marcar la cuenta del cliente como al día…
});
```

## ¿Tiene este usuario una suscripción activa?

Zenith guarda un espejo de cada suscripción en `_BillingSubscription`: `subscriptionId`, `customerId`, `userId`,
`status`, `priceIds` y `currentPeriodEnd`. Lo escribe al crearla con `POST /billing/subscriptions` y con cada evento
`customer.subscription.*` del webhook, ya verificado y antes de los handlers, así que un handler ve ya el estado
nuevo. El `userId` sale del `_BillingCustomer` del cliente o, si la suscripción se creó fuera de Zenith, de su
`metadata.userId`. Para que el espejo siga a Stripe, el endpoint del webhook tiene que recibir
`customer.subscription.created`, `customer.subscription.updated` y `customer.subscription.deleted`.

```ts
await engine.billing.hasActiveSubscription(userId); // true | false
await engine.billing.hasActiveSubscription(userId, { priceIds: ["price_premium"] });
```

Cuenta como activa una suscripción en `active` o `trialing` cuyo periodo no ha terminado. La pieza `blogForum` lo
usa para los posts premium ([Acceso y API keys](./04-acceso-y-api-keys.md#qué-rutas-están-abiertas-a-usuarios)).
Decidí leer el espejo y no preguntar a Stripe en cada lectura: un post premium se lee muchas más veces de las que
cambia una suscripción, y el webhook ya trae cada cambio firmado.

## Cómo está probado

`tests/unit/billing-metering.test.ts` prueba la medición (ventanas, réplicas, fallos de escritura, envío a Stripe
con un `fetch` simulado, rechazos, cuotas y el 429 del servidor) con una base en memoria, y
`tests/integration/billing-metering-mongo.test.ts` lo repite contra MongoDB real, con cuatro réplicas sumando en la
misma ventana. `tests/unit/billing-stripe.test.ts`, sin red: un `fetch` simulado comprueba cada petición (formato,
cabeceras, reintentos con la misma clave, timeout, errores) y las firmas se calculan en la prueba con WebCrypto,
aparte del código que verifican. `tests/unit/blogforum-entitlement.test.ts` prueba el espejo de suscripciones (al
crear, con eventos del webhook, el fin del periodo y el filtro por precios).

## Lo que no he comprobado

- El cliente, la medición y el webhook contra la API real de Stripe, ni siquiera en modo de prueba: todas las
  pruebas usan un `fetch` simulado.
