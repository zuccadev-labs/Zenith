---
description: "Vender varias apps a varios clientes desde un solo Zenith: clientes, licencias, consumo, MCP para agentes, almacenes externos y embeddings."
tipo: guia
---

# Micro-apps: un Zenith, muchos productos y clientes

Con un solo servidor Zenith puedes vender varias apps (una memoria para agentes, un CRM, una tienda) a muchos
clientes. Cada app es una **micro-app** que se vende con licencia, y ninguna necesita su propio backend: las claves,
los clientes, las cuotas, el consumo para facturar y el acceso de los agentes los pone Zenith.

Todo esto son piezas que vienen apagadas. Un proyecto que no vende micro-apps no carga nada de lo que sigue.

| Pieza            | Para qué                                                                    |
| ---------------- | --------------------------------------------------------------------------- |
| `multiTenant`    | Saber de qué cliente es cada petición, y que cada cliente gestione sus keys |
| `licenses`       | Decidir qué micro-apps puede usar cada cliente, con qué plan y hasta cuándo |
| `metering`       | Contar cada petición, aplicar las cuotas y sacar el CSV para facturar       |
| `mcp`            | Que un agente use tus funciones de Cloud Code como herramientas             |
| `externalStores` | Que una micro-app guarde sus datos en su propia base (SurrealDB)            |
| `vectordb`       | Embeddings de cualquier servidor compatible con OpenAI, como TEI            |

```ts
// zen.config.ts
export default defineConfig({
  appId: "ecosistema",
  publicServerURL: "https://api.example.com",
  features: {
    multiTenant: true,
    licenses: true,
    metering: true,
    mcp: true,
    externalStores: true,
    vectordb: true,
  },
  mcp: { allowedOrigins: [] },
  stores: { memory: { kind: "surrealdb", url: "http://surrealdb:8000", namespace: "memory" } },
});
```

## 1. Clientes

Un cliente (_tenant_) es una empresa que te compra algo. Lo das de alta con la master key:

```bash
zen tenants create --id acme --name "Acme SA"
```

Cada petición pertenece a un cliente, y Zenith lo decide sin fiarse de lo que diga la petición:

- **Una API key de un cliente** solo habla por ese cliente. Si la petición trae `Zen-Tenant-Id` con otro, recibe
  403.
- **Un usuario con sesión** elige cliente con la cabecera `Zen-Tenant-Id`, y Zenith comprueba que es miembro
  (`zen tenants member --id acme --user <userId>`). Su rol en ese cliente llega a Cloud Code en
  `req.principal.tenantRole` (`member` si no se dio otro), sin consultar `_TenantMember` con la master key. El SDK de
  cliente la envía con `Zenith.initialize({ …, tenantId })` o `Zenith.setTenant("acme")`.
- **Un token del proveedor de identidad del cliente** (Keycloak, Entra ID, Auth0, Okta…) vale en las rutas
  `/t/<cliente>/…`. Ver [Agentes por MCP](#4-agentes-por-mcp).
- **Con la master key**, la cabecera dice el cliente.

Un cliente suspendido (`zen tenants suspend --id acme`) recibe 403 en todas sus peticiones.

Zenith guarda un solo rol por miembro y cliente. Los roles propios de una micro-app (quién aprueba, quién solo lee)
los guarda la micro-app; puede partir de `tenantRole`, por ejemplo para que un `admin` del cliente gestione los
suyos. Desde Cloud Code, `Zen.Tenants.memberRole(tenantId, userId)` y `Zen.Tenants.members(tenantId, { role })`
leen los roles y los miembros de cualquier cliente ([Cloud Code](./07-cloud-code.md#claves-licencias-y-consumo-de-los-clientes)).

### Los roles con el nombre de cada micro-app

Si una micro-app llama a los roles a su manera, declara cómo se traducen con `tenantRoles`:

```ts
Zen.Apps.define({
  id: "crm",
  functions: "crm_",
  plans: { pro: {} },
  tenantRoles: { owner: "org_admin", manager: "org_admin", member: "member" },
});
```

En una petición de esa micro-app (una de sus funciones o rutas), `req.principal.tenantRole` llega traducido:
un `owner` del cliente es `org_admin`. El rol guardado sigue en `req.principal.tenantRoleRaw`. Un rol que no está en
la lista pasa sin cambios, y fuera de la micro-app el rol llega tal cual. La traducción la hace la puerta de
licencias, que es la que sabe de qué micro-app es cada petición, después de la de clientes: sin la pieza `licenses`
no se traduce nada. `Zen.Tenants` devuelve siempre el rol guardado.

### Actuar como operador en un cliente

Tú, como operador, a veces necesitas ver lo que ve un cliente para darle soporte. Un usuario con el rol
`superadmin` puede actuar en un cliente del que no es miembro, pero solo si lo pide en cada petición:

```bash
curl -X POST https://api.example.com/functions/crm_list -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESION" -H "Zen-Tenant-Id: acme" -H "Zen-Act-As-Operator: 1" -d '{}'
```

- **Sin `Zen-Act-As-Operator: 1`, nada cambia:** quien no es miembro recibe 403.
- **El rol sale de `_Role`**, resuelto en ese momento, nunca de los grupos del proveedor de identidad ni de lo que
  diga el token. Un usuario sin `superadmin` recibe el mismo 403 que un desconocido.
- **Solo con sesión.** Una petición con API key no puede actuar como operador.
- **Cloud Code lo sabe:** `req.principal.operator` es `true` y no hay `tenantRole`. Una función que exige un rol del
  cliente rechaza al operador salvo que lo permita a propósito.
- **Las licencias no se saltan:** el operador ve lo que el cliente puede usar. Sin licencia de una micro-app recibe
  el mismo `license required` que el cliente, y un cliente suspendido sigue cerrado.
- **Solo en clientes elegidos por cabecera.** Las rutas del propio cliente (`/t/<cliente>/…`: sus keys, sus
  licencias, su MCP) son para las credenciales del cliente; el operador recibe 403.
- **Se mide aparte:** su consumo queda con el sujeto `operator:<userId>`, se ve en `bySubject` y en
  `totals.operator`, pero no entra en `billable` (en el CSV su columna `billable` es 0) ni gasta la cuota del
  cliente. Tiene su propio límite: 120 peticiones por minuto (429, código 155).
- **Todo queda en el log:** cada petición, aceptada o no, deja una línea `tenant.act_as_operator`
  (`event.dataset: zenith.tenant`) con el usuario, el cliente, la ruta y, si la hay, la función.

### Las keys de un cliente

La primera key la creas tú, con el scope `tenant:admin`:

```bash
zen api-keys create --name "Admin de Acme" --tenant acme --scopes "tenant:admin,functions:invoke,analytics:read"
```

Con esa key, el cliente gestiona las suyas sin pasar por ti:

| Ruta                          | Qué hace                                             |
| ----------------------------- | ---------------------------------------------------- |
| `GET /t/acme/keys`            | Lista sus keys, nunca el secreto                     |
| `POST /t/acme/keys`           | Crea una (`name`, `scopes`, `metadata`, `expiresIn`) |
| `DELETE /t/acme/keys/<keyId>` | La revoca al momento                                 |

Las reglas protegen al cliente de sí mismo:

- Una key nueva nunca tiene más scopes que la que la crea, y nunca `*`, `keys:*` ni `keys:manage`.
- Una key puede quedarse en las funciones de una micro-app: `functions:invoke:inv_*` solo llama a las que empiezan
  por `inv_`, también por MCP ([Scopes](./05-seguridad.md#scopes)).
- El número de keys activas tiene el tope `maxKeys` de sus licencias.
- La última key con `tenant:admin` no se puede revocar (409), para que nadie se quede fuera.
- Cada micro-app puede vetar una key con su `keyPolicy`; por ejemplo, para que nadie se dé más permisos.

### Los miembros de un cliente

Con la misma key con `tenant:admin`, el cliente gestiona quién es de los suyos. Nunca añade a un usuario por su
cuenta: lo invita por su email, y el usuario decide.

| Ruta                                        | Qué hace                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /t/acme/members`                       | Lista sus miembros: `userId` y `role`; `username` y `email` de quien aceptó |
| `POST /t/acme/members`                      | Invita a un `email` con un `role` (`member`): 202 con `invitationId`        |
| `GET /t/acme/invitations`                   | Lista las invitaciones pendientes                                           |
| `DELETE /t/acme/invitations/<invitationId>` | Revoca una invitación                                                       |
| `PUT /t/acme/members/<userId>`              | Le cambia el `role`                                                         |
| `DELETE /t/acme/members/<userId>`           | Lo quita; sus conexiones de LiveQuery en `acme` se cierran al momento       |

El usuario invitado, con su propia sesión (una API key no sirve):

| Ruta                                                  | Qué hace                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------- |
| `GET /zen/tenant-invitations`                         | Sus invitaciones pendientes, con `tenantId` y `tenantName` |
| `POST /zen/tenant-invitations/<invitationId>/accept`  | Entra en el cliente con el `role` de la invitación         |
| `POST /zen/tenant-invitations/<invitationId>/decline` | La rechaza                                                 |

- **La misma respuesta siempre.** `POST /t/acme/members` responde 202 tanto si hay una cuenta con ese email como si
  no, y tanto si ya es miembro como si no: el cliente no averigua quién tiene cuenta en el servidor.
- **Solo con el email verificado.** La invitación se acepta con una sesión cuyo email es el invitado y tiene
  `emailVerified: true`; si no, `GET /zen/tenant-invitations` devuelve `{ results: [], emailVerified: false }` y
  aceptar responde 403. La invitación de otro responde 404.
- **Caducan a los 7 días**, sirven una sola vez (dos aceptaciones a la vez: una entra, la otra recibe 404) y dejan de
  valer si se revoca la key que la mandó o el cliente está suspendido. Una invitación nueva al mismo email sustituye
  a la pendiente.
- **Topes por cliente:** 100 invitaciones pendientes y 30 por hora en cada réplica; pasado el tope, 429 (código
  155).
- **Lo que ve el cliente de sus miembros:** `username` y `email` solo de quienes entraron aceptando una invitación.
  De los demás, `userId` y `role`.
- **La master key** sigue pudiendo añadir a un usuario directamente con `POST /t/acme/members` y `userId` (para las
  herramientas del operador). Una key del cliente que manda `userId` recibe 400.
- Solo ve y toca las filas de su cliente: un miembro de otro responde 404, y una key de otro cliente, 403. El rol
  lleva letras, dígitos, `-` y `_`.
- Si una micro-app declara `ownerRoles` (`Zen.Apps.define({ id: "crm", ownerRoles: ["owner"] })`), el último miembro
  con uno de esos roles no se puede quitar ni bajar de rol (409), para que el cliente no se quede sin dueño. Se
  comprueba otra vez después de escribir: si dos administradores lo intentan a la vez, se deshace (409) y el cliente
  conserva un dueño.
- **Auditoría** (`event.dataset: zenith.tenant`): cada lectura, cambio y rechazo deja una línea con la key, el
  cliente y el usuario: `tenant.member.list`, `tenant.member.invite` (con `zenith.role`),
  `tenant.member.invitations`, `tenant.member.revoke_invitation`, `tenant.member.add`, `tenant.member.role` (con
  `zenith.role.from` y `zenith.role.to`), `tenant.member.remove` (con `zenith.role`), y del usuario
  `tenant.invitation.accept` y `tenant.invitation.decline`. El email nunca aparece: solo su SHA-256
  (`zenith.email_sha256`), también en las invitaciones rechazadas.

:::note
Las rutas del usuario no llevan `Zen-Tenant-Id`: con esa cabecera, la compuerta del cliente comprobaría que ya es
miembro y respondería 403. El SDK la manda si llamaste a `Zenith.setTenant`; usa `setTenant(null)` antes de aceptar.
:::

`metadata` es tuyo y de tus micro-apps. Zenith no lo interpreta, y Cloud Code lo recibe en `request.principal`.
Conviene agruparlo por micro-app (`{ "memory": { "mode": "agent" } }`) para que una key pueda llevar datos de
varias.

Desde Cloud Code, `Zen.Keys` hace lo mismo con las mismas reglas, para un panel propio que gestiona las keys de sus
usuarios. Actúa como el servidor: antes de llamarlo, tu función decide si quien llama puede (por ejemplo, con
`request.principal.tenantRole`). Un rechazo llega como `Zen.Error` con el código de la ruta.

```ts
const { key, record } = await Zen.Keys.create("acme", {
  name: "bot de soporte",
  scopes: ["functions:invoke"],
  metadata: { memory: { mode: "agent" } },
  expiresIn: "90d",
}); // `key` es el secreto: se devuelve una sola vez y nunca se registra
const keys = await Zen.Keys.list("acme"); // sin hash ni secreto
await Zen.Keys.revoke("acme", record.id);
```

### Los datos de un cliente

Para que todos los miembros de un cliente lean un objeto, y nadie de fuera, dale la entrada `tenant:<id>` en su ACL y
el campo `tenantId`:

```ts
await Zen.DB.insert("Plan", { tenantId: "acme", title: "Q1", ACL: { "tenant:acme": { read: true, write: true } } });
```

- La entrada la tienen los miembros que actúan en ese cliente y sus keys
  ([Seguridad](./05-seguridad.md#los-miembros-de-un-cliente-tenantid)); vale también en el CLP de una clase.
- Declara la clase como del cliente con `Zen.Cloud.defineSchema("Plan", {…}, { tenantScoped: true })`. Entonces una
  escritura desde la petición de un cliente lleva su `tenantId` aunque no lo mande, y no puede nombrar otro ni
  quitarlo (119), por `/classes` y por `Zen.DB`. La master key, `useMasterKey` y el código fuera de una petición (un
  job) escriben cualquiera.
- En LiveQuery, un objeto de una clase así solo llega a las conexiones de su cliente, y al quitar a un miembro sus
  conexiones se cierran ([LiveQuery](./08-livequery.md#clientes)). En las demás clases, `tenantId` es un campo más y
  solo filtra el ACL.
- Las micro-apps se avisan entre ellas con `Zen.Events`, en el mismo cliente, y a un usuario con
  `Zen.Notifications` ([Cloud Code](./07-cloud-code.md#eventos-entre-micro-apps-zenevents)).

## 2. Licencias

Una micro-app se declara una vez en Cloud Code: qué funciones y rutas son suyas y qué planes tiene.

```ts
Zen.Apps.define({
  id: "memory",
  name: "Memoria para agentes",
  functions: "memory_", // o una lista con los nombres exactos
  plans: {
    starter: { requestsPerMonth: 100_000, requestsPerMinute: 300, maxKeys: 10, maxRecords: 50_000 },
    pro: { requestsPerMonth: 2_000_000, requestsPerMinute: 3_000, maxKeys: 100 },
  },
  keyPolicy: (creator, requested) =>
    requested.metadata.memory?.admin ? "Solo el operador crea keys de administración." : undefined,
});
```

Después das licencias a tus clientes:

```bash
zen licenses grant --tenant acme --app memory --plan starter --expires 2027-12-01
zen licenses grant --tenant globex --app memory --plan pro --limits '{"maxRecords":500000}'
zen licenses set --id <licenseId> --status suspended
```

Antes de cada función o ruta de una micro-app, Zenith comprueba que el cliente tiene una licencia activa y en
vigor. Si no la tiene, responde 403 con el código 119 y el texto `license required: memory`. Un cambio de licencia
tarda como mucho 30 segundos en aplicarse.

Tu función recibe la licencia ya resuelta, con el plan y lo que cambia en ella:

```ts
Zen.Cloud.define("memory_store", async (req) => {
  const { maxRecords } = req.license.limits; // 50_000 del plan, o el de la licencia si lo cambia
  if (await contar(req.tenantId) >= maxRecords) throw new Zen.Error(119, "Has llegado al límite de memorias.");
  // …
}, { requireUser: true });
```

`requestsPerMonth` y `requestsPerMinute` los aplica Zenith con la pieza `metering`. El resto de límites
(`maxRecords`, `maxBytes`…) los aplica cada micro-app, porque solo ella sabe medirlos.

Fuera de una petición de la micro-app (un panel, un job), `Zen.Apps.license(tenantId, app)` da la licencia en vigor
de un cliente como la ve `request.license` (`{ app, plan, status, limits, expiresAt? }`), o `null` si no tiene. Usa
la misma caché de 30 s que la puerta.

## 3. Consumo y facturación

`metering` cuenta cada petición que llega a una ruta, sea de un usuario, de una API key o de un token OAuth. Las
peticiones con la master key no cuentan. Cada contador separa:

- el cliente y la micro-app;
- quién llama: `user:<id>`, `key:<id>` u `oauth:<sub>`;
- la operación: `fn:memory_search`, o el método y la ruta (`GET /classes/:className`);
- el día, en UTC;
- el resultado: `ok`, `error` o `denied`. Es `denied` un 401, un 403, un 429 o una función que lanza el código 119,
  101 o 209.

Se factura `ok` + `error`. Al pasar la cuota del mes o del minuto, la respuesta es 429 con el código 155 y
`Retry-After`.

```bash
zen licenses usage --month 2026-12 --tenant acme   # resumen
zen licenses usage --month 2026-12 --csv > diciembre.csv
```

Un cliente ve su propio consumo con una key suya con scope `analytics:read`: `GET /metering/usage?month=2026-12`.
Solo ve el suyo, aunque pida otro.

Desde Cloud Code, `Zen.Metering.usage("2026-12", { tenantId: "acme" })` da lo mismo que esa ruta con la master
key: totales (`billable` = `ok` + `error`, sin lo del operador, que va en `operator`) y desgloses por cliente, micro-app, sujeto, operación y día. Sin
`tenantId`, todos los clientes. Quién puede ver el consumo de quién lo decide tu función.

## 4. Agentes por MCP

Con `mcp` encendida, una función de Cloud Code que lo declare es una herramienta para cualquier cliente MCP:
Claude, un IDE o tu propio agente.

```ts
Zen.Cloud.define("memory_search", buscar, {
  requireUser: true,
  mcp: {
    description: "Busca en la memoria del agente por significado.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    annotations: { readOnlyHint: true },
  },
});
```

El agente solo necesita la URL y una key con `functions:invoke`:

```bash
claude mcp add --transport http memoria https://api.example.com/mcp --header "Authorization: Bearer sk_live_…"
```

- **Qué ve el agente:** `tools/list` muestra solo las herramientas que puede usar: las que permite el acceso de la
  función y las de las micro-apps con licencia de su cliente. Una función sin `mcp` nunca es herramienta, y una
  solo de master no existe para nadie más.
- **Si no puede:** un rechazo no rompe al agente. Vuelve como resultado con `isError: true` y el texto
  `forbidden: …`, para que lo entienda y siga trabajando.
- **Qué se cobra:** cada llamada se mide como `fn:<nombre>`, con las mismas cuotas que `POST /functions`.
- **Navegadores:** si la petición trae `Origin`, tiene que estar en `mcp.allowedOrigins`.
- **Sin cabecera de app:** los clientes MCP solo mandan `Authorization`. Las rutas MCP y su documento RFC 9728 no
  piden `X-Parse-Application-Id`, y en cualquier ruta una API key ya dice de qué app es.

### Que cada empleado entre con su usuario

Para clientes que quieren entrar con su proveedor de identidad en lugar de una key:

```bash
zen tenants oauth --id acme --issuer https://login.acme.com/realms/acme --scopes memory \
  --teams-claim groups --roles-claim realm_access.roles
```

La URL MCP de ese cliente es `https://api.example.com/t/acme/mcp`. Sin token responde 401 y dice dónde iniciar
sesión (`resource_metadata`, RFC 9728). Zenith comprueba la firma con las claves que publica el proveedor, el
emisor, la audiencia (por defecto, esa URL), la caducidad y los scopes.

Tu función recibe al empleado en `req.principal`:

```ts
{ kind: "oauth", tenantId: "acme", sub: "ana", groups: ["marketing"], roles: ["analyst"], scopes: [...], claims }
```

Un token nunca da acceso master ni administra keys.

## 5. Datos fuera de Zenith

Si una micro-app guarda sus datos en otra base, `externalStores` le da un cliente ya autenticado. Las credenciales
salen del entorno, nunca de `zen.config.ts`, y deben ser de un usuario de mínimo privilegio, nunca root:

```bash
ZENITH_STORE_MEMORY_USER=memory_svc
ZENITH_STORE_MEMORY_PASS=…
```

```ts
const store = Zen.Stores.get("memory");
const db = `t_${req.tenantId.replaceAll("-", "_")}`;
await store.query(`DEFINE DATABASE IF NOT EXISTS ${db}`); // sin { db }: nivel de namespace
const rows = await store.query("SELECT * FROM memory WHERE owner = $o", { o: id }, { db });
```

`Zen.Stores.get` vale también al cargar Cloud Code, antes de que arranque el motor: el cliente se busca en su
primera consulta. Cada consulta lleva su base en la propia petición, así que dos clientes consultados a la vez nunca comparten base.
Si falta una credencial o el servidor la rechaza, Zenith no arranca. Por ahora el único tipo es `surrealdb`.

## 6. Embeddings

`vectordb` acepta cualquier servidor con la API de embeddings de OpenAI: OpenAI, vLLM o Hugging Face Text Embeddings
Inference en tu propia máquina, para que el texto de tus clientes no salga de ella.

```bash
ZENITH_EMBEDDINGS_URL=http://tei:80
ZENITH_EMBEDDINGS_MODEL=BAAI/bge-m3
# ZENITH_EMBEDDINGS_API_KEY=…   si el servidor la pide
```

O `vectordb.embedder: { baseURL, model }` en `zen.config.ts`. Desde Cloud Code y otras piezas,
`vectordb.embed(texto)` devuelve el vector.

## 7. El panel de administración

Las rutas de clientes, licencias y consumo son de la master key, que en producción no cruza la red. Para gestionarlas
desde un panel web, enciende la pieza `admin` y nombra administradores con un rol:

```ts
// zen.config.ts
features: { multiTenant: true, licenses: true, metering: true, admin: true },
admin: { role: "superadmin", allowedIps: ["203.0.113.0/24"] }, // allowedIps es opcional
```

Un usuario con sesión que tiene el permiso de cada ruta llama a `/admin/…` con su token, como cualquier otra petición del SDK:

| Ruta                                                            | Lo que hace                                                                                  |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET`, `POST /admin/tenants`                                    | Lista y crea clientes                                                                        |
| `GET`, `PUT /admin/tenants/<id>`                                | Lee, cambia o suspende un cliente                                                            |
| `GET`, `POST /admin/tenants/<id>/members`                       | Lista (con username y email) y añade                                                         |
| `DELETE /admin/tenants/<id>/members/<userId>`                   | Lo quita                                                                                     |
| `GET /admin/licenses/apps`                                      | Las micro-apps y sus planes                                                                  |
| `GET`, `POST /admin/licenses`, `PUT /admin/licenses/<id>`       | Lista, da, cambia, suspende o revoca                                                         |
| `GET /admin/usage`, `GET /admin/usage.csv`                      | Consumo por cliente y micro-app                                                              |
| `GET /admin/users`, `GET /admin/users/<id>`                     | Busca y lee usuarios, sin credenciales                                                       |
| `GET /admin/me`                                                 | Mis roles y permisos efectivos (cualquier sesión)                                            |
| `GET`, `POST /admin/roles`, `PUT`, `DELETE /admin/roles/<rol>`  | Roles con sus permisos: ver, crear, editar y borrar                                          |
| `POST`, `DELETE /admin/roles/<rol>/users[/<userId>]`            | Dar o quitar un rol a un usuario                                                             |
| `GET`, `POST`, `PUT /admin/apps`, `/admin/apps/releases[/<id>]` | [Catálogo de apps](./21-catalogo-y-equipos.md#desde-el-panel-de-administración)              |
| `GET /admin/devices`, `POST /admin/devices/<id>/update`         | [Equipos](./21-catalogo-y-equipos.md#desde-el-panel-de-administración) de todos los usuarios |

Cada ruta acepta lo mismo que su original de master ([Clientes](../referencia/56-clientes.md),
[Licencias](../referencia/57-licencias.md), [Consumo](../referencia/58-consumo.md)). Una API key no entra, aunque
tenga scope `*`, y cada llamada queda en el log con `event.dataset: zenith.admin`. Esquemas, API keys, Cloud Code y
configuración siguen siendo solo de la master key.

Cada ruta pide un permiso ([Roles y permisos](./05-seguridad.md#roles-y-permisos)): `tenants:read` o
`tenants:manage`, `licenses:read` o `licenses:manage`, `usage:read`, `users:read`, `roles:read` o `roles:manage`, `apps:read` o `apps:publish`, `devices:read` o `devices:manage`. Desde
`/admin/roles` se crean roles propios y se dan a los usuarios, solo con permisos que uno tiene. `superadmin` nunca: lo
da la master key.

El rol se da con la master key, en la máquina del servidor: crea el rol `superadmin` en `_Role` con el usuario en su
relación `users`. Por qué así: [ADR-023](../investigations/adr/23-admin-role-over-the-network.md).

## 8. Varias micro-apps en un Zenith

Una micro-app llama a otra con `Zen.Cloud.run`, sin HTTP: la destino recibe el cliente y el principal de la petición
y exige su propia licencia (119 sin ella). Dentro de una petición no se cambia de cliente, y sin cliente solo un
miembro o `master: true` nombran uno. Un job programado con `tenant: "all"` salta los clientes sin licencia de su
micro-app y tiene que filtrar sus consultas por `req.tenantId`. Los detalles, en
[Cloud Code](./07-cloud-code.md#llamar-a-otra-función-desde-el-servidor).

Cada micro-app vive en su propio repositorio, con su `cloud/main.ts`. Para servirlas juntas, monta un proyecto
anfitrión que las reúne como miembros de un
[workspace de Deno](https://docs.deno.com/runtime/fundamentals/workspaces/):

```text
zenith-apps/               proyecto anfitrión: zen.config.ts, deno.json, .env
├── apps/inventario/       un repositorio por micro-app (git submodule o clon)
├── apps/vault/
└── apps/soporte/
```

```jsonc
// deno.json del anfitrión
{
  "workspace": ["./apps/inventario", "./apps/vault", "./apps/soporte"],
  "imports": { "@zuccadev-labs/zenith": "jsr:@zuccadev-labs/zenith@^0.3.3" },
  "unstable": ["kv"]
}
```

```ts
// zen.config.ts del anfitrión
export default defineConfig({
  // En este orden: una micro-app que usa al importarse clases o funciones de otra va detrás de ella.
  cloudCodePath: [
    "./apps/inventario/cloud/main.ts",
    "./apps/vault/cloud/main.ts",
    "./apps/soporte/cloud/main.ts",
  ],
  // …
});
```

- **Import map.** Cada micro-app conserva el suyo en su `deno.json`: el workspace resuelve sus dependencias por
  separado y un solo `deno.lock` las fija. Las opciones de ejecución (`unstable`, `minimumDependencyAge`) van en el
  `deno.json` del anfitrión, que es el que usan `zen dev` y `zen compile`.
- **Avisos de Deno.** Si el `deno.json` de una micro-app lleva `minimumDependencyAge`, `nodeModulesDir` o `unstable`
  (porque también corre sola), Deno avisa al cargar el workspace, una vez por campo y miembro:

  ```text
  Warning "minimumDependencyAge" field can only be specified in the workspace root deno.json file.
      at …/apps/vault/deno.json
  ```

  No es un error: dentro del workspace esos campos se ignoran y valen los del anfitrión. Para quitar el aviso, bórralos
  del miembro y deja que el anfitrión los fije; si la micro-app también se prueba sola, déjalos y acepta el aviso.
- **Versiones de menos de 24 horas.** Con `minimumDependencyAge` en el anfitrión (`"age": "1440"`), Deno no elige una
  versión de `zen` o del motor publicada hace menos de un día. Añade `jsr:@zuccadev-labs/zenith-cli` y
  `jsr:@zuccadev-labs/zenith` a su `exclude`, o instala con `--min-dep-age 0`
  ([El comando zen](./19-cli-zen.md#una-versión-publicada-hace-menos-de-24-horas)).
- **Un solo motor.** Todas deben pedir `@zuccadev-labs/zenith` con rangos compatibles, para que Deno elija una sola
  versión. Si se cargan dos copias del motor, el arranque se detiene con un error que dice cuáles: con dos copias, el
  Cloud Code de una registraría sus funciones en un `Zen` que no sirve peticiones. Para verlo antes, después de
  `zen compile`, `deno info .zenith/manifest.ts | grep -o "@zuccadev-labs/zenith/[0-9.]*" | sort -u` debe mostrar una
  sola versión.
- **Orden de carga.** `zen dev` carga los módulos en el orden de la lista y `zen compile` los enlaza en ese mismo orden.
  Con una lista se enlaza solo el `main.ts` de cada app, no sus pruebas bajo `cloud/`. Con una sola ruta, como hasta
  ahora, se enlaza todo lo que hay bajo `cloud/`.
- **Variables de entorno.** Todas las micro-apps leen el mismo entorno, así que cada una usa su prefijo (`INV_…`,
  `VAULT_…`, `SUPPORT_…`) y todas van en el `.env` del anfitrión o en el gestor de secretos.
- **Nombres.** Las funciones y las clases comparten espacio: cada micro-app usa el prefijo de su app (`inv_`, `vault_`),
  como pide `Zen.Apps.define`.

## Relacionado

- [Piezas](./10-piezas.md), [Seguridad](./05-seguridad.md) y [Cloud Code](./07-cloud-code.md).
- [Facturación con Stripe](./14-facturacion.md), si además cobras con Stripe.
- Rutas: [Clientes](../referencia/56-clientes.md), [Licencias](../referencia/57-licencias.md),
  [Consumo](../referencia/58-consumo.md) y [MCP](../referencia/59-mcp.md).
- Por qué es así: [ADR-022](../investigations/adr/22-micro-apps-on-one-zenith.md).
