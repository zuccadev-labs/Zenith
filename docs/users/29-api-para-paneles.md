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
    "logs": { "level": false, "size": false, "order": false, "until": false, "from": false },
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
