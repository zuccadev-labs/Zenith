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

| Variable | Qué es |
|---|---|
| `STRIPE_API_KEY` | La clave secreta (`sk_live_…`, `sk_test_…` o una restringida `rk_…`) |
| `STRIPE_WEBHOOK_SECRET` | El secreto del endpoint del webhook (`whsec_…`). Durante una rotación, varios separados por comas |

- **En producción** (`ZENITH_MODE=production` o `--mode=production`) el servidor no arranca si falta cualquiera
  de las dos. Antes caía en una clave inventada y en una verificación de firma que aceptaba cualquier cosa.
- **En desarrollo** lo avisa en el log y deja la facturación apagada: sus rutas responden 503. No hay un Stripe de
  mentira; para probar, usa una clave `sk_test_…` de tu cuenta y `stripe listen --forward-to`.

## Rutas

| Ruta | Acceso | Qué hace |
|---|---|---|
| `POST /billing/customers` | master | Crea el cliente en Stripe (`userId`, `email`, `name`) y lo guarda en `_BillingCustomer` |
| `POST /billing/subscriptions` | master | Suscribe un cliente a un precio (`customerId`, `priceId`, `trialDays`) |
| `POST /billing/webhook` | public | Recibe los eventos de Stripe; la autenticación es la firma |

Un error de Stripe sale con su mensaje y, en `provider`, su `type`, su `code` y el id de la petición de Stripe. El
estado HTTP depende de quién tiene la culpa:

| Stripe responde | Zenith responde |
|---|---|
| 402 (tarjeta rechazada) | 402 |
| 400, 404 (datos de la petición) | 400, 404 |
| 401, 403 (clave mala o sin permisos) | 502: es configuración del servidor |
| 429 | 503 |
| 5xx | 502 |
| Sin respuesta (red o 20 s sin contestar) | 504 |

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

## Cómo está probado

`tests/unit/billing-stripe.test.ts`, sin red: un `fetch` simulado comprueba cada petición (formato, cabeceras,
reintentos con la misma clave, timeout, errores) y las firmas se calculan en la prueba con WebCrypto, aparte del
código que verifican. No lo he probado contra la API real de Stripe.
