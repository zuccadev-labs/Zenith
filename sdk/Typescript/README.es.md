# @zuccadev-labs/zenith-client

[English](./README.md) | **Español**

El **SDK de cliente** de Zenith para JavaScript y TypeScript (navegador, Node, Deno, React). Habla con un
servidor de Zenith en marcha; no crea ni ejecuta ninguno. Para el lado del servidor (el motor y el CLI `zen`)
está [`@zuccadev-labs/zenith`](https://jsr.io/@zuccadev-labs/zenith).

```bash
npm install @zuccadev-labs/zenith-client
```

Publicado en npm como `@zuccadev-labs/zenith-client` (su versión está en
[Publicación](https://zuccadev-labs.github.io/Zenith/docs/package)). Desde un clon del monorepo, `npm run build` en esta
carpeta y `npm install <path>/sdk/Typescript` instalan en su lugar la build local.

## Uso

```ts
import { Zenith, ZenithObject, ZenithQuery, ZenithUser } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "myapp", serverURL: "http://localhost:1409" });

await ZenithUser.logIn("alice", "s3cret"); // POST /login; la sesión se conserva

const todo = new ZenithObject("Todo");
todo.set({ title: "Buy milk", done: false });
await todo.save(); // POST /classes/Todo

const open = await new ZenithQuery("Todo").equalTo("done", false).limit(10).find();
```

React: `import { ZenithProvider, useZenithUser, useZenithQuery } from "@zuccadev-labs/zenith-client/react";`

### Sin conexión

`@zuccadev-labs/zenith-client/offline` guarda objetos en el dispositivo y deja las escrituras en una cola que sobrevive a
una recarga y sale en orden, una sola vez, al volver la conexión. Aparte del paquete principal: solo la carga quien la
importa.

```ts
import { ZenithOffline } from "@zuccadev-labs/zenith-client/offline";

const offline = new ZenithOffline(); // después de Zenith.initialize(); IndexedDB en el navegador
await offline.saveEventually(new ZenithObject("Todo").set({ title: "Comprar leche" }));
await offline.pin(todos, "inicio");
await offline.query(new ZenithQuery("Todo").equalTo("done", false)); // sin red
await offline.find(query, { onStored: pintar }); // lo guardado primero; luego, el servidor
```

Conflictos, varias pestañas y usuarios: [Sin conexión](https://zuccadev-labs.github.io/Zenith/docs/users/sin-conexion).

### React Native y Expo

Dale al SDK dónde guardar la sesión, antes de `initialize`:

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";

ZenithStorage.setController(AsyncStorage);
Zenith.initialize({ appId: "miapp", serverURL: "https://api.ejemplo.com" });
```

Sin conexión, push y volver a la app con un enlace: [React Native y Expo](https://zuccadev-labs.github.io/Zenith/docs/users/react-native).

### Sesión por cookie (`persist: "cookie"`)

Con un servidor que tiene `engineAuth.cookieSessions`, la sesión larga vive en una cookie `HttpOnly` que ningún script
lee, y la página solo guarda en memoria un token corto (5 minutos por defecto). El SDK lo pide al iniciar sesión con la
cabecera `Zen-Session-Mode: cookie` y lo renueva solo antes de que caduque (`POST /session/refresh`). Cada renovación
lleva en `Zen-Session-Proof` una prueba firmada con una clave del navegador. Las pestañas se turnan con un Web Lock y
comparten el token nuevo por un `BroadcastChannel`, así que una renovación sirve a todas.

```ts
Zenith.initialize({
  appId: "myapp",
  serverURL: "https://api.example.com",
  persist: "cookie",
  sessionSigner: () => import("@zuccadev-labs/zenith-client/pq").then((m) => m.sessionSigner()), // se carga al primer uso
});
await ZenithUser.logIn("ana", "s3cret"); // el token corto queda en memoria; la cookie, en el navegador
await Zenith.refreshSession(); // renovar ya (el SDK también lo hace solo)
await ZenithUser.logOut(); // POST /session/logout: cierra la sesión y borra la cookie
```

La firma es la compuesta ML-DSA-65 + Ed25519 (`mldsa65-ed25519`, contexto `zenith-session-refresh-v1`, base64url sin
relleno) y la hace `syncbin-sign`, una dependencia opcional que está en JSR. Con `@jsr:registry=https://npm.jsr.io` en
`.npmrc`, `npm install @jsr/zuccadev-labs__syncbin-sign` (con ese nombre, no con el alias de `npx jsr add`). No ha
pasado una auditoría externa y solo está probado en Chrome. Una página con CSP necesita `'wasm-unsafe-eval'` en
`script-src`. Un firmador tuyo es un `ZenithSessionSigner` (`alg`, `publicKey()` con `{pub, kid}`, `sign(mensaje, ctx)`
y, si quiere, `rotate()` y `commit(kid)`). Solo
funciona en una página de navegador de un origen listado en `engineAuth.cookieSessions.origins`. Después de recargar,
la primera petición renueva el token desde la cookie. `Zenith.setPersistence()` no se aplica en este modo.

### Inicio de sesión reciente

Algunos pasos piden haber entrado hace poco: añadir una passkey o un proveedor, aprobar un dispositivo, o una función
de Cloud Code que llama a `Zen.Auth.requireRecentAuth`. El servidor responde con el código 210 y
`reason: "reauth_required"`, que el SDK lanza como `ZenithReauthRequiredError`. `withRecentAuth` vuelve a pedir el
inicio de sesión y repite la llamada una vez:

```ts
await ZenithUser.withRecentAuth(
  () => ZenithCloud.run("approveProdRun", { runId }),
  () => pedirContraseñaYEntrar(), // vuelve a iniciar sesión (contraseña, passkey o segundo factor)
);
```

### Claves de dispositivo (RFC 8628)

Una CLI, un portátil o un móvil consigue una clave propia (`dk_live_…`) que una persona aprueba en una página con
sesión. El dispositivo nunca ve su contraseña ni su sesión:

```ts
// En el dispositivo
const code = await requestDeviceCode({ app: "memory", name: "Portátil de Ana", platform: "linux" });
console.log(`Abre ${code.verification_uri} y escribe ${code.user_code}`);
const { apiKey } = await pollDeviceToken(code); // respeta interval, +5 s con slow_down; sale una sola vez
Zenith.useDeviceKey(apiKey); // va como API key, en lugar de la sesión

// En la página de aprobación, con la sesión de la persona
await verifyDeviceCode(userCode); // {app, name, platform, createdAt, expiresAt}
await ZenithUser.withRecentAuth(() => approveDevice({ userCode, tenantId: "acme" }), reentrar);
await denyDevice(userCode);
await listDeviceKeys(); // GET /account/device-keys
await revokeDeviceKey(keyId);
```

`pollDeviceToken` para con un `ZenithDeviceFlowError` cuando la persona lo rechaza (`access_denied`) o el código
caduca (`expired_token`). Admite un `AbortSignal`. Una clave caducada responde a cualquier petición con un
`ZenithDeviceKeyExpiredError` (401, código 212, `reason: "device_key_expired"`), que es la señal para repetir el flujo.
Guarda la clave en el almacén de secretos del dispositivo, nunca en una web.

### Parámetros de la app e invitaciones a clientes

```ts
await ZenithAppConfig.get(); // GET /config: los parámetros de la app (Parse Config)
await ZenithFlags.isEnabled("nuevo-pago"); // GET /flags: un interruptor de función, para este usuario
await ZenithFlags.all(); // {"nuevo-pago": true, …}
await ZenithTenantInvitations.list(); // las invitaciones a tu correo verificado
await ZenithTenantInvitations.accept(invitationId);
await ZenithTenantInvitations.decline(invitationId);
```

### Clientes (tenants)

Con la pieza `multiTenant`, un usuario elige cliente con `Zen-Tenant-Id` y el servidor comprueba que es miembro. El
SDK lo envía en todas las peticiones REST (`/functions`, `/classes`…):

```ts
Zenith.initialize({ appId: "myapp", serverURL: "https://api.example.com", tenantId: "acme" });
Zenith.setTenant("globex"); // cambia de cliente; null no envía ninguno
await ZenithCloud.run("inv_list", {}, { tenantId: "acme" }); // o solo en una llamada
```

`RESTController.request(method, path, data, { tenantId })` sirve para las rutas que el SDK no envuelve. LiveQuery manda
el cliente en `connect` al abrir el socket: el servidor comprueba que eres miembro y solo envía los objetos de ese
cliente (vuelve a abrir el socket tras `setTenant` para cambiar). Tras un cierre con código 4001 (sesión terminada)
o 4003 (no puede estar en ese cliente) no reconecta solo; la siguiente `subscribe()` abre un socket nuevo.

### Cuenta y traspaso de sesión

```ts
await ZenithUser.requestPasswordReset("ana@example.com"); // POST /requestPasswordReset (manda un enlace)
await ZenithUser.resetPassword(email, token, "frase nueva"); // la página del enlace: POST /account/resetPassword
await ZenithUser.requestEmailVerification("ana@example.com"); // POST /verificationEmailRequest
await ZenithUser.verifyEmail(email, token); // POST /account/verifyEmail
await ZenithUser.changePassword("actual", "frase nueva"); // con sesión; las demás sesiones se cierran
await ZenithUser.changeEmail("nuevo@example.com", "contraseña actual"); // el correo nuevo empieza sin verificar
await ZenithUser.changeUsername("ana2");
validateUsername("Pérez"); // {ok: true, display, key}, sin red; el servidor vuelve a comprobarlo
await ZenithUser.checkUsername("Pérez"); // POST /account/username/check: {available, username}
if (user.usernameRequired) { /* tras zen parse import: ofrece user.usernameSuggestion y llama a changeUsername */ }
if (user.verifyBy) { /* modo de gracia: confirma el correo antes de user.verifyBy (una Date) o se borra la cuenta */ }
await ZenithUser.sessions(); // GET /account/sessions: las sesiones vivas de la cuenta
await ZenithUser.revokeSession(sid); // DELETE /account/sessions/:sid (y las traspasadas desde ella)
await ZenithUser.revokeOtherSessions(); // POST /account/sessions/revoke-others

// Pasar la sesión a otra web tuya en otro origen, sin un token en una URL (PKCE):
// 1. la web que recibe guarda un verificador y manda su reto (y un state) a la web con sesión
const { codeVerifier, codeChallenge } = await ZenithUser.createHandoffVerifier();
// 2. la web con sesión, tras comprobar event.origin, pide un código y lo devuelve solo a ese origen
const { code } = await ZenithUser.handoff(codeChallenge); // 60 s, un solo uso
// 3. la web que recibe comprueba el origen del mensaje y su state, y canjea con su verificador
await ZenithUser.redeemHandoff(code, codeVerifier); // una sesión nueva y propia
```

La web que recibe solo debe canjear códigos que ha pedido: sin el verificador un código se rechaza, así que nadie
puede meter tu web en su propia cuenta (login CSRF).

### Más rutas del servidor

Cada módulo va por la misma capa REST (`RESTController.send`): un rechazo del servidor es un `ZenithError` con su
código, un 209 cierra la sesión y una sesión por cookie se renueva antes. Todos se exportan por nombre, así que un
bundler deja fuera los que no uses.

```ts
await ZenithBatch.run([{ method: "POST", path: "/classes/Todo", body: { title: "x" } }]); // hasta 50; no es transacción
await ZenithInstallation.save({ deviceType: "web", channels: ["news"] }); // id estable en Zen-Installation-Id
await ZenithFile.signedUrl("informe.pdf", 600); // URL firmada; setACL(nombre, acl) para compartir
await new ZenithUpload("video.mp4", blob, { onProgress }).start(); // un archivo grande que aguanta cortes: pause(), resume(), cancel()
await ZenithFile.list({ limit: 50 }); // lo que subió quien llama; ZenithFile.delete(nombre)
ZenithFile.imageUrl(url, { width: 256, format: "webp" }); // una imagen a otro tamaño (pieza `images`)
await ZenithSearch.search("ana", { types: ["Contact"], limit: 10 });
await ZenithGraphQL.query("{ objects { edges { node { objectId } } } }");
await ZenithWorkspaces.members(workspaceId); // invite, accept, updateMember, removeMember
await ZenithViews.list("Deal"); // get, create, update, delete, timeline(clase, id)
await ZenithCollaboration.addComment("Deal", id, "Hecho"); // notas, adjuntos (multipart) y tareas
await ZenithBlog.posts({ tag: "novedades" }); // y ZenithForum: hilos, respuestas, aceptar
await ZenithAgents.send(agentId, sessionId, "Hola"); // agentes ADK con userAccess
await ZenithTenantAdmin.licenses("acme"); // con la sesión de un miembro
```

Algunas rutas no aceptan una sesión de usuario, y el SDK no lo esconde:

- **Clientes (`/t/:tenantId/*`):** solo una key del cliente con `tenant:admin`. `new ZenithTenantAdmin("acme", key)`
  la manda en cada llamada; úsalo en un servidor o una CLI.
- **Consumo (`ZenithTenantAdmin.usage`):** una key del cliente con `analytics:read`.
- **Jobs (`ZenithJobs.run`):** la master key o una key con `jobs:invoke`. Leer `_JobStatus` (`ZenithJobs.status`)
  pide la master key.
- **API keys (`ZenithAPIKey`):** usa la master key si `initialize` la tiene. Si no, usa las credenciales del cliente:
  `{ apiKey }` o `Zenith.useDeviceKey()` con una key con `keys:manage`. Con una sesión normal el servidor responde 119.

`Zenith.AI.prompt` y `Zenith.Web3.call` llaman a funciones de Cloud Code de tu app (`ai_prompt`, `web3_call`). Zenith
no las trae: su pieza `ai` es solo master. Si tu app no las define, lanzan
`ZenithCloudFunctionMissingError`.

Una consulta que filtra, ordena o recoge con `select` un campo que el CLP (`protectedFields`) te oculta lanza
`ZenithProtectedFieldError` (código 119, con `field` y `className`).

> **`CookieStorageAdapter` está obsoleto.** Una cookie que un script puede leer no protege más que localStorage.
> Ahora guarda cookies de sesión (`Secure`, `SameSite=Strict`, sin caducidad de un año) y avisa por consola. Usa
> `persist: "cookie"`.

## Lo que el servidor tiene que permitir antes

- **Clases:** `/classes/Todo` solo acepta clases definidas antes con `POST /schemas/Todo` y la master key, salvo
  que la app active `allowClientClassCreation` (ADR-014).
- **CAPTCHA:** donde el servidor lo pide (código 450), pasa la respuesta del widget: `ZenithUser.logIn(nombre, clave, {
  captchaToken })`. También en `signUp`, `logInWith`, `requestPasswordReset`, `requestEmailVerification` y
  `ZenithCloud.run`. Cada respuesta vale una vez.
- **Usuarios:** el inicio de sesión y el registro necesitan engine-auth configurado en el servidor
  (`engineAuth`); sin él responden 503, y el registro necesita un correo. El restablecimiento de contraseña, la
  verificación de correo y los cambios de cuenta responden 501 hasta que el servidor configura sus correos de cuenta
  (`engineAuth.accountSocket`, `email`, `accountLinks`); el traspaso de sesión, hasta que activa
  `engineAuth.handoff`. `ZenithUser.verifyEmail(token)` con un solo argumento está
  obsoleto: falla al momento con un `ZenithError` de código `COMMAND_UNAVAILABLE` (108) y no manda nada; usa
  `verifyEmail(email, token)`. `ZenithUser.linkWith(provider, authData)` vincula un proveedor (`PUT /users/<id>` con
  `authData`) y pide un inicio de sesión reciente: una sesión más antigua recibe el código 210 con
  `reason: "reauth_required"`.
- **Master key:** nunca en un navegador. `Zenith.initialize()` la rechaza en una página (código 119) y
  `ZenithProvider` no la acepta. El servidor solo la acepta desde localhost.
- **Funciones de Cloud Code** (`ZenithCloud.run`): una función es solo de master salvo que su validador la abra
  (ADR-013). `{ requireUser: true }` la abre a los usuarios con sesión iniciada y a las API keys con
  `functions:invoke`; un requisito de roles (`requireAnyUserRoles`, `requireAllUserRoles`) la abre a los usuarios
  con esos roles, nunca a una API key sola; `{ public: true }` la abre a cualquiera.
- **Archivos:** un usuario con sesión sube con `ZenithFile.save()`, dentro de los límites de tamaño y tipo de la
  app; la respuesta trae una URL firmada que se abre sin cabeceras durante una hora. Quien lo subió la renueva
  (`GET /zen/files/:filename/url`) y lo comparte cambiando su ACL (`PUT /zen/files/:filename/acl`); los usuarios a
  los que da lectura renuevan su propia URL.
- **Llamadas de más de 16 personas:** si el servidor tiene la pieza `mediaSfu`, `npm i livekit-client` e
  `import "@zuccadev-labs/zenith-client/livekit"` una vez. `ZenithMediaRoom` funciona igual; `setRemoteQuality()` elige la
  calidad de cada vídeo, y quien modera tiene `removeParticipant()`, `muteParticipant()` y `closeRoom()`. La librería
  solo se carga al entrar en una de esas salas. `e2ee: { key, worker }` cifra la llamada de extremo a extremo con una
  clave tuya, que no se manda a ningún sitio. En un servidor que graba, quien modera tiene `startRecording()` y
  `stopRecording()`, y todos lo saben con `onRecording` e `isRecording`
- **LiveQuery, los canales y la sala de medios:** abiertos a usuarios con sesión. `LiveQueryClient.subscribe()` recibe los
  eventos de una consulta filtrados por el CLP de la clase y el ACL de cada objeto; `LiveQueryClient.channel("sala:1")` manda
  mensajes a los demás clientes de un canal y dice quién está (`ZenithChannel`), si la regla del servidor para ese
  canal deja entrar; `ZenithMediaRoom` pide sesión
  para entrar en una sala.
- **Módulos de negocio:** abiertos a usuarios con sesión donde el servidor sabe de quién es cada dato: el CRM
  (`ZenithCRM`: contactos, leads y deals tuyos o compartidos con tu workspace), el ERP para leer tus órdenes y
  facturas, notificaciones, favoritos, etiquetas, workspace, vistas, notas y comentarios, blog y foro, la
  sincronización de calendario y correo, la búsqueda, la exportación CSV y GraphQL (con el mismo ACL y CLP que
  `/classes`). Lo demás (escribir en el ERP, automatizaciones, infraestructura) sigue siendo de master, así que
  desde un navegador falla. La tabla del servidor, pieza por pieza, está en `docs/users/05-seguridad.md`.
- **API keys** (`restApiKey`): una key `sk_` va en backends de confianza, nunca en un navegador. Una key solo
  hace lo que permiten sus scopes. Creada sin `--scopes`, recibe los de su tipo por defecto: una key `pk_`
  entonces lee y sus escrituras responden 403; con scopes explícitos hace lo que estos dicen.
- **Cómo envía el SDK `restApiKey`:** como `X-Parse-REST-API-Key` y `Zen-Api-Key`, solo cuando no hay ni
  `javascriptKey` ni `clientKey` (y nunca en llamadas con master key). Con una sesión envía además
  `Authorization: Bearer <sessionToken>`; el servidor toma un Bearer como API key solo cuando empieza por `sk_`,
  `pk_` o `rk_`, así que sigue comprobando la key de la otra cabecera, y los scopes de la key limitan lo que el
  usuario con sesión puede hacer en las rutas abiertas a usuarios.

## Claves de cifrado de extremo a extremo

`ZenithE2EE` trabaja con el directorio de claves públicas del servidor (`/e2ee/keys`, la pieza `e2eeMedia`). Cada
dispositivo genera su par de claves con WebCrypto; la privada no es extraíble y nunca sale del dispositivo, solo se
sube la pública (SPKI). En un navegador la `CryptoKey` privada se guarda en IndexedDB; en otro entorno queda en
memoria, o pasa `store: null` y guarda tú la clave que te devuelve (o tu propio `E2EEKeyStore`).

```ts
import { ZenithE2EE } from "@zuccadev-labs/zenith-client";

const e2ee = new ZenithE2EE();
const mine = await e2ee.ensureDeviceKey({ deviceId: "laptop" }); // ECDH-P256 por defecto; POST /e2ee/keys
const [peer] = await e2ee.getPeerKeys(bobId); // GET /e2ee/keys/:userId, importadas
const shared = await ZenithE2EE.deriveSharedKey(mine.privateKey, peer.key, mine.algorithm, { info: roomId });
// shared: AES-GCM 256 (ECDH/X25519 + HKDF-SHA-256); los dos lados derivan la misma clave.

await e2ee.rotateDeviceKey({ deviceId: "laptop" }); // una clave nueva jubila la anterior del dispositivo
await e2ee.revokeKey(lostKeyId); // DELETE /e2ee/keys/:keyId
```

Algoritmos: `ECDH-P256`, `ECDH-P384`, `X25519` (acuerdo de claves) y `ECDSA-P256`, `ECDSA-P384`, `Ed25519`
(firmas). `ZenithMediaRoom` no usa estas claves por su cuenta. Para cifrar una llamada con servidor de medios, crea una
clave de sala al azar, mándala a cada dispositivo cifrada con su clave compartida y dásela a la sala en `e2ee`. Una sala sin
servidor de medios no cifra las tramas más allá del propio WebRTC.

### Mensajes poscuánticos

`ZenithPostQuantumE2EE` cifra mensajes con X-Wing (X25519 + ML-KEM-768), HKDF-SHA-256 y AES-256-GCM. Necesita
`syncbin-kem`: con `@jsr:registry=https://npm.jsr.io` en `.npmrc`, `npm install @jsr/zuccadev-labs__syncbin-kem`.

```ts
import { ZenithPostQuantumE2EE } from "@zuccadev-labs/zenith-client/pq/e2ee";

const e2ee = new ZenithPostQuantumE2EE();
await e2ee.ensureDeviceKey(); // se crea y se publica la primera vez
const [peer] = await e2ee.getPeerKeys(bobId); // una por dispositivo: cifra una vez para cada una
const sealed = await e2ee.encrypt(peer, "hola"); // JSON, para guardar o mandar
// En ese dispositivo de Bob:
new TextDecoder().decode(await e2ee.decrypt(sealed));
```

La clave privada se queda en IndexedDB, cifrada con una clave no extraíble; si se borran los datos del navegador, se
pierde. No demuestra quién mandó un mensaje, y el directorio es del servidor: compara el `kid` de una clave con esa
persona por otro medio. `syncbin-kem` sigue un borrador y no ha pasado una auditoría externa; solo está probado en
Chrome.

## Licencia

MIT
