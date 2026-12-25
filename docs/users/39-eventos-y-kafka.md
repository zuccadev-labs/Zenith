---
description: "Guardar cada evento del motor, leerlos en orden y mandarlos a Kafka sin perderlos si los brokers caen."
tipo: guia
---

# ¿Cómo guardo los eventos y los mando a Kafka?

Con la pieza de eventos: `features: { events: true }`. Las piezas de Zenith avisan de lo que pasa (`Task.created`,
`CRM.dealCreated`, `iot.alert`…) y esta pieza lo guarda todo en `_Event`. Desde ahí lo lees en orden, o lo mandas a
Kafka para que otros servicios lo usen.

```ts title="zen.config.ts"
export default defineConfig({
  features: { events: true },
  events: { retentionDays: 30 },
});
```

Sin `retentionDays`, los eventos no se borran nunca.

:::note

No es lo mismo que [`Zen.Events`](./07-cloud-code.md), los eventos entre micro-apps de un cliente: esos no pasan por
aquí.

:::

## Emitir y leer

Las dos rutas son de la master key:

- **`POST /events/emit`** con `{ event, payload }` guarda un evento tuyo y se lo pasa a quien esté suscrito
  (automatizaciones, webhooks). Si no se puede guardar, responde con un error y no se lo pasa a nadie.
- **`GET /events/replay`** los devuelve del más antiguo al más nuevo, escritos por cualquier réplica. Filtra con
  `eventName`, `from` y `to` (milisegundos Unix o fecha ISO 8601), y pagina con `limit` (10 000 como mucho) y `skip`.
  Solo los lee: no vuelve a ejecutar nada.

Los campos con nombre de credencial (`password`, `accessKey`, `client_secret`, `authData`, cualquiera que contenga
`token`…) se guardan y se mandan como `[redacted]`, a cualquier profundidad y sea cual sea su valor. Son los mismos que
Zenith tapa en sus registros. `code` no se toca. Con el [cifrado de campos](./22-cifrado-de-campos.md), los campos sensibles van cifrados, también a Kafka.

## Mandarlos a Kafka

```ts title="zen.config.ts"
events: {
  kafka: {
    brokers: ["kafka-1:9093", "kafka-2:9093"],
    tls: true,
    sasl: {
      mechanism: "SCRAM-SHA-512",
      username: "zenith",
      password: Deno.env.get("KAFKA_PASSWORD")!,
    },
    names: ["CRM.*", "Task.created"],
  },
},
```

| Opción     | Qué dice                                                             | Por defecto       |
| ---------- | -------------------------------------------------------------------- | ----------------- |
| `brokers`  | Uno o más `host:puerto`                                              | Obligatoria       |
| `topic`    | Dónde van los eventos                                                | `<appId>.events`  |
| `names`    | Qué eventos: nombres exactos, o terminados en `*`                    | Todos             |
| `tls`      | `true`, o `{ ca }` con el certificado de una autoridad propia        | Sin TLS           |
| `sasl`     | `PLAIN`, `SCRAM-SHA-256` o `SCRAM-SHA-512`, con usuario y contraseña | Sin autenticación |
| `clientId` | Cómo se presenta Zenith a los brokers                                | El `appId`        |

Cada mensaje es JSON: `{ id, appId, event, timestamp, payload }`. Su clave es el `objectId` del `payload` si lo tiene, y
si no el nombre del evento. La cabecera `event` lleva el nombre.

- **No se pierden.** Un evento espera en `_Event` hasta que los brokers confirman que lo tienen. Si Kafka está caído, la
  aplicación sigue y los eventos salen al volver, también tras un reinicio.
- **Pueden llegar repetidos** si una réplica muere justo después de mandar. Descarta los repetidos por `id`.
- **El orden no está garantizado.** Ordena por `timestamp` si te importa.
- Uno de más de 1 MB no cabe en Kafka: queda en `_Event` con `status: "failed"` y su motivo.
- Con `retentionDays`, un evento que siga esperando al cumplirse el plazo se borra también.

El topic tiene que existir, salvo que tus brokers creen los que faltan.

## Leer de Kafka

```ts title="zen.config.ts"
events: { kafka: { brokers: ["kafka-1:9092"], consume: ["pedidos"] } },
```

Cada mensaje del topic `pedidos` es el evento `kafka.pedidos`, con
`{ topic, partition, offset, key, value, headers }`; `value` es el JSON del mensaje, o su texto. Una
[automatización](./28-automatizaciones.md) puede reaccionar a él.

Lo recibe una sola réplica: comparten el grupo de consumidores `groupId`, que es el `appId` si no pones otro. La primera
vez se lee el topic desde el principio. Un mensaje se da por leído cuando está en `_Event`, y lo que viene de Kafka no
vuelve a salir.

## Lo que no he comprobado

- Kafka con TLS, con SCRAM, o un clúster de varios brokers. Está probado contra un Apache Kafka 4.2.2, sin
  autenticación y con SASL/PLAIN, parándolo y volviéndolo a arrancar.
- Redpanda. Habla el mismo protocolo, pero no lo he probado.
- Miles de eventos por segundo. Cada réplica manda como mucho unos 200 por segundo.

## Relacionado

- [Rutas de eventos](../referencia/51-eventos.md).
- Código: `zenith-backend/src/traits/events/events.trait.ts` y `zenith-backend/src/adapters/events/kafka.adapter.ts`.
