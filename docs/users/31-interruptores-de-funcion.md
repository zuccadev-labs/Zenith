---
description: "Interruptores de función de Zenith: enciende algo para todos, para un porcentaje estable de usuarios o para unos roles, segmentos o probadores, sin desplegar."
tipo: guia
---

# ¿Cómo enciendo una función solo para algunos?

Con un interruptor (feature flag): un nombre que tu app pregunta y que tú cambias desde fuera, sin desplegar. La pieza
`featureFlags` es del núcleo y cada interruptor es un registro de la base (`_FeatureFlag`).

## Cuál de los tres usar

| Necesitas                                                     | Usa                                                                          |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Sí o no, y distinto según quién pregunta                      | Un interruptor: `/zen/flags` y `GET /flags`                                  |
| Un valor igual para todos: un texto, un límite, una dirección | [Parse Config](./07-cloud-code.md#parámetros-de-la-app-zenconfig): `/config` |
| Encender o apagar una pieza del servidor, con sus rutas       | [`/zen/features`](./10-piezas.md)                                            |

## Crear y cambiar uno

Con la master key. Esto lo enciende para el equipo y para uno de cada diez del resto:

```bash
curl -X POST http://localhost:1409/zen/flags \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "nuevo-pago",
    "enabled": true,
    "rolloutPercentage": 10,
    "targeting": { "roles": ["equipo"], "beta": true },
    "clientVisible": true
  }'
```

| Campo               | Qué es                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `name`              | De 1 a 128 letras, cifras, `_`, `.` o `-`. No cambia                                       |
| `description`       | Un texto tuyo                                                                              |
| `enabled`           | `false` lo apaga para todos, digan lo que digan los demás campos. Es el valor inicial      |
| `targeting`         | Quién lo tiene siempre: basta con cumplir una de sus condiciones                           |
| `rolloutPercentage` | De los demás, qué porcentaje lo tiene, de 0 a 100. Al crearlo, 100; o 0 si hay `targeting` |
| `clientVisible`     | Si `GET /flags` lo contesta. `false` por defecto: solo lo ve tu Cloud Code                 |

Condiciones de `targeting`:

| Campo      | A quién da el interruptor                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `users`    | A esos `objectId` de usuario                                                                                                    |
| `roles`    | A quien tiene uno de esos [roles](./24-roles-y-segmentos.md), también heredado                                                  |
| `segments` | A quien está en uno de esos [segmentos](./24-roles-y-segmentos.md). Pide la pieza `segmentation`; sin ella, error 142           |
| `beta`     | A quien está en el canal beta de las [apps](./21-catalogo-y-equipos.md): el rol `apps.betaRole`, `beta-tester` si no lo cambias |

**El porcentaje es estable.** Cada persona cae siempre en el mismo sitio, calculado con su `objectId` y el nombre del
interruptor. Subir de 10 a 20 añade gente y no quita a nadie. Sin sesión cuenta la instalación
(`X-Parse-Installation-Id`), así que alguien puede cambiar de grupo al iniciar sesión. Sin una cosa ni la otra, un
porcentaje menor que 100 responde `false`.

## Preguntar

### Desde un cliente

```ts
import { ZenithFlags } from "@zuccadev-labs/zenith-client";

if (await ZenithFlags.isEnabled("nuevo-pago")) mostrarNuevoPago();
const flags = await ZenithFlags.all(); // todos en una petición
```

Es `GET /flags`, abierta a cualquiera, y responde `{ "flags": { "nuevo-pago": true } }` para la sesión que llama. Solo
trae los que tienen `clientVisible`; nunca sus reglas ni el nombre de los demás.

:::caution
Un interruptor decide qué se muestra. No es un permiso: comprueba el acceso en el servidor.
:::

### Desde Cloud Code

```ts
Zen.Cloud.define("pagar", { requireUser: true }, async (req) => {
  if (await Zen.Flags.isEnabled("nuevo-pago")) return pagarNuevo(req); // para el usuario de la petición
  return pagar(req);
});

await Zen.Flags.isEnabled("nuevo-pago", { userId }); // para otro
await Zen.Flags.all({ userId }); // todos, también los que no ve un cliente
```

En un job no hay usuario: sin `{ userId }`, solo está encendido lo que lo está para todos. Un interruptor que no existe
está apagado.

## Rutas y respuestas

| Ruta                               | Acceso | Responde                                                                           |
| ---------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| `GET /flags`                       | public | `{ flags: { nombre: true o false } }`                                              |
| `GET /zen/flags`                   | master | `{ results: [interruptor] }`, por nombre                                           |
| `POST /zen/flags`                  | master | 201 y el interruptor. 409 (137) si el nombre existe                                |
| `GET /zen/flags/<nombre>`          | master | El interruptor, o 404 (101)                                                        |
| `PUT /zen/flags/<nombre>`          | master | El interruptor. Cambia solo los campos que llegan; `targeting` se sustituye entero |
| `DELETE /zen/flags/<nombre>`       | master | `{}`                                                                               |
| `GET /zen/flags/<nombre>/evaluate` | master | `{ name, enabled, reason }` para `?userId=` o `?installationId=`                   |

`reason` dice por qué: `off` (apagado), `everyone` (al 100 %), `target` (cumple una condición), `rollout` (cae en el
porcentaje) o `not-included`.

```json title="Un interruptor"
{
  "objectId": "6b2dd4261f7abfc73e36837a",
  "name": "nuevo-pago",
  "description": "",
  "enabled": true,
  "rolloutPercentage": 10,
  "targeting": { "roles": ["equipo"], "beta": true },
  "clientVisible": true,
  "createdAt": "2026-12-25T10:00:00.000Z",
  "updatedAt": "2026-12-25T10:00:00.000Z"
}
```

## Límites

- Un cambio se ve al momento en la réplica que lo hace y en las demás en 5 segundos como mucho. Un cambio de roles
  puede tardar lo que dura su caché.
- 1000 interruptores por app y 1000 valores por lista. Para más gente, usa un rol o un segmento.
- No guarda quién vio qué ni compara resultados: no es una herramienta de experimentos.

## Relacionado

- [Roles y segmentos](./24-roles-y-segmentos.md) y [Piezas](./10-piezas.md): `featureFlags`.
- Código: `zenith-backend/src/traits/featureflags/`.
