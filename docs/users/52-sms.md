---
description: "Enviar SMS desde Cloud Code con Twilio o con tu propio servicio, con límites por número y por país para que nadie te gaste el saldo."
tipo: guia
---

# ¿Cómo envío un SMS?

Con la pieza `sms` y `Zen.SMS.send` en Cloud Code. Cada mensaje cuesta dinero, así que Zenith solo escribe a los países
que abras y con un tope diario en cada uno. Viene apagada.

## Encenderla

```ts title="zen.config.ts"
createZenithApp({
  // …
  features: { sms: true },
  sms: {
    provider: { type: "twilio", accountSid: "AC…", from: "+15550100" },
    countries: { "+34": 500, "+1": 200, "+1876": 0 },
  },
});
```

El token de Twilio solo se lee del entorno: `TWILIO_AUTH_TOKEN`, o la variable que digas en `provider.secretEnv`. En un
servidor con varias apps, cada una nombra la suya.

Zenith no arranca si falta el token, si `countries` no abre ningún país o si un prefijo no es válido.

## Enviar

```ts title="cloud/pedidos.ts"
Zen.Cloud.define("avisarEnvio", async ({ params }) => {
  const pedido = await Zen.DB.findOne("Pedido", { where: { objectId: params.pedido } }, { useMasterKey: true });
  await Zen.SMS.send({ to: pedido.telefono, text: "Tu pedido está en camino" });
}, { requireMaster: true });
```

`to` lleva el `+` y el país; los espacios, puntos, guiones y paréntesis se ignoran. `text` admite hasta 1600 caracteres,
y el proveedor cobra uno largo como varios mensajes. La respuesta trae el `id` del proveedor, si lo da: dice que aceptó
el mensaje, no que haya llegado.

No hay ruta HTTP: quién puede enviar lo decide tu función. Si la llama cualquiera, no dejes que elija el número y pide
un [CAPTCHA](./51-captcha.md).

## Los límites

| Límite     | Por defecto               | Dónde                      |
| ---------- | ------------------------- | -------------------------- |
| Por país   | Ninguno: hay que ponerlo  | `countries`, por día       |
| Por número | 5 cada hora y 10 cada día | `perNumber: { hour, day }` |

- Gana el prefijo más largo. `"+1": 200, "+1876": 0` abre Estados Unidos y Canadá y cierra Jamaica, que comparte el +1.
  Mira los precios de tu proveedor: el fraude con SMS busca los destinos caros.
- El día y la hora empiezan en punto, en UTC.
- Las réplicas comparten la cuenta, y un reinicio no la borra. Zenith guarda un hash del número, no el número.
- Un envío que falla también cuenta. Si la base de datos no puede contar, el mensaje no sale.

## Errores

| Código | Cuándo                                                                  |
| ------ | ----------------------------------------------------------------------- |
| 142    | El número o el texto no valen, o ese número no puede recibir el mensaje |
| 119    | El país no está abierto                                                 |
| 155    | Se ha llegado a un límite                                               |
| 100    | El proveedor no contesta o no lo ha aceptado                            |

El log dice el código de Twilio, sin el número ni el texto.

## Con otro proveedor

- **Twilio con una clave de API:** `apiKeySid: "SK…"`, y su secreto en la variable. Con un servicio de mensajería,
  `messagingServiceSid` en lugar de `from`.
- **Tu propio servicio:** `{ type: "http", url: "https://sms.example.com/send", authorizationEnv: "SMS_AUTH" }`. Recibe
  un `POST` con `{ "to", "text" }` y, si nombras la variable, su valor como cabecera `Authorization`. Cualquier 2xx es un
  mensaje aceptado. En producción tiene que ser HTTPS y una dirección pública.
- **En código:** un objeto con `name` y `send({ to, text })`.

### Con engine-push

`{ type: "engine-push" }` manda los SMS por [`engine-push`](./32-push.md), el motor de avisos de syncbin (0.1.9 o
posterior). La cuenta de Twilio, o la dirección de tu servicio, y su clave están en la configuración del motor: Zenith no
las ve.

- **El motor tiene límites propios**, que se suman a los de Zenith. Por defecto, 50 mensajes por hora y app y 200 por hora en
  total. Súbelos allí si tus `countries` piden más.
- **Si no se sabe si salió**, el error 100 lleva `reason: "unknown_outcome"`. No lo repitas: podría llegar dos veces.

## Límites

- No sirve para iniciar sesión con un código:
  [espera a engine-auth](../development/10-lo-que-falta.md#lo-que-espera-a-engine-auth).
- No recibe mensajes ni sabe si llegaron.

## Lo que no he comprobado

- Un envío real con Twilio: hace falta una cuenta. Está probado con un servidor local que responde como dice su
  documentación.

## Relacionado

- [Cloud Code](./07-cloud-code.md), [Notificaciones push](./32-push.md) y [Errores](./18-errores.md).
- Código: `zenith-backend/src/traits/sms/`.
