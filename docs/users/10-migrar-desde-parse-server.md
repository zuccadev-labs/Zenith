---
description: "Qué rutas y comportamientos de Parse Server tiene Zenith, cuáles cambian a propósito y cuáles faltan."
tipo: explicacion
---

# ¿Qué funciona igual que en Parse Server y qué cambia?

Los SDK de Parse hablan con Zenith por las mismas rutas y cabeceras, y casi todos los códigos de error coinciden.
Lo que cambia es casi todo a propósito: la master key solo vale desde localhost, `/classes` solo acepta clases
definidas y los usuarios viven en engine-auth. No hay herramienta de migración de datos.

## Contexto

Escribí Zenith para que una app hecha con Parse Server pudiera cambiar de servidor sin cambiar de SDK. Las
decisiones de seguridad que se apartan de Parse están en los ADR 012 a 015; aquí solo las resumo.

## Cómo funciona

### Igual que en Parse Server

| Qué              | Rutas                                                                                                                 | Notas                                                                                                                                                                                         |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Objetos          | `/classes/:className`, `/classes/:className/:objectId`, `/batch`                                                      | Abiertas a usuarios, con ACL y CLP                                                                                                                                                            |
| Usuarios         | `POST /users`, `/login`, `/logout`, `/users/me`, `/sessions/me`                                                       | `/users/:id` se resuelve como `/classes/_User/:id`, solo master                                                                                                                               |
| Esquemas         | `/schemas`, `/schemas/:className`                                                                                     | Solo master                                                                                                                                                                                   |
| Cloud Code       | `/functions/:name`, `/jobs/:name`, `Zen.Cloud.define`, `beforeSave` y los demás triggers de objetos, archivos y login | Validadores con la semántica de Parse                                                                                                                                                         |
| Cloud Code Hooks | `/hooks/functions`, `/hooks/triggers`                                                                                 | Solo master; firma Standard Webhooks además de `X-Parse-Webhook-Key`                                                                                                                          |
| Archivos         | `/files/:filename`                                                                                                    | Subir: usuarios con sesión, con límites de tamaño y tipo (`files`); descargar por nombre y borrar: solo master                                                                                |
| Roles            | `/roles`                                                                                                              | Alias de `/classes/_Role`: solo master, como toda clase que empieza por `_`                                                                                                                   |
| Instalaciones    | `/installations`                                                                                                      | Alias de `/classes/_Installation`. Un dispositivo registra, lee y actualiza la suya, con o sin sesión ([abajo](#instalaciones-desde-el-dispositivo)); listar, contar y borrar son solo master |
| Cabeceras        | `X-Parse-Application-Id`, `X-Parse-Session-Token`, `X-Parse-Master-Key`, `X-Parse-REST-API-Key`                       | También con prefijo `Zen-`: `Zen-Application-Id`, `Zen-Session-Token`, `Zen-Master-Key`, y `Zen-Api-Key` para la REST API key                                                                 |
| Errores          | `{ code, error }`                                                                                                     | Casi todos los números de Parse por debajo de 300; los que difieren están en [Errores](./09-errores.md#diferencias-con-parse-server)                                                          |

### Distinto a propósito

| En Parse Server                                                           | En Zenith                                                                                                                                                                                                  | Por qué                                                                                                    |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| La master key vale desde cualquier sitio                                  | Solo desde localhost                                                                                                                                                                                       | Una master key robada no sirve desde fuera ([ADR-013](../investigations/adr/13-composition-and-access.md)) |
| Un cliente crea clases al guardar                                         | `/classes` solo acepta clases definidas con `/schemas` o con `Zen.Cloud.defineSchema`, salvo con `allowClientClassCreation: true`                                                                          | Que un cliente no invente esquemas ([ADR-014](../investigations/adr/14-classes-for-users.md))              |
| Las rutas aceptan cualquier sesión                                        | Cada ruta declara `public`, `user` o `master`, y lo que no declara es `master`                                                                                                                             | Denegar por defecto                                                                                        |
| Las funciones Cloud las llama cualquiera                                  | Solo master, salvo `requireUser`, roles o `public: true`                                                                                                                                                   | Lo mismo                                                                                                   |
| Contraseñas en `_User`                                                    | Cuentas en engine-auth; `_User` es el perfil, sin contraseña                                                                                                                                               | Un solo emisor de identidad para el ecosistema ([ADR-012](../investigations/adr/12-engine-auth.md))        |
| `GET /login?username=…`                                                   | 405; solo `POST`                                                                                                                                                                                           | Las credenciales no van en la URL                                                                          |
| REST API key única                                                        | API keys con scopes, lista de IP y rotación                                                                                                                                                                | [ADR-015](../investigations/adr/15-api-key-access-policy.md)                                               |
| Un hook `after*` que falla puede romper la petición                       | Se registra y no deshace la operación                                                                                                                                                                      | El objeto ya está guardado                                                                                 |
| Un cliente que conoce el `objectId` de una instalación la lee y la cambia | Solo el dispositivo que la creó (por su `X-Parse-Installation-Id`) o el usuario con el que se creó; los campos que acepta están en una lista                                                               | Que un `objectId` filtrado no sirva para redirigir los push de otro                                        |
| `$inQuery` y `$notInQuery` sin límites                                    | Cada subconsulta corre como quien pregunta, con el CLP `find` y el ACL de lectura de su clase. Hasta 5 por consulta y 1000 objetos por subconsulta; si pasa de 1000 responde 400 en vez de cortar la lista | Una subconsulta no sirve para adivinar objetos que no puedes leer. `$select` y `$dontSelect` no existen    |

### Instalaciones desde el dispositivo

Un SDK de Parse da de alta su dispositivo al arrancar, antes de que nadie inicie sesión, y `/push` toma sus destinos
de `_Installation`. Por eso `POST /installations`, `GET /installations/:id` y `PUT /installations/:id` son públicas,
con estas reglas:

- **Dueño.** La instalación es del dispositivo que presenta su `installationId` en `X-Parse-Installation-Id` (todos
  los SDK de Parse la mandan) y, si se creó con sesión, también de ese usuario. Para cualquier otro no existe (101).
  Sin sesión, la cabecera es obligatoria para registrarla.
- **`POST` con un `installationId` que ya existe** actualiza esa instalación y responde 200, como Parse, si quien
  llama es su dueño. Si no lo es, 409 y no se toca.
- **Campos que acepta de un cliente:** `installationId`, `deviceType`, `deviceToken`, `pushType`, `GCMSenderId`,
  `channels` (también con `AddUnique` y `Remove`), `badge` (también con `Increment`), `appVersion`, `appName`,
  `appIdentifier`, `parseVersion`, `timeZone`, `localeIdentifier` y `user`, que solo puede apuntar al propio
  usuario. Cualquier otro campo es un 400 (código 105). El `ACL` lo pone el servidor: el usuario, o nadie si se creó
  sin sesión (entonces solo llega su dispositivo, y la master key).
- **`installationId` y `deviceType`** no cambian después de crearla.
- **Listar, contar y borrar** siguen siendo solo master. `/push` no cambia: sigue siendo master y lee las filas
  directamente.

Con una API key sin sesión vale lo mismo que sin sesión, y la key necesita `data:create` para registrar y
`data:write` para actualizar.

## Por qué es así

Parse Server confía en que la master key no salga del servidor y en que el cliente se porte bien. Yo preferí que
el servidor no dependa de eso. A cambio, una app de Parse que use la master key desde fuera, o que cree clases desde
el cliente, necesita cambios antes de migrar.

## Límites

Faltan, o no funcionan todavía:

| Qué                                                                  | Estado                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recuperación de contraseña y verificación de email                   | 501 ([Usuarios y sesiones](./02-usuarios-y-sesiones.md))                                                                                                                                                                                                                                |
| LiveQuery por WebSocket                                              | Funciona en `/livequery`, pero pide sesión para suscribirse, los eventos solo salen de `/classes`, `/batch` y `Zen.DB`, cruzan réplicas solo con `liveQuery.fanout: "mongo"` (lo que vale por defecto en producción) y no admite consultas geográficas ([LiveQuery](./13-livequery.md)) |
| `beforePasswordResetRequest`                                         | Se registra y avisa en el log, pero no se ejecuta                                                                                                                                                                                                                                       |
| `/config`, `/serverInfo`, `/aggregate`, `/purge`, listar `/sessions` | No existen                                                                                                                                                                                                                                                                              |
| `POST /push`                                                         | Solo con la pieza `push` encendida (apagada por defecto), y solo master. Envía a las filas de `_Installation` que eligen `channels` y `where`                                                                                                                                           |
| Herramienta para copiar los datos de una base de Parse               | No existe                                                                                                                                                                                                                                                                               |

Los usuarios exigen trabajo: sus contraseñas tienen que pasar a engine-auth, y `_User.objectId` pasa a ser el `sub`
de engine-auth.

## Lo que no he comprobado

- Una base MongoDB de Parse servida por Zenith: no la he probado.

## Para seguir

- [Primeros pasos](./01-primeros-pasos.md).
- [Acceso y API keys](./04-acceso-y-api-keys.md).
- [Referencia de la API](./08-referencia-de-la-api.md).
