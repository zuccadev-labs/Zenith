---
description: "Workflows de Zenith: pasos en orden que arrancan con un evento, un horario cron o una llamada HTTP, con reintentos, condiciones e historial."
tipo: guia
---

# ¿Cómo encadeno pasos y los lanzo a una hora o desde fuera?

Con un workflow: un disparador y una lista de pasos que corren en orden. La pieza `workflow` viene apagada; enciéndela
con `features: { workflow: true }`. Sus rutas piden la master key, salvo la del disparador HTTP, que pide el token del
workflow.

| Necesitas                                                   | Usa                                                      |
| ----------------------------------------------------------- | -------------------------------------------------------- |
| Reaccionar a un cambio con acciones sueltas de CRM o avisos | Una [regla de automatización](./28-automatizaciones.md)  |
| Pasos en orden, donde uno usa lo que dio el anterior        | Un workflow                                              |
| Lanzar una función tuya cada cierto tiempo, sin más         | Un [job programado](./07-cloud-code.md#jobs-programados) |

## Definir uno

```bash title="Cada día laborable a las 8 en Madrid"
curl -X POST http://localhost:1409/workflows \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "resumen-diario",
    "trigger": { "type": "schedule", "schedule": "0 8 * * MON-FRI", "timezone": "Europe/Madrid" },
    "actions": [
      { "type": "cloud-function", "config": { "function": "calcularResumen" } },
      { "type": "send-webhook", "config": { "url": "https://chat.example.com/hook" } }
    ]
  }'
```

`POST /workflows` con un nombre que ya existe lo cambia. Desde el código, lo mismo es:

```ts title="cloud/main.ts"
import { Zen } from "@zuccadev-labs/zenith";

await Zen.Workflows.define("resumen-diario", {
  trigger: { type: "schedule", schedule: "0 8 * * MON-FRI", timezone: "Europe/Madrid" },
  actions: [{ type: "cloud-function", config: { function: "calcularResumen" } }],
});
```

- **En cada arranque** se guarda como dice el código, con `zen dev` y en el binario de `zen compile`. Eso no mueve su próxima
  ejecución, y no lo enciende si lo apagaste por la API, salvo que el código diga `enabled`.
- **Si está mal, el servidor no arranca** y dice por qué.
- **Con un disparador `http`** pon tu `token` (32 caracteres o más, de una variable de entorno): nadie vería el que hiciera el
  servidor.
- **Quitarlo del código no lo borra:** usa `DELETE /workflows/<nombre>`.

| Campo               | Qué es                                                |
| ------------------- | ----------------------------------------------------- |
| `name`              | De 1 a 128 letras, cifras, `_`, `.` o `-`             |
| `trigger`           | Qué lo arranca                                        |
| `actions`           | De 1 a 50 pasos                                       |
| `description`       | Un texto tuyo                                         |
| `enabled`           | `false` lo apaga: ni horario, ni eventos, ni llamadas |
| `retry.maxAttempts` | Intentos de cada ejecución, de 1 a 20. Por defecto, 5 |

### Disparadores

| `type`     | Campos                 | Cuándo arranca                                                                                         |
| ---------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `schedule` | `schedule`, `timezone` | A las horas de una [expresión cron](./07-cloud-code.md#jobs-programados) de cinco campos; UTC sin zona |
| `event`    | `eventName`            | Con un evento (`Order.created`), un prefijo (`Order.*`) o todos (`*`)                                  |
| `http`     | `path`                 | Con `POST /workflow-hooks/<path>`. Sin `path`, el nombre del workflow                                  |
| `manual`   |                        | Solo a mano. Los demás también se pueden lanzar a mano                                                 |

### Pasos

| `type`           | `config`                           | Qué hace                                                                                                                            |
| ---------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `cloud-function` | `function`, `params`               | Llama a una función de Cloud Code como el servidor. Recibe `params` y, en `workflow`, `{ name, executionId, step, input, results }` |
| `http`           | `url`, `method`, `headers`, `body` | Una petición. `POST` por defecto; sin `body` manda la entrada                                                                       |
| `send-webhook`   | `url`, `headers`, `payload`        | `POST` con `payload` y además `workflow`, `input` y `timestamp`                                                                     |
| `db-write`       | `className`, `data`                | Crea un objeto                                                                                                                      |

Cada paso admite además:

- **`when`**: una condición de las [reglas](./28-automatizaciones.md) sobre `input` y `results`. Si no se cumple, el
  paso se salta: `{ "field": "results.0.result.total", "op": "gt", "value": 100 }`.
- **`continueOnError: true`**: si falla, se anota y sigue el siguiente.

Una respuesta HTTP que no es 2xx es un fallo. Las URL pasan por la misma defensa que los webhooks: solo `https` y
ningún destino interno, salvo los que abras con `ZENITH_WEBHOOKS_ALLOW_HOSTS`. Para entregas firmadas usa
[Webhooks](./09-webhooks-y-hooks.md).

## Dispararlo por HTTP

Al definir un workflow con `trigger.type: "http"`, la respuesta trae su `token`. Sale una sola vez: el servidor guarda
su hash.

```bash
curl -X POST https://api.example.com/workflow-hooks/desplegar \
  -H "X-Parse-Application-Id: miapp" -H "Zen-Workflow-Token: $TOKEN" \
  -H "Idempotency-Key: entrega-123" -H "Content-Type: application/json" -d '{ "version": "1.4.0" }'
```

Responde 202 con `{ "executionId": "…" }` y sigue en segundo plano. El cuerpo es un objeto JSON de hasta 256 KiB y
llega como `input`; no puede elegir usuario ni cliente. Con `Idempotency-Key`, dos llamadas con la misma clave son una
sola ejecución. Un `path` que no existe y un token equivocado responden lo mismo: 403 con el código 119.

`POST /workflows/<nombre>/rotate-token` da un token nuevo y anula el anterior.

## Si algo falla

- **Se reintenta desde el paso que falló**, cada vez con más espera (2, 4, 8 segundos…). Lo ya hecho no se repite.
- **Un reinicio no pierde nada.** Las definiciones, los horarios y las ejecuciones están en la base. Si una réplica
  muere a mitad, otra sigue la ejecución por donde iba, en un minuto más o menos.
- **Cada hora corre una vez**, aunque haya varias réplicas. Las horas que pasaron con todo parado no se recuperan:
  corre una vez y sigue con la próxima.
- **Un paso cortado justo a mitad puede repetirse.** `http` y `send-webhook` mandan `Idempotency-Key`, igual en todos los
  intentos de ese paso.
- **No se dispara a sí mismo**: un evento que causan sus propios pasos no lo arranca otra vez.
- La ejecución conserva la app y el cliente de la petición que emitió el evento, pero no su usuario.

## Rutas y respuestas

| Ruta                                             | Responde                                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `GET /workflows`                                 | `{ results: [workflow] }`                                                                |
| `POST /workflows`                                | 201, el workflow con `defined: true` y, la primera vez con disparador `http`, su `token` |
| `GET /workflows/<nombre>`                        | El workflow                                                                              |
| `PUT /workflows/<nombre>`                        | El workflow, con los campos que mandaste cambiados                                       |
| `DELETE /workflows/<nombre>`                     | `{}`                                                                                     |
| `POST /workflows/<nombre>/execute`               | La ejecución, tras su primer intento. El cuerpo es su `input`                            |
| `GET /workflows/<nombre>/executions`             | `{ results: [ejecución], count }`, la más nueva primero. `status`, `limit` y `skip`      |
| `GET /workflows/<nombre>/executions/<id>`        | La ejecución                                                                             |
| `POST /workflows/<nombre>/executions/<id>/retry` | La ejecución, reintentada desde el paso que falló. Solo si está en `failed`              |
| `POST /workflows/<nombre>/rotate-token`          | `{ token }`                                                                              |

```json title="Un workflow"
{
  "objectId": "6b2dd4261f7abfc73e36837a",
  "name": "resumen-diario",
  "description": "",
  "trigger": { "type": "schedule", "schedule": "0 8 * * MON-FRI", "timezone": "Europe/Madrid" },
  "actions": [{ "type": "cloud-function", "config": { "function": "calcularResumen" } }],
  "enabled": true,
  "retry": { "maxAttempts": 5 },
  "nextRunAt": "2026-12-28T07:00:00.000Z",
  "createdAt": "2026-12-25T10:00:00.000Z",
  "updatedAt": "2026-12-25T10:00:00.000Z"
}
```

Uno con disparador `http` lleva además `url`, su ruta.

```json title="Una ejecución"
{
  "objectId": "6b2dd4261f7abfc73e36837b",
  "workflow": "resumen-diario",
  "trigger": { "type": "schedule", "scheduledFor": "2026-12-28T07:00:00.000Z" },
  "input": {},
  "status": "pending",
  "results": [{ "action": "cloud-function", "result": { "total": 12 } }],
  "attempts": 1,
  "maxAttempts": 5,
  "error": "step 1 (send-webhook): the server answered HTTP 503",
  "nextAttemptAt": "2026-12-28T07:00:03.100Z",
  "startedAt": "2026-12-28T07:00:00.900Z",
  "completedAt": null,
  "createdAt": "2026-12-28T07:00:00.850Z"
}
```

- **`status`** es `pending` (en curso o a la espera de un reintento), `succeeded` o `failed`.
- **`results`** tiene un elemento por paso terminado: `result` en una función, `status` en una llamada HTTP, `id` en
  `db-write`, `error` si falló con `continueOnError` y `skipped: true` si no se cumplió `when`.
- El resultado de una función que ocupa más de 16 KiB no se guarda.

Las ejecuciones se borran a los 30 días.

## Lo que no he comprobado

- Con carga alta: cada réplica corre cinco ejecuciones a la vez, y no he medido más.

## Relacionado

- [Cloud Code](./07-cloud-code.md) y [Automatizaciones](./28-automatizaciones.md).
- Código: `zenith-backend/src/traits/workflow/` y `zenith-backend/src/core/durable-worker.ts`.
