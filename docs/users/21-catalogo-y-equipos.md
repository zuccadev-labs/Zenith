---
description: "El catálogo de apps y releases (market de syncbin) y el registro de equipos con actualizaciones remotas, como funciones de Cloud Code."
tipo: guia
---

# Catálogo de apps y equipos

Dos piezas, apagadas por defecto, para un ecosistema de apps que se instalan y
se actualizan solas:

| Pieza     | Para qué                                                                                      |
| --------- | --------------------------------------------------------------------------------------------- |
| `apps`    | El catálogo de apps y sus releases por plataforma y canal. Es el índice del market de syncbin |
| `devices` | Los equipos de cada usuario y las órdenes de actualización remota. Requiere `apps`            |

```ts
// zen.config.ts
features: { apps: true, devices: true },
// Quién publica y quién actúa sobre los equipos de todos lo deciden los permisos (RBAC):
// apps:publish (superadmin, admin, developer) y devices:read / devices:manage (superadmin, admin, support).
apps: { betaRole: "beta-tester" }, // el rol que ve el canal beta (este es el valor por defecto)
```

Todo son funciones de Cloud Code (`POST /functions/<nombre>`), así que sirven
desde cualquier SDK de Parse.

## Catálogo

| Función                  | Quién           | Qué hace                                                                                                                                                                          |
| ------------------------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listApps`               | con sesión      | `{page, pageSize, kind?, q?}` → `{results, total}`; `q` busca en id, nombre, descripción y etiquetas                                                                              |
| `getApp`                 | con sesión      | `{appId}` → `{app, latest}`; `latest` es un objeto con la última release de cada `canal:plataforma` (`{"stable:linux-x64": {…}}`), sin las retiradas ni las que no están al 100 % |
| `listAppReleases`        | con sesión      | `{appId, page, pageSize}` → `{results, total}`                                                                                                                                    |
| `getLatestRelease`       | sesión o equipo | `{appId, channel?, platform?, currentVersion?}` → `{release, channel, updateAvailable, mandatory}`                                                                                |
| `createApp`, `updateApp` | publicadores    | `{appId, name, kind, description?, repository?, channels?, tags?}`                                                                                                                |
| `createAppRelease`       | publicadores    | `{appId, version, platform, channel, artifactUrl, sha256, publish?, rolloutPercent?, minVersion?, signature?, notes?}`                                                            |
| `publishAppRelease`      | publicadores    | Publica un borrador o cambia su despliegue (`rolloutPercent`, `minVersion`, `notes`)                                                                                              |
| `yankAppRelease`         | publicadores    | La retira: deja de ofrecerse y una orden que la pedía falla                                                                                                                       |
| `listAppEvents`          | publicadores    | `{appId?, releaseId?, page, pageSize}` → `{events}`: el registro de cambios del catálogo, del más reciente al más antiguo                                                         |

- `appId` tiene de uno a tres segmentos (`engine-hub`, `engines/engine-auth`,
  `ns/motor/feature`).
- `artifactUrl` es `https://…` o una referencia OCI (`registro/repo:etiqueta` o
  `@sha256:…`); nunca `http://`. `sha256` es obligatorio: el cliente lo
  verifica.
- **Canales:** `stable` ve las releases estables; `beta` ve las estables y las
  beta, y gana la más nueva.
- **Quién ve `beta`:** solo quien tiene el rol `apps.betaRole` (por defecto
  `beta-tester`), también heredado de otro rol. Con un equipo decide el rol de
  su dueño; con sesión, el del usuario. A quien pide `beta` sin el rol se le
  sirve `stable`, sin error, y `channel` en la respuesta dice cuál se sirvió. La
  master key recibe el canal que pide. Lo mismo vale para las órdenes de
  actualización: una orden en `beta` se resuelve en `stable` si el dueño del
  equipo no tiene el rol al entregarla, y una `version` que solo existe en
  `beta` falla con «No release for this computer.». Un `releaseId` explícito de
  una release `beta` sigue la misma regla: a un equipo cuyo dueño no tiene el
  rol, la orden falla («The release is on the beta channel and the computer's
  owner is not a beta tester.»). El rol se comprueba en cada entrega. Una orden
  pedida con la master key recibe el canal y la release que pide.
- **Despliegue gradual:** cada equipo cae en una cubeta fija de 0 a 99 por
  release y la recibe si su cubeta es menor que `rolloutPercent`. Sin equipo,
  solo cuentan las releases al 100 %. Una orden explícita lo ignora.
- **Versión mínima:** si la versión instalada es menor que `minVersion`,
  `getLatestRelease` responde `mandatory: true`.
- **Auditoría:** cada cambio (crear o cambiar una app; crear, publicar, cambiar
  o retirar una release) añade una fila a `_AppEvent` con la acción, quién la
  hizo (`by`: id del usuario o `master`) y los campos que cambió. Las releases
  guardan también `publishedBy` y `yankedBy`. El registro solo crece: ninguna
  función lo cambia ni lo borra.

## Equipos

1. Con la sesión del usuario,
   `registerDevice {deviceId, name, platform, arch, osVersion?, hostname?, agent?, apps?}`
   da de alta el equipo y devuelve **una sola vez** un token `dvt_…`. Zenith
   guarda solo su sha256; registrar de nuevo el mismo `deviceId` lo rota. Como
   mucho, 50 equipos activos por usuario.
2. El equipo llama con `deviceToken` en los parámetros, sin la sesión del
   usuario. Ese token solo vale para `deviceHeartbeat`, `pullUpdateCommands`,
   `reportUpdateCommand` y `getLatestRelease`; uno revocado o desconocido
   es 209. Si lo anuló `revokeDevice`, lleva además `reason: "device_revoked"`
   y su texto empieza por `device_revoked:`;
   uno sustituido al registrar de nuevo el equipo, o que nunca existió, no.
3. `deviceHeartbeat {apps?, status?, statusMessage?, osVersion?, platform?, arch?, hostname?}`
   actualiza el equipo y devuelve `{device, commands, serverTime}`, con sus
   órdenes ya resueltas.
4. `listMyDevices` lista los del usuario; `revokeDevice {deviceObjectId}` borra
   el token y cancela sus órdenes sin empezar.

## Órdenes de actualización

```
pending ──> delivered ──> running ──> succeeded | failed | rolled_back
   └────────────┴──> cancelled (dueño, revocación, reemplazo, 7 días sin empezar)
```

- `requestAppUpdate {appId, channel?, version? | releaseId?, deviceObjectIds? | userId? | allDevices? | roles? | segments?, note?}`
  crea una orden por equipo con el mismo `batchId` y cancela la orden sin
  empezar del mismo equipo y app. Sin versión se entrega la última de la
  plataforma del equipo. `userId` de otro usuario y `allDevices` piden
  `devices:manage`.
- `roles` y `segments` (listas de 1 a 50 nombres, juntas o por separado) apuntan
  a los equipos con la app instalada de los usuarios que tienen alguno de esos
  roles, también heredados, o están en alguno de esos segmentos. Piden
  `devices:manage`; `segments` necesita la pieza `segmentation` (sin ella, 142).
  Un nombre mal formado es 142; un rol o un segmento sin usuarios apunta a
  ningún equipo (`targeted: 0`). Ver
  [Roles y segmentos](./24-roles-y-segmentos.md).
- El latido entrega cada orden con su release (`artifactUrl`, `sha256`, firma).
  Una release retirada o inexistente la hace fallar; tras 5 entregas sin
  empezar, falla.
- El equipo informa con
  `reportUpdateCommand {commandId, status, progress?, message?, error?, installedVersion?}`;
  al terminar con éxito se actualiza la versión instalada del equipo.
- `listUpdateCommands {deviceObjectId?, appId?, batchId?, status?}` y
  `cancelUpdateCommand {commandId}`: las propias, o todas con `devices:read`
  (listar) y `devices:manage` (cancelar).

## Desde el panel de administración

Con la pieza `admin` encendida, un panel con la sesión del usuario llega a las
mismas funciones por `/admin/…`. Cada ruta pide un permiso
([Roles y permisos](./05-seguridad.md#roles-y-permisos)), corre la función de la
pieza con la sesión del que llama (queda como `createdBy` o `requestedBy`) y
deja su línea de auditoría. Si la pieza está apagada, responde 404. El
[panel del negocio](./60-panel-del-negocio.md) ya trae las pantallas.

| Ruta                                          | Permiso          | Cuerpo o parámetros → respuesta                                                                      |
| --------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /admin/apps`                             | `apps:read`      | `?q&kind&page&pageSize&releases` → `{results: [app + releases + releasesTotal], total}`              |
| `POST /admin/apps`                            | `apps:publish`   | Lo de `createApp` → 201 `{app}`                                                                      |
| `PUT /admin/apps`                             | `apps:publish`   | Lo de `updateApp`, con `appId` en el cuerpo (tiene `/`) → `{app}`                                    |
| `POST /admin/apps/releases`                   | `apps:publish`   | Lo de `createAppRelease` → 201 `{success, release}`; borrador salvo `publish: true`                  |
| `PUT /admin/apps/releases/<releaseId>`        | `apps:publish`   | `{rolloutPercent?, minVersion?, notes?}` → `{release}`; **publica** el borrador                      |
| `DELETE /admin/apps/releases/<releaseId>`     | `apps:publish`   | `?reason` → `{release}` retirada (`yanked: true`); no se borra                                       |
| `GET /admin/devices`                          | `devices:read`   | `?tenantId&userId&appId&includeRevoked&page&pageSize` → `{results: [equipo + owner], total}`         |
| `POST /admin/devices/<deviceObjectId>/update` | `devices:manage` | `{appId, channel?, version? \| releaseId?, note?}` → 201 `{batchId, targeted, superseded, commands}` |

- `releases` es cuántas releases trae cada app, las más nuevas primero (20 por
  defecto, de 0 a 100).
- Cada equipo de `GET /admin/devices` es el de `listMyDevices` más
  `owner: {userId, username, email}`; con `appId` trae además `installedVersion`
  y `channel` de esa app. Van primero los que hablaron hace menos; `pageSize`
  llega a 200. `tenantId` filtra por los miembros del cliente y necesita la
  pieza `multiTenant`.
- `POST /admin/devices/<id>/update` es `requestAppUpdate` sobre ese equipo solo:
  ignora `deviceObjectIds`, `userId` y `allDevices`.

## Relacionado

- [Usuarios y sesiones](./04-usuarios-y-sesiones.md#login-como-funciones-de-cloud-code):
  el login como funciones, que usan los mismos clientes.
- [Micro-apps](./20-micro-apps.md) y [Piezas](./10-piezas.md).
