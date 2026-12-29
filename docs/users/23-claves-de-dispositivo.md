---
description: "Dar a una CLI, un portátil o un móvil una clave propia (dk_…) que una persona aprueba en el panel: el flujo de dispositivo de RFC 8628, sus rutas, la clave que sale, cómo se revoca y lo que no hace."
tipo: guia
---

# ¿Cómo da acceso una persona a su CLI, su portátil o su móvil?

Con el flujo de dispositivo (RFC 8628). El dispositivo pide un código, la persona lo aprueba en el panel con su
sesión, y el dispositivo recibe una **clave de dispositivo** (`dk_live_…`) solo suya. El dispositivo nunca ve la
contraseña ni la sesión de la persona, y la persona puede revocar cada clave por separado.

Una clave de dispositivo es de una persona (`ownerId`), de un cliente (`tenantId`) y de una micro-app (`app`). Actúa
como una API key con sus scopes, nunca como la persona: no abre rutas `user` que no aceptan API keys y una sesión que
llegue con ella no cuenta.

## Encenderlo

Está apagado por defecto: todas las rutas responden 501. Se enciende dentro de `engineAuth`, y necesita la pieza
`multiTenant` (sin ella el arranque falla).

```ts title="zen.config.ts"
export default {
  features: { multiTenant: true },
  engineAuth: {
    // …
    deviceAuthorization: {
      verificationUri: "https://panel.example.com/_/acceso", // https; la página donde se aprueba
      apps: ["memory"], // micro-apps que pueden pedir; por defecto, todas las declaradas
      codeTtlSeconds: 600, // cuánto espera una petición (60 a 1800)
      intervalSeconds: 5, // cada cuánto consulta el dispositivo (1 a 60)
      keyTtlDays: 90, // vida de la clave si la aprobación no dice otra
      maxKeyTtlDays: 365, // la vida máxima que puede dar una aprobación (1 a 365)
    },
  },
};
```

Un valor fuera de rango para el arranque.

## Lo que hace el dispositivo

1. `POST /device/code` sin sesión, con `{"app": "memory", "name": "Portátil de Ana", "platform": "linux"}`. `name` va
   de 1 a 64 caracteres; `platform`, de 1 a 32 letras, cifras, `.`, `_`, `-` o espacios. Responde:

   ```json
   {
     "device_code": "…",
     "user_code": "BCDF-GHJK",
     "verification_uri": "https://panel.example.com/_/acceso",
     "verification_uri_complete": "https://panel.example.com/_/acceso?user_code=BCDF-GHJK",
     "expires_in": 600,
     "interval": 5
   }
   ```

2. Enseña `user_code` y `verification_uri` (o un QR de `verification_uri_complete`).
3. Consulta `POST /device/token` con `{"device_code": "…"}` cada `interval` segundos. Acepta también el formulario
   de RFC 8628 (`grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=…`). Mientras espera, responde
   400 con `{code, error, error_description}`:

| `error`                  | `code` | Qué hacer                                                      |
| ------------------------ | ------ | -------------------------------------------------------------- |
| `authorization_pending`  | 124    | Seguir esperando                                               |
| `slow_down`              | 155    | Esperar 5 s más en cada consulta; la respuesta trae `interval` |
| `access_denied`          | 119    | La persona lo rechazó, o la clave no se pudo crear: parar      |
| `expired_token`          | 101    | Código desconocido, caducado o ya usado: empezar de nuevo      |
| `invalid_request`        | 142    | Falta `device_code`                                            |
| `unsupported_grant_type` | 142    | `grant_type` no es el de RFC 8628                              |

4. Tras la aprobación, la siguiente consulta responde 200, **una sola vez**:

   ```json
   {
     "apiKey": "dk_live_…",
     "keyId": "ABCD2345",
     "tenantId": "acme",
     "app": "memory",
     "expiresAt": "2027-03-23T10:00:00.000Z",
     "scopes": ["functions:invoke:memory_*"]
   }
   ```

   Después la petición se borra: otra consulta responde `expired_token`. El dispositivo guarda `apiKey` y la manda
   como cualquier API key (`Authorization: Bearer dk_live_…`).

Cuando la clave caduca, cualquier petición responde 401, código 212, con `reason: "device_key_expired"`. Es la señal
para repetir el flujo. Una clave revocada o desconocida responde 212 sin `reason`.

## Lo que hace el panel

La página de aprobación vive fuera de este repositorio (en el sitio, `/_/acceso`). Llama a estas rutas con la sesión
de Parse de la persona; todas son `user` y no aceptan API keys:

| Ruta                                 | Para qué                                                                            |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| `GET /device/verify?user_code=…`     | Lo que pide acceso: `{app, name, platform, requestedFrom, createdAt, expiresAt}`    |
| `POST /device/approve`               | Aprobar: `{user_code, tenantId, scopes?, projects?, environments?, expiresInDays?}` |
| `POST /device/deny`                  | Rechazar: `{user_code}`                                                             |
| `GET /account/device-keys`           | Las claves de dispositivo no revocadas de la persona, de todos sus clientes         |
| `DELETE /account/device-keys/:keyId` | Revocar una de sus claves; una ajena o desconocida responde 101                     |

`user_code` vale en mayúsculas o minúsculas, con o sin guion. Un código desconocido, caducado, aprobado o rechazado
responde siempre 404, código 101. Las tres primeras rutas admiten 20 llamadas por minuto y persona y, entre todas
las personas, 100 códigos fallidos por minuto: pasado ese número, todas responden 429 (código 155) hasta que acaba el
minuto, así que adivinar códigos con muchas cuentas tampoco sirve.

**Un código se puede mandar a otra persona.** Quien controla un dispositivo puede pedir un código y enviárselo a
alguien con un pretexto («introduce este código para verificar tu cuenta»); si esa persona lo aprueba, la clave es
del dispositivo de quien lo pidió. Es un riesgo propio del flujo de RFC 8628 (su sección 5.4) y Zenith no lo puede
evitar solo. La página de aprobación tiene que mostrar todo lo que devuelve `GET /device/verify`: la micro-app, el
nombre y la plataforma del dispositivo, `requestedFrom` (la dirección desde la que se pidió el código) y cuándo, y
pedir a la persona que apruebe solo un dispositivo que tiene delante y un código que ha pedido ella misma.

Aprobar pide:

- **Un inicio de sesión reciente**, como añadir una forma de entrar a la cuenta: dentro de
  `engineAuth.reauthWindowSeconds` (600 s por defecto). Si no, 403, código 210, `reason: "reauth_required"`: la
  persona vuelve a iniciar sesión y repite.
- **Ser miembro de `tenantId`**, y que el cliente esté activo. Si no, 403, código 119.
- **Scopes dentro de las funciones de la micro-app**: `functions:invoke:<prefijo>*` si la app declara un prefijo, o
  `functions:invoke:<nombre>` por cada función. Sin `scopes`, todas. Nada más: ni `*`, ni `data:*`, ni `keys:*`, ni
  `tenant:admin`, ni funciones de otra app (403, código 119).
- **`expiresInDays`** de 1 a `maxKeyTtlDays`; sin él, `keyTtlDays`.
- Las **políticas de keys** de las micro-apps (`keyPolicy`) y el **tope de claves activas** de las licencias del
  cliente, como una key creada en `/t/:tenantId/keys`. La clave de dispositivo cuenta en ese tope.

La clave se crea en la siguiente consulta del dispositivo, que vuelve a comprobar todo lo anterior.

### Proyectos y entornos

`projects` y `environments` son listas de 1 a 50 identificadores (letras, cifras, `.`, `_` y `-`, hasta 128). La clave
guarda siempre las dos en `metadata.device`:

- Sin la lista en la aprobación, se guarda `["*"]`: todos.
- `["*"]` no se mezcla con nombres, y una lista vacía no vale (400, código 142).

Zenith no aplica estas listas: las lee tu micro-app en `request.principal.metadata.device`. Una clave a la que le
falte una lista vale para **nada** en ella, nunca para todo; `["*"]` vale para todo.

## Con el SDK

`@zuccadev-labs/zenith-client` envuelve las dos partes:

```ts title="SDK"
import { approveDevice, pollDeviceToken, requestDeviceCode, Zenith, ZenithUser } from "@zuccadev-labs/zenith-client";

// El dispositivo
const code = await requestDeviceCode({ app: "memory", name: "Portátil de Ana", platform: "linux" });
const { apiKey } = await pollDeviceToken(code); // interval, +5 s con slow_down; para con access_denied o expired_token
Zenith.useDeviceKey(apiKey); // Authorization: Bearer dk_live_…, sin la sesión

// El panel, con la sesión de la persona
await ZenithUser.withRecentAuth(
  () => approveDevice({ userCode: "BCDF-GHJK", tenantId: "acme" }),
  () => volverAEntrar(),
);
```

`verifyDeviceCode`, `denyDevice`, `listDeviceKeys` y `revokeDeviceKey` llaman a las demás rutas. `pollDeviceToken`
termina con `ZenithDeviceFlowError` (`error` es `access_denied` o `expired_token`). Una clave caducada lanza
`ZenithDeviceKeyExpiredError` en cualquier petición, y un `reason: "reauth_required"` al aprobar lanza
`ZenithReauthRequiredError`.

## Lo que ve tu Cloud Code

Una petición con una clave de dispositivo llega con `request.principal`:

```json
{
  "kind": "device",
  "keyId": "ABCD2345",
  "userId": "u1",
  "tenantId": "acme",
  "app": "memory",
  "name": "Portátil de Ana",
  "platform": "linux",
  "scopes": ["functions:invoke:memory_*"],
  "metadata": { "device": { "projects": ["*"], "environments": ["staging"] } },
  "expiresAt": "2027-03-23T10:00:00.000Z"
}
```

`request.user` no existe: `userId` dice de quién es el dispositivo, para atribuir el trabajo, no para actuar como
esa persona. Los registros de auditoría la nombran `device:<keyId>` y la medición la cuenta como una key
(`key:<keyId>`).

## Revocar

- **La persona**, en `DELETE /account/device-keys/:keyId`.
- **El administrador del cliente**, con su key `tenant:admin`: las claves de dispositivo de sus miembros salen en
  `GET /t/:tenantId/keys` (`kind: "device"`, `ownerId`, `device`, `app`) y se revocan con
  `DELETE /t/:tenantId/keys/:keyId`.
- **Al dejar de ser miembro**: la clave deja de valer en ese momento (403, código 119), en cada petición. Si vuelve a
  ser miembro y la clave no ha caducado ni se ha revocado, vuelve a valer.

## Lo que guarda Zenith

- `_DeviceAuthorization` guarda el SHA-256 del `device_code` y del `user_code`, nunca los códigos. Una petición se
  borra al entregar la clave, al responder `access_denied` o `expired_token`, y las caducadas se barren.
- La clave guarda el SHA-256 de su secreto, como cualquier API key.
- En MongoDB, una clave de dispositivo se borra 30 días después de caducar (`purgeAt`), no al caducar: así el
  dispositivo recibe `device_key_expired` y no una clave desconocida. Las demás keys se borran al caducar, como antes.
- Se auditan (`zenith.api_keys`) la aprobación (`key.device_approved`), el rechazo (`key.device_denied`), la creación
  de la clave (`key.created`, por `user:<id>`) y su revocación (`key.revoked`). Nunca con un código ni una clave:
  `device_code` y `user_code` se ocultan también en los parámetros que se registran.

## Límites

| Qué                                                 | Límite                     |
| --------------------------------------------------- | -------------------------- |
| `POST /device/code`                                 | 10 por minuto e IP         |
| `POST /device/token`                                | 120 por minuto e IP        |
| `/device/verify`, `/device/approve`, `/device/deny` | 20 por minuto y persona    |
| Códigos desconocidos o caducados, entre todos       | 100 por minuto             |
| Vida de la clave                                    | `maxKeyTtlDays`, hasta 365 |
| Peticiones por minuto de una clave de dispositivo   | 600                        |

Los límites cuentan entre todas las réplicas con `rateLimit.store: "mongo"` (lo normal en producción); con `memory`, en
cada una. Sin una dirección de cliente fiable (un proxy fuera de
`trustedProxies`), las rutas sin sesión responden 503, como la recuperación de cuenta.

## Lo que no he comprobado

- Que MongoDB borre de verdad la clave con `purgeAt`. `tests/integration/device-keys-mongo.test.ts` comprueba contra
  un MongoDB real el índice (`idx_purgeAt_ttl`, `expireAfterSeconds: 0`, `sparse`), que `purgeAt` es una fecha 30
  días después de la caducidad y que `expiresAt` se guarda como texto; no espera al monitor TTL de MongoDB, que pasa
  cada 60 s.
- El flujo con un panel real: `tests/integration/device-cookie-e2e.test.ts` lo recorre por HTTP con engine-auth y
  MongoDB reales, y el inicio de sesión antiguo se consigue moviendo su fecha en `_Session`.
- La página `/_/acceso` del panel, que vive fuera de este repositorio.

## Relacionado

- [Usuarios y sesiones](./04-usuarios-y-sesiones.md): el inicio de sesión reciente.
- [Seguridad](./05-seguridad.md#api-keys): API keys y scopes.
- [Micro-apps](./20-micro-apps.md): clientes, licencias y `keyPolicy`.
- [Errores](./18-errores.md).
