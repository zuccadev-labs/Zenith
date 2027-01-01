---
description: "Reglas que reaccionan a lo que pasa en tu app: eventos, condiciones, acciones, reintentos y qué ocurre si el servidor se reinicia a mitad."
tipo: guia
---

# ¿Cómo automatizo algo cuando cambian mis datos?

Con una regla: **si** pasa esto, y se cumple aquello, **haz** esto otro. La pieza `automation` viene encendida y sus
rutas son solo para la master key, porque una regla actúa con el acceso del servidor.

## Crear una regla

Cuando un trato pasa a ganado, crea una tarea y avisa a otro sistema:

```bash
curl -X POST http://localhost:1409/zen/automation/rules \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER" \
  -d '{
    "name": "Trato ganado",
    "trigger": {
      "event": "CRM.dealUpdated",
      "conditions": { "and": [{ "field": "changes.stage", "op": "eq", "value": "won" }] }
    },
    "actions": [
      { "type": "create_task", "params": { "title": "Llamar al cliente", "dueInDays": 1 } },
      { "type": "send_webhook", "params": { "url": "https://erp.example.com/hook", "payload": { "origen": "crm" } } }
    ]
  }'
```

- **`event`** es un nombre exacto (`Todo.updated`), un prefijo (`Todo.*`) o `*`. Cada objeto que se crea, cambia o
  borra por `/classes`, `/batch` o `Zen.DB` emite `<Clase>.created`, `.updated` o `.deleted`.
- **Las rutas de una pieza emiten los suyos**, no esos: un trato que cambia en `/zen/crm` o en el panel emite
  `CRM.dealUpdated`, no `Deal.updated`. Ese evento trae `objectId` y, en `changes`, solo lo que cambió.
- **`conditions`** se combinan con `and` y `or`. Operadores: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`, `notIn`,
  `contains`, `is` e `isNot`.
- **`actions`** se ejecutan en orden. Si una falla, las siguientes se ejecutan igual.

Para ejecutar algo a una hora, usa un [job de Cloud Code](./07-cloud-code.md) o un [workflow](./30-workflows.md): las
reglas no llevan horario.

## Acciones

`create_task`, `update_record`, `send_notification`, `send_email`, `send_webhook`, `run_agent`, `add_tag`,
`remove_tag`, `assign_record`, `create_note`, `wait` (30 segundos como mucho) y `run_sequence`, que agrupa otras.
`GET /zen/automation/actions` da la lista de tu servidor. Para añadir la tuya:

```ts title="cloud/main.ts"
import { Zen } from "@zuccadev-labs/zenith";

Zen.Automation.registerAction("cobrar", async (params: { concepto: string }, run) => {
  await cobrar(run.record!.objectId, params.concepto, { idempotencyKey: run.idempotencyKey });
});
```

Va igual con `zen dev` y en el binario de `zen compile`. La acción corre como el servidor, en el cliente de la petición:
`run.userId` dice quién escribió el registro, si había alguien con sesión. Recibe además `record`, `event` y `ruleId`.

### Ejecutar un agente

`run_agent` pasa el registro a un [agente](./45-agentes.md). Ese texto lo puede haber escrito cualquiera, también un
formulario sin sesión, y un modelo puede hacer caso de lo que dice. Por eso el agente **actúa como quien escribió el
registro**: con sus permisos y su [límite de llamadas al modelo](./41-modelos-de-ia.md#límites-por-usuario). Si no había
un usuario (un formulario anónimo, una API key, la master key), solo lee lo que es público.

```json
{
  "type": "run_agent",
  "params": { "agentId": "lead_scorer", "inputTemplate": "Puntúa: {{notas}}", "notify": ["uVentas"] }
}
```

| Parámetro        | Por defecto | Qué hace                                                                                       |
| ---------------- | ----------- | ---------------------------------------------------------------------------------------------- |
| `inputTemplate`  | El registro | El texto para el agente; `{{campo}}` pone un campo, marcado como datos y no como instrucciones |
| `maxRunsPerHour` | 60          | Veces por hora que esta regla puede ejecutar su agente. Al pasarse, la acción falla            |
| `notify`         | Nadie       | Ids de los usuarios a los que el agente puede avisar, además de quien escribió el registro     |
| `notifyAssigned` | `false`     | También a quien esté en `assignedTo` o `assignee` del registro                                 |
| `asMaster`       | `false`     | El agente lee y actúa con acceso total                                                         |

**Riesgo de `asMaster`:** quien escribe el registro puede dar órdenes a un agente que lo ve todo; úsalo solo si confías
en todos los que pueden escribirlo. Con él, el agente avisa solo a quien nombra la regla, no crea tareas (usa la acción
`create_task`) y no cuenta en el límite por usuario, pero sí en `maxRunsPerHour`. Tus herramientas las controlas tú. No
lo juntes con `notifyAssigned` si el autor puede elegir a quién se asigna el registro: se lo asignaría a sí mismo.

## Si algo falla

- **Se reintenta solo lo que falló**, hasta cinco intentos en alrededor de medio minuto. Lo que ya funcionó no se
  repite.
- **Un reinicio no pierde la regla.** La ejecución se guarda antes de empezar. Si el proceso muere a mitad, otra réplica,
  o el mismo servidor al volver, la sigue por donde iba en un minuto más o menos.
- **Una acción cortada justo a mitad puede ejecutarse dos veces.** Para no duplicar un cobro, `send_webhook` manda la
  cabecera `Idempotency-Key` y tus acciones reciben el mismo valor en `run.idempotencyKey`: es igual en todos los
  intentos de esa acción.
- **El reintento conserva la app y el cliente** de la petición, y qué usuario la hizo para `run_agent`, con los roles
  que tenga en ese momento.
- **Apagar o borrar la regla** detiene sus reintentos.

Una regla no se dispara a sí misma: el evento que causan sus propias acciones no vuelve a ejecutarla.

## Ver qué ha pasado

`GET /zen/automation/rules/<id>/logs` da una entrada por ejecución:

| Campo           | Qué dice                                                                   |
| --------------- | -------------------------------------------------------------------------- |
| `status`        | `success`, `partial` (falló alguna acción) o `error` (no funcionó ninguna) |
| `attempts`      | Cuántos intentos lleva                                                     |
| `nextAttemptAt` | Cuándo será el siguiente; `null` si ha terminado                           |
| `error`         | El último error                                                            |

`POST /zen/automation/rules/<id>/test` la ejecuta una vez con los datos que mandes. No mira las condiciones, no
reintenta y **hace de verdad** lo que dice la regla.

## Límites

- Con varias réplicas y `liveQuery.fanout: "mongo"` (lo normal en producción), un cambio en una regla llega a todas al
  momento. Sin eso, o si se pierde el aviso, tarda hasta 5 segundos.
- Los datos del evento se guardan en la base hasta que la ejecución termina. Los campos sensibles quedan
  [cifrados](./22-cifrado-de-campos.md) si el evento es de una clase que los tiene.
- Si la base no responde en el momento del evento, la ejecución no se puede guardar y se pierde, con un aviso en el log.

## Relacionado

- [Webhooks](./09-webhooks-y-hooks.md): entregas firmadas y con tres días de reintentos.
- [Piezas](./10-piezas.md): `automation`.
- Código: `zenith-backend/src/traits/automation/`.
