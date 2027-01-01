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
export default {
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
};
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

`zen tenants delete --id acme --yes` (`DELETE /tenants/acme`, master) lo borra: revoca sus API keys y quita sus
miembros (sus sockets de LiveQuery se cierran), sus invitaciones y su registro, y deja una línea de auditoría
(`tenant.delete`). Sin `--yes` solo dice qué borraría. Con la pieza `fieldEncryption`, antes destruye sus claves de
datos; si eso falla no borra nada, y su id no se puede volver a usar
([Destruir las claves de un cliente](./22-cifrado-de-campos.md#destruir-las-claves-de-un-cliente)). Sus
objetos de las clases `tenantScoped`, sus archivos y su contenido del CMS se quedan en la base, y la respuesta dice cuántos
(`remaining`).

Con `--erase-data` (`?eraseData=true`) los borra también. Primero suspende al cliente, para que nadie escriba
mientras; si algo falla, se queda suspendido y puedes repetir el comando. Ten en cuenta:

- Solo cubre las clases que tu Cloud Code declara `tenantScoped` en ese momento, las entradas del CMS del cliente y
  [sus archivos](./06-archivos.md#archivos-de-un-cliente).
- No borra los archivos subidos antes de la 0.8.0, que no guardan de qué cliente son, ni las cuentas de sus usuarios,
  que pueden pertenecer a otros clientes ([borrar una cuenta](./04-usuarios-y-sesiones.md)).
- Conserva las licencias y el consumo, que pueden hacer falta para la facturación.
- No ejecuta los triggers `beforeDelete` ni `afterDelete`, ni toca tus copias de seguridad.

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
- El número de keys activas tiene el tope `maxKeys` de sus licencias, y el de personas, `maxMembers`.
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
- **Topes por cliente:** 100 invitaciones pendientes y 30 por hora, contadas en la base de datos (todas las
  réplicas, aunque se revocaran después); pasado el tope, 429 (código 155). Una petición rechazada no gasta cupo.
  Varias invitaciones a la vez pueden pasar el tope por unas pocas: se cuenta antes de escribir.
- **El email se compara tal cual se guarda:** sin espacios alrededor, en NFKC y con las letras ASCII en minúscula. Un
  email con caracteres no ASCII que NFKC cambia (el signo Kelvin, U+212A, que se parece a una `K`; las letras de ancho completo) se rechaza (142),
  tanto al invitar como en el perfil de quien acepta, para que dos direcciones distintas nunca cuenten como una.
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
  `tenant.invitation.accept` y `tenant.invitation.decline`. El email nunca aparece: solo su HMAC-SHA256
  (`zenith.email_hmac`), también en las invitaciones rechazadas. La clave es un secreto propio, que no sale de la
  master key ni de otro secreto y nunca se registra: `ZENITH_AUDIT_HMAC_KEY` si la pones (32 caracteres como mínimo),
  o 32 bytes al azar que la primera réplica guarda en `_AuditKey` (solo la master key la lee). Quien lee los logs
  no puede probar emails sin ella.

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
  ([Seguridad](./05-seguridad.md#los-miembros-de-un-cliente-tenant)); vale también en el CLP de una clase.
- Declara la clase como del cliente con `Zen.Cloud.defineSchema("Plan", {…}, { tenantScoped: true })`, en el código
  (`/schemas` no lo cambia). Entonces la clase queda aislada por cliente, por `/classes`, `/batch`, `Zen.DB` y
  LiveQuery: una petición solo lee, cambia y borra filas de su cliente (las de otro responden 101), un alta lleva su
  `tenantId` aunque no lo mande y no puede nombrar otro ni quitarlo (119), y una petición sin cliente no ve ni escribe
  ninguna. El ACL se aplica encima: dentro del cliente, cada miembro ve lo que su ACL le deja. La master key,
  `useMasterKey` y el código fuera de una petición (un job) leen y escriben cualquiera
  ([Cloud Code](./07-cloud-code.md)).
- **Un job no es una petición del cliente.** Corre como el servidor, y su `tenantId` sale de lo que el código decida.
  Si un job arma el cliente con sus `params` (`Zen.DB.insert("Plan", { tenantId: params.tenantId })`), quien puede
  lanzarlo por HTTP (`POST /jobs/<nombre>` con la master key o una key de la app con `jobs:invoke`) elige el cliente:
  no des esa key a nadie que no deba escribir en todos. La key de un cliente no lanza jobs (403, 119).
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
  routes: ["/memory/"], // prefijos de sus rutas, por segmentos enteros
  plans: {
    starter: { requestsPerMonth: 100_000, requestsPerMinute: 300, maxKeys: 10, maxRecords: 50_000 },
    pro: { requestsPerMonth: 2_000_000, requestsPerMinute: 3_000, maxKeys: 100 },
  },
  // Los límites propios de la app, para que un panel los ofrezca. Los de Zenith (requestsPerMonth,
  // requestsPerMinute, requestsPerSecond, maxKeys, maxMembers) están siempre.
  limitsSchema: { maxRecords: { label: "Recuerdos", description: "Recuerdos guardados del cliente", min: 1 } },
  keyPolicy: (creator, requested) =>
    (requested.metadata.memory as { admin?: boolean } | undefined)?.admin
      ? "Solo el operador crea keys de administración."
      : undefined,
});
```

Una función o una ruta es de una sola micro-app: `Zen.Apps.define` falla si sus `functions` o sus `routes` se solapan
con las de otra. Un prefijo de ruta reclama segmentos enteros: `/mem` no reclama `/memory/…`.

Después das licencias a tus clientes:

```bash
zen licenses grant --tenant acme --app memory --plan starter --expires 2027-12-01
zen licenses grant --tenant globex --app memory --plan pro --limits '{"maxRecords":500000}'
zen licenses set --id <licenseId> --status suspended
```

Un cliente tiene una licencia por micro-app. Dar otra mientras la suya no esté revocada responde 409 (código 137) con
el id de la que tiene: cámbiala con `zen licenses set`, también para alargarla cuando caduca. Una base de una
versión anterior puede tener varias, y con que una esté en vigor el cliente entra. Zenith no las toca al arrancar ni corta a
nadie. Suspender o revocar cualquiera de ellas lo hace con todas; si quieres quedarte con una, revoca y vuelve a poner
esa en `active`. `zen licenses list --tenant acme` las enseña.

Antes de cada función o ruta de una micro-app, Zenith comprueba que el cliente tiene una licencia activa y en
vigor. Si no la tiene, responde 403 con el código 119 y `reason: "license_required"`, que lo distingue de las demás
negativas con ese código. Un cambio de licencia
tarda como mucho 30 segundos en aplicarse.

Tu función recibe la licencia ya resuelta, con el plan y lo que cambia en ella:

```ts
Zen.Cloud.define("memory_store", async (req) => {
  const { maxRecords } = req.license.limits; // 50_000 del plan, o el de la licencia si lo cambia
  if (await contar(req.tenantId) >= maxRecords) throw new Zen.Error(119, "Has llegado al límite de memorias.");
  // …
}, { requireUser: true });
```

`requestsPerMonth`, `requestsPerMinute` y `requestsPerSecond` los aplica Zenith con la pieza `metering`, cada uno
solo si el plan o la licencia lo fija. El resto de límites (`maxRecords`, `maxBytes`…) los aplica cada micro-app,
porque solo ella sabe medirlos. Un límite que no es un número no limita: compáralo con `typeof v === "number"`.

Una licencia lleva siempre uno de los planes declarados de su app: otro nombre (`ghost`, `constructor`…) se rechaza
con 400 y el código 142, porque un plan desconocido no tendría ningún tope. Solo una app sin planes admite cualquier
nombre, y por eso no tiene topes por defecto: sus licencias solo limitan lo que fijen en sus propios `limits`.

En los `limits` de una licencia, lo que parece un tope (los límites de Zenith y de la `limitsSchema`, los que empiezan
por `max` o `requests`, o uno al que algún plan da un número) tiene que ser un número finito, 0 o más, o `null`. Una
clave `feature_<id>` es siempre de la app y nunca un tope: vale un número (1 da la función, 0 la quita), `true` o
`false`, aunque ningún plan la nombre. Cualquier otra clave solo vale si la app la declara en su `limitsSchema` o en uno
de sus planes. Declara en la `limitsSchema` todos los topes propios de la app: así un panel los ofrece con su nombre.

### Cuántas personas puede tener

`maxMembers` es el tope de miembros del cliente. Cuenta el cliente entero, no cada app: vale el mayor de sus licencias
en vigor. Con el cupo lleno, añadir a alguien, invitarlo o aceptar una invitación responde 403 (código 119), y la
invitación sigue pendiente por si queda sitio. Bajar el tope no echa a nadie. Un cliente sin licencias no tiene tope.

### Días de gracia

Con `graceDays` (90 como mucho), una licencia sigue valiendo esos días después de `expiresAt`. Mientras tanto,
`request.license` y `GET /t/<cliente>/licenses` traen `graceUntil`, el momento en que deja de valer, para que tu app
avise:

```ts
if (req.license.graceUntil) aviso(`Renueva antes del ${req.license.graceUntil}`);
```

### Renovarla con Stripe

Con la pieza `saas`, una licencia puede seguir a una suscripción: dale su `subscriptionId`. Desde entonces `expiresAt`
lo pone lo cobrado, con cada evento de Stripe, y a mano responde 400.

| La suscripción                     | `expiresAt` de la licencia                                      |
| ---------------------------------- | --------------------------------------------------------------- |
| Cobrada, o en días de prueba       | El final del periodo                                            |
| Con el cobro pendiente o rechazado | El último día pagado; a partir de ahí corren los días de gracia |
| Terminada                          | El día en que terminó                                           |

```bash
zen licenses grant --tenant acme --app memory --plan pro --subscription sub_1Abc --grace 7
zen licenses set --id <licenseId> --subscription none     # deja de seguirla
```

- **Hace falta el webhook** ([Facturación](./14-facturacion.md)), con los eventos `customer.subscription.*`. Sin él, la
  licencia caduca al final del primer periodo aunque Stripe siga cobrando.
- **El plan no cambia solo.** Si la suscripción pasa a otro precio, cambia tú el plan de la licencia.
- **Son independientes:** revocar o suspender la licencia no cancela la suscripción, que se sigue cobrando.
- Una suscripción puede pagar varias licencias.

### Planes que cambia el operador

Los planes declarados en el código se pueden cambiar sin desplegar, límite a límite:

```bash
curl -X PUT .../plans/memory/starter -d '{"limits":{"maxRecords":80000,"requestsPerMonth":null}}'
curl .../plans/memory/starter     # declarado, cambio, efectivo y cuántos clientes lo tienen (affected)
curl -X DELETE .../plans/memory/starter   # vuelve a lo declarado
```

En el cambio (`_PlanOverride`), un número sustituye al del plan, `null` quita el límite y un límite que falta hereda
lo declarado; cada `PUT` sustituye el cambio anterior entero. Solo admite los límites de la app (los de Zenith y los
de su `limitsSchema`). Los límites efectivos de una licencia son el plan declarado, el cambio del operador y los
`limits` de la licencia, en ese orden. El cambio alcanza a todos los clientes del plan en 30 s como mucho, y queda en
el log con `event.dataset: zenith.admin`, `event.action: plans.set` o `plans.reset`, el antes, el después y el número
de clientes afectados. `GET /licenses/apps` da cada app con su `limitsSchema`, sus `plans` ya resueltos,
`declaredPlans` y `overrides`.

### Licencias ilimitadas

Una licencia con `unlimited: true` lee como `null` todos sus topes: los de Zenith, los de la `limitsSchema` de la app,
los que empiezan por `max` o `requests` y cualquiera al que un plan dé un número. Las claves `feature_*` y las demás
de la app se quedan como están, porque un `feature_x: 1` da una función y quitarlo la quitaría. Sin límite no quiere decir sin medir ni sin freno:

- el consumo se sigue contando como el de cualquier otra;
- el tope de seguridad por cliente sigue en pie: como mucho `ZENITH_TENANT_SAFETY_RPS` peticiones por segundo en cada
  réplica (300 si no se fija), sea cual sea la licencia. No es parte de ningún plan: protege el servidor;
- no caduca por serlo: si tiene `expiresAt`, se aplica como en cualquier otra.

Una licencia en vigor con `maxKeys` en `null` (ilimitada, o por un cambio del plan) quita el tope de keys del
cliente. Un plan que no dice nada de `maxKeys` no lo quita: el tope sigue siendo el mayor de las demás licencias.
`maxMembers` sigue la misma regla.
Dar una licencia ilimitada, un límite en `null` o un número mayor que el que da su plan pide el permiso `plans:manage`
en el panel ([El panel de administración](#7-el-panel-de-administración)).

### Desde Cloud Code

`Zen.Licenses` resuelve los límites en un solo sitio, para que ninguna app repita la mezcla:

| Llamada                                                             | Lo que hace                                                                                                                        |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Zen.Licenses.effective(tenantId, app)`                             | La licencia en vigor como la ve `request.license` (`{ app, plan, status, limits, unlimited?, expiresAt?, graceUntil? }`), o `null` |
| `Zen.Licenses.plans(app)`                                           | Los planes de la app como se leen ahora, con los cambios del operador                                                              |
| `Zen.Licenses.set(tenantId, app, cambios, { by, fn?, allowLift? })` | Cambia la licencia del cliente (la que está en vigor, o la más reciente) o la crea; para crearla hace falta `plan`                 |
| `Zen.Licenses.invalidate(tenantId?, app?)`                          | Olvida las licencias guardadas en caché, aquí y, con `REDIS_URI`, en todas las réplicas                                            |

`set` corre como el servidor: quién puede cambiar qué lo decide tu función. Por eso pide `by`, quién lo pide (un
usuario, un job…), y queda en el log con `event.action: licenses.set`, `by`, la función que llama (`fn`, o el job o
la micro-app de la petición) y la licencia antes y después (plan, límites, `unlimited`, estado y fechas). Quitar un
tope (`unlimited: true`, un límite en `null`, o un número mayor que el que da su plan) lanza un error
salvo con `allowLift: true`: pásalo solo después de comprobar que quien lo pide puede, como hace `plans:manage` en el
panel.

```ts
await Zen.Licenses.set("acme", "memory", { limits: { maxRecords: 80_000 } }, {
  by: req.user.id,
  fn: "org_license_set",
});
```

`Zen.Apps.license(tenantId, app)` sigue dando lo mismo que `effective`.

Las licencias y los cambios de plan se leen como mucho cada 30 s por proceso, y una escritura vacía la copia del
proceso que la hace. Con una caché externa (`REDIS_URI`), la escritura cambia además una generación compartida que
cada réplica mira cada 2 s, así que las demás la siguen en ese tiempo.

### Quitar topes desde otro motor

Un motor que escribe `_License` por su cuenta (sin `Zen.Licenses.set`) tiene que aplicar la misma regla que Zenith
para saber si un cambio quita un tope. El paquete la exporta:

| Export                                     | Qué es                                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `grantsUnlimited(cambio, licencia?, app?)` | `true` si el cambio quita un tope: `unlimited: true`, un tope en `null` o un número por encima del que da el plan con el que queda la licencia |
| `isCapKey(app, clave)`                     | Si una clave es un tope: los límites de Zenith, los de la `limitsSchema`, `max*`, `requests*` o uno al que un plan da un número                |
| `FEATURE_KEY`                              | La forma de una clave `feature_<id>`: nunca es un tope ni quita uno, valga lo que valga (también `null`)                                       |
| `UNDECLARED_LIMIT_CEILING`                 | El techo (mil millones) para un tope que el plan no limita                                                                                     |

```ts
import { grantsUnlimited } from "@zuccadev-labs/zenith";

if (grantsUnlimited(cambio, licenciaActual, Zen.Apps.get("memory")) && !esSuperadmin) {
  throw new Zen.Error(119, "Solo un superadmin quita topes (plans:manage).");
}
```

`cambio` lleva lo que se va a escribir (`plan`, `limits`, `unlimited`, `status`, fechas) y `licenciaActual` la que hay,
o `null` si es nueva. La regla completa está en [Licencias ilimitadas](#licencias-ilimitadas) y en
[El panel de administración](#7-el-panel-de-administración).

### Webhooks de una micro-app

Un webhook de GitHub, GitLab o Gitea no trae una key del cliente: lo envía otro servicio, firmado con el secreto de
la integración que el cliente configuró. Declara su ruta como **entrante** de la micro-app, con `app` y
`tenantFrom`, y Zenith le aplica la licencia y el consumo de ese cliente como a cualquier otra petición suya.

```ts title="cloud/main.ts"
Zen.API.defineRoute({
  method: "POST",
  path: "/support/hooks/github/:integrationId",
  access: "public", // obligatorio: la firma es su control de acceso
  app: "support",
  maxBodyBytes: 5 * 1024 * 1024, // GitHub envía hasta 25 MB; acepta solo lo que necesites
  tenantFrom: async (req, ctx) => {
    // 1. La integración, por el id de la ruta. 2. Su secreto firma el cuerpo. 3. Su cliente.
    const it = await Zen.DB.findOne(
      "SupportIntegration",
      { where: { objectId: ctx.params.integrationId } },
      { useMasterKey: true },
    );
    if (!it) return null;
    const ok = await Zen.Crypto.verifyHmac(
      "sha256",
      it.webhookSecret,
      req.rawBody,
      req.headers.get("x-hub-signature-256"),
    );
    return ok ? { tenantId: it.tenantId, context: { integrationId: it.objectId } } : null;
  },
  handler: async (req, ctx) => {
    const { tenantId, context } = ctx.inbound; // el cliente que verificó tenantFrom
    const event = await req.json();
    // Un reintento de GitHub con la misma entrega no repite el trabajo; si este falla, el reintento sí lo hace.
    await Zen.Crypto.onceDelivery("github", req.headers.get("x-github-delivery") ?? "", async () => {
      // …guardar el evento en el cliente tenantId
    });
    return Response.json({ ok: true });
  },
});
```

Lo que hace Zenith con cada petición, en este orden:

1. Lee el cuerpo hasta `maxBodyBytes` de la ruta (413, código 116, si se pasa), aunque supere el límite general del
   servidor, y lo deja en `req.rawBody` tal como llegó: no lo trata como una petición del SDK de JavaScript de Parse,
   así que un BOM, bytes que no son UTF-8 o campos como `_SessionToken` o `_method` siguen siendo datos del cuerpo.
2. Llama a `tenantFrom` con una copia de la petición (si lee el cuerpo, el `handler` aún puede leerlo), en la app del
   servidor y sin sesión. Si devuelve `null`, responde 401 con el código 209 y no cuenta nada: una petición sin
   verificar no es de ningún cliente.
3. Con el cliente que devolvió, pasa las puertas: un cliente suspendido o que no existe se rechaza, la licencia de
   `app` tiene que estar en vigor (403, código 119, `license required: support`) y las cuotas de la licencia se
   aplican (429, código 155).
4. Llama al `handler` con `ctx.inbound` = `{ app, tenantId, context }` y `ctx.principal` =
   `{ kind: "inbound", app, tenantId }`.

`metering` lo cuenta en ese cliente y esa micro-app con el sujeto `inbound:<app>`, de modo que el consumo de los
webhooks aparece en el CSV junto al resto.

Reglas de la ruta:

- **El cliente sale de lo que verificas.** `tenantFrom` busca la integración por algo de la petición (el id de la
  ruta), comprueba que su secreto firma el cuerpo y devuelve el cliente de esa integración. Nunca lo tomes de una
  cabecera o de un campo del cuerpo sin comprobar: cualquiera podría escribir el de otro cliente.
- **Las credenciales del que llama no cuentan.** En una ruta entrante, la sesión, la API key, la master key y
  `Zen-Tenant-Id` se ignoran; el `handler` ve `ctx.master` en `false` y sin usuario, y el Cloud Code al que llama
  (`Zen.DB`, `Zen.Cloud.run`, los triggers) corre sin sesión, para el cliente verificado.
- **Sin cabecera de app.** GitHub, Gitea o Shopify no mandan `X-Parse-Application-Id`: la ruta sirve a la app del
  servidor. Si varias apps comparten la ruta de montaje, añade `?appId=<app>` a la URL que configuras en el servicio.
- **El secreto de la integración, cifrado.** Si lo guardas con Vault, descífralo en `tenantFrom` con
  `Zen.Plugins.Vault.forTenant("support-secrets", it.tenantId, { grant: ctx.tenantGrant }).decrypt(it.webhookSecret)`:
  `tenantFrom` es el código que decide el cliente, y `ctx.tenantGrant` le deja nombrarlo mientras se ejecuta; lo que
  lance (funciones, triggers, temporizadores) no lo hereda
  ([Seguridad](./05-seguridad.md#cifrar-los-datos-de-cada-cliente-con-vault)).
- **`app` es la dueña de la ruta.** La ruta tiene que caer bajo los `routes` de esa micro-app, declarada antes con
  `Zen.Apps.define`, o definirse desde el código de esa misma micro-app; si no, `defineRoute` falla. Así una ruta no
  gasta la licencia ni la cuota de otra micro-app por nombrarla.
- **Sin la pieza `licenses`, la ruta no se sirve:** responde 403 siempre. Una ruta entrante nunca corre sin licencia.
- **Si `tenantFrom` lanza** (la base no responde), la respuesta es 500 y el servicio que envió el webhook lo
  reintenta.
- `app` sin `tenantFrom`, o sin `access: "public"`, o con `security` o `scope`, detiene el arranque con un error.

GitLab no firma el cuerpo: manda el secreto en `X-Gitlab-Token`. Compáralo con
`await Zen.Crypto.secretEquals(req.headers.get("x-gitlab-token"), it.webhookSecret)`.

#### Entregas repetidas y reenvíos

Una firma válida dice quién mandó el cuerpo, no que llegue por primera vez. Lo que se puede frenar depende de lo que
firma el servicio:

| Servicio                                 | Qué firma                                                                                       | Qué hacer                                                                                                                                                                                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standard Webhooks (Svix, Resend, Clerk…) | `webhook-id`, `webhook-timestamp` y el cuerpo                                                   | Comprueba la firma sobre los tres, rechaza la entrega si `Zen.Crypto.withinTolerance(webhook-timestamp)` es `false` y pasa `webhook-id` a `onceDelivery`: un reenvío se rechaza                                 |
| Stripe, Slack                            | Una marca de tiempo y el cuerpo                                                                 | `withinTolerance` sobre la marca (`t=` de `Stripe-Signature`, `X-Slack-Request-Timestamp`); en Stripe, el `id` del evento (va en el cuerpo firmado) a `onceDelivery`                                            |
| GitHub, Gitea, Shopify                   | Solo el cuerpo: `X-GitHub-Delivery`, `X-Gitea-Delivery` y `X-Shopify-Webhook-Id` van sin firmar | `onceDelivery` con ese id solo evita repetir el trabajo cuando el servicio reintenta. Quien capturó una entrega la reenvía con otro id: el `handler` tiene que poder recibir el mismo evento dos veces sin daño |
| GitLab                                   | Nada: manda el secreto                                                                          | Como GitHub                                                                                                                                                                                                     |

`Zen.Crypto.claimDelivery` y `onceDelivery` guardan el id bajo la app, la micro-app y el cliente de la petición, más
la integración que nombras (`"github"`): un cliente no puede gastar los ids de otro. Llámalos en el `handler`, no en
`tenantFrom`, donde aún no hay cliente. `onceDelivery` suelta la entrega si el trabajo lanza un error, para que el
reintento del servicio no se pierda ([Cloud Code](./07-cloud-code.md#firmas-de-otros-servicios-zencrypto)).

## 3. Consumo y facturación

`metering` cuenta cada petición que llega a una ruta, sea de un usuario, de una API key o de un token OAuth. Las
peticiones con la master key no cuentan. Cada contador separa:

- el cliente y la micro-app;
- quién llama: `user:<id>`, `key:<id>`, `oauth:<sub>` o `inbound:<app>` (un webhook verificado por una ruta
  entrante);
- la operación: `fn:memory_search`, o el método y la ruta (`GET /classes/:className`). Una función que otra corre
  con `Zen.Cloud.run` dentro de una petición cuenta también, como `fn:<nombre>` de su micro-app, si es otra que la de
  quien llama;
- el día, en UTC;
- el resultado: `ok`, `error` o `denied`. Es `denied` un 401, un 403, un 429 o una función que lanza el código 119,
  101 o 209.

Se factura `ok` + `error`. Al pasar la cuota del mes, del minuto o del segundo, o el tope de seguridad por
cliente (`ZENITH_TENANT_SAFETY_RPS`), la respuesta es 429 con el código 155 y `Retry-After`. La petición rechazada
cuenta como `denied`.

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
emisor, la audiencia (por defecto, esa URL), la caducidad, que traiga `sub` (quién es) y los scopes.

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

O `vectordb.embedder: { baseURL, model }` en `zen.config.ts`. Desde Cloud Code, `Zen.VectorDB.embed(texto)` devuelve
el vector. Para guardarlos y buscar, [Vectores](./29-vectores.md).

## 7. El panel de administración

Las rutas de clientes, licencias y consumo son de la master key, que en producción no cruza la red. Para gestionarlas
desde un panel web, enciende la pieza `admin` y nombra administradores con un rol:

```ts
// zen.config.ts
features: { multiTenant: true, licenses: true, metering: true, admin: true },
admin: { role: "superadmin", allowedIps: ["203.0.113.0/24"] }, // allowedIps es opcional
```

Un usuario con sesión que tiene el permiso de cada ruta llama a `/admin/…` con su token, como cualquier otra petición del SDK:

| Ruta                                                                     | Lo que hace                                                                                                      |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `GET`, `POST /admin/tenants`                                             | Lista y crea clientes                                                                                            |
| `GET`, `PUT /admin/tenants/<id>`                                         | Lee, cambia o suspende un cliente                                                                                |
| `GET`, `POST /admin/tenants/<id>/members`                                | Lista (con username y email) y añade                                                                             |
| `PUT`, `DELETE /admin/tenants/<id>/members/<userId>`                     | Le cambia el rol (409 si es el último de `ownerRoles`) o lo quita                                                |
| `GET`, `POST /admin/tenants/<id>/invitations`, `DELETE …/<invitationId>` | Invitaciones por email: ver, crear y retirar                                                                     |
| `POST /admin/tenants/<id>/erase`                                         | Borra un cliente **ya suspendido** y sus datos, con su nombre en el cuerpo (`{ name }`)                          |
| `GET /admin/licenses/apps`                                               | Las micro-apps, sus límites y sus planes                                                                         |
| `GET`, `PUT`, `DELETE /admin/plans/<app>/<plan>`                         | Lee un plan con sus clientes afectados, lo cambia o lo devuelve a lo declarado                                   |
| `GET`, `POST /admin/licenses`, `PUT /admin/licenses/<id>`                | Lista, da, cambia, suspende o revoca                                                                             |
| `GET /admin/usage`, `GET /admin/usage.csv`                               | Consumo por cliente y micro-app; `by` elige los desgloses, y `tenantId`, un solo cliente                         |
| `/admin/billing/…`                                                       | Las [suscripciones de Stripe](./14-facturacion.md#desde-el-panel-del-negocio)                                    |
| `GET /admin/users`, `GET /admin/users/<id>`                              | Lista, busca con `q` (nombre o email) y lee usuarios, sin credenciales                                           |
| `GET /admin/users/<id>/sessions`                                         | Sus sesiones abiertas en engine-auth ([Sesiones](./04-usuarios-y-sesiones.md#ver-y-cerrar-las-propias-sesiones)) |
| `DELETE /admin/users/<id>/sessions/<sid>`, `POST …/sessions/revoke`      | Cierra una de sus sesiones, o todas (403 si puede más que quien llama)                                           |
| `GET /admin/me`                                                          | Mis roles, permisos efectivos y las piezas encendidas                                                            |
| `GET /admin/audit`                                                       | Lo que ha hecho el equipo, con cada firma comprobada (pieza `compliance`)                                        |
| `GET /admin/roles/<rol>/users`, `GET /admin/users/<id>/roles`            | Quién tiene un rol, por páginas, y los roles de una persona con lo que le dan                                    |
| `GET`, `POST /admin/roles`, `PUT`, `DELETE /admin/roles/<rol>`           | Roles con sus permisos: ver, crear, editar y borrar                                                              |
| `POST`, `DELETE /admin/roles/<rol>/users[/<userId>]`                     | Dar o quitar un rol a un usuario                                                                                 |
| `GET`, `POST`, `PUT /admin/apps`, `/admin/apps/releases[/<id>]`          | [Catálogo de apps](./21-catalogo-y-equipos.md#desde-el-panel-de-administración)                                  |
| `/admin/automations/…`, `/admin/workflows/…`, `/admin/push/…`            | [Automatizaciones, procesos y mensajes a móviles](./72-automatizacion-y-comunidad.md)                            |
| `/admin/community/…`, `/admin/workspaces/…`                              | [El blog, el foro y los espacios de trabajo](./72-automatizacion-y-comunidad.md)                                 |
| `/admin/system/…`, `/admin/logs`                                         | [El estado del servidor, sus trabajos y su registro](./73-el-servidor-en-el-panel.md)                            |
| `/admin/crm/…`, `/admin/erp/…`                                           | El [CRM y el ERP del operador](../development/11-acceso-por-pieza.md#el-crm-y-el-erp-del-operador)               |
| `GET /admin/devices`, `POST /admin/devices/<id>/update`                  | [Equipos](./21-catalogo-y-equipos.md#desde-el-panel-de-administración) de todos los usuarios                     |

`/admin/users` admite `q`, `limit`, `skip`, `count` y `order` (`username`, `email`, `createdAt`, `updatedAt`), y no un
`where`: con él se podría preguntar por campos que quien lee usuarios no ve. Borrar un cliente con la master key
(`DELETE /tenants/<id>`) no pide ni la suspensión ni el nombre. Las listas de licencias y el consumo traen `names`, el
nombre de cada cliente.

Las demás aceptan lo mismo que su original de master ([Clientes](../referencia/54-clientes.md),
[Licencias](../referencia/55-licencias.md), [Consumo](../referencia/56-consumo.md)). Una API key no entra, aunque
tenga scope `*`, y cada llamada queda en el log con `event.dataset: zenith.admin`. Esquemas, API keys, Cloud Code y
configuración siguen siendo solo de la master key.

Cada ruta pide un permiso ([Roles y permisos](./05-seguridad.md#roles-y-permisos)): `tenants:read` o
`tenants:manage`, `licenses:read` o `licenses:manage`, `payments:refund` (devolver dinero), `plans:manage`, `usage:read`, `users:read` (y `users:manage`
para cerrar sesiones), `accounts:manage` (crear, bloquear y borrar cuentas), `roles:read` o `roles:manage`, `audit:read`, `apps:read` o `apps:publish`, `devices:read` o `devices:manage`, `crm:…`, `erp:…`, `employees:…`, `automation:…`, `push:…`, `community:…`, `workspaces:…`, `system:…` y `logs:read`. Desde
`/admin/roles` se crean roles propios y se dan a los usuarios, solo con permisos que uno tiene. `superadmin` nunca: lo
da la master key.

`plans:manage` no lo tiene ningún rol base salvo `superadmin`, y un patrón como `*:manage` no lo da: hay que darlo
por su nombre (o `plans:*`). Cambia los planes (`/admin/plans/…`) y es también lo que pide una licencia que quita un
tope en `POST /admin/licenses` o `PUT /admin/licenses/<id>`:

- `unlimited: true`;
- un límite en `null`;
- un número mayor que el que da a ese límite el plan con el que queda la licencia (el del cambio, o el suyo), o que mil
  millones si ese plan no lo limita. Los números de `pro` en una licencia `starter` quitan topes.

Con `licenses:manage` se mueven números dentro de esos márgenes y se quita `unlimited` (`false`). Lo que la licencia ya
tenía puede quedarse así mientras no cambie de plan: bajar de plan conservando números por encima del nuevo cuenta como
quitar un tope. Una licencia revocada o caducada que el cambio reactiva (estado o fechas) no conserva nada quitado:
todo cuenta como quitarlo de nuevo. Cada alta y cada cambio quedan en el log con el antes y el después (plan, límites,
`unlimited`, estado y fechas).

El rol se da con la master key, en la máquina del servidor: crea el rol `superadmin` en `_Role` con el usuario en su
relación `users`. Por qué así: [ADR-023](../investigations/adr/23-admin-role-over-the-network.md).

### Abrir una micro-app desde el panel

Si el panel abre cada micro-app en su propio origen con el
[traspaso de sesión](./04-usuarios-y-sesiones.md#pasar-la-sesión-a-otra-web), pide el código con el `id` de la app
(`ZenithUser.handoff(reto, { app: "memory" })`). La micro-app recibe una sesión limitada a sus funciones y sus rutas:
no puede llamar a las funciones del panel ni a las de otra app, ni pedir otro código, aunque el usuario sea
administrador en el panel. Sin `app`, la sesión sería completa; `engineAuth.handoffRequireApp: true` lo impide.

Si todas las micro-apps llaman a funciones del panel para saber de qué organizaciones es el usuario (en el panel de
zucca, `org_mine`, `org_get` y `org_member_list`), nómbralas en `engineAuth.scopedSessionFunctions`. Corren como el
usuario, así que sus comprobaciones de pertenencia se aplican; pon solo funciones de lectura, nunca las de
administración
([Funciones que comparten todas las micro-apps](./04-usuarios-y-sesiones.md#funciones-que-comparten-todas-las-micro-apps)).
En LiveQuery, estas sesiones solo se suscriben a las clases que su app declara en `classes`
(`Zen.Apps.define({ id: "openboard", functions: "board_", classes: ["Board", "Card"] })`); cualquier otra clase
responde 119 ([LiveQuery con una sesión limitada](./04-usuarios-y-sesiones.md#livequery-con-una-sesión-limitada)).
Una clase pertenece a una sola app y nunca puede ser una clase del servidor (`_User`…).

## 8. Varias micro-apps en un Zenith

Una micro-app llama a otra con `Zen.Cloud.run`, sin HTTP: la destino recibe el cliente y el principal de la petición
y exige su propia licencia (119 sin ella). Una cadena de funciones que empezó una API key conserva sus scopes: cada
llamada necesita que la key cubra la destino, salvo que sea pública (119 si no; `asServer: true` lo salta tras tu
propia comprobación). Una función pública, los handlers de eventos, los triggers y las rutas propias no empiezan
cadena. `metering` cuenta la llamada a otra micro-app como `fn:<nombre>` de la destino. Dentro de una petición no
se cambia de cliente, y sin cliente solo un miembro o `master: true` nombran uno. Un job programado con
`tenant: "all"` salta los clientes sin licencia de su micro-app y tiene que filtrar sus consultas por
`req.tenantId`. Los detalles, en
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
  "imports": { "@zuccadev-labs/zenith": "jsr:@zuccadev-labs/zenith@^0.20.0" },
  "unstable": ["kv"]
}
```

```ts
// zen.config.ts del anfitrión
export default {
  // En este orden: una micro-app que usa al importarse clases o funciones de otra va detrás de ella.
  cloudCodePath: [
    "./apps/inventario/cloud/main.ts",
    "./apps/vault/cloud/main.ts",
    "./apps/soporte/cloud/main.ts",
  ],
  // …
};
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
- Rutas: [Clientes](../referencia/54-clientes.md), [Licencias](../referencia/55-licencias.md),
  [Consumo](../referencia/56-consumo.md) y [MCP](../referencia/57-mcp.md).
- Por qué es así: [ADR-022](../investigations/adr/22-micro-apps-on-one-zenith.md).
