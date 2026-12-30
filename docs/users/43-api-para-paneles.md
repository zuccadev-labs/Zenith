---
description: "Las rutas con las que un panel lee y administra un servidor Zenith, con la forma exacta de cada petición y cada respuesta."
tipo: referencia
---

# ¿Qué rutas usa un panel de administración?

Son las de Parse Dashboard, con la misma forma, y algunas de Zenith. Todas piden acceso master: un
[`Zen-Internal-Token`](./05-seguridad.md#acceso-master-por-red) firmado por tu servidor, o la master key desde la propia
máquina. Un error es siempre `{"code": <número>, "error": "<mensaje>"}` con un
[código de Parse](./18-errores.md).

## Qué tiene el servidor

`GET /serverInfo` responde lo mismo que Parse Server y, en `zenith`, lo que solo tiene Zenith. Necesita la pieza
`parseConfig`, encendida por defecto.

```json title="GET /serverInfo"
{
  "parseServerVersion": "0.9.0",
  "server": "zenith",
  "features": {
    "globalConfig": { "create": true, "read": true, "update": true, "delete": true },
    "hooks": { "create": true, "read": true, "update": true, "delete": true },
    "cloudCode": { "jobs": true },
    "logs": { "level": true, "size": true, "order": true, "until": true, "from": true },
    "push": {
      "immediatePush": false,
      "scheduledPush": false,
      "storedPushData": false,
      "pushAudiences": false,
      "localization": false
    },
    "schemas": {
      "addField": true,
      "removeField": true,
      "addClass": true,
      "removeClass": true,
      "clearAllDataFromClass": true,
      "exportClass": true,
      "editClassLevelPermissions": true,
      "editPointerPermissions": true
    },
    "settings": { "securityCheck": false }
  },
  "zenith": {
    "version": "0.9.0",
    "deno": "2.6.0",
    "readOnly": false,
    "production": true,
    "allowClientClassCreation": false,
    "masterKeyOverHttp": false,
    "liveQueryClasses": ["Message"],
    "users": true,
    "limits": {
      "maxBodyBytes": 1048576,
      "maxUploadBytes": 10485760,
      "requestsPerMinute": 100,
      "maxLimit": 1000,
      "maxSkip": 100000,
      "maxBatch": 50,
      "maxIncludes": 20,
      "internalTokenSeconds": 300
    },
    "pieces": [
      {
        "id": "crm",
        "group": "business",
        "summary": "CRM",
        "required": false,
        "loaded": true,
        "enabled": true
      }
    ]
  }
}
```

- `parseServerVersion` es la versión de Zenith, no la de un Parse Server equivalente.
- `features` dice `true` solo en lo que funciona ahora mismo: `hooks`, `push` y `schemas.exportClass` cambian al encender o apagar su pieza.
- `zenith.readOnly` es `true` si la petición entró con acceso master de solo lectura.
- `zenith.pieces` trae todas las piezas del motor. `loaded: false` es una pieza que no arrancó: hace falta
  `features.<id>` en `zen.config.ts` y reiniciar. Una cargada se enciende y se apaga con `PUT /zen/features/<id>` y
  `{"enabled": true}`.
- `zenith.limits` son los valores en vigor, con las variables de entorno ya aplicadas.

## Importar objetos

`POST /zen/import/:className` guarda hasta 1000 filas por petición (10 MiB) y conserva `objectId`, `createdAt` y
`updatedAt`, como la importación de Parse. Necesita la pieza `csv`, encendida por defecto, y no admite el acceso de solo
lectura. La clase tiene que existir.

El `Content-Type` dice cómo viene el cuerpo:

| `Content-Type`         | Cuerpo                                                                       |
| ---------------------- | ---------------------------------------------------------------------------- |
| `application/json`     | Un array de objetos, o `{"results": [...]}`, como lo exportan Parse y Zenith |
| `application/x-ndjson` | Un objeto JSON por línea                                                     |
| `text/csv`             | Una línea de cabecera con los campos; cada celda toma el tipo de su esquema  |

| Parámetro  | Valores                | Qué hace                                                                      |
| ---------- | ---------------------- | ----------------------------------------------------------------------------- |
| `mode`     | `insert` (por defecto) | Una fila con un `objectId` que ya existe es un error 137                      |
|            | `overwrite`            | Cambia los campos que trae la fila y deja los demás                           |
| `dryRun`   | `true`                 | Comprueba cada fila y no guarda nada                                          |
| `triggers` | `true`                 | Corre `beforeSave`, `afterSave`, eventos y LiveQuery; sin él no corre ninguno |

```json title="POST /zen/import/Task"
[
  { "objectId": "abc123", "title": "Uno", "createdAt": "2020-01-01T00:00:00.000Z" },
  { "title": 5 }
]
```

```json title="200"
{
  "className": "Task",
  "dryRun": false,
  "total": 2,
  "created": 1,
  "updated": 0,
  "failed": 1,
  "results": [
    { "success": { "objectId": "abc123", "created": true } },
    { "error": { "code": 111, "error": "schema mismatch for Task.title; expected String but got Number" } }
  ]
}
```

- `results` va en el orden de las filas. Una fila mala no para las demás, así que mira `failed`: la respuesta es 200.
- Dos filas con el mismo `objectId` se guardan en el orden en que vienen.
- En un CSV, un puntero es su `objectId` a secas o el puntero en JSON; los arrays, los objetos y `ACL` van en JSON; una
  celda vacía es un campo que no está. Un campo que el esquema no conoce se guarda como texto.
- `_User` no se importa aquí, porque las cuentas viven en engine-auth: usa
  [`zen parse import`](./16-migrar-desde-parse-server.md). De las clases del servidor solo se admiten `_Role`,
  `_Installation` y `_Product`.
- Con `mode=overwrite`, las fechas se cambian después de guardar el objeto y solo con MongoDB.
- Un adaptador que pone sus propios ids (SurrealDB) responde 108 en cada fila con `objectId`: guardarla con otro
  rompería los punteros.

## Exportar una clase

`GET /zen/export/:className` manda la clase entera en streaming, sin límite de filas. Lee por páginas en orden de
`objectId` y espera a quien descarga, así que el servidor nunca tiene la clase entera en memoria.

| Parámetro | Valores                               | Qué hace                                                                 |
| --------- | ------------------------------------- | ------------------------------------------------------------------------ |
| `format`  | `ndjson` (por defecto), `csv`, `json` | `json` es `{"results": [...]}`, como lo exporta Parse                    |
| `where`   | Consulta de Parse, en JSON            | Exporta solo lo que coincide                                             |
| `keys`    | Campos, separados por comas           | Solo esos y `objectId`, `createdAt` y `updatedAt`; el `ACL`, si lo pides |

- Los tres formatos vuelven a entrar por `POST /zen/import/:className` y dan los mismos objetos, menos las relaciones,
  que no viajan.
- En un CSV las columnas salen del esquema, y una celda que una hoja de cálculo leería como fórmula lleva un `'` delante,
  que la importación quita.
- Si algo falla a medias la conexión se corta: una descarga que termina bien está entera.
- Con acceso de solo lectura, los secretos y los campos `sensitive` salen como `[redacted]`: no uses esa copia para
  restaurar.

## Leer el log

`GET /scriptlog` responde como Parse Server: un array con lo que escriben Cloud Code (`console.*` y `Zen.Logger`) y el
motor.

| Parámetro       | Valores                                        | Qué hace                                                                    |
| --------------- | ---------------------------------------------- | --------------------------------------------------------------------------- |
| `level`         | `info` (por defecto), `debug`, `warn`, `error` | El nivel mínimo: `warn` trae también los `error`                            |
| `from`, `until` | Fecha ISO 8601                                 | Entre esas dos fechas, incluidas                                            |
| `size` (o `n`)  | De 1 a 1000 (100 por defecto)                  | Cuántas entradas                                                            |
| `order`         | `desc` (por defecto) o `asc`                   | De la más nueva a la más antigua, o al revés                                |
| `search`        | Hasta 200 caracteres                           | Solo las que contienen ese texto, sin distinguir mayúsculas. No es de Parse |

```json title="GET /scriptlog?level=warn&size=1"
[
  {
    "level": "error",
    "message": "No se pudo cobrar {\"orderId\":\"A-1\",\"token\":\"[redacted]\"}",
    "timestamp": "2026-01-01T10:00:00.000Z",
    "host": "3f2a91bc"
  }
]
```

Un parámetro que no vale responde 400 con el código 102. `service` sale si la escribió un logger hijo, y `host`, un
identificador de cada arranque de una réplica, si el log se guarda en la base de datos.

Sin configurar nada, el servidor tiene en memoria las últimas 1000 entradas de su proceso. Para que sobrevivan a un
reinicio y cubran todas las réplicas, guárdalas en MongoDB:

```ts title="zen.config.ts"
export default {
  // …
  logs: { store: true, ttlDays: 7, level: "info" },
};
```

- `ttlDays` (de 1 a 365, 7 por defecto) es lo que dura cada entrada, y `level`, el nivel mínimo que se guarda.
- Se escriben por lotes cada segundo. Si la base de datos no responde, esperan hasta 5000; de ahí en adelante se pierden
  las más antiguas y una entrada dice cuántas.
- `captureConsole: false` deja fuera lo que se escribe con `console.*` y `Zen.Logger`.
- Antes de guardarse, cada entrada pierde los valores con nombre de secreto, los secretos del propio servidor (la master
  key y las variables de entorno con nombre de secreto) y los textos con forma de credencial: tokens de sesión, JWT,
  `Bearer …`, contraseñas dentro de una URL. Un secreto suelto en una frase no se reconoce: no lo escribas.
- El acceso master de solo lectura no lo admite: lo que escribe tu código es texto libre y puede llevar datos `sensitive`.
- Las líneas de auditoría del acceso master solo salen por la consola.
- Con varias apps en un servidor, una línea escrita fuera de una petición, un trigger o un job no sale en ninguna.

`GET /zen/logs` admite los mismos filtros con otros nombres (`since`, `until`, `search`, `limit`, `service`) y responde
`{"results": [...], "count": n}` con `args` aparte, de la más antigua a la más nueva.

## Informe de seguridad

`GET /security` responde como Parse Server: comprueba lo que debilita el servidor y dice cómo arreglarlo. Está apagado
hasta que lo enciendes; mientras tanto responde 403 con el código 119, y `features.settings.securityCheck` es `false` en
`/serverInfo`.

```ts title="zen.config.ts"
export default {
  // …
  security: { enableCheck: true, enableCheckLog: true },
};
```

Con `enableCheckLog`, lo que falla sale además en el log al arrancar.

```json title="GET /security"
{
  "report": {
    "version": "1.0.0",
    "state": "fail",
    "groups": [
      {
        "name": "Server configuration",
        "state": "fail",
        "checks": [
          { "title": "Secure master key", "state": "success" },
          {
            "title": "Client class creation disabled",
            "state": "fail",
            "warning": "Any user can create classes.",
            "solution": "Set allowClientClassCreation to false."
          }
        ]
      }
    ]
  }
}
```

| Grupo                  | Qué comprueba                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| `Server configuration` | Master keys débiles o aceptadas por HTTP, clases creadas por clientes, modo desarrollo, plugins sin firma |
| `Network`              | URL pública sin HTTPS, proxy sin declarar en `trustedProxies`, HSTS apagado, red privada abierta          |
| `Database`             | Contraseña débil o ausente y conexión sin cifrar, si la base de datos está en otra máquina                |
| `API keys`             | La key del primer arranque sin revocar y las keys con scope `*` que no caducan                            |
| `Classes and files`    | Clases tuyas que cualquiera escribe o amplía, campos con nombre de secreto a la vista y archivos públicos |

Un aviso nombra ajustes, clases, campos y API keys, nunca un valor. `warning` y `solution` solo están en lo que falla, y
van en inglés, como los mensajes de error.

## Ver Cloud Code

`GET /zen/cloud-code` lista lo que hay registrado y si se puede leer el código. Lo admite el acceso de solo lectura.

```json title="GET /zen/cloud-code"
{
  "functions": [
    {
      "name": "refund",
      "access": "user",
      "roles": ["staff"],
      "params": [{ "name": "orderId", "type": "String", "required": true }]
    }
  ],
  "triggers": [{ "type": "beforeSave", "className": "Order" }],
  "jobs": [{ "name": "cleanup" }],
  "schedules": [{ "name": "nightly", "job": "cleanup", "cron": "0 3 * * *" }],
  "routes": [{ "method": "POST", "path": "/stripe/webhook", "access": "public" }],
  "source": { "available": false, "reason": "disabled", "message": "…" }
}
```

- `access` es quién puede llamar a la función: `public`, `user` o `master`. `roles` y `params` salen de su validador, y
  `app` dice de qué micro-app es. Las funciones publicadas para agentes llevan `mcp: true`.
- Con [varias apps en un servidor](./76-varias-apps.md), cada una ve lo suyo y lo que comparten todas.
- `source.reason` es `disabled` si no lo has encendido, `compiled` si el servidor es un binario de `zen compile`, que no
  lleva el código, o `not-found` si la carpeta no está en esa máquina.

Para que el panel enseñe el código, enciéndelo:

```ts title="zen.config.ts"
export default {
  cloudCodePath: "./cloud/main.ts",
  cloudCodeSource: true,
};
```

| Petición                                      | Respuesta                                                |
| --------------------------------------------- | -------------------------------------------------------- |
| `GET /zen/cloud-code/files`                   | `{"results": [{"path": "cloud/main.ts", "size": 812}]}`  |
| `GET /zen/cloud-code/file?path=cloud/main.ts` | `{"path": "cloud/main.ts", "size": 812, "content": "…"}` |

Salen los `.ts` y `.js` de la carpeta de `cloudCodePath`, sin `node_modules`, archivos ocultos ni enlaces simbólicos.
`path` tiene que ser uno de la lista; cualquier otro responde 404, y uno de más de 1 MiB, 400. Sin código que leer, las
dos responden 403 con el código 119. El acceso de solo lectura no las admite, porque en el código puede haber un secreto
escrito a mano.

## Índices y vaciar una clase

`GET /schemas/:className/indexes` lista los índices que la clase tiene de verdad en la base de datos. Los de
`GET /schemas/:className` son solo los que declara el esquema.

```json title="GET /schemas/Task/indexes"
{
  "results": [
    { "name": "_id_", "fields": { "objectId": 1 }, "unique": true, "declared": false },
    { "name": "owner_1", "fields": { "owner": 1, "createdAt": -1 }, "unique": false, "declared": true }
  ],
  "missing": []
}
```

- Un índice puede llevar además `sparse`, `partialFilterExpression` y `expireAfterSeconds`.
- `declared: false` es uno que creó el motor o alguien a mano. `missing` trae los nombres que están en el esquema y no en
  la base de datos.
- Se crean y se borran con `PUT /schemas/:className` y `indexes`, como en Parse.
- Una clase que no existe responde 404 con el código 103, y una base de datos que no los lista, 501 con el 108.

`DELETE /purge/:className` borra todos los objetos de una clase y deja la clase, su esquema y sus índices. Responde
`{}`. No corre triggers, no admite las clases del servidor y no lo admite el acceso de solo lectura.
