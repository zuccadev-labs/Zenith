---
description: "Enviar notificaciones push con Zenith como en Parse Server: canales, consultas, audiencias, envíos programados y con caducidad, idiomas y el resultado de cada envío."
tipo: guia
---

# ¿Cómo envío una notificación push?

Con `POST /push`, como en Parse Server. La pieza `push` viene apagada; enciéndela con `features: { push: true }`. Todas
sus rutas piden la master key.

Zenith decide a quién, cuándo y con qué texto. **La entrega la hace engine-push**, un servicio local que tiene las
credenciales de FCM y APNs y al que Zenith habla por un socket ([ADR-018](../investigations/adr/18-engine-push.md)).
Si engine-push no contesta, el envío falla: responde 503 con el código 115 y queda anotado como `failed`.

```ts
createZenithApp({
  // …
  features: { push: true },
  enginePush: { socket: "/run/engine-push.sock" }, // o la variable ENGINE_PUSH_SOCKET
});
```

## Enviar

```bash
curl -X POST http://localhost:1409/push \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER_KEY" -H "Content-Type: application/json" \
  -d '{ "channels": ["noticias"], "data": { "alert": "Ya está la versión 2", "badge": "Increment" } }'
```

### A quién

| Campo         | A qué instalaciones llega                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------- |
| `channels`    | A las suscritas a alguno de esos canales                                                          |
| `where`       | A las que cumplen esa consulta sobre `_Installation`. `{}` son todas                              |
| `audience_id` | A las de una [audiencia guardada](#audiencias-guardadas). Si mandas también `where`, vale `where` |
| `roles`       | A las de los usuarios con uno de esos [roles](./24-roles-y-segmentos.md)                          |
| `segments`    | A las de los usuarios de uno de esos segmentos (pieza `segmentation`)                             |

Hace falta al menos uno; si mandas varios, llega a las que los cumplen todos. Solo cuentan las instalaciones con
`deviceToken`. En un envío programado, quién está se mira a la hora de enviar, no al crearlo.

### Qué

`data` es un objeto con lo que recibe el dispositivo: `alert`, `title` y los campos que quieras. Los campos que son
objetos o listas no viajan, y de los demás van 16 como mucho.

- **`badge`**: un número lo fija; `"Increment"` o `{ "__op": "Increment", "amount": 2 }` suma al de cada instalación.
  El valor queda guardado en su `badge`.
- **Idiomas**: `alert-es` o `title-pt-BR` sustituyen a `alert` y `title` en las instalaciones con ese
  `localeIdentifier`. `alert-es` vale también para `es-MX`; gana el más concreto.
- **`priority: "high"`** y **`collapseKey`** pasan a engine-push.

### Cuándo

| Campo                 | Qué hace                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `push_time`           | Lo programa: una fecha ISO con zona (`2027-01-01T09:00:00+01:00`) o segundos desde 1970. Si ya pasó, sale ya |
| `expiration_time`     | Desde entonces no se envía. Mismo formato                                                                    |
| `expiration_interval` | Lo mismo, en segundos desde `push_time` o desde ahora. No se puede usar con `expiration_time`                |

Un envío programado vive en la base. Sobrevive a un reinicio y sale una vez aunque haya varias réplicas. Si el servidor
estaba parado a su hora, sale al volver, salvo que haya caducado.

## Qué responde

```json title="POST /push"
{
  "result": true,
  "pushStatusId": "6b2dd4261f7abfc73e36837a",
  "status": "succeeded",
  "targets": 2,
  "sent": 1,
  "delivered": 1,
  "failed": 1,
  "via": "engine-push",
  "deliveryLog": [
    {
      "installationId": "a1",
      "pushType": "fcm",
      "deviceToken": "fcm-toke...",
      "payload": { "alert": "Hola" },
      "ok": true
    },
    {
      "installationId": "b2",
      "pushType": "apns",
      "deviceToken": "9f2c11ab...",
      "payload": { "alert": "Hola" },
      "ok": false,
      "error": "apns HTTP 410"
    }
  ]
}
```

El id va también en la cabecera `X-Parse-Push-Status-Id`. `sent` cuenta lo que engine-push entregó al proveedor, no lo
que se vio en la pantalla. `delivered` es el mismo número. `deliveryLog` trae las 100 primeras entregas.

La respuesta espera hasta 10 segundos. Un envío más largo responde `status: "running"` y sigue solo; uno programado,
`"scheduled"`. El resultado final está en su `_PushStatus`:

| Ruta                         | Responde                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `GET /push_statuses`         | `{ results: [envío], count }`, el más nuevo primero. Con `status`, `limit` y `skip` |
| `GET /push_statuses/<id>`    | El envío                                                                            |
| `DELETE /push_statuses/<id>` | `{}`: cancela uno programado. 409 (115) si ya empezó                                |

```json title="Un envío"
{
  "objectId": "6b2dd4261f7abfc73e36837a",
  "status": "succeeded",
  "pushTime": "2026-12-25T10:00:00.000Z",
  "source": "rest",
  "query": "{\"channels\":{\"$in\":[\"noticias\"]}}",
  "payload": "{\"alert\":\"Hola\"}",
  "count": 2,
  "numSent": 1,
  "numFailed": 1,
  "sentPerType": { "android": 1 },
  "failedPerType": { "ios": 1 },
  "errors": [{ "error": "apns HTTP 410", "count": 1 }],
  "errorMessage": null,
  "createdAt": "2026-12-25T10:00:00.000Z",
  "updatedAt": "2026-12-25T10:00:01.200Z"
}
```

- **`status`**: `scheduled`, `pending` (acaba de llegar), `running`, `succeeded` o `failed`. Es `failed` si no llegó a
  nadie de los que debía; con fallos sueltos es `succeeded`, y los cuenta `numFailed`.
- **`query`** y **`payload`** son texto JSON, como en Parse. `count` son las instalaciones que tocaban al empezar.
- También salen `title`, `expiry` (milisegundos desde 1970), `roles` y `segments` si el envío los tiene.

## Audiencias guardadas

Consultas sobre `_Installation` con nombre (`_Audience`), con las rutas de Parse:

| Ruta                          | Responde                                                                                                                            |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET /push_audiences`         | `{ results: [{ objectId, name, query, timesUsed, lastUsed?, createdAt, updatedAt }] }`, por nombre. Con `limit`, `skip` y `count=1` |
| `POST /push_audiences`        | 201 y `{ objectId, createdAt }`. Cuerpo: `name` y `query`, un objeto o su texto JSON                                                |
| `GET /push_audiences/<id>`    | La audiencia, con `query` como objeto                                                                                               |
| `PUT /push_audiences/<id>`    | `{ updatedAt }`                                                                                                                     |
| `DELETE /push_audiences/<id>` | `{}`                                                                                                                                |

Cada envío con `audience_id` suma uno a `timesUsed` y pone `lastUsed`. Un envío programado guarda la consulta que la
audiencia tenía al crearlo.

## Si algo falla

- **Un dispositivo falla:** se anota con su motivo y sigue el siguiente. No se reintenta.
- **engine-push deja de contestar a mitad:** el envío se queda en `running` con el motivo en `errorMessage` y sigue con
  los que faltan cuando vuelve. Lo intenta durante un cuarto de hora más o menos, o hasta que caduque.
- **La réplica que lo hacía muere:** otra sigue por la página de 100 donde iba. Los dispositivos de esa página pueden
  recibirlo dos veces.

:::note[Diferente de Parse]

- `channels` y `where` se pueden usar juntos.
- Un `push_time` sin zona es en Parse la hora local de cada dispositivo. Aquí es un error 115: manda la zona.
- `roles`, `segments`, `errors`, `/push_statuses` y todo lo de la respuesta menos `result` no existen en Parse.
- Parse responde antes de enviar; Zenith espera hasta 10 segundos para darte el resultado.

:::

## Lo que no he comprobado

La entrega se ha probado con un engine-push simulado en un socket, no contra FCM ni APNs. Tampoco he probado los envíos
silenciosos (`content-available`) ni qué hace engine-push con `badge` en iOS: Zenith se lo pasa como un campo más.

## Relacionado

- [Migrar desde Parse Server](./16-migrar-desde-parse-server.md#instalaciones-desde-el-dispositivo): cómo se da de alta
  un dispositivo.
- [Códigos de error](./18-errores.md) y [Piezas](./10-piezas.md): `push` y `enginePush`.
- Código: `zenith-backend/src/traits/push/`.
