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

await ZenithUser.logIn("alice", "s3cret");                  // POST /login; la sesión se conserva

const todo = new ZenithObject("Todo");
todo.set({ title: "Buy milk", done: false });
await todo.save();                                          // POST /classes/Todo

const open = await new ZenithQuery("Todo").equalTo("done", false).limit(10).find();
```

React: `import { ZenithProvider, useZenithUser, useZenithQuery } from "@zuccadev-labs/zenith-client/react";`

### Clientes (tenants)

Con la pieza `multiTenant`, un usuario elige cliente con `Zen-Tenant-Id` y el servidor comprueba que es miembro. El
SDK lo envía en todas las peticiones REST (`/functions`, `/classes`…):

```ts
Zenith.initialize({ appId: "myapp", serverURL: "https://api.example.com", tenantId: "acme" });
Zenith.setTenant("globex");                                 // cambia de cliente; null no envía ninguno
await ZenithCloud.run("inv_list", {}, { tenantId: "acme" }); // o solo en una llamada
```

`RESTController.request(method, path, data, { tenantId })` sirve para las rutas que el SDK no envuelve. LiveQuery manda
el cliente en `connect` al abrir el socket: el servidor comprueba que eres miembro y solo envía los objetos de ese
cliente (vuelve a abrir el socket tras `setTenant` para cambiar). Tras un cierre con código 4001 (sesión terminada)
o 4003 (no puede estar en ese cliente) no reconecta solo; la siguiente `subscribe()` abre un socket nuevo.

### Cuenta y traspaso de sesión

```ts
await ZenithUser.requestPasswordReset("ana@example.com");          // POST /requestPasswordReset (manda un enlace)
await ZenithUser.resetPassword(email, token, "frase nueva");         // la página del enlace: POST /account/resetPassword
await ZenithUser.requestEmailVerification("ana@example.com");      // POST /verificationEmailRequest
await ZenithUser.verifyEmail(email, token);                         // POST /account/verifyEmail
await ZenithUser.changePassword("actual", "frase nueva");           // con sesión; las demás sesiones se cierran
await ZenithUser.changeEmail("nuevo@example.com", "contraseña actual"); // el correo nuevo empieza sin verificar
await ZenithUser.changeUsername("ana2");
validateUsername("Pérez");                       // {ok: true, display, key}, sin red; el servidor vuelve a comprobarlo
await ZenithUser.checkUsername("Pérez");         // POST /account/username/check: {available, username}
if (user.usernameRequired) { /* tras zen parse import: ofrece user.usernameSuggestion y llama a changeUsername */ }
if (user.verifyBy) { /* modo de gracia: confirma el correo antes de user.verifyBy (una Date) o se borra la cuenta */ }
await ZenithUser.sessions();                     // GET /account/sessions: las sesiones vivas de la cuenta
await ZenithUser.revokeSession(sid);             // DELETE /account/sessions/:sid (y las traspasadas desde ella)
await ZenithUser.revokeOtherSessions();          // POST /account/sessions/revoke-others

// Pasar la sesión a otra web tuya en otro origen, sin un token en una URL (PKCE):
// 1. la web que recibe guarda un verificador y manda su reto (y un state) a la web con sesión
const { codeVerifier, codeChallenge } = await ZenithUser.createHandoffVerifier();
// 2. la web con sesión, tras comprobar event.origin, pide un código y lo devuelve solo a ese origen
const { code } = await ZenithUser.handoff(codeChallenge);           // 60 s, un solo uso
// 3. la web que recibe comprueba el origen del mensaje y su state, y canjea con su verificador
await ZenithUser.redeemHandoff(code, codeVerifier);                 // una sesión nueva y propia
```

La web que recibe solo debe canjear códigos que ha pedido: sin el verificador un código se rechaza, así que nadie
puede meter tu web en su propia cuenta (login CSRF).

## Lo que el servidor tiene que permitir antes

- **Clases:** `/classes/Todo` solo acepta clases definidas antes con `POST /schemas/Todo` y la master key, salvo
  que la app active `allowClientClassCreation` (ADR-014).
- **Usuarios:** el inicio de sesión y el registro necesitan engine-auth configurado en el servidor
  (`engineAuth`); sin él responden 503, y el registro necesita un correo. El restablecimiento de contraseña, la
  verificación de correo y los cambios de cuenta responden 501 hasta que el servidor configura sus correos de cuenta
  (`engineAuth.accountSocket`, `email`, `accountLinks`); el traspaso de sesión, hasta que activa
  `engineAuth.handoff`. `ZenithUser.verifyEmail(token)` con un solo argumento está
  obsoleto: falla al momento con un `ZenithError` de código `COMMAND_UNAVAILABLE` (108) y no manda nada; usa
  `verifyEmail(email, token)`. `ZenithUser.linkWith(provider, authData)` vincula un proveedor (`PUT /users/<id>` con
  `authData`) y pide un inicio de sesión reciente: una sesión más antigua recibe el código 210 con
  `reason: "reauth_required"`.
- **Master key:** nunca en un navegador. El servidor solo la acepta desde localhost.
- **Funciones de Cloud Code** (`ZenithCloud.run`): una función es solo de master salvo que su validador la abra
  (ADR-013). `{ requireUser: true }` la abre a los usuarios con sesión iniciada y a las API keys con
  `functions:invoke`; un requisito de roles (`requireAnyUserRoles`, `requireAllUserRoles`) la abre a los usuarios
  con esos roles, nunca a una API key sola; `{ public: true }` la abre a cualquiera.
- **Archivos:** un usuario con sesión sube con `ZenithFile.save()`, dentro de los límites de tamaño y tipo de la
  app; la respuesta trae una URL firmada que se abre sin cabeceras durante una hora. Quien lo subió la renueva
  (`GET /zen/files/:filename/url`) y lo comparte cambiando su ACL (`PUT /zen/files/:filename/acl`); los usuarios a
  los que da lectura renuevan su propia URL.
- **LiveQuery y la sala de medios:** abiertas a usuarios con sesión. `LiveQueryClient.subscribe()` recibe los
  eventos de una consulta filtrados por el CLP de la clase y el ACL de cada objeto; `ZenithMediaRoom` pide sesión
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
const mine = await e2ee.ensureDeviceKey({ deviceId: "laptop" });   // ECDH-P256 por defecto; POST /e2ee/keys
const [peer] = await e2ee.getPeerKeys(bobId);                       // GET /e2ee/keys/:userId, importadas
const shared = await ZenithE2EE.deriveSharedKey(mine.privateKey, peer.key, mine.algorithm, { info: roomId });
// shared: AES-GCM 256 (ECDH/X25519 + HKDF-SHA-256); los dos lados derivan la misma clave.

await e2ee.rotateDeviceKey({ deviceId: "laptop" });                 // una clave nueva jubila la anterior del dispositivo
await e2ee.revokeKey(lostKeyId);                                     // DELETE /e2ee/keys/:keyId
```

Algoritmos: `ECDH-P256`, `ECDH-P384`, `X25519` (acuerdo de claves) y `ECDSA-P256`, `ECDSA-P384`, `Ed25519`
(firmas). `ZenithMediaRoom` todavía no cifra las tramas, así que no usa estas claves: para cifrar los medios,
deriva una clave por participante (o envuelve una clave de sala con la clave compartida de cada uno) e instálala en
tu propia transformación SFrame o de Insertable Streams, con `extractable: true` si esa transformación necesita la
clave en bruto.

## Licencia

MIT
