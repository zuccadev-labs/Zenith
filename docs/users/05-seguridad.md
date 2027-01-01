---
description: "Quién puede hacer qué en Zenith: acceso por ruta, ACL, permisos de clase, roles, master key, API keys, Zen-Internal-Token y límites de peticiones."
tipo: referencia
---

# Seguridad

Zenith decide quién hace qué en tres capas: cada ruta dice quién puede llamarla, cada clase tiene sus permisos
(CLP) y cada objeto, su lista de acceso (ACL). Todo empieza cerrado y lo vas abriendo tú.

## Quién puede llamar a cada ruta

Cada ruta del servidor declara uno de tres accesos:

| Acceso   | Quién entra                                                         | Ejemplos                         |
| -------- | ------------------------------------------------------------------- | -------------------------------- |
| `public` | Cualquiera, sin credenciales                                        | `/health`, `/login`, `/classes`  |
| `user`   | Una sesión de usuario, o una API key con el scope de la ruta        | `/zen/files/<nombre>/url`        |
| `master` | La master key desde la máquina del servidor, o `Zen-Internal-Token` | `/schemas`, `/hooks`, `/tenants` |

`/jobs/<nombre>` y `/zen/api-keys` son `user` solo para que llegue una API key con su scope (`jobs:invoke`,
`keys:manage`); una sesión de usuario sin key responde 403 en ambas.

Una ruta que no declara nada es `master`. La lista completa, con el acceso de cada ruta, está en la
[referencia rápida](./17-referencia-rapida.md); lo que cada pieza del motor abre a tus usuarios, en
[Acceso por pieza](../development/11-acceso-por-pieza.md).

`/classes` y `/batch` son públicas, como en Parse: una petición que solo lleva el Application ID llega como
**anónima** y deciden el CLP de la clase y el ACL de cada objeto ([Lecturas sin sesión](#lecturas-sin-sesión)). Una
petición que manda un token de sesión que no vale (caducado, revocado) no se trata como anónima: responde 401 con
el código 209, para que el SDK cierre la sesión.

Una sesión que viene de un traspaso con `app` está limitada a esa micro-app: solo llega a sus funciones y sus
rutas, a `/users/me`, `/sessions/me` y `/logout`, y a las funciones que compartas con todas en
`engineAuth.scopedSessionFunctions` (solo de lectura sobre los datos del usuario); cualquier otra ruta, también las de
cuenta y las demás funciones del panel, responde 403 con el código 119
([Una sesión para una sola micro-app](./04-usuarios-y-sesiones.md#una-sesión-para-una-sola-micro-app)).

### ¿Por qué?

Denegar por defecto hace que olvidar una regla cierre algo en vez de abrirlo. Lo decidí en
[ADR-013](../investigations/adr/13-composition-and-access.md).

## Credenciales

| Cabecera                                            | Qué lleva                                                                     |
| --------------------------------------------------- | ----------------------------------------------------------------------------- |
| `X-Parse-Application-Id` (o `Zen-Application-Id`)   | El Application ID de tu app. Siempre                                          |
| `X-Parse-Session-Token` (o `Zen-Session-Token`)     | Un token de sesión `r:…`                                                      |
| `Authorization: Bearer <valor>`                     | Un token de sesión, un token de engine-auth o una API key                     |
| `X-API-Key`, `Zen-API-Key` o `X-Parse-REST-API-Key` | Una API key (`sk_…`, `pk_…`, `rk_…` o `dk_…`)                                 |
| `X-Parse-Master-Key` (o `Zen-Master-Key`)           | La master key                                                                 |
| `Zen-Internal-Token`                                | Un token firmado para acceso master por red ([abajo](#acceso-master-por-red)) |

El SDK de cliente manda las cabeceras por ti: la sesión después de `logIn` o `signUp`, y la API key si la pasas
como `restApiKey` en `Zenith.initialize`.

Una API key que llega y no vale (desconocida, revocada, caducada, fuera de su lista de IP) responde 401 con el
código 212, aunque la petición traiga también una sesión válida. Si una petición trae una API key válida, la master
key que la acompañe no cuenta.

:::note[Diferente de Parse]
La REST API key de Parse no es una credencial en Zenith: un valor en `X-Parse-REST-API-Key` que no tiene la forma
`sk_…`, `pk_…`, `rk_…` o `dk_…` se ignora.
:::

## ACL

El **ACL** (lista de control de acceso) de un objeto dice quién puede leerlo y quién cambiarlo o borrarlo. Cada
entrada es un usuario (su `objectId`), un rol (`role:<nombre>`), los miembros de un cliente (`tenant:<id>`, con la
pieza `multiTenant`) o todo el mundo (`*`):

```ts title="SDK"
const todo = new ZenithObject("Todo");
todo.set({
  title: "Comprar leche",
  done: false,
  ACL: {
    [alice.id!]: { read: true, write: true },
    [bob.id!]: { read: true },
  },
});
await todo.save();
```

```json title="JSON"
{ "ACL": { "<id de alice>": { "read": true, "write": true }, "*": { "read": true } } }
```

- **Sin ACL, el objeto es solo de quien lo crea.** El servidor le pone `{ "<su id>": { "r": true, "w": true } }`.
- **Con una API key y sin sesión** no hay creador: manda tú el ACL o la petición responde 400 con el código 123.
- **Un objeto que no puedes leer** no existe para ti: una lectura responde 404 y una consulta no lo devuelve.
- **Cambiar o borrar** necesita `write`. Sin él, la respuesta es también 404.
- **La master key** se salta los ACL. Un objeto que ella guarda sin ACL lo leen todos los usuarios con sesión y
  las API keys, como en Parse, pero no las peticiones anónimas.

Puedes mandar el ACL con `read` y `write`, como en Parse, o con las claves cortas `r` y `w`. Se guarda con las
cortas y las respuestas lo devuelven con `read` y `write`. Un ACL mal formado (una entrada que no es `*`, un id,
`role:<nombre>` o `tenant:<id>`, o un permiso que no es booleano) responde 400 con el código 123. El ACL acepta
nombres de rol con espacios, como Parse (`role:Content Editors`), y un rol de `_Role` con ese nombre vale para sus
miembros. `Zen.DB` lee el ACL como Parse Server: solo
rechaza (123) lo que Parse rechaza o no se puede guardar (algo que no es un objeto, `*unresolved`, una clave vacía,
que empieza por `$` o lleva un `.`), y un permiso que no es `true` no concede nada.

### Los miembros de un cliente (`tenant`)

Con la pieza `multiTenant`, la entrada `tenant:acme` vale para los miembros del cliente `acme`
([Micro-apps](./20-micro-apps.md#los-datos-de-un-cliente)), en el ACL de un objeto y en el CLP de una clase:

```json title="JSON"
{ "ACL": { "tenant:acme": { "read": true }, "<id de alice>": { "read": true, "write": true } } }
```

- **La tiene quien actúa en ese cliente siendo suyo:** un usuario que eligió `acme` con `Zen-Tenant-Id` y es miembro
  (la compuerta del cliente lo comprobó en `_TenantMember`), o una API key de `acme`.
- **Nunca dos clientes a la vez.** Un miembro de `acme` y `globex` que actúa en `globex` no lee lo de `acme`; sin
  `Zen-Tenant-Id` no tiene ninguna.
- **No la tienen** las peticiones anónimas, una key sin cliente, ni el operador que actúa en un cliente del que no es
  miembro (`Zen-Act-As-Operator`).
- **Sin la pieza `multiTenant`** nadie la tiene: una entrada `tenant:<id>` no concede nada.
- `Zen.DB`, LiveQuery y `/classes` la aplican igual.

:::note[Diferente de Parse]
En Parse Server un objeto que llega sin ACL es público. En Zenith es privado de su creador: olvidar el ACL nunca
publica nada.
:::

## Permisos de clase (CLP)

Los **permisos de clase** (CLP, _class-level permissions_) dicen quién puede hacer cada operación sobre una clase
entera, antes de mirar el ACL de cada objeto. Se fijan con la master key, en el campo `clp` del esquema:

```bash title="curl"
curl -X PUT http://localhost:1409/schemas/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" -d '{
    "clp": {
      "find": { "requiresAuthentication": true },
      "count": { "requiresAuthentication": true },
      "get": { "requiresAuthentication": true },
      "create": { "requiresAuthentication": true },
      "update": { "requiresAuthentication": true },
      "delete": { "requiresAuthentication": true }
    }
  }'
```

| Operación                    | Cuándo se comprueba                                  |
| ---------------------------- | ---------------------------------------------------- |
| `find`                       | Consultas (`GET /classes/Todo`), también LiveQuery   |
| `count`                      | Consultas con `count=1`                              |
| `get`                        | Leer un objeto por su `objectId`, e `include`        |
| `create`, `update`, `delete` | Crear, cambiar y borrar                              |
| `addField`                   | Guardar un campo que el esquema de la clase no tiene |

Cada operación admite `{"*": true}` (cualquiera), `{"requiresAuthentication": true}` (cualquier usuario con
sesión), el `objectId` de un usuario o `role:<nombre>`. Una operación que no aparece queda abierta (en Parse Server, cerrada). En las clases
del servidor (`_User`, `_Role`…) el CLP no se aplica, salvo `protectedFields`: cada persona llega solo a su usuario. Si el CLP no te
deja, la respuesta es 403 con el código 119; si lo que falta es la sesión que pide `requiresAuthentication`, 404 con el 101,
como en Parse Server.

- Una clase creada con `POST /schemas` sin `clp` empieza con todas las operaciones a `*`; el ACL de cada objeto
  sigue mandando. Ese CLP por defecto abre las lecturas también a las peticiones anónimas, pero no las escrituras
  ([abajo](#lecturas-sin-sesión)).
- Una clase declarada en Cloud Code con `Zen.Cloud.defineSchema` sin `clp` es solo de la master key
  ([Cloud Code](./07-cloud-code.md)).
- `PUT /schemas/<Clase>` con `clp` cambia solo las operaciones que mandas; `protectedFields`, si lo mandas, se
  sustituye entero ([Campos protegidos](#campos-protegidos)).
- `POST /schemas/<Clase>` solo crea: si la clase ya existe, también si la defines en tu código, responde 103, y se cambia
  con `PUT`. Una operación que no existe (`fnd`) o un permiso que no es `true` responde 107. Cambiar el tipo de un
  campo responde 255; borrarlo (`{"__op": "Delete"}`) borra también sus valores en todos los objetos.
- Con `addField: {}`, quien no es la master key solo guarda los campos declarados en el esquema: un campo nuevo es
  403 con el código 119, también al cambiar un objeto. Sin regla `addField`, el campo se guarda (como en Parse),
  pero no se añade al esquema.

:::note[Diferente de Parse]
Zenith llama al campo `clp`, pero también acepta y devuelve `classLevelPermissions`, el nombre de Parse, así que
las herramientas de Parse cambian los permisos igual.
:::

### Permisos por puntero

Una operación puede quedar abierta solo a quien nombra un campo del objeto: su dueño, los de su equipo. Es lo mismo
que en Parse. El campo es un puntero a `_User` o un array con punteros a `_User`:

```json
"clp": {
  "find": { "pointerFields": ["owner", "team"] },
  "get": { "pointerFields": ["owner", "team"] },
  "count": {},
  "create": { "requiresAuthentication": true },
  "update": {},
  "delete": {},
  "addField": {},
  "writeUserFields": ["owner"]
}
```

| Clave                       | A qué se aplica                                          |
| --------------------------- | -------------------------------------------------------- |
| `<operación>.pointerFields` | A esa operación                                          |
| `readUserFields`            | A `find`, `get` y `count`, además de sus `pointerFields` |
| `writeUserFields`           | A `update`, `delete` y `addField`, además de los suyos   |

En el ejemplo, quien está en `team` lee el objeto y solo `owner` lo cambia o lo borra.

- **Basta con que un campo nombre al usuario.** Lo que no lo nombra no sale en `find` ni cuenta en `count`, y pedirlo,
  cambiarlo o borrarlo responde 101, como si no existiera. Sin usuario (anónimo o una API key) no se ve nada.
- **El ACL sigue mandando.** El permiso por puntero no abre un objeto que el ACL cierra, y en Zenith un objeto sin ACL
  es solo de su creador: para compartirlo con el equipo, su ACL también tiene que dejarles.
- **Un permiso directo gana:** si la operación concede `*`, el usuario o uno de sus roles, los punteros no limitan.
  `requiresAuthentication` no los quita: con los dos, hace falta sesión y que el puntero nombre al usuario.
- **Una operación que no aparece sigue abierta,** aunque haya `readUserFields` o `writeUserFields`. Ponla a `{}`.
- **`create` no admite punteros:** el objeto aún no existe. Tampoco un campo nuevo (`addField`) al crear.
- Se aplica en `/classes`, `include`, las subconsultas, las relaciones, `/batch`, GraphQL, la exportación, la
  búsqueda, LiveQuery (con la regla de `find`) y `Zen.DB` como usuario, también al leer. `/aggregate` es solo de la
  master key.
- Un campo que no existe o que no puede guardar usuarios responde 107 al guardar el esquema. Para quitar una lista,
  mándala vacía (`"readUserFields": []`): lo que no mandas se queda como estaba.

### Campos protegidos

`protectedFields` dentro del CLP oculta campos a quien no es la master key, como en Parse. Cada clave dice a quién
se aplica y su lista, qué campos oculta:

| Clave               | A quién se aplica                                                   |
| ------------------- | ------------------------------------------------------------------- |
| `*`                 | A todos, también sin sesión                                         |
| `authenticated`     | A cualquier usuario con sesión                                      |
| `<objectId>`        | A ese usuario                                                       |
| `role:<nombre>`     | A los miembros de ese rol                                           |
| `tenant:<id>`       | A los miembros de ese cliente                                       |
| `userField:<campo>` | Al usuario al que apunta `<campo>` en cada objeto (puntero o lista) |

```json
"clp": {
  "find": { "*": true },
  "get": { "*": true },
  "protectedFields": {
    "*": ["email", "phone", "salary"],
    "authenticated": ["email", "salary"],
    "role:hr": ["email"],
    "userField:manager": ["salary"]
  }
}
```

A cada usuario se le ocultan los campos que están en todas las listas que se le aplican. En el ejemplo, sin sesión
no se ven `email`, `phone` ni `salary`; con sesión, solo `email` y `salary`; un miembro de `hr` ve todo menos
`email`; el usuario al que apunta `manager` de un objeto ve en ese objeto todo menos `salary`. Una clave
`userField:` solo puede ocultar menos, nunca más.

- Se aplica a `get`, `find`, `include` (con los campos protegidos de la clase del objeto incluido), los eventos de
  LiveQuery, GraphQL, la exportación CSV y la respuesta a crear o cambiar un objeto.
- Una consulta que filtra (`where`, también dentro de `$or`), ordena (`order`) o recoge con `$select` un campo que
  tiene oculto responde 403 con el código 119; una suscripción de LiveQuery, el error 119. Así no se adivina el
  valor de un campo que no puede leer. Parse solo comprueba `where`; Zenith también el orden. El SDK de
  TypeScript la lanza como `ZenithProtectedFieldError` (con `field` y `className`).
- La master key lo ve todo, y un usuario siempre ve su propia fila de `_User`.
- `objectId`, `createdAt`, `updatedAt` y `ACL` no se pueden proteger. `/schemas` rechaza con el código 107 una
  clave que no es de la tabla, una lista que no es un array, un campo que la clase no tiene o un `userField:` que
  no es un puntero a `_User` ni un array. Un campo que añades en el mismo `PUT` ya se puede proteger.
- El Cloud Code (`Zen.DB`) ve los campos protegidos: de un CLP, sus lecturas solo aplican los permisos por puntero.
  Parse sí los oculta en las consultas de Cloud Code hechas con la sesión de un usuario.

### Lecturas sin sesión

Una petición sin sesión, sin API key y sin master key es anónima. Lo que puede hacer:

| Operación                          | Cuándo se permite                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Consultar, contar y leer un objeto | El CLP de la operación no exige sesión ni nombra solo usuarios o roles, y el ACL del objeto dice `*` lectura |
| Crear, cambiar y borrar            | El CLP de la operación dice `"*": true` a propósito; cambiar y borrar piden además `*` escritura en el ACL   |
| Clases que empiezan por `_`        | Nunca, salvo registrar la instalación del dispositivo                                                        |

- **Un objeto sin ACL no es público para una petición anónima.** Esos objetos solo los guardan la master key y
  `Zen.DB.insert`; abrirlos a cualquiera en internet tiene que ser una decisión, así que hace falta el ACL `*`.
- **El CLP por defecto no abre escrituras anónimas.** El que guarda `POST /schemas` sin `clp` (todas las
  operaciones a `*`, `addField` incluido) significaba «cualquier usuario con sesión» cuando `/classes` pedía una
  sesión, y lo sigue significando para escribir. Para dejar crear a peticiones anónimas, como un libro de visitas,
  fija un CLP distinto de ese con `create: {"*": true}`, por ejemplo con `addField: {}`. Al crear sin sesión hay
  que mandar el ACL. Un `PUT /schemas` que cambia el CLP de una clase que sigue con ese por defecto lo sustituye
  en lugar de mezclarse con él: restringir una operación (`get: {requiresAuthentication: true}`) no convierte las
  demás en permisos públicos, y las que no nombras quedan sin regla (cualquiera con sesión).
- Cuentan los mismos límites por dirección IP que para cualquier petición sin API key
  ([Límites de peticiones](#límites-de-peticiones)).

## Roles

Una entrada `role:<nombre>` en un ACL, en un CLP o en un validador de Cloud Code (`requireAnyUserRoles`,
`requireAllUserRoles`) se cumple para los usuarios que pertenecen a ese rol en `_Role` o a ese grupo en
engine-auth, el servidor de identidad (por ejemplo, un grupo de LDAP o FreeIPA). La master key los cumple todos.

Los roles de `_Role` se gestionan con la master key en `/roles`, como en Parse. Sus miembros van en `users` y los
roles que heredan sus permisos, en `roles`:

```bash title="curl"
curl -X POST http://localhost:1409/roles \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" -d '{
    "name": "staff",
    "ACL": { "*": { "read": true } },
    "roles": [{ "__type": "Pointer", "className": "_Role", "objectId": "<id del rol editors>" }]
  }'
```

Con eso, los usuarios de `editors` cumplen también `role:staff`. Para añadir un miembro:
`PUT /roles/<id>` con `{"users": {"__op": "AddUnique", "objects": [{"__type": "Pointer", "className": "_User",
"objectId": "<id>"}]}}`.

- Los roles se resuelven una vez por petición y se recuerdan 5 segundos por usuario en cada instancia. Un cambio en
  `_Role` hecho por esa instancia se ve en la petición siguiente; las demás instancias lo ven en 5 segundos como
  mucho. LiveQuery vuelve a leerlos al revisar las sesiones abiertas, cada 5 minutos.
- La herencia se sigue hasta 8 niveles y hasta 500 roles por usuario; un ciclo se corta solo.
- Si la base de datos no responde al leer los roles, la petición responde 503 en vez de seguir sin ellos.

:::note[Diferente de Parse]
Valen las dos formas de guardar `users` y `roles`: las relaciones que escriben los SDK de Parse
(`role.getUsers().add(user)`, que envía `AddRelation`) y las listas de punteros (`AddUnique`).
:::

## Roles y permisos

Con la pieza `rbac` (encendida por defecto) cada rol de `_Role` lleva una lista de `permissions`, y las piezas
preguntan por un permiso, nunca por el nombre de un rol. Así puedes crear roles propios desde el panel de
administración (`/admin/roles`) eligiendo permisos.

| Rol base     | Permisos                                                                          |
| ------------ | --------------------------------------------------------------------------------- |
| `superadmin` | Todos (`*`). Solo lo da la master key                                             |
| `admin`      | Todo salvo gestionar superadministradores                                         |
| `developer`  | `apps:read`, `apps:publish`: publica en el [catálogo](./21-catalogo-y-equipos.md) |
| `support`    | `tenants:read`, `users:read`, `devices:read`, `devices:manage`                    |
| `billing`    | `licenses:*`, `payments:refund`, `usage:read`, `tenants:read`                     |
| `viewer`     | `*:read`: solo lectura                                                            |

- **Patrones.** `*` es todo, `apps:*` todos los de `apps` y `*:read` todas las lecturas.
- **Catálogo.** Cada pieza declara los permisos que comprueba; `GET /admin/roles` los devuelve con su descripción, y
  un rol solo admite permisos declarados o patrones.
- **Permisos propios.** Tu Cloud Code declara los que comprueban sus funciones con `Zen.Permissions.declare`, y desde
  ese momento el panel los ofrece y un rol puede llevarlos. Solo nombres concretos (`área:acción`) que ninguna pieza
  haya declarado:

  ```ts
  Zen.Permissions.declare([{ name: "orders:refund", description: "Reembolsar un pedido" }]);
  ```

  Declararlo no protege nada: tu función sigue comprobando que quien llama tiene el permiso.
- **Roles base.** Se crean al arrancar si faltan, y un rol base sin permisos (creado antes de RBAC) recibe los suyos.
  Nunca se pisan los permisos que hayas editado, salvo los de `superadmin`, que siempre es `*`. Los roles base no se
  borran; los personalizados sí.
- **Sin escalada.** Quien gestiona roles (`roles:manage`) solo crea, edita o da roles con permisos que él mismo
  tiene, contando los que ese rol toma de aquellos en cuya lista `roles` está. `superadmin` no se gestiona nunca desde la
  red.
- **Siempre queda alguien.** Un cambio que dejaría el proyecto sin ninguna cuenta con `roles:manage` es un 409.
- **Registro.** Con la pieza `compliance`, lo que el equipo cambia por `/admin` queda firmado en `_AuditLog`, y
  `GET /admin/audit` lo lee con `audit:read`. Ningún patrón da ese permiso, salvo `audit:*` y `*`
  ([Personas y permisos](./71-personas-y-permisos.md#el-registro-de-actividad)).
- **Panel.** Las rutas `/admin/…` piden estos mismos permisos: `developer` ve y publica el catálogo de apps,
  `support` ve los equipos de todos y les manda actualizaciones, `viewer` lee ambos.
- **Sesiones y cuentas ajenas.** `users:manage` cierra las sesiones de otra persona, y `accounts:manage` bloquea o borra su
  cuenta, solo si se tienen todos sus permisos. Nadie bloquea ni borra la suya por `/admin`.
- **Comunidad y automatización.** `community:*`, `workspaces:*`, `automation:*` y `push:read` abren sus rutas de `/admin`.
  `push:send`, que llega al móvil de todos, no lo da ningún patrón, salvo `push:*` y `*`
  ([Automatización y comunidad](./72-automatizacion-y-comunidad.md)).
- **El servidor.** `system:read` enseña su estado, su tráfico y sus trabajos; `system:manage` los reintenta y los lanza;
  `logs:read` lee el registro, y ningún patrón lo da salvo `logs:*` y `*`
  ([El servidor en el panel](./73-el-servidor-en-el-panel.md)).
- **CRM y ERP.** `crm:*` y `erp:*` abren al equipo los registros de todos por `/admin/crm` y `/admin/erp`. Un rol con
  `*:read`, como `viewer`, los lee. Los salarios van aparte: `employees:read` y `employees:manage` se dan por su
  nombre (o `employees:*`), y ningún patrón los incluye. Una instalación nueva se los da al rol base `admin`; en una
  que ya existe los añade un `superadmin`. Es el negocio del operador: el administrador de un cliente recibe un 403
  ([Qué abre cada pieza](../development/11-acceso-por-pieza.md#el-crm-y-el-erp-del-operador)).
- **Límites.** `plans:manage` cambia los planes de las micro-apps y da licencias sin límite. Ningún rol base lo
  tiene salvo `superadmin`; `licenses:*` y `*:manage` no lo cubren ([Micro-apps](./20-micro-apps.md#licencias-ilimitadas)).
  Una API key con scope `*` cuenta como la master key, así que no pasa por esta comprobación: no la des a quien no
  deba quitar topes.
- Sin la pieza `rbac`, toda comprobación falla cerrada: solo pasa `superadmin`.

## Master key

La master key se salta todos los permisos: ACL, CLP y el acceso de cada ruta. La tienes en el `.env` que crea
`zen init` (`ZENITH_MASTER_KEY`).

- **Solo vale desde la máquina del servidor** (`127.0.0.1` o `::1`). Desde fuera se rechaza y el log lo avisa.
- **Una petición que pasó por un proxy nunca es local.** Si trae `X-Forwarded-For`, `Forwarded`, `X-Real-IP`,
  `CF-Connecting-IP` o `True-Client-IP`, no cuenta como local aunque la conexión venga de `127.0.0.1`: un proxy
  inverso en la misma máquina (Nginx, Caddy, el sidecar de una malla) conecta desde ahí por cualquier cliente de
  Internet.
- **En producción viene apagada.** La API no la acepta, tampoco desde la propia máquina; el acceso master es
  `Zen-Internal-Token` o una API key con scope `*`. En desarrollo viene encendida. `ZENITH_MASTER_KEY_HTTP=on|off`
  (o `masterKeyOverHttp`) lo cambia; mientras esté encendida en producción, el arranque lo avisa.
- **No va nunca en una app.** El SDK de cliente solo la manda si la configuras y pides `useMasterKey: true`.

Para acceso de administración desde otra máquina, usa un [Zen-Internal-Token](#acceso-master-por-red).

### Acceso master de solo lectura

Ve lo mismo que la master key (todas las clases, los esquemas, los agregados, el estado del servidor) y no puede
cambiar nada. Es el que conviene a un panel de consulta. Hay dos formas de darlo:

```ts title="Un token corto, desde otra máquina"
const token = engine.mintInternalToken!({ sub: "panel", ttlSec: 60, readonly: true });
```

```ts title="zen.config.ts: la readOnlyMasterKey de Parse"
export default {
  // …
  readOnlyMasterKey: Deno.env.get("ZENITH_READ_ONLY_MASTER_KEY"),
};
```

La `readOnlyMasterKey` va en la misma cabecera que la master key y sigue sus mismas reglas: solo desde la máquina del
servidor, sin cabeceras de proxy, y apagada en producción salvo `ZENITH_MASTER_KEY_HTTP=on`. Tiene que ser distinta de
la master key; si es igual o está vacía, el servidor no arranca. `signInternalToken` acepta también `readonly: true`.

- **Lo que escribe responde 403 con el código 119**, también dentro de `/batch` y de `/graphql`. Quedan fuera las
  funciones, los jobs, el inicio de sesión, LiveQuery y cualquier ruta que no esté marcada como de lectura. Entre las
  cerradas están las rutas propias de blog, foro, calendario, correo, colaboración, vistas y CMS: sus clases se leen por
  `/classes`.
- **No ve secretos.** Sale como `"[redacted]"` un campo con nombre de secreto (`sessionToken`, `password`, `apiKey`,
  `token`, `authData`, `pin`, un `code` de texto…), un campo que su clase declara `sensitive: true`, el
  `installationId` de un dispositivo y todo lo que hay dentro de `headers`. De una URL se tapan el usuario, la
  contraseña y los parámetros con nombre de secreto; de las de webhooks y hooks solo se ve el origen.
- **Tampoco puede preguntar por ellos** en `where`, `order`, `$select`, `distinct` o un `pipeline`, ni en las listas de
  CRM y ERP: responde 119.
- **Lo que no cubre:** un secreto escrito en un campo de texto con otro nombre, como `notes`, se lee y se puede buscar.
  Declara ese campo `sensitive: true` para cerrarlo.
- **Clases:** las tuyas que tienen esquema y las de negocio de las piezas (`Contact`, `Invoice`, `Note`…). De las del
  servidor, `_User`, `_Role`, `_Session`, `_Installation`, `_Product`, `_Audience`, `_JobStatus`, `_JobSchedule` y
  `_PushStatus`. Las que guardan credenciales del motor, como `ZenithWebhook`, responden 119 por cualquier ruta.
- **`/aggregate`** acepta un conjunto cerrado de etapas y operadores. Un campo que puede ser un objeto (declarado
  `Object` o `Array`, o sin declarar en el esquema) sale entero y censurado, pero no se puede comparar, ordenar,
  agrupar ni convertir en texto: responde 119. Lo mismo en `order` y `distinct`. Declara el tipo del campo para usarlo.
- **Archivos:** ve su nombre, sin una URL firmada, y no los descarga. Un panel enseña el nombre y avisa de que abrir el
  archivo pide una sesión con acceso completo.
- **Texto libre y copias:** `GET /queue/jobs` le llega sin `data`, `result` ni `lastError`; los intentos de un webhook,
  sin `response`; las ejecuciones de un job, sin `message`; el historial de una regla, sin `error`; las ejecuciones de un
  workflow, sin `input`, `error` ni lo que respondió cada paso; y los agentes, sin
  `systemPrompt`. `GET /scriptlog`, `/zen/logs` y `/events/replay` no lo aceptan.
- **Tus triggers sí pueden escribir.** `beforeFind` y `afterFind` corren también en sus lecturas, con `master: true` y
  `readOnly: true`, y su código no tiene límites: si un trigger guarda algo, mira antes `req.readOnly`.
- **Una respuesta que no es JSON** (una página, un CSV, un stream) solo le llega si su ruta declara `"as-is"`.
- **`GET /config`** dice qué parámetros son `masterKeyOnly`, sin su valor.
- **Tus rutas** (`Zen.API.defineRoute`) no lo aceptan hasta que declaras
  [`readOnly: true`](./07-cloud-code.md#rutas-http-propias).

### Comprobar quién usó el acceso master

Cada petición de red que entra como master deja una línea JSON (ECS) con `event.dataset: "zenith.master"`. Las
llamadas internas (Cloud Code con master, jobs) no pasan por la API HTTP y no dejan línea.

| `event.action`                  | Cuándo                                                        | Campos propios                                                       |
| ------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------- |
| `master_key.used`               | La master key estática dio acceso master                      | —                                                                    |
| `internal_token.used`           | Un `Zen-Internal-Token` dio acceso master                     | `zenith.internal.iss`, `zenith.internal.sub`, `zenith.internal.jti`  |
| `api_key.used`                  | Una API key con scope `*` dio acceso master                   | `key.id` (la parte pública), `key.env`                               |
| `master_key.refused`            | Llegó una master key y se rechazó                             | `reason`: `http_off`, `not_loopback`, `proxy_headers`, `wrong_value` |
| `master_key.refused_suppressed` | Se descartaron rechazos por el límite en un minuto ya cerrado | `zenith.suppressed`: cuántos, por motivo                             |

Con acceso de solo lectura, las tres primeras llevan además `zenith.read_only: true`.

Todas salvo `master_key.refused_suppressed` llevan `http.request.method`, `url.path` (la ruta sin la query, cortada
a 256 caracteres), `client.ip` (cortada a 256), `zenith.client_ip_source` y `zenith.app_id`. Nunca llevan la master
key, el token, el secreto de una API key, otras cabeceras ni el cuerpo.

Los motivos de `master_key.refused`:

- `http_off`: la master key está apagada por HTTP en este servidor.
- `wrong_value`: llegó desde la propia máquina, sin cabeceras de proxy, con un valor que no es la master key.
- `proxy_headers`: la conexión venía de la propia máquina (o de un proxy de `trustedProxies`) con cabeceras de
  proxy, así que es un cliente detrás de un proxy.
- `not_loopback`: llegó de otra máquina, traiga o no cabeceras de proxy.

Los rechazos se limitan a 10 líneas por minuto **por motivo** en cada proceso: el ruido de Internet
(`not_loopback`, `proxy_headers`) no gasta las líneas de `wrong_value` ni de `http_off`, que solo pueden venir de la
propia máquina. Lo descartado se cuenta: en la primera petición, de cualquier tipo, que llega después de cerrarse el
minuto en que se descartó algo, el servidor escribe una línea `master_key.refused_suppressed` con
`zenith.suppressed`, por ejemplo `{"not_loopback": 340, "wrong_value": 2}`. No hay temporizador: si el proceso se
para antes de la siguiente petición, esa cuenta se pierde.

`api_key.used` sale en cada petición de una key con scope `*`, sin límite: es acceso master y un rastro incompleto
no serviría para auditarlo. Cada petición con API key ya deja su `key.verified` en `zenith.api_keys`, así que el
volumen de una key `*` se duplica como mucho; si es demasiado, dale a ese servicio una key con los scopes que use.

Tras abrir una ventana con `ZENITH_MASTER_KEY_HTTP=on`, compruébala al cerrarla:

```bash
journalctl -u zenith --since "2026-12-12 10:00" --until "2026-12-12 10:30" | grep zenith.master
```

Cada `master_key.used` debería corresponder a algo que hiciste tú (por ejemplo, `zen api-keys create`), y un
`wrong_value` o un `http_off` es alguien en la propia máquina probando la master key. Con Docker,
`docker logs <contenedor> 2>&1 | grep zenith.master`.

### Colecciones internas

Hay colecciones que solo toca el motor. Ni la master key las lee o las cambia como una clase: responden 403 con el
código 119 en `/classes`, `/purge`, `/batch`, `/aggregate`, GraphQL, LiveQuery y las exportaciones, y tampoco escriben en
ellas los workflows ni las reglas de automatización. En `/schemas` no se crean ni se cambian.

| Colección                                                                                                                                                       | Qué guarda                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `_GlobalConfig`, `_AuditKey`, `_TenantKey`, `_TenantKeyShred`, la de las API keys                                                                               | Claves. Los parámetros de tu app están en `/config`    |
| `_FieldEncryptionState`, `_FieldEncryptionSettings`                                                                                                             | Cómo se cifran los campos                              |
| `_SessionHandoff`, `_DeviceAuthorization`                                                                                                                       | Códigos de un solo uso para iniciar sesión             |
| `_SCHEMA`                                                                                                                                                       | Las clases: se leen y se cambian en `/schemas`         |
| `_AgentDefinition`                                                                                                                                              | Los agentes: se leen y se cambian en `/agents`         |
| `_FileUpload`, `_FileVariant`                                                                                                                                   | Las subidas por partes y las variantes de las imágenes |
| `_Migration`, `_ZenithFeature`, `_InboundDelivery`, `_IdempotencyRequest`, `_RateLimit`, `_SmsUsage`, `_SearchIndex`, `_SearchDoc`, `_AuthPurgeSync`, `_Join:*` | Estado del motor                                       |

### Detrás de un proxy

Si delante de Zenith hay un proxy inverso o un balanceador, pon su dirección en `trustedProxies`:

```ts title="zen.config.ts"
trustedProxies: ["10.0.0.2"],
```

Solo entonces se lee la IP del cliente de `X-Forwarded-For` (el salto más a la derecha que no es uno de tus
proxies). Vale también un rango, `"10.0.8.0/24"`, para un _ingress_ cuyos pods cambian de dirección: pon solo rangos donde no
haya nada más que tus proxies. Sin `trustedProxies`, la IP de cada petición es la del proxy: todos los clientes comparten el límite por IP y la lista
de IP de una API key ve el proxy. En producción, el arranque avisa si `trustedProxies` está vacío. En la imagen del
servidor multi-app, `ZENITH_TRUSTED_PROXIES` lleva la lista separada por comas.

:::note[Diferente de Parse]
En Parse Server la master key vale desde cualquier sitio. En Zenith, una master key robada no sirve fuera del
servidor ([ADR-013](../investigations/adr/13-composition-and-access.md)).
:::

Zenith usa la IP del cliente para los límites y para las listas de las API keys. No la guarda con la sesión del
usuario ni la enseña en [su lista de sesiones](./04-usuarios-y-sesiones.md#ver-y-cerrar-las-propias-sesiones). Donde
queda escrita es en la auditoría: los rechazos de una API key y el traspaso de sesiones.

## API keys

Una **API key** identifica a un servicio, no a un usuario: un backend tuyo, un job, una integración. Tiene sus
propios permisos (_scopes_), una lista de IP desde las que vale y un límite de peticiones.

Se gestionan con la master key, o con una key con scope `keys:manage` (ver
[Gestionar keys sin la master key](#gestionar-keys-sin-la-master-key)), con `zen api-keys` o con `/zen/api-keys`:

```bash
zen api-keys create --name ci --env test --allowed-ips 203.0.113.10
zen api-keys create --name lectura --prefix pk --scopes "data:read"
zen api-keys list
zen api-keys rotate --id <keyId> --grace 24h
zen api-keys revoke --id <keyId> --reason "filtrada"
```

Con la master key, la cabecera `Zen-Operator` (codificada como en una URL) dice qué persona la usa: la key queda con
`createdBy: "master:<nombre>"` y el registro de auditoría lo repite. Es solo un nombre: ningún permiso depende de él. El
[panel de desarrollo](./42-panel-de-desarrollo.md) la envía siempre.

La key completa se muestra una sola vez, al crearla. Una API key sin `keys:manage`, aunque tenga scope `*`, no puede
crear, rotar ni revocar otra ([ADR-015](../investigations/adr/15-api-key-access-policy.md)).

El servidor guarda el SHA-256 del secreto, ligado al id de la key, y lo compara en tiempo constante. El secreto son
32 caracteres aleatorios (unos 190 bits), así que un hash lento no protege más y sí costaba: una key de las de antes
guardada con Argon2id sigue valiendo y pasa a SHA-256 la primera vez que se usa bien. No hay _pepper_ que configurar.

Para usarla desde el SDK de cliente, pásala al inicializar:

```ts title="SDK"
Zenith.initialize({ appId: "miapp", serverURL: "https://api.example.com", restApiKey: Deno.env.get("ZENITH_API_KEY") });
```

:::tip[La key de arranque]
Fuera del modo producción, si la app no tiene ninguna key activa y la salida es una terminal, el servidor crea una al
arrancar y la imprime una sola vez: `sk_live_…`, con scope `*`, válida 24 horas y solo desde `127.0.0.1` y `::1`.
Sirve para empezar; después crea una key propia y revoca esta.

Sin terminal (pruebas, CI, contenedores) no la crea, porque acabaría en un log: avisa en una línea de cómo crear una.
`ZENITH_BOOTSTRAP_KEY` cambia el comportamiento:

| Valor            | Qué hace                                        |
| ---------------- | ----------------------------------------------- |
| `auto` (defecto) | La crea e imprime solo si la salida es terminal |
| `print`          | La crea e imprime aunque no haya terminal       |
| `off`            | No la crea nunca                                |
| :::              |                                                 |

### Tipos

| Prefijo | Para                          | Scopes por defecto                                        | Peticiones por minuto |
| ------- | ----------------------------- | --------------------------------------------------------- | --------------------- |
| `sk_`   | Backends de confianza         | Leer, crear, cambiar y borrar datos, archivos y más       | 1000                  |
| `pk_`   | Clientes públicos             | `data:read`, `users:read`, `files:read`, `analytics:read` | 6000                  |
| `rk_`   | Un uso concreto               | `analytics:read`                                          | 60                    |
| `dk_`   | El dispositivo de una persona | Las funciones de su micro-app                             | 600                   |

Una `dk_` no se crea con `zen api-keys` ni con `/zen/api-keys`: sale del flujo de dispositivo
([Claves de dispositivo](./23-claves-de-dispositivo.md)).

Los scopes por defecto de una `sk_` son `data:read`, `data:write`, `data:create`, `data:delete`, `users:read`,
`users:write`, `files:read`, `files:write`, `files:delete`, `functions:invoke`, `functions:deploy`, `push:send` y
`analytics:read`. `--scopes` sustituye los del tipo, y `--rpm` cambia el límite (0 es sin límite). `--env live|test`
queda en el propio prefijo (`sk_test_…`).

### Scopes

Un scope tiene la forma `recurso:acción`. `recurso:*` concede todas las acciones de un recurso, y `*`, todo.

| Operación                              | Scope que pide                                              |
| -------------------------------------- | ----------------------------------------------------------- |
| Leer objetos                           | `data:read`                                                 |
| Crear objetos                          | `data:create`                                               |
| Cambiar objetos e incrementar          | `data:write`                                                |
| Borrar objetos                         | `data:delete`                                               |
| Suscribirse a LiveQuery sin sesión     | `data:subscribe` y `data:read`                              |
| Subir archivos                         | `files:write`                                               |
| Llamar a una función con `requireUser` | `functions:invoke`                                          |
| Llamar solo a algunas funciones        | `functions:invoke:<nombre>` o `functions:invoke:<prefijo>*` |
| Usar el servidor MCP                   | `functions:invoke`                                          |
| Leer el consumo de su cliente          | `analytics:read`                                            |
| Gestionar las keys de su cliente       | `tenant:admin`                                              |
| Lanzar un job (`POST /jobs/<nombre>`)  | `jobs:invoke`                                               |
| Gestionar las keys de la app           | `keys:manage`                                               |

- Solo `jobs:invoke` y `functions:invoke` cubren sus subniveles, y no al revés. Una key con `jobs:invoke:nightly`
  solo lanza el job `nightly`. Ningún otro scope cubre nada por debajo: un `data` suelto no da `data:delete`.
- `functions:invoke:<patrón>` limita una key a unas funciones: un nombre (`functions:invoke:inv_list`, solo esa) o
  un prefijo que acaba en `*` (`functions:invoke:inv_*`, las que empiezan por `inv_`). El `*` solo cierra un prefijo
  de al menos un carácter: `functions:invoke:*`, un `*` en medio, dos `*` u otro comodín se rechazan con 142. El
  nombre o prefijo lleva letras, dígitos, `_`, `.` y `-`. `functions:invoke` y `functions:*` siguen cubriendo
  todas. Vale en `POST /functions/<nombre>` y en MCP, donde `tools/list` solo muestra las que cubre; una función
  `public: true` sigue abierta a cualquiera.
- Una key solo se crea con scopes de la lista de arriba (y sus `recurso:*`), `*`, `jobs:invoke:<job>` o
  `functions:invoke:<patrón>`. Otro nombre responde 400 con el código 142, por cualquier camino: `/zen/api-keys`,
  `/t/<cliente>/keys` y `Zen.Keys`. Quien crea una key solo da patrones dentro de los suyos: con
  `functions:invoke:inv_*` puede dar `functions:invoke:inv_report*` o `functions:invoke:inv_list`, nunca
  `functions:invoke:in*` ni `functions:invoke`.
- `/batch` comprueba el scope de cada operación del lote.
- Una ruta `user` que no declara scope no acepta API keys: responde 403.
- Una función de Cloud Code que pide roles no acepta nunca una API key sin sesión.
- `users:read` y `users:write` no abren nada hoy: las clases que empiezan por `_`, `_User` incluida, son solo de la
  master key.

### Lista de IP

`--allowed-ips` admite hasta 100 direcciones IPv4 o IPv6, o rangos CIDR. Fuera de la lista, la key responde 401 y
el intento queda en la auditoría. La IP es la de la conexión; `X-Forwarded-For` solo cuenta si la conexión viene de
un proxy declarado en `trustedProxies`.

### Keys con scope `*`

Una key `*` equivale a la master key, así que tiene sus mismas reglas:

- solo puede ser `sk_`;
- `--allowed-ips` es obligatoria y no admite `0.0.0.0/0` ni `::/0`;
- caduca en 90 días como máximo, y se renueva rotándola.

Un despliegue sin IP fija (autoescalado, _serverless_) usa keys con scopes concretos.

### Gestionar keys sin la master key

En producción la master key no cruza la red ([Master key](#master-key)), así que `zen api-keys` desde otra máquina
no puede usarla. Para eso hay keys con scope `keys:manage`. Las crea la master key, en el servidor, con las mismas
reglas que una key `*`:

```bash
zen api-keys create --name gestor --scopes "keys:manage,data:read,data:write" \
  --allowed-ips 203.0.113.10 --expires 30d
```

- **Solo `sk_`, con lista de IP sin `0.0.0.0/0` ni `::/0`, y 90 días como máximo.** Una guardada sin lista no
  autentica (`policy_missing`).
- **Hay que nombrarlo.** `keys:manage` o `keys:*`; una key `*` sigue sin poder gestionar keys.
- **Lo que crea es más estrecho que ella:** scopes dentro de los suyos y nunca `*`, `keys:*` ni `keys:manage` (la
  delegación se queda en un nivel), sin cliente (`--tenant`), con una lista de IP dentro de la suya (la suya si no
  das otra), un límite por minuto no mayor y una caducidad no posterior (la suya si no das otra). Su `metadata` va
  dentro de `metadata.minted`, para que una micro-app no la confunda con la que pone el operador.
- **Solo ve y toca lo suyo.** Lista sus keys y a sí misma; revoca y rota solo las que creó (las demás responden 404).
  No se rota a sí misma: no puede alargarse la vida. Al rotar una suya, el periodo de gracia tampoco pasa de su
  caducidad. Tiene 100 keys activas como máximo, también con altas simultáneas: una que se pasa se revoca sola.
- **Revocarla revoca lo que creó**, también lo que crearon las keys de las que viene por rotación. Una key robada no
  deja nada detrás.
- **Todo queda en la auditoría:** `key.created`, `key.revoked` y `key.rotated` con `actor.id: key:<id>`, y cada
  rechazo como `key.manage_denied` con el motivo.

`zen` la usa con `--api-key`; sin valor, la toma de `ZENITH_API_KEY`, que no queda en el historial:

```bash
ZENITH_API_KEY=sk_live_… zen api-keys create --api-key --name worker --scopes "data:read"
```

Sin `--api-key`, `zen` usa la master key; solo si no hay `ZENITH_MASTER_KEY` usa `ZENITH_API_KEY`. Nunca manda las
dos. La decisión está en [ADR-024](../investigations/adr/24-api-keys-that-manage-keys.md).

### Keys de un cliente

Con la pieza `multiTenant`, una key puede pertenecer a un cliente (`zen api-keys create --tenant acme`). Sus
peticiones son siempre de ese cliente: si traen `Zen-Tenant-Id` con otro, responden 403. Sin una key de cliente, la
cabecera `Zen-Tenant-Id` solo la acepta la master key o un usuario que sea miembro de ese cliente; un `superadmin`
entra en un cliente del que no es miembro solo si lo pide con `Zen-Act-As-Operator: 1`
([Actuar como operador](./20-micro-apps.md#actuar-como-operador-en-un-cliente)). Una key de un cliente nunca tiene
`*` ni `keys:manage`. Con `tenant:admin` gestiona también los miembros de su cliente (`/t/<id>/members`): los
invita por email y cada usuario acepta con su sesión y su email verificado. Lo
explica [Micro-apps](./20-micro-apps.md#1-clientes).

### Rotación

`zen api-keys rotate` crea una key nueva con los mismos scopes, la misma lista de IP y la misma duración. La
anterior sigue valiendo durante el periodo de gracia: 24 h por defecto, 30 días como máximo. Durante la gracia
sigue cumpliendo su caducidad y su lista de IP. Revocar es definitivo: una key revocada no vale aunque estuviera en
su periodo de gracia, y la revocación lo anula.

Pasada la gracia, la key anterior no autentica, pero su registro se queda: MongoDB no lo borra. La revocación en
cascada de una key con `keys:manage` recorre las keys de las que se rotó, y sin ese registro las que creó la vieja
quedarían fuera. Lo que MongoDB borra solo es la key que pasa su `expiresAt`.

`metadata.rotatedFrom` lo escribe solo el servidor al rotar: si llega en una petición, se descarta.

Con MongoDB, las keys se guardan en la base y las comparten todas las instancias. Con otra base de datos viven en
la memoria del proceso y se pierden al reiniciar; el log lo avisa.

## Acceso master por red

La master key solo vale en la máquina del servidor. Un servicio tuyo que llama desde otra máquina (otro nodo, un
job, un hook de despliegue) entra con `Zen-Internal-Token`: un JWT de vida corta firmado con la clave de la app.

```ts title="Desde tu servidor"
const token = engine.mintInternalToken!({ sub: "billing-job", ttlSec: 60 });
```

```ts title="Desde otro servicio"
import { signInternalToken } from "@zuccadev-labs/zenith";

const token = signInternalToken(privateKeyPem, { sub: "billing-job", appId: "miapp", ttlSec: 60 });
await fetch("https://api.example.com/schemas", {
  headers: { "X-Parse-Application-Id": "miapp", "Zen-Internal-Token": token },
});
```

`engine` es lo que devuelve `createZenithApp`. `ttlSec` vale 60 por defecto y como mucho 300: firma un token por
llamada o por lote corto, no lo guardes. El servidor lo acepta si:

- la cabecera del JWT dice `alg: "RS256"` (cualquier otro algoritmo se rechaza sin mirar la firma);
- la firma vale con la clave pública de la app, o con la anterior mientras se rota (la elige por el `kid` de la
  cabecera; sin `kid`, solo la actual);
- lleva `sub` (quién llama), `iat` y `exp`, con una vida de 5 minutos como máximo (30 s de margen de reloj);
- su `aud` es el Application ID y su `iss` es `zenith-internal`.

`signInternalToken` pide `appId` y pone `aud`, `iss`, `kid` y un `jti` aleatorio. Un token que no cumple responde
401. Cada token, aceptado o no, queda en la auditoría (`zenith.internal_token`) y en la métrica
`zenith_internal_token_total`; el aceptado deja además su línea `internal_token.used` en `zenith.master`
([Comprobar quién usó el acceso master](#comprobar-quién-usó-el-acceso-master)).

Con `ZENITH_INTERNAL_TOKEN_ONE_TIME=on`, cada token vale una sola vez, también entre réplicas: su `jti` se
guarda en la base de datos hasta que caduca.

### Rotar la clave

Para cambiar el par de claves, guarda el nuevo como `privateKey` y `publicKey` y deja la clave pública anterior en
`previousPublicKey`, en el mismo secreto de Vault o en el mismo documento de `_GlobalConfig`. Los tokens firmados
con la anterior siguen valiendo por su `kid`. Pasados 5 minutos ya no queda ninguno vivo y puedes borrarla.

### Dónde vive la clave

El servidor genera el par de claves RSA la primera vez que arranca:

| Entorno               | Dónde                               | `Zen-Internal-Token`                                        |
| --------------------- | ----------------------------------- | ----------------------------------------------------------- |
| Con `VAULT_ADDR`      | Vault, en `zenith/<appId>/jwt-keys` | Activo                                                      |
| Desarrollo, sin Vault | MongoDB, en `_GlobalConfig`         | Activo                                                      |
| Producción, sin Vault | MongoDB                             | Apagado; `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo` lo enciende |

En producción sin Vault viene apagado porque la clave privada estaría junto a los datos: quien pudiera leer la base
(una copia de seguridad, una réplica de lectura) podría firmar tokens master. El log del arranque dice cuál de los
tres casos aplica.

## Segundo factor

Una cuenta de engine-auth puede pedir un código TOTP además de la contraseña, y `engineAuth.mfa` lo exige a los
usuarios o roles que digas (por ejemplo, el personal del panel): sus sesiones sin segundo factor solo llegan a su
propia sesión y a activarlo, y todo lo demás responde 403 con el código 210. La master key no se ve afectada. Cómo se
activa, el inicio de sesión en dos pasos y la política, en
[Usuarios y sesiones](./04-usuarios-y-sesiones.md#iniciar-sesión-con-segundo-factor).

## Límites de peticiones

| Límite                                                  | Cuánto                                                | Al pasarlo      |
| ------------------------------------------------------- | ----------------------------------------------------- | --------------- |
| Por IP, en `/login…`, `/verifyPassword` y `POST /users` | 10 por minuto                                         | 429, código 155 |
| Por IP, en el resto de rutas, sin API key               | 100 por minuto (`rateLimit.requestsPerMinute`)        | 429, código 155 |
| Por API key                                             | El de su tipo, o `--rpm`                              | 429, código 155 |
| Por IP, API keys que no valen                           | 20 por minuto                                         | 429, código 155 |
| Por cuenta, contraseñas mal escritas seguidas           | Lo decide engine-auth; el mensaje dice cuánto esperar | 429, código 155 |
| Cuerpo de una petición                                  | 1 MiB (`maxBodyBytes`)                                | 413, código 116 |
| Flujos de `/zen/notifications/stream`                   | 5 por usuario                                         | 429, código 155 |
| Por IP, en `/account/handoff/redeem`                    | 10 por minuto                                         | 429, código 155 |

Los límites por IP de las rutas de cuenta (`/requestPasswordReset`, `/verificationEmailRequest`,
`/account/resetPassword`, `/account/verifyEmail`, `/account/email`) y del canje de un traspaso
(`/account/handoff/redeem`) no cuentan a nadie en un contador compartido: sin la IP del cliente, o con la de un proxy
que no está en `trustedProxies`, responden 503 (código 1) hasta que el despliegue la da. Con un contador compartido,
un solo cliente agotaría el límite de todos.

Un cliente IPv6 cuenta por su red /64, no por cada dirección: tiene miles de millones para cambiar.

La master key y `Zen-Internal-Token` no tienen límite. Una petición con una API key válida cuenta en el límite de su
key, no en el de su IP; `/login` y `POST /users` cuentan además por IP, para que una `pk_` dentro de una app no
levante la protección contra fuerza bruta.
Las llamadas de las celdas de workerd a Zenith (`Zen-Cells-Grant`, [Celdas](./11-celdas.md#la-vuelta-a-zenith)) tampoco
cuentan en el límite por IP, porque llegan todas desde la misma; sin una credencial válida, sí.

Los contadores usan ventanas fijas de un minuto, así que justo en el cambio de minuto pueden pasar hasta el doble.
Las respuestas no llevan cabeceras `X-RateLimit-*`.

Una IP que manda 20 API keys que no valen en un minuto recibe 429 en cada petición con key hasta que acaba el
minuto, sin que se compruebe ninguna: así un barrido de keys no cuesta trabajo al servidor.

El cuerpo se lee hasta el límite antes de que la ruta lo vea; un `Content-Length` mayor se rechaza sin leerlo.
`maxBodyBytes` en la configuración o `ZENITH_MAX_BODY_BYTES` lo cambian. Las subidas a `POST /files/:filename`
tienen su propio límite (`files.maxBytes`, [Archivos](./06-archivos.md)) y la importación de CSV, 10 MiB.

### Dónde se cuenta

| `rateLimit.store` | Dónde                                  | Por defecto                                   |
| ----------------- | -------------------------------------- | --------------------------------------------- |
| `memory`          | En la memoria de cada proceso          | Fuera del modo producción                     |
| `mongo`           | En la colección `_RateLimit` de la app | En modo producción; lo comparten las réplicas |

```ts title="zen.config.ts"
rateLimit: { store: "mongo" },
```

`ZENITH_RATE_LIMIT_STORE=memory|mongo` manda sobre la configuración. Con `memory` y varias réplicas, el límite real
es el configurado por el número de réplicas. Si MongoDB no responde en un segundo, la petición se cuenta en memoria
y el log lo avisa: un limitador caído no tumba la API.

Con la master key, `GET` y `DELETE /ratelimit/:key` leen y reinician la cuenta del minuto de una clave: `api:<ip>`,
`auth:<ip>`, `keyfail:<ip>` o `key:<id>`.

## Cabeceras de seguridad

Cada respuesta de la API lleva estas cabeceras, salvo las que la ruta ya pone:

| Cabecera                    | Valor                                                                  |
| --------------------------- | ---------------------------------------------------------------------- |
| `X-Content-Type-Options`    | `nosniff`                                                              |
| `Referrer-Policy`           | `no-referrer`                                                          |
| `X-Frame-Options`           | `DENY`                                                                 |
| `Cache-Control`             | `private, no-store`: ninguna caché guarda la respuesta                 |
| `Content-Security-Policy`   | `default-src 'none'; frame-ancestors 'none'; sandbox`                  |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains`, solo en peticiones por `https:` |

Detrás de un proxy que termina TLS, la petición llega como `http:`; cuenta como `https:` si viene de una dirección
de `trustedProxies` con `X-Forwarded-Proto: https`.

La política de contenido hace que un HTML o un SVG que alguien subió no corra con el origen de la API. `/swagger`
pone la suya, que deja cargar Swagger UI. Si TLS termina en un proxy que ya pone HSTS, `hsts: false` o
`ZENITH_HSTS=off` lo quitan aquí. Un archivo de `GET /files/:filename` que no es PNG, JPEG, GIF, WebP o AVIF se
sirve además con `Content-Disposition: attachment`.

## CORS

El handler que devuelve `createZenithApp` (el que sirven `zen dev`, `zen compile` y el servidor multi-app) ya responde
a las peticiones previas del navegador y pone CORS en cada respuesta:

| Petición                                 | Respuesta                                                              |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `OPTIONS` a cualquier ruta               | 204 sin cuerpo, antes del pipeline: sin Application ID ni credenciales |
| Cualquier otra, también un error         | Con las mismas cabeceras CORS                                          |
| La subida a WebSocket (101) de LiveQuery | Sin tocar                                                              |

| Cabecera                        | Valor                                                                                                                                                                      |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Access-Control-Allow-Origin`   | `*`                                                                                                                                                                        |
| `Access-Control-Allow-Methods`  | `GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS`                                                                                                                             |
| `Access-Control-Allow-Headers`  | `Content-Type`, `Authorization` y las `Zen-*` y `X-Parse-*` de credenciales, app y cliente                                                                                 |
| `Access-Control-Expose-Headers` | `Zen-Job-Status-Id`, `X-Parse-Job-Status-Id`, `X-Parse-Push-Status-Id`, `Zen-Max-Records`, `Retry-After`, `Location` y las de las subidas por partes (`Tus-*`, `Upload-*`) |

Cada cabecera de Parse (`X-Parse-*`) tiene su nombre propio `Zen-*`, y el servidor acepta las dos: los SDK de Parse
siguen funcionando y el SDK de Zenith manda las dos. Las cabeceras nuevas de Zenith solo existen como `Zen-*`.

Por defecto no hay `Access-Control-Allow-Credentials`: el navegador no manda cookies a la API, y las credenciales van
en cabeceras que una página de otro origen no puede leer ni inventar. Por eso `*` no expone sesiones.

La excepción son los orígenes de `engineAuth.cookieSessions.origins`, que usan la
[sesión por cookie](./04-usuarios-y-sesiones.md#sesión-por-cookie-con-clave-del-navegador). A ellos se les responde
con su propio origen, `Access-Control-Allow-Credentials: true` y `Vary: Origin`. Las cabeceras `Zen-Session-Mode` y
`Zen-Session-Proof` están en la lista de permitidas. Los demás orígenes siguen con `*`.

Una sesión traspasada (handoff) desde una sesión por cookie queda atada a ella: no caduca después y termina cuando
termina la sesión por cookie (cierre de sesión, revocación, cookie reutilizada o caducidad). Así un handle de acceso
corto no se convierte en una sesión larga e independiente.

Fuera de esa lista no hay un ajuste para limitar los orígenes: el `*` está fijo en el pipeline (`corsHeadersFor` y
`createRequestHandler`, en `zenith-backend/src/core/pipeline.ts`). Si quieres aceptar solo tus webs, hazlo en el proxy de delante: que
responda él a `OPTIONS` y sustituya `Access-Control-Allow-Origin` por el origen de la petición cuando está en tu lista
(con `Vary: Origin`), y lo quite cuando no.

## Webhooks que recibes

Un servicio que te avisa (GitHub, Gitea, Shopify) no tiene credencial de Zenith: firma el cuerpo con un secreto
compartido. Tu ruta lo comprueba sobre `req.rawBody`, el cuerpo tal como llegó, con `Zen.Crypto.verifyHmac`, que
compara en tiempo constante y falla cerrado ([Cloud Code](./07-cloud-code.md#firmas-de-otros-servicios-zencrypto)).

Una firma no impide repetir una entrega capturada. Si el servicio firma el id de entrega o una marca de tiempo
(Standard Webhooks, Stripe, Slack), `Zen.Crypto.withinTolerance(marca)` rechaza la marca fuera de 5 minutos y
`Zen.Crypto.onceDelivery(integración, id, fn)` acepta cada id una vez. Un id sin firmar (`X-GitHub-Delivery`) solo
evita repetir el trabajo en los reintentos del servicio: no frena un reenvío
([Entregas repetidas y reenvíos](./20-micro-apps.md#entregas-repetidas-y-reenvíos)).

Si el webhook es de un cliente de una micro-app, declara la ruta como entrante (`app` y `tenantFrom`): el cliente
sale de la integración cuyo secreto firma el cuerpo, nunca de una cabecera, y la licencia y las cuotas de ese
cliente se aplican antes del `handler`. En esa ruta se ignoran la sesión, las API keys, la master key y
`Zen-Tenant-Id` del que llama, y su cuerpo no se reescribe como una petición del SDK de JavaScript de Parse
([Webhooks de una micro-app](./20-micro-apps.md#webhooks-de-una-micro-app)).

## Peticiones salientes

Todo lo que sale del motor hacia una URL que no controla pasa por la misma política (`safeFetch` y
`outboundRequest`, en `zenith-backend/src/security/outbound-http.ts`): los webhooks, los hooks de Cloud Code, la
acción `send_webhook` de las automatizaciones y `Zen.Cloud.httpRequest`.

| Regla           | Qué hace                                                                                                                                                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Esquema         | Solo `https:`. Sin usuario ni contraseña en la URL                                                                                                                                                                                                                                                      |
| Destino         | Se resuelve el nombre, dentro del plazo de la petición, y todas sus direcciones tienen que ser públicas: ni loopback, ni redes privadas, ni link-local, ni `0.0.0.0`, ni IPv4 dentro de IPv6, escritas como sea (decimal, hexadecimal)                                                                  |
| Metadatos       | `169.254.169.254`, `169.254.170.2`, `169.254.170.23`, `100.100.100.200`, `fd00:ec2::254` y `fd20:ce::254` no se alcanzan nunca, ni en desarrollo ni desde la lista de `ZENITH_EGRESS_ALLOW_HOSTS`                                                                                                       |
| Redirecciones   | Los webhooks y hooks no las siguen. `httpRequest`, solo con `followRedirects`: hasta 10, cada salto comprobado como el primero, nunca de `https:` a `http:`, sin reenviar el cuerpo a otro origen y, a otro origen, solo `Accept`, `Accept-Language`, `Content-Language`, `User-Agent` y `Content-Type` |
| Tiempo y tamaño | `httpRequest`: 10 s y 10 MiB de respuesta por defecto (60 s y 50 MiB como mucho)                                                                                                                                                                                                                        |
| Errores         | El mensaje no dice a qué dirección resolvió el nombre; el log del servidor sí                                                                                                                                                                                                                           |

Para que `httpRequest` llegue a un servicio interno, nómbralo en `ZENITH_EGRESS_ALLOW_HOSTS`: un origen exacto
(`http://127.0.0.1:1409`) abre ese esquema, host y puerto; un host o un CIDR abren direcciones privadas solo por
`https:`, nunca link-local (`169.254.0.0/16`, `fe80::/10`). Un CIDR más ancho que /8 (IPv4) o /32 (IPv6) se ignora con
un aviso, y vale para una IP escrita en la URL o para un nombre cuyas direcciones caen todas en él ([Cloud Code](./07-cloud-code.md#servicios-internos)). En desarrollo,
`ZENITH_EGRESS_ALLOW_HTTP=1` y `ZENITH_EGRESS_ALLOW_PRIVATE=1` lo relajan más; en producción el segundo se ignora.
Los webhooks y los hooks tienen su propia lista, `ZENITH_WEBHOOKS_ALLOW_HOSTS`, con las mismas reglas y válida en
producción; `ZENITH_WEBHOOKS_ALLOW_PRIVATE=1` los relaja en desarrollo y en producción se ignora.

Con un destino privado permitido, un nombre que el DNS no resuelve se trata distinto según quién lo pide. Los
destinos que configura el operador (Prometheus, Loki, webhooks y hooks con un destino privado permitido) lo dejan
resolver a `fetch`: puede estar solo en `/etc/hosts` (`extra_hosts` de Docker, `hostAliases` de Kubernetes), que
`Deno.resolveDns` no lee, y un fallo pasajero del DNS no debe impedir el arranque. `Zen.Cloud.httpRequest` lo
rechaza. En los dos casos, una IP de metadatos o un nombre que el DNS resuelve a una no pasan.

Queda un riesgo: entre comprobar las direcciones y conectar, el DNS puede cambiar (DNS rebinding con un TTL de cero).
Para cerrarlo, saca el tráfico por un proxy de salida que filtre los destinos, en una red aislada.

## Cifrar los datos de cada cliente con Vault

Con `VAULT_ADDR`, `Zen.Plugins.Vault` habla con Transit de Vault: Zenith cifra y descifra sin ver nunca la clave.
Con una clave derivada (`derived: true`), Vault saca una clave distinta por contexto, y `forTenant` pone como contexto
`tenant:<id>` del cliente: lo cifrado para un cliente no se descifra con el contexto de otro.

- `forTenant` solo acepta claves derivadas: con una clave normal Vault no separa nada y un cliente descifraría lo de
  otro. La primera operación lee la clave y, si no es derivada, lanza un error sin cifrar nada.
- `transitCreateKey` lee la clave después de crearla: si ya existía con otro tipo, sin derivar (o derivada cuando no
  se pidió) o exportable, lanza un error en vez de darla por buena.
- En una petición, `forTenant` trabaja con el cliente de la petición; nombrar otro lanza un error, para que una
  función no cifre ni descifre con la clave de un cliente que le pasan en los parámetros. Un job o una tarea
  programada nombra el suyo: `forTenant("support-secrets", "acme")`. El `tenantFrom` de una ruta entrante, que es
  el código que decide el cliente, lo nombra con el permiso que recibe en `ctx.tenantGrant`:
  `forTenant("support-secrets", it.tenantId, { grant: ctx.tenantGrant })`. El permiso no está en el contexto de la
  petición: las funciones, los triggers y los temporizadores que `tenantFrom` lanza no lo heredan, y deja de valer
  (también para el cliente de Transit que se obtuvo con él) cuando `tenantFrom` devuelve. Fuera de todo eso (un
  script, el arranque), nombrarlo exige `{ system: true }`: `forTenant("support-secrets", "acme", { system: true })`.
- Que una clave es derivada se recuerda un minuto; pasado ese tiempo se vuelve a leer.

```ts title="cloud/main.ts"
const vault = Zen.Plugins.Vault!;
await vault.transitCreateKey("support-secrets", { derived: true }); // una vez; si existe, no cambia

Zen.Cloud.define("support_save_token", async (req) => {
  const t = vault.forTenant("support-secrets"); // el cliente de la petición; sin cliente, lanza
  const ciphertext = await t.encrypt(String(req.params.token)); // vault:v1:…
  // …guarda ciphertext; más tarde: await t.decrypt(ciphertext)
}, { requireUser: true });
```

| Llamada                                                            | Qué hace                                                                                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `transitCreateKey(nombre, { derived?, type?, autoRotatePeriod? })` | Crea la clave (`aes256-gcm96` por defecto), nunca exportable                                                              |
| `transitRotateKey(nombre)`                                         | Versión nueva: cifra con ella y las anteriores siguen descifrando                                                         |
| `transitRewrap(nombre, cifrado, { context })`                      | Pasa un cifrado a la última versión sin sacar el texto de Vault                                                           |
| `transitEncrypt` / `transitDecrypt` / `transitDecryptBytes`        | Con `{ context }` en una clave derivada; el texto va como UTF-8 (lo cifrado como Latin-1 hasta la 0.3.8 se sigue leyendo) |
| `transitDataKey(nombre, { context, bits?, wrappedOnly? })`         | Una clave de datos para cifrar en local: `plaintext` y su `ciphertext` envuelto                                           |
| `transitKeyInfo(nombre)`                                           | Tipo, si es derivada y sus versiones; nunca el material                                                                   |
| `forTenant(nombre, tenantId?, { system? })`                        | Todo lo anterior atado a `tenant:<id>`: el cliente de la petición, o el que nombra un job o un `tenantFrom`               |

El token de Vault necesita solo las rutas de su clave (`transit/encrypt/support-secrets`,
`transit/decrypt/support-secrets` y las que uses), no `transit/*`. `VaultClient` se exporta del paquete para tiparlo
o usarlo fuera del motor.

## Campos sensibles cifrados

Con la pieza `fieldEncryption`, los campos que el esquema marca `sensitive: true` se guardan cifrados en la base de
datos, con una clave de datos por tenant envuelta por un keyring y el engine-vault de syncbin, sin que cambie lo que
ven tu app ni los SDK de Parse. Un campo `searchable` admite consultas de igualdad por su índice ciego. Todo, con la
migración de un campo que ya tiene datos y la rotación de claves, está en
[Cifrado de campos](./22-cifrado-de-campos.md). Es distinto de `Zen.Plugins.Vault` (arriba): aquel cifra lo que tu
código le pasa; este, lo que el esquema dice.

## Errores

| Respuesta | Cuándo                                                                                    |
| --------- | ----------------------------------------------------------------------------------------- |
| 401       | Falta la credencial, o no vale: caducada, revocada, fuera de su lista de IP o mal firmada |
| 403       | La credencial vale pero no alcanza: sin el scope, una `pk_` que escribe, el CLP lo impide |
| 403 (210) | La sesión no pasó el segundo factor y `engineAuth.mfa` se lo exige a su usuario           |
| 404       | El objeto no existe o su ACL no te deja verlo                                             |
| 413       | El cuerpo de la petición pasa de `maxBodyBytes`                                           |
| 429       | Pasaste un límite de peticiones                                                           |

El código de cada caso está en [Errores](./18-errores.md).

## Relacionado

- [Usuarios y sesiones](./04-usuarios-y-sesiones.md): también el traspaso de sesión entre webs de distinto origen.
- [Acceso por pieza](../development/11-acceso-por-pieza.md): qué abre a los usuarios cada pieza del motor.
- [ADR-013](../investigations/adr/13-composition-and-access.md), [ADR-015](../investigations/adr/15-api-key-access-policy.md)
  y [ADR-016](../investigations/adr/16-shared-crypto-and-single-api-keys.md): las decisiones.
- Código: `zenith-backend/src/traits/rest/crud.guard.ts` y `zenith-backend/src/security/api-keys/`.
