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
      "exportClass": false,
      "editClassLevelPermissions": true,
      "editPointerPermissions": false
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
- `features` dice `true` solo en lo que funciona ahora mismo: `hooks` y `push` cambian al encender o apagar su pieza.
- `zenith.readOnly` es `true` si la petición entró con acceso master de solo lectura.
- `zenith.pieces` trae todas las piezas del motor. `loaded: false` es una pieza que no arrancó: hace falta
  `features.<id>` en `zen.config.ts` y reiniciar. Una cargada se enciende y se apaga con `PUT /zen/features/<id>` y
  `{"enabled": true}`.
- `zenith.limits` son los valores en vigor, con las variables de entorno ya aplicadas.
