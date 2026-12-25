---
description: "Registrar dispositivos, recibir sus medidas por HTTP o MQTT y avisar cuando una se sale de lo normal."
tipo: guia
---

# ¿Cómo recibo medidas de dispositivos y aviso cuando algo va mal?

Con la pieza `iot`: registras cada dispositivo, recibes su telemetría por HTTP o desde un broker MQTT, y unas reglas
abren una alerta cuando una medida se sale de lo normal. Enciéndela con `features: { iot: true }`.

Las rutas son de la master key, salvo las que llama el broker.

## Registrar un dispositivo

```bash
curl -X POST http://localhost:1409/iot/devices \
  -H "X-Parse-Application-Id: $APP_ID" -H "X-Parse-Master-Key: $MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "deviceId": "horno-1", "name": "Horno del obrador", "type": "temperatura" }'
```

La respuesta trae `deviceToken`, la contraseña MQTT del dispositivo, solo esta vez. Si la pierdes,
`POST /iot/devices/horno-1/token` da otra y la anterior deja de valer. Un `deviceId` repetido es un error 137.

## Recibir sus medidas

`POST /iot/telemetry/:deviceId` acepta una lista SenML o un objeto:

```json
{ "timestamp": 1798100000000, "measurements": { "temperatura": 81.5, "puerta": 1 } }
```

De SenML se leen `n` y `v`; la hora es la de llegada. Las lecturas se guardan en `_IoTTelemetry`. Con la pieza
`timeseries` encendida, cada medida es además un punto de la serie de ese nombre, con la etiqueta `deviceId`: así las
consultas por intervalos y las ves en Grafana.

### Desde un broker MQTT

Con EMQX, el dispositivo publica en `zenith/telemetry/<grupo>/<deviceId>`. Zenith comprueba su contraseña y sus temas en
`/iot/mqtt/auth` y `/iot/mqtt/acl`, y recibe los mensajes en `/iot/mqtt/message`. Las tres rutas piden la cabecera
`Zen-MQTT-Secret` con el valor de `ZENITH_IOT_MQTT_SECRET`, que pones en los dos lados.

En EMQX, crea un conector HTTP hacia Zenith con esa cabecera y `X-Parse-Application-Id`, y una regla:

```sql
SELECT topic, payload FROM "zenith/telemetry/+/+"
```

Su acción es un `POST` a `/iot/mqtt/message` con este cuerpo:

```text
{"topic": "${topic}", "payload": ${payload}}
```

Zenith se fía del tema porque EMQX ya lo comprobó: no abras `/iot/mqtt/message` a nadie más.

## Reglas y alertas

```json title="POST /iot/rules"
{
  "name": "Horno caliente",
  "deviceId": "horno-1",
  "measurement": "temperatura",
  "comparison": ">",
  "threshold": 80,
  "severity": "critical",
  "notify": ["<objectId de un usuario>"]
}
```

`comparison` es `>`, `>=`, `<`, `<=`, `==` o `!=`, y `deviceId` puede ser `*` para vigilarlos todos.

La alerta se abre con la primera lectura que cumple la regla y se resuelve con la primera que ya no la cumple. Mientras
tanto no se repite, aunque lleguen cien lecturas altas o las reciban réplicas distintas. Si el valor salta una y otra
vez alrededor del umbral, cada salto abre una alerta: deja margen en el umbral.

`GET /iot/alerts` las lista, con filtros `status` (`open` o `resolved`), `deviceId`, `ruleId` y `severity`. Cambiar o
borrar una regla (`PUT` y `DELETE /iot/rules/:objectId`) resuelve las que tenía abiertas.

## Hacer algo con una alerta

- **Avisar a personas:** los usuarios de `notify` reciben una notificación. Necesita la pieza `notifications`.
- **Una automatización:** una regla con `trigger: { "event": "iot.alert" }` puede crear una tarea o llamar a un webhook.
  Al resolverse, el evento es `iot.alert.resolved`. Los dos llevan la alerta entera.

La alerta queda guardada antes de avisar. Si el proceso muere justo entonces, puede faltar el aviso, pero no la alerta.

## Lo que no he comprobado

- Un ESP32 real. Está probado con EMQX 6.3.3 y un cliente MQTT de escritorio.
- Miles de dispositivos a la vez. Cada lectura consulta el dispositivo y sus reglas en la base de datos.
- `_IoTTelemetry` no se vacía sola: bórrala tú, o quédate con `timeseries`, que tiene retención.

## Relacionado

- [Series temporales](../referencia/58-series-temporales.md) y [rutas de IoT](../referencia/52-iot.md).
- Código: `zenith-backend/src/traits/iot/`.
