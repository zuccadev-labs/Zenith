---
description: "Registro, inicio y cierre de sesión con las rutas de Parse Server o con ZenithUser, respaldados por engine-auth."
tipo: guia
---

# Usuarios y sesiones

Tus usuarios se registran, inician sesión y la cierran con las mismas rutas que en Parse Server, o con `ZenithUser`
desde el SDK. Por debajo, quien comprueba la contraseña es engine-auth, el servicio de identidad del ecosistema:
Zenith nunca guarda contraseñas.

## Requisitos

- Un engine-auth en marcha, con un cliente de primera parte registrado (`firstParty: true`).
- La sección `engineAuth` en `zen.config.ts`. Sin ella, todas las rutas de usuario responden 503 y cualquier token
  se trata como anónimo: `POST /users` (registro) y `POST /login` no funcionan sin engine-auth, ni siquiera en
  desarrollo. El registro pide además un `email` (más abajo).

```ts
// zen.config.ts
export default {
  appId: "miapp",
  engineAuth: {
    issuer: "https://auth.example.com", // el `iss` de los tokens
    url: "http://engine-auth:8470", // si Zenith lo alcanza por otra dirección
    clientId: "zenith-miapp",
    audience: "https://api.example.com", // los tokens tienen que traerlo en `aud`
    sessionKey: Deno.env.get("ZENITH_SESSION_KEY")!, // 32 bytes aleatorios en base64, igual en todas las instancias
    // provider: "local" (por defecto) o el id de un proveedor LDAP de engine-auth (guía: 78-ldap.md)
    // sessionLength: en segundos; por defecto 90 días, el máximo de engine-auth
  },
};
```

Zenith comprueba los tokens en local, contra las claves públicas de engine-auth (su JWKS) en caché, con la biblioteca
`libzutool_auth_core` (la feature `auth_core`, que trae engine-auth 0.2.0). Si no la encuentra, usa
`libzutool_auth`, la fachada `auth` de las versiones anteriores (engine-auth 0.3.0 ya no la trae). Las busca en
`libDir`, luego en `$SYNCBIN_LIB_DIR` y luego en `$ZUTOOL_LIB_DIR`, y usa la primera cuya lista de operaciones tiene
`auth.verify`. Al abrirla escribe una línea en el log con la que usa (`token verifier: auth_core 1.0.0`), y, si es la
fachada, por qué no usó `auth_core`. La biblioteca se abre la primera vez que hay que comprobar un token, no al
arrancar: un proyecto con `engineAuth` arranca sin ella. En producción (`--mode=production`) se abre al arrancar y, si
falta, el servidor no arranca. Sin ella, un token `Bearer` se rechaza con 503 (código 100), nunca se da por bueno.

Con `accountSocket`, Zenith pregunta al arrancar a engine-auth qué tiene (`engine/status`). Desde la 0.2.0 la
respuesta trae sus `features`, sus `capabilities` (`tokens`, `passwords`, `totp`, `ldap`, `oidc`, `passkeys`) y sus
`providers`, y Zenith las escribe en el log. Si la app pide algo que ese engine-auth no ofrece, lo avisa:
`engineAuth.mfa.enabled` sin `totp` (falta `mfa.totp` en la configuración de engine-auth), un `provider` que no es
`local` sin `ldap`, un proveedor de `engineAuth.social.providers` que engine-auth no tiene (o que no es `oidc` ni
`oauth2`) o `engineAuth.passkeys` sin `passkeys` (falta su bloque `webauthn`). Es un aviso: el servidor arranca igual,
y si engine-auth no responde en 2 s también lo avisa y sigue. Las rutas de lo que falta responden 501 (código -1).

:::note[¿Por qué engine-auth?]

Quería un solo emisor de identidad para todo el ecosistema y que un servidor sin él no arrancara a medio proteger.
La decisión está en [ADR-012](../investigations/adr/12-engine-auth.md).

:::

## Registrar un usuario

`username`, `password` y `email` son obligatorios.

```ts title="SDK"
import { Zenith, ZenithUser } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "miapp", serverURL: "http://localhost:1409" });

const user = new ZenithUser();
user.username = "alice";
user.email = "alice@example.com";
user.password = "a-long-passphrase";
await user.signUp(); // a partir de aquí, alice tiene sesión
```

```bash title="curl"
curl -X POST http://localhost:1409/users \
  -H "X-Parse-Application-Id: miapp" -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"a-long-passphrase","email":"alice@example.com"}'
```

Responde 201:

```json
{ "objectId": "6750c3…", "createdAt": "2026-12-03T10:00:00.000Z", "sessionToken": "r:9f2c…" }
```

La cuenta se crea en engine-auth y el perfil en la clase `_User`. Su `objectId` es el identificador de la cuenta en
engine-auth (el `sub` de sus tokens), así que las ACL y los punteros a `_User` funcionan como siempre.

| Falta o sobra                                                                     | Respuesta                                   |
| --------------------------------------------------------------------------------- | ------------------------------------------- |
| Sin `email`                                                                       | 400, 204                                    |
| Sin `password`                                                                    | 400, 201                                    |
| `authData.anonymous` (usuario anónimo de Parse)                                   | 400, 252                                    |
| `authData` de otro proveedor ([abajo](#iniciar-sesión-con-un-proveedor-authdata)) | Inicio de sesión con él                     |
| Un campo que empieza por `_` o lleva `$` o `.`                                    | 400, 105                                    |
| Más de 10 intentos por minuto desde la misma IP                                   | 429, 155                                    |
| Un `username` que engine-auth no acepta (abajo)                                   | 400, 142, con `reason`                      |
| Un `username` que ya tiene otra cuenta                                            | 400, 202                                    |
| Una contraseña que está en listas de filtradas (engine-auth 0.6.9)                | 400, 142, con `reason: "breached_password"` |
| Un `email` que ya tiene otra cuenta                                               | 400, 202 o 203                              |

:::note[Diferente de Parse]

El email es obligatorio: es por donde se llega a la cuenta y se recupera. engine-auth lo exige en todo registro desde
0.1.15 (`email_required`, que Zenith responde con el 204 de Parse, como cuando lo comprueba él antes de preguntar).
No hay registro solo con usuario y contraseña ni usuarios anónimos ([abajo](#usuarios-anónimos)). El registro con
`authData` existe para los proveedores que tenga engine-auth ([abajo](#iniciar-sesión-con-un-proveedor-authdata)), y
también lleva el correo: el que el proveedor da por verificado.

:::

### Usuarios anónimos

Zenith no tiene usuarios anónimos, por diseño: toda cuenta tiene un email, que es por donde se llega a ella y se
recupera. Lo rechaza en todas partes, diga lo que diga la configuración de engine-auth:

| Qué llega                                                                                         | Respuesta                                   |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `POST /users` o `POST /login` con `authData.anonymous` (`Parse.AnonymousUtils.logIn`, `linkWith`) | 400, 252, antes de preguntar a engine-auth  |
| `PUT /users/<su id>` con `authData.anonymous`                                                     | 400, 252                                    |
| Un token de engine-auth cuyo `amr` lleva `anon`                                                   | Lo de un token no válido: 209 donde lo pide |
| Una vista de cuenta de engine-auth con `kind: "anonymous"` (`/users/me`, los flujos de cuenta)    | 400, 209                                    |
| Una sesión de engine-auth con `amr` `anon` en `GET /account/sessions`                             | No aparece en la lista                      |

Así, una cuenta anónima nunca llega a tener un `_User` ni una `_Session` en Zenith.

engine-auth 0.1.17 y posteriores sí pueden crear cuentas anónimas (`POST /api/anonymous`). Vienen apagadas
(`"anonymous": {"enabled": false}` en su `config.json`) y deben seguir así en todo engine-auth que use Zenith: aunque
Zenith rechace sus tokens, engine-auth las crearía y las guardaría. Su `engine/status` no dice si están encendidas,
así que Zenith no puede avisar al arrancar. engine-auth 0.2.3 ya no las tiene: no sirve `POST /api/anonymous`, y un
bloque `anonymous` en su `config.json` le impide arrancar.

:::note[Diferente de Parse]

Parse Server tiene usuarios anónimos encendidos por defecto (`enableAnonymousUsers`). Zenith responde siempre como
Parse Server con ellos apagados: 252, «This authentication method is unsupported».

:::

Los SDK de Parse piden un `username` al registrar; muchas apps mandan el propio correo. Si el `username` es el mismo
`email` (sin distinguir mayúsculas), Zenith no se lo pasa a engine-auth como nombre: la cuenta entra con su correo y
el perfil guarda el `username` que mandó la app. Un nombre de usuario de engine-auth nunca lleva `@`.

engine-auth decide con `accounts.identifiers` en su `config.json` con qué se entra: `["email", "username"]` (por
defecto) o `["email"]`. Con `["email"]`, un registro o un cambio de nombre con un `username` distinto del correo
responde 400, 142 con `reason: "identifier_not_allowed"`.

### Nombres de usuario

Con engine-auth 0.1.14 o posterior, un nombre de usuario sigue el RFC 8265 (PRECIS) y una regla de engine-auth: de 3
a 64 caracteres, cada uno una letra, una marca, un dígito, `.`, `_` o `-` (nunca `@`), y de un solo alfabeto. `pérez`,
`María.José`, `хуан` o `山田太郎` valen; `juan pérez` (un espacio) o `pаypal` (una `а` cirílica entre letras latinas),
no. Se guarda como se escribió, con las formas de ancho completo pasadas a las normales (`ＡＢＣ` es `ABC`), y se
compara sin mayúsculas: `Pérez` y `pérez` son el mismo nombre y no pueden ser de dos cuentas.

Un nombre que engine-auth no acepta, al registrarse (`POST /users`) o al cambiarlo (`POST /account/username`), responde
400 con el código 142, el mensaje de engine-auth y `reason`, para que la app lo traduzca:

| `reason`                 | Por qué                                                                      |
| ------------------------ | ---------------------------------------------------------------------------- |
| `username_length`        | Menos de 3 caracteres o más de 64                                            |
| `username_character`     | Un espacio, un símbolo, un emoji, un `@`, un carácter invisible              |
| `username_mixed_script`  | Mezcla alfabetos, como latino y cirílico                                     |
| `identifier_not_allowed` | El servidor no admite nombres de usuario (`accounts.identifiers: ["email"]`) |

```json
HTTP 400
{ "code": 142, "error": "A user name has 3 to 64 characters.", "reason": "username_length" }
```

:::note[Diferente de Parse]

Parse Server no valida la forma del nombre. Elegí 142 (`VALIDATION_ERROR`), el que Zenith ya daba a un nombre mal
formado en `POST /account/username`; `reason` es un campo de más en la respuesta, que un cliente de Parse ignora. Con
un engine-auth anterior a 0.1.14, el registro responde también 142, sin `reason`.

:::

Para avisar antes de enviar, `POST /account/username/check` (sin sesión) dice si un nombre está libre:

```bash
curl -X POST http://localhost:1409/account/username/check \
  -H "X-Parse-Application-Id: miapp" -H "Content-Type: application/json" -d '{"username":"Pérez"}'
```

Responde `{"available": false, "username": "Pérez"}`: si está libre y cómo se guardaría. No dice nada más de la cuenta
que lo tiene. Un nombre no válido responde como arriba (400, 142, `reason`). Admite 30 comprobaciones por minuto por
IP (después, 429 con 155) y, como los correos de las cuentas, responde 503 si el servidor no distingue a los
clientes. Necesita `engineAuth.accountSocket` y engine-auth 0.1.14; sin ellos, 501.

En el SDK, `validateUsername(nombre)` aplica la misma regla en el cliente, sin red, y `ZenithUser.checkUsername(nombre)`
pregunta al servidor solo por un nombre que ya la pasa. La comprobación del cliente es una ayuda: el servidor decide
siempre.

## Iniciar sesión

Con el nombre de usuario o con el email.

```ts title="SDK"
const alice = await ZenithUser.logIn("alice", "a-long-passphrase");
```

```bash title="curl"
curl -X POST http://localhost:1409/login \
  -H "X-Parse-Application-Id: miapp" -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"a-long-passphrase"}'
```

La respuesta trae el usuario y su `sessionToken`.

:::note[Diferente de Parse]

`GET /login` responde 405: las credenciales no van en la URL, porque acaban en los logs de acceso y en el historial
del navegador. Los SDK de Parse ya usan `POST`.

:::

### Comprobar una contraseña sin abrir sesión

`POST /verifyPassword` (en el SDK de Parse, `Parse.User.verifyPassword`) dice si una contraseña es la buena: responde
el usuario, sin `sessionToken`. Sirve para volver a pedirla antes de algo delicado.

```bash title="curl"
curl -X POST http://localhost:1409/verifyPassword \
  -H "X-Parse-Application-Id: miapp" -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"a-long-passphrase"}'
```

Una contraseña errónea responde lo mismo que `/login` y gasta los mismos intentos, y con la pieza `captcha` queda protegida
junto a `login`. Los triggers de login no corren. Una cuenta con segundo factor responde 401 (código 210), como en
`/login`: la contraseña es buena, pero no basta. `GET /verifyPassword` responde 405.

## Usar la sesión

El SDK guarda la sesión y la manda en cada petición. Con curl, añade `X-Parse-Session-Token: r:…` (o
`Authorization: Bearer r:…`).

```ts title="SDK"
await ZenithUser.currentAsync(); // el usuario guardado en el almacenamiento del SDK
await ZenithUser.become(token); // retomar una sesión a partir de su token
```

```bash title="curl"
curl http://localhost:1409/users/me \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION"
```

`GET /users/me` devuelve el usuario y `GET /sessions/me`, la sesión. `ZenithUser.current()` solo mira la memoria: al
cargar la página vale `null` hasta que `currentAsync()` lee el almacenamiento. En React tienes `useZenithUser`, de
`@zuccadev-labs/zenith-client/react`.

Los roles del usuario (también los heredados) y sus segmentos se leen con `GET /users/me/roles`, o en `GET /users/me`
con la cabecera `Zen-Include: roles` ([Roles y segmentos](./24-roles-y-segmentos.md)).

### El usuario actual en el navegador

El SDK guarda el token y el usuario actual, como el de Parse, y los mantiene al día solo:

- **Dónde se guarda.** `persist` en `Zenith.initialize` elige el almacenamiento:
  - `"local"`, el valor por defecto, guarda la sesión entre visitas hasta que caduca o se cierra;
  - `"session"` la guarda solo en esa pestaña y se pierde al cerrarla;
  - `"memory"` no la guarda: se pierde al recargar.

  `Zenith.setPersistence()` cambia de almacenamiento y se lleva la sesión: sirve para una casilla «Mantener la sesión
  iniciada».
- **Un 209 cierra la sesión.** Si el servidor responde 209 a cualquier petición, el SDK borra el token y el usuario
  guardados y avisa a las demás pestañas. Lo mismo hace LiveQuery con el 209 de su conexión. Un 209 de un token que
  pasaste a esa llamada, o de uno que otro inicio de sesión ya sustituyó, no cierra nada.
- **Caducidad.** `ZenithUser.currentSession()` lee `GET /sessions/me` y devuelve `expiresAt` como `Date`, sin el token.
- **Tus sesiones, como en Parse.** `GET /sessions` y `new Parse.Query("_Session")` dan las que tiene abiertas quien pregunta en este
  Zenith, y solo esas. No llevan `sessionToken`, porque el servidor solo guarda su hash. Una cerrada desde otra web puede salir
  hasta que intente renovarse. `GET /sessions/<objectId>` lee una y `DELETE /sessions/<objectId>` la cierra, también en engine-auth;
  la de otra persona responde 101. Para ver el navegador de cada una, usa `/account/sessions`.
- **Varias pestañas.** Las pestañas de la misma app se avisan por `BroadcastChannel` al entrar o salir; donde no lo hay,
  por el evento `storage`. El mensaje no lleva el token: cada pestaña vuelve a leer su almacenamiento.
- **Sin conexión.** `fetchCurrent()` solo devuelve `null` cuando el servidor da la sesión por terminada (209). Si falla
  la red, lanza el error y conserva la sesión.

`Zenith.onSessionChange(fn)` avisa de cada cambio con su motivo:

| Motivo    | Qué pasó                                   |
| --------- | ------------------------------------------ |
| `signin`  | Se inició sesión en esta pestaña           |
| `signout` | Se cerró la sesión en esta pestaña         |
| `invalid` | El servidor respondió 209                  |
| `expired` | Pasó `expiresAt`                           |
| `remote`  | Otra pestaña de la misma app entró o salió |

```ts title="SDK"
Zenith.initialize({ appId: "miapp", serverURL, persist: "session" });

// «Mantener la sesión iniciada»: elegir antes de entrar.
await Zenith.setPersistence(keepSignedIn ? "local" : "session");
await ZenithUser.logIn(username, password);

const session = await ZenithUser.currentSession(); // {expiresAt, restricted, mfa, …} o null
const stop = Zenith.onSessionChange((reason) => console.log("sesión:", reason));
```

En React, `ZenithProvider` acepta `persist`, y `useZenithUser()` devuelve `{user, loading, expiresAt, logOut, setUser}`.
Al cargar, el hook muestra el usuario guardado. Luego lo comprueba con `/users/me` y `/sessions/me`, y cierra la sesión
en todas las pestañas cuando pasa `expiresAt`.

:::caution

Con `"local"`, el token queda en `localStorage`, al alcance de cualquier script de la página, como en el SDK de Parse.
Una política CSP estricta es lo que lo protege de un XSS. `"session"` acorta cuánto vive, pero no cambia esto.

:::

### Sesión por cookie con clave del navegador

Para una web propia, la sesión puede vivir fuera del alcance de los scripts de la página. El token largo va en una
cookie `HttpOnly` que ningún script lee. La página solo guarda en memoria un token corto, que dura 5 minutos. La cookie
sola no basta para renovarlo: cada renovación va firmada con una clave que el navegador creó al iniciar sesión.

La firma es compuesta: ML-DSA-65, que resiste a un ordenador cuántico, más Ed25519 (RFC 10073, `mldsa65-ed25519`).
Zenith no la comprueba con código propio, sino con la capacidad `signatures` de engine-auth 0.4.0, que viene de la
pieza `sign` de syncbin. La mitad Ed25519 de la clave es una clave WebCrypto no exportable.

Se activa con `engineAuth.cookieSessions`, que necesita `accountSocket`. engine-auth necesita su bloque `"sign": {}`;
si no lo tiene, el arranque avisa.

```ts title="zen.config.ts"
engineAuth: {
  // …
  accountSocket: "/run/engine-auth/account.sock",
  cookieSessions: {
    origins: ["https://www.ejemplo.com"], // http solo para localhost
    accessSeconds: 300, // vida del token corto: de 60 a 900
  },
},
```

1. **Iniciar sesión.** La web manda `POST /login` (o `/users`, `/login/mfa`, `/login/passkey`) con la cabecera
   `Zen-Session-Mode: cookie` y, en el cuerpo, `sessionKey: {alg: "mldsa65-ed25519", pub}`. `pub` es la clave pública,
   de 1984 bytes, en base64url. La respuesta es la de siempre, con tres cambios:
   - `sessionToken` es el token corto;
   - añade `accessExpiresAt` y `sessionExpiresAt`;
   - trae `Set-Cookie: __Host-zen-rt=…; Secure; HttpOnly; SameSite=Strict`.
2. **Renovar.** Antes de `accessExpiresAt`, la web manda `POST /session/refresh` con la cookie y la cabecera
   `Zen-Session-Proof: <carga>.<firma>`. La carga es JSON en base64url: `{htm: "POST", htu: "/session/refresh",
   origin, iat, jti, kid}`. La firma va sobre los bytes de la carga tal cual se mandan, con el contexto
   `zenith-session-refresh-v1`. La respuesta trae el usuario, un token corto nuevo y una cookie nueva.
3. **Salir.** `POST /session/logout` cierra la sesión, también en engine-auth, y borra la cookie.

Qué comprueba Zenith en cada renovación:

| Comprobación         | Qué pasa si falla                                                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Origin` en la lista | 403. Impide que otra web pida una renovación con la cookie (CSRF).                                                                                                      |
| Firma con la clave   | 400 (209) y borra la cookie. La clave es la de ese inicio de sesión.                                                                                                    |
| `iat` a ±60 s        | 400 (209).                                                                                                                                                              |
| `jti` sin usar       | 400 (209). Cada prueba vale una vez.                                                                                                                                    |
| Cookie vigente       | 400 (209).                                                                                                                                                              |
| Cookie anterior      | En los 10 s tras renovar, 409 (`reason: refresh_raced`): otra pestaña renovó antes y basta reintentar. Más tarde, revoca la sesión: alguien usó una copia de la cookie. |

Solo los orígenes de la lista reciben CORS con credenciales: su propio origen en `Access-Control-Allow-Origin`, más
`Access-Control-Allow-Credentials: true` y `Vary: Origin`. El resto sigue con `*` y sin credenciales.

Con el SDK basta `persist: "cookie"` y un firmador de la clave del navegador. El SDK pide la sesión por cookie al
iniciar sesión, guarda el token corto solo en memoria y lo renueva antes de `accessExpiresAt`. Las pestañas se turnan
con un Web Lock y se pasan el token nuevo por un `BroadcastChannel`. Ante un 409 reintenta una vez; ante un 209 cierra
la sesión en todas las pestañas. Tras recargar la página, la primera petición renueva el token desde la cookie.

```ts title="SDK"
Zenith.initialize({
  appId: "miapp",
  serverURL: "https://api.ejemplo.com",
  persist: "cookie",
  sessionSigner: () => import("@zuccadev-labs/zenith-client/pq").then((m) => m.sessionSigner()), // se carga al primer uso
});
await ZenithUser.logIn("ana", "s3cret");
await ZenithUser.logOut(); // POST /session/logout
```

La firma la hace `syncbin-sign`, que está en JSR y se instala aparte:

```sh
echo '@jsr:registry=https://npm.jsr.io' >> .npmrc
npm install @jsr/zuccadev-labs__syncbin-sign
```

Usa ese nombre, no el alias que crea `npx jsr add`: el SDK no lo encontraría, y npm 12 se niega a instalarlo.

Cada inicio de sesión estrena una clave, que sustituye a la anterior cuando el servidor lo acepta: una contraseña mal
escrita no cierra la sesión que ya estaba abierta. La clave vive en IndexedDB, compartida por las pestañas. Su mitad
Ed25519 es una clave de WebCrypto que no se puede extraer; la mitad ML-DSA es una semilla que un script de la página sí
podría leer. Por eso la página necesita una CSP, con `'wasm-unsafe-eval'` en `script-src` para poder cargar WebAssembly.

También puedes pasar un firmador tuyo que cumpla `ZenithSessionSigner`: `alg: "mldsa65-ed25519"`, `publicKey()` con
`{pub, kid}`, `sign(mensaje, ctx)` y, si quiere, `rotate()`, que devuelve la clave del próximo inicio de sesión, y
`commit(kid)`, que la pone en uso.

:::caution

`syncbin-sign` no ha pasado una auditoría externa. La firma aguanta mientras aguante una de sus dos mitades. Está
probada en Chrome, Firefox y WebKit (el motor de Safari, en Linux) con un Zenith real; en un Safari de Apple no.

:::

:::note

Los `jti` usados se guardan en la base de datos, así que una prueba vale una sola vez aunque haya varias réplicas. Si la
base de datos no responde, la renovación contesta 503 y la sesión sigue: reintenta con una prueba nueva.

:::

## Cerrar sesión

```ts title="SDK"
await ZenithUser.logOut();
```

```bash title="curl"
curl -X POST http://localhost:1409/logout \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION"
```

Cierra también la sesión en engine-auth.

## Cuánto dura una sesión

El `sessionToken` (`r:` y 64 caracteres hexadecimales) es un identificador opaco: no lleva datos dentro. Dura lo que
diga `sessionLength` (90 días por defecto). Por debajo, Zenith renueva solo los tokens de engine-auth, que caducan
cada 15 minutos, sin que el cliente note nada.

- Una cuenta revocada o desactivada en engine-auth deja de funcionar en la siguiente renovación.
- Zenith guarda en `_Session` solo un hash del token, nunca el token.
- Un servicio del ecosistema puede llamar con `Authorization: Bearer <token de acceso de engine-auth>`. Zenith
  comprueba emisor, audiencia, tipo (`at+jwt`), caducidad y algoritmo.

## Triggers de login

Con `Zen.Cloud.beforeLogin`, `afterLogin`, `beforeLogout` y `afterLogout` ejecutas código alrededor del login y del
logout ([Cloud Code](./07-cloud-code.md)).

```ts
Zen.Cloud.beforeLogin((req) => {
  if ((req.object as Record<string, unknown>).banned) throw new Error("Esta cuenta está suspendida.");
});
```

`beforeLogin` corre con las credenciales ya comprobadas y antes de crear la sesión. Si lanza un error, el login se
rechaza y lo que engine-auth ya había emitido se revoca. El logout, en cambio, no se puede bloquear.

## Leer y cambiar el propio perfil

`_User` es el perfil Parse del usuario. Con su sesión, cada usuario lee y guarda el suyo, como en Parse:

```ts title="SDK"
const me = ZenithUser.current()!;
me.set("nickname", "Ali");
await me.save(); // PUT /users/<su objectId>
```

```bash title="curl"
curl -X PUT http://localhost:1409/users/$USER_ID \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" -d '{"nickname": "Ali"}'
```

| Petición                                                            | Respuesta                                                                                     |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET` o `PUT /users/<su id>` con su sesión                          | 200, sin `authData` ni datos de acceso                                                        |
| El perfil de otro usuario, también con `include`                    | 404, código 101                                                                               |
| `password`, `username` o `email`                                    | 501, código 108: van por `/account/*`                                                         |
| `emailVerified`, `ACL`, `roles`, `sessionToken`                     | 403, código 119                                                                               |
| `authData`, sin proveedores en `engineAuth.social`                  | 400, código 252; con ellos, [vincula o desvincula](#iniciar-sesión-con-un-proveedor-authdata) |
| Listar o borrar en `/users` o `/classes/_User`                      | Solo la master key; borrar quita también la cuenta y sus sesiones                             |
| `POST /classes/_User` sin la master key                             | Un registro, como `POST /users`                                                               |
| Un perfil cuyo ACL puso la master key y no deja escribir a su dueño | 404, código 101                                                                               |

Lo mismo vale para `/users/<id>` dentro de un `/batch` ([Lotes](./02-objetos.md#lotes)).

Cambiar la contraseña, el nombre de usuario o el email no se hace en el perfil: son los datos con los que
engine-auth da acceso, y cambiarlos solo en `_User` dejaría el perfil diciendo una cosa y el login otra. Se cambian con
las rutas de la cuenta, que siguen.

## Elegir un nombre de usuario tras migrar desde Parse

Una cuenta copiada de Parse Server con `zen parse import --accounts` cuyo nombre engine-auth no acepta (`juan pérez`)
entra sin nombre ([Las cuentas](./16-migrar-desde-parse-server.md#las-cuentas)). Con `engineAuth.accountSocket` y
engine-auth 0.1.14, `POST /login`, `POST /login/mfa` y `GET /users/me` lo dicen hasta que el usuario elija uno:

```json
{
  "objectId": "pJuan00001",
  "email": "juan@example.com",
  "sessionToken": "r:…",
  "usernameRequired": true,
  "usernameSuggestion": "juan-pérez"
}
```

`usernameSuggestion` es un nombre válido y libre parecido al anterior, si engine-auth encontró uno. La app pide el
nombre (en el SDK, `user.usernameRequired` y `user.usernameSuggestion`) y lo guarda con `POST /account/username`
(`ZenithUser.changeUsername`); desde ahí los dos campos dejan de salir. Zenith los lee de engine-auth en cada una de
esas respuestas (`account/user` por el socket); si no puede, la respuesta sale sin ellos.

## Confirmar el correo a tiempo

engine-auth (0.1.15 o posterior) puede dar a cada cuenta nueva un plazo para confirmar su correo: entra en el acto,
y si no lo confirma a tiempo engine-auth la borra, y su correo y su nombre quedan libres. Es lo que recomiendo en
producción, con un día de plazo. Va en el `config.json` de engine-auth, que necesita también su bloque `mail` para
mandar el código:

```json title="config.json de engine-auth"
{
  "mail": { "from": "Mi app <no-reply@example.com>", "smtp": { "host": "smtp.example.com" } },
  "emailVerification": { "mode": "grace", "graceS": 86400 }
}
```

`graceS` va de una hora (3600) a 30 días; por defecto, un día. Pedir el código otra vez no alarga el plazo. Las
cuentas importadas desde Parse no tienen plazo. Los otros modos de engine-auth son `off`, `send` (manda el código,
sin plazo) y `required` (no deja entrar hasta confirmar).

Mientras la cuenta no confirma, `POST /users`, `POST /login`, `POST /login/mfa` y `GET /users/me` llevan
`emailVerified: false` y `verifyBy`, la hora límite, para que la app muestre la cuenta atrás:

```json
{
  "objectId": "6750c3…",
  "sessionToken": "r:…",
  "emailVerified": false,
  "verifyBy": { "__type": "Date", "iso": "2026-12-16T18:00:00.000Z" }
}
```

En el SDK, `user.verifyBy` es esa fecha (`undefined` cuando no hay plazo). Al confirmar el correo,
`emailVerified` pasa a `true` y `verifyBy` deja de salir. Zenith los lee de engine-auth (`account/user` por el
socket, `engineAuth.accountSocket`); sin socket, o si engine-auth no responde, las respuestas salen sin ellos.

### Lo que Zenith borra de una cuenta caducada

engine-auth barre las cuentas caducadas cada 5 minutos y las lista 30 días en `account/purged-since`. Zenith consulta
esa lista (cada 3 minutos por defecto) y borra lo suyo de cada cuenta:

- su `_User`, por la misma vía que un `DELETE` con la master key: corren `beforeDelete` y `afterDelete` de `_User`, y
  LiveQuery cierra los sockets del usuario en todas las réplicas (4001);
- sus filas de `_Session`, así que sus tokens dejan de valer en el acto;
- las `_Installation` cuyo `user` apunta a él;
- con la pieza de clientes (`multiTenant`), sus membresías en todos los clientes (también si era el último dueño) y
  las invitaciones pendientes que mandó. Las invitaciones dirigidas a su correo se quedan: son de quien tenga esa
  dirección.

No toca nada más: los objetos de la app que el usuario creó se quedan. Si tu app debe borrarlos o pasarlos a otro,
hazlo en un `afterDelete` de `_User`:

```ts title="cloud/main.ts"
Zen.Cloud.afterDelete("_User", async (req) => {
  // req.master es true: lo borró el servidor. Borra o reasigna aquí lo que era de req.object.objectId.
});
```

Un `beforeDelete` de `_User` que lance un error detiene la limpieza de esa cuenta: Zenith la reintenta en la
siguiente vuelta y no avanza a las siguientes hasta que pase. Cada cuenta limpiada deja una línea de auditoría
(`event.action: zenith.account.purge`) con solo su id y la razón que da engine-auth
(`email_unverified` en el modo de gracia). Zenith limpia igual cualquier cuenta de la lista, sea cual sea la razón.

Dónde va la lista lo guarda la clase oculta `_AuthPurgeSync` (solo master), así que un reinicio sigue donde se quedó.
Con varias instancias, una sola recorre la lista en cada vuelta: la toma con una actualización condicional y la
suelta al acabar, o la retoma otra si la primera cae a medias (2 minutos). Una cuenta vista dos veces no hace daño.

En la configuración de Zenith:

```ts title="zen.config.ts"
engineAuth: {
  accountSocket: "/run/engine-auth/account.sock",
  // purgeSync: false,                       // apagarla
  // purgeSync: { intervalSeconds: 60 },     // de 30 a 3600; por defecto 180
}
```

Va encendida siempre que hay `accountSocket`. Con un engine-auth anterior a 0.1.15, la primera vuelta ve que no
existe `account/purged-since`, lo avisa una vez en el log y se apaga.

## Recuperar la contraseña, verificar el correo y cambiar los datos de acceso

Con la sesión del usuario (`X-Parse-Session-Token`), salvo las tres primeras, que son públicas:

| Ruta                             | Cuerpo                        | Qué hace                                                                                                                     |
| -------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `POST /requestPasswordReset`     | `email`                       | Envía un enlace para elegir otra contraseña. Responde `{}` exista o no la cuenta, y aunque falle el correo (queda en el log) |
| `POST /account/resetPassword`    | `email`, `token`, `password`  | Pone la contraseña nueva con el código del enlace y cierra todas las sesiones de la cuenta                                   |
| `POST /verificationEmailRequest` | `email`                       | Envía el enlace de verificación. Responde `{}` exista o no la cuenta                                                         |
| `POST /account/verifyEmail`      | `email`, `token`              | Marca el correo como verificado (`emailVerified`)                                                                            |
| `POST /account/password`         | `currentPassword`, `password` | Cambia la contraseña; mantiene esta sesión, cierra las demás y avisa por correo                                              |
| `POST /account/email`            | `email`, `currentPassword`    | Cambia el correo; el nuevo queda sin verificar y recibe el enlace, y el anterior, un aviso                                   |
| `POST /account/username`         | `username`                    | Cambia el nombre de usuario (3 a 64 letras, dígitos, `.`, `_` o `-`)                                                         |

- **Al darse de alta** (`POST /users`), si las cuentas están configuradas, el usuario recibe ya el enlace de
  verificación. El perfil nace con `emailVerified: false`, y el cliente no puede ponerlo a `true`. Si el correo no
  sale, el alta se hace igual y el usuario puede pedirlo de nuevo con `POST /verificationEmailRequest`.
- **Los enlaces** apuntan a páginas de tu app (`accountLinks` en [Producción](./13-produccion.md)), con el código y el
  correo en la URL. La página los envía a `/account/resetPassword` o `/account/verifyEmail`. El código sirve una vez:
  15 minutos para la contraseña y 24 horas para el correo, con un número limitado de intentos.
- **Nada delata si un correo tiene cuenta**: las peticiones responden igual. Hay un límite de 3 correos por hora y
  dirección, y de 10 por hora y IP.
- **La contraseña** necesita al menos los caracteres que pide engine-auth: 15 por defecto (`passwordMinLength` en su
  `config.json`, de 8 a 256). Pon el mismo número en `engineAuth.passwordMinLength`: sin él, al cambiarla o restablecerla
  Zenith solo comprueba 8 y es engine-auth quien rechaza una más corta. Cambiar la contraseña o el correo pide la actual: una sesión robada no basta para quedarse con la cuenta.
- **Contraseñas filtradas.** Con engine-auth 0.6.9 o posterior, una contraseña nueva que está en las listas públicas de
  filtradas se rechaza, al registrarse y al cambiarla: 142 con `reason: "breached_password"`. engine-auth lo pregunta a Have I
  Been Pwned, y de tu servidor solo salen los 5 primeros caracteres de su huella SHA-1. Si en 3 segundos no contesta, la
  acepta. Quien ya tenía una filtrada sigue entrando. Se apaga en la configuración de engine-auth con
  `"breachedPasswords": {"check": false}`; quita esa línea antes de volver a una versión anterior, que con ella no arranca.
- **`Zen.Cloud.beforePasswordResetRequest`** corre antes de enviar el enlace: si lanza un error, la petición se
  rechaza con ese mensaje.
- **Los límites por IP necesitan saber la IP.** Si el servidor no la conoce (no le llega la dirección del socket) o la
  petición llega por un proxy que no está en `trustedProxies` (la dirección es la del proxy, la misma para todos),
  estas rutas y el canje de un traspaso responden 503, código 1, en lugar de contar a todos en un solo contador: con
  uno compartido, un solo cliente agotaría el límite de todos y nadie recibiría su correo. Lo arregla quien despliega,
  añadiendo el proxy a `trustedProxies` ([Seguridad](./05-seguridad.md#detrás-de-un-proxy)); el log lo avisa la
  primera vez.

Desde el SDK:

```ts title="SDK"
await ZenithUser.requestPasswordReset("alice@example.com");
await ZenithUser.resetPassword(email, token, "otra frase larga"); // en la página del enlace
await ZenithUser.requestEmailVerification("alice@example.com");
await ZenithUser.verifyEmail(email, token); // en la página del enlace
await ZenithUser.changePassword("a-long-passphrase", "otra frase larga"); // con sesión
await ZenithUser.changeEmail("nuevo@example.com", "a-long-passphrase");
await ZenithUser.changeUsername("alice2");
```

`changeEmail` y `changeUsername` actualizan también el usuario guardado en el SDK.

| Error                                    | Código    |
| ---------------------------------------- | --------- |
| Falta el correo / el correo no es válido | 204 / 125 |
| El enlace es incorrecto o ha caducado    | 142       |
| La contraseña actual no es correcta      | 101       |
| El correo o el usuario ya existen        | 203 / 202 |
| Demasiadas peticiones                    | 155 (429) |
| El servidor no distingue a los clientes  | 1 (503)   |
| Sin configurar en el servidor            | 501       |

## Ver y cerrar las propias sesiones

Con `engineAuth.accountSocket` y un engine-auth 0.1.13 o posterior, el usuario con sesión ve todas las sesiones
abiertas de su cuenta, de este Zenith y de cualquier otro cliente de engine-auth (otra web, un agente), y cierra las
que quiera. Las rutas toman la cuenta de la sesión que llama, nunca de la petición: nadie llega a las sesiones de
otro.

| Ruta                                   | Hace                                                                                    | SDK                                |
| -------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------- |
| `GET /account/sessions`                | `{results}`: las sesiones vivas, la más reciente primero, con `current` en la que llama | `ZenithUser.sessions()`            |
| `DELETE /account/sessions/<sid>`       | Cierra esa sesión y las traspasadas desde ella; `{revoked}`: cuántas                    | `ZenithUser.revokeSession(sid)`    |
| `POST /account/sessions/revoke-others` | Cierra todas menos esta (y las traspasadas desde esta); `{revoked}`                     | `ZenithUser.revokeOtherSessions()` |

Cada sesión de la lista trae:

| Campo                               | Qué es                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- |
| `sid`                               | El id de la sesión en engine-auth: el que se pasa a `DELETE`                                      |
| `current`                           | Es la sesión de la petición                                                                       |
| `clientId`, `provider`, `amr`       | El cliente de engine-auth, el proveedor de la cuenta y cómo se inició (`pwd`, `otp`, `handoff`…)  |
| `parentSid`                         | La sesión desde la que se traspasó, si viene de [un traspaso](#pasar-la-sesión-a-otra-web)        |
| `createdAt`                         | Cuándo se inició, en ISO 8601                                                                     |
| `lastSeenAt`, `expiresAt`           | El último uso y la caducidad, como `{"__type": "Date", "iso": …}`                                 |
| `device`                            | Desde dónde se inició: `{"browser": "Firefox", "system": "Windows"}`. Falta lo que no se reconoce |
| `objectId`, `installationId`, `app` | La `_Session` de este Zenith, si la sesión es de aquí, y la micro-app a la que está limitada      |

```bash
curl https://api.example.com/account/sessions -H "X-Parse-Session-Token: r:…"
curl -X DELETE https://api.example.com/account/sessions/eas_0196… -H "X-Parse-Session-Token: r:…"
```

`lastSeenAt` es la última vez que engine-auth renovó la sesión, y se renueva como mucho cada vez que caduca su token
(15 min por defecto): una sesión en uso puede llevar ese retraso. Es `null` si aún no se ha renovado.

`device` sale de la cabecera `User-Agent` (o de la versión del SDK nativo de Parse, `a4.3.0` o `i5.1.1`) al iniciar
sesión. Zenith guarda solo esas dos palabras, no la cabecera entera, que distingue a unos navegadores de otros más de lo
que hace falta aquí. La escribe el cliente: sirve para reconocer una sesión, no para demostrar nada. Una sesión de
otro cliente de engine-auth, o iniciada antes de que Zenith lo guardara, no lo trae. En una web que inicia la sesión
desde su propio servidor, el navegador que se ve es el de ese servidor (ninguno).

La lista no dice la dirección IP, y Zenith no la guarda con la sesión. Es un dato personal que la lista no necesita, a
la persona no le dice de qué equipo es, y detrás de un proxy que no esté en
[`trustedProxies`](./05-seguridad.md#detrás-de-un-proxy) es la del proxy. Para investigar un acceso están los logs del
proxy.

Cerrar una sesión la cierra en engine-auth al momento, con sus refresh tokens y todas las que se traspasaron desde
ella. Zenith borra además la `_Session` de cada una de las que cerró, así que su `sessionToken` deja de valer en el
acto en esta instancia, y en las demás en 5 s como mucho. Un token de acceso de engine-auth ya emitido a otro cliente
vale hasta que caduca (15 min por defecto): engine-auth no lo revoca, solo deja de renovarlo.

| Caso                                                                      | Responde              |
| ------------------------------------------------------------------------- | --------------------- |
| Un `sid` que no es una sesión viva de la cuenta, exista o sea de otra     | 404, código 101       |
| Un `sid` mal formado                                                      | 400, código 142       |
| Sin sesión, con una API key o con un `Bearer` (no es una sesión de Parse) | 401 / 403 / 400 (209) |
| Una sesión limitada a una micro-app                                       | 403, código 119       |
| Más de 30 cierres en 15 min de la misma cuenta                            | 429, código 155       |
| Sin `engineAuth.accountSocket`, o con un engine-auth anterior a 0.1.13    | 501                   |

La master key hace lo mismo con cualquier usuario: `GET /account/users/<objectId>/sessions` (sin ninguna marcada como
actual), `DELETE /account/users/<objectId>/sessions/<sid>` y `POST /account/users/<objectId>/sessions/revoke`, que las
cierra todas. Desde el panel, las mismas con `/admin/users/<objectId>/sessions…` y los permisos `users:read` y
`users:manage` ([Administración](./20-micro-apps.md)).

## Llevar las cuentas de otras personas

Con la master key, o desde el [panel del negocio](./71-personas-y-permisos.md#crear-bloquear-o-borrar-una-cuenta) con el
permiso `accounts:manage` (las rutas de la derecha):

| Qué                                             | Con la master key                       | Con sesión y permiso                  |
| ----------------------------------------------- | --------------------------------------- | ------------------------------------- |
| Crear (`{email, username?}`) y mandar el enlace | `POST /account/users`                   | `POST /admin/users`                   |
| Mandar el enlace otra vez                       | `POST /account/users/<objectId>/invite` | `POST /admin/users/<objectId>/invite` |
| Ver si está bloqueada y si confirmó su correo   | `GET /account/users/<objectId>`         | `GET /admin/users/<objectId>/account` |
| Bloquear o abrir (`{disabled: true}` o `false`) | `PUT /account/users/<objectId>`         | `PUT /admin/users/<objectId>/account` |
| Borrar                                          | `DELETE /account/users/<objectId>`      | `DELETE /admin/users/<objectId>`      |

Crear responde `invited: false` si la cuenta quedó hecha y el correo no salió. Bloquear cierra las sesiones y revoca las
claves de dispositivo. Borrar quita la cuenta de engine-auth y lo que Zenith guarda de ella, con los triggers de `_User`; si
falla a medias, repetirlo lo termina. Sin `engineAuth.accountSocket` responden 501, y crear también sin los correos de cuenta.

## Pasar la sesión a otra web

Si tienes varias webs en orígenes distintos (`app.example.com` y `admin.example.net`) y el usuario ya inició sesión en
una, la otra puede abrir su propia sesión sin pedirle la contraseña y sin que el token viaje en una URL. La web que
recibe la sesión empieza y termina el intercambio:

1. **La web que recibe** crea un `codeVerifier` (32 bytes aleatorios en base64url) y lo guarda; crea también un
   `state` aleatorio. Manda a la web con sesión el `codeChallenge` (el SHA-256 del verificador en base64url, S256) y el
   `state`, por ejemplo con `postMessage` a una ventana o un `iframe` de esa web.
2. **La web con sesión** comprueba que la petición viene de un origen suyo (`event.origin`) y pide el código:
   `POST /account/handoff` con su `X-Parse-Session-Token` y `{"codeChallenge": "…"}`. Responde
   `{"code": "…", "expiresIn": 60}`. Devuelve `{code, state}` solo a ese origen (`postMessage(…, event.origin)`).
3. **La web que recibe** comprueba el origen del mensaje y que `state` es el suyo, y canjea:
   `POST /account/handoff/redeem` con `{"code": "…", "codeVerifier": "…"}`, sin sesión. Responde como `POST /login`:
   el usuario y un `sessionToken` nuevo.

```ts title="SDK"
// En la web que recibe (admin.example.net)
const { codeVerifier, codeChallenge } = await ZenithUser.createHandoffVerifier();
const state = crypto.randomUUID();
appWindow.postMessage({ type: "handoff-request", codeChallenge, state }, "https://app.example.com");
addEventListener("message", async (event) => {
  if (event.origin !== "https://app.example.com" || event.data?.state !== state) return; // solo lo que pediste
  await ZenithUser.redeemHandoff(event.data.code, codeVerifier); // queda como usuario actual
});

// En la web con sesión (app.example.com)
addEventListener("message", async (event) => {
  if (event.origin !== "https://admin.example.net" || event.data?.type !== "handoff-request") return;
  // `app`: la micro-app que abre esa web; la sesión nueva queda limitada a ella (abajo)
  const { code } = await ZenithUser.handoff(event.data.codeChallenge, { app: "memory" });
  (event.source as Window).postMessage({ code, state: event.data.state }, event.origin);
});
```

:::note[¿Por qué el reto es obligatorio?]

Sin él, un código es un portador puro: quien lo tenga entra. Un atacante podría pedir uno para su propia cuenta y
hacer que la web de una víctima lo canjeara, y la víctima trabajaría en la cuenta del atacante sin saberlo (login
CSRF); y un código que se filtra por el camino bastaría para entrar. Con el reto (PKCE, RFC 7636, solo S256) solo
canjea el código quien guardó el verificador, es decir, la web que lo pidió. El `state` y la comprobación del origen
evitan además que la web que recibe acepte un código que no pidió.

:::

- **El código** son 32 bytes aleatorios en base64url. Vale 60 segundos y un solo intento de canje: un verificador
  que no corresponde también lo gasta. Zenith guarda solo su SHA-256 y el reto, en `_SessionHandoff` (solo la master
  key la ve), y no escribe en ningún log ni el código ni el verificador.
- **Va ligado al usuario, a la sesión que lo pidió y al reto:** si esa sesión se cierra antes del canje, el código ya
  no vale. Una sesión sin sesión de engine-auth (sin `sid`) no puede pedir códigos (403, código 119): engine-auth no
  podría comprobar de dónde sale la nueva.
- **La sesión nueva es independiente:** tiene su propia sesión en engine-auth, así que cerrar una web no cierra la
  otra. Desactivar la cuenta, cambiar la contraseña (salvo la sesión que la cambia) o restablecerla las cierra todas.
- **Salvo si viene de una [sesión por cookie](#sesión-por-cookie-con-clave-del-navegador):** entonces la sesión nueva
  queda atada a ella. Caduca, como muy tarde, cuando caduca la sesión por cookie, y termina cuando esa sesión termina:
  al salir, al revocarla, al usar una copia de la cookie o al caducar. Lo mismo vale para una sesión traspasada desde
  la sesión atada. Así el token corto de una sesión por cookie no se convierte en una sesión larga que sobrevive a la
  cookie.
- **Un código erróneo, caducado, ya usado o huérfano, o un verificador que no corresponde,** recibe la misma
  respuesta: 400, código 101, «Invalid or expired handoff code.». El canje admite 10 intentos por minuto e IP (429,
  código 155), y cada usuario puede pedir 10 códigos por minuto.
- **Sin un reto válido** (`codeChallenge` S256 de 43 caracteres), `POST /account/handoff` responde 400, código 142.
- **Solo una sesión de Parse** pide códigos: un token `Bearer` de otro servicio recibe 209.
- **Cada traspaso deja una línea en el log de Zenith:** `[handoff] audit: session handed off user=… parentSid=…
  ip=…`, con `app=…` al final si el código nombraba una micro-app. engine-auth escribe la suya
  (`sign-in kind=handoff`), pero no guarda una tabla de auditoría.

Está apagado por defecto: las dos rutas responden 501 hasta que lo enciendes con `handoff: true` dentro de
`engineAuth`, junto a `accountSocket`. Necesita engine-auth 0.1.6 o posterior.

```ts
// zen.config.ts
engineAuth: {
  // …
  accountSocket: "/run/engine-auth/account.sock",
  handoff: true,
  handoffRequireApp: true, // recomendado: todo código nombra la micro-app que lo canjea
},
```

### Una sesión para una sola micro-app

Sin más, la sesión que recibe la otra web puede todo lo que puede el usuario, también las funciones de Cloud Code del
panel que pidió el código. Si la web que recibe es una [micro-app](./20-micro-apps.md), el panel nombra cuál en
`POST /account/handoff`: `{"codeChallenge": "…", "app": "memory"}` (en el SDK, `ZenithUser.handoff(reto, { app })`).
`app` es el `id` de una micro-app declarada con `Zen.Apps.define`; otro valor responde 400, código 142.

La sesión que da ese código queda limitada a esa app. El límite se guarda con la sesión en `_Session` (`app`, y
`restricted: true`), no en el cliente: el cliente no puede quitarlo, y la renovación del token de engine-auth lo
conserva. El canje lo dice en `sessionApp` (en el SDK, `user.sessionApp`), y `GET /users/me` también.

| Una sesión limitada a la app `memory`                                                                      | Responde              |
| ---------------------------------------------------------------------------------------------------------- | --------------------- |
| Las funciones de `memory` (`POST /functions/<nombre>`, por su prefijo o sus nombres)                       | Como siempre          |
| Las rutas de `memory` (sus prefijos `routes`) y sus rutas de entrada                                       | Como siempre          |
| `GET /users/me`, `GET /sessions/me`, `POST /logout`, `GET /health`                                         | Como siempre          |
| Las funciones de `engineAuth.scopedSessionFunctions` (abajo)                                               | Como siempre          |
| Las funciones de otra micro-app o de ninguna (las del panel)                                               | 403, código 119       |
| `/classes`, `/batch`, archivos, jobs, MCP, `/admin/*` y cualquier otra ruta                                | 403, código 119       |
| `/account/*`: cambiar contraseña, correo o usuario, ver o cerrar sesiones, y pedir otro código de traspaso | 403, código 119       |
| LiveQuery y salas de medios                                                                                | No la aceptan (abajo) |

Zenith comprueba todas las sesiones que lleva la petición (`Authorization`, `X-Parse-Session-Token` y
`Zen-Session-Token`), no solo la que usa: mandar otra junto a la limitada no abre nada. Si la micro-app deja de estar
declarada, a la sesión solo le quedan sus propias rutas.

Sin `app` todo sigue como antes: la sesión es completa. Con `handoffRequireApp: true` en `engineAuth`, un código sin
`app` responde 400, código 142; enciéndelo cuando tus paneles ya lo manden.

#### Funciones que comparten todas las micro-apps

Si las micro-apps necesitan funciones del panel que ninguna app reclama, por ejemplo para saber de qué organizaciones
es miembro el usuario, nómbralas en `engineAuth.scopedSessionFunctions`. Cualquier sesión limitada a una app puede
llamarlas, además de las de su app:

```ts
// zen.config.ts
engineAuth: {
  // …
  handoff: true,
  scopedSessionFunctions: ["org_mine", "org_get", "org_member_list"],
},
```

- **Corren como el usuario:** las comprobaciones de la propia función (pertenencia, roles, `requireUser`) se aplican
  igual. La lista solo deja pasar la petición.
- **Pon solo funciones de lectura sobre los datos del propio usuario,** como `org_mine`, `org_get` y
  `org_member_list` del panel. Una función que cambia algo o que administra (`org_admin_*`) no va en la lista: con
  ella, cualquier micro-app podría hacerlo en nombre del usuario.
- **Nombres exactos:** sin espacios ni `*`, de 1 a 128 caracteres, como mucho 100. Una lista que no cumple, o que
  nombra una función que reclama una micro-app declarada, detiene el arranque: compartir la función de una app se la
  daría a las sesiones de todas las demás. Si una app declarada después reclama un nombre de la lista, manda la app:
  solo sus sesiones la llaman.
- **No cambia nada a una sesión completa**, que ya llega a todo, ni abre rutas: solo `POST /functions/<nombre>`.

Vacía por defecto.

#### LiveQuery con una sesión limitada

Una sesión limitada a una micro-app se suscribe en LiveQuery solo a las clases que su app declara en `classes`
(`Zen.Apps.define({ id: "openboard", classes: ["Board", "Card"] })`), con el ACL, el CLP y los campos protegidos
aplicados a cada evento como a cualquier sesión:

- **`connect` con la sesión** (lo que hace el SDK): responde `connected`.
- **`subscribe` a una clase de su app**: `subscribed`.
- **`subscribe` a otra clase** (de otra app, de ninguna, o del servidor como `_User`): `{"op": "error", "requestId":
  <el de la petición>, "code": 119, …}`; el socket sigue abierto. Una app que no declara `classes` no puede
  suscribirse a nada y debe consultar periódicamente.
- **La sesión en las cabeceras de la petición que abre el socket** (un navegador no puede mandarlas): 403 con el
  código 119 antes de pasar a WebSocket.

### Lo que hace engine-auth

engine-auth guarda un token de renovación por sesión y lo rota en cada uso, así que dos sesiones de Parse no pueden
compartir uno: la sesión nueva la emite engine-auth. Zenith la pide por el socket de cuentas con
`account/session-issue`:

| Parámetro   | Qué es                                                                            |
| ----------- | --------------------------------------------------------------------------------- |
| `userId`    | El `sub` de la cuenta (el `objectId` de `_User`)                                  |
| `clientId`  | `engineAuth.clientId`                                                             |
| `audience`  | `[engineAuth.audience]`; vacío sería la primera audiencia del cliente             |
| `parentSid` | La sesión de engine-auth desde la que se pidió el código; Zenith siempre la manda |

Responde lo mismo que `POST /api/login`: `{access_token, token_type, expires_in, refresh_token, scope}`, y además
`id_token`, porque el alcance por defecto es `openid email profile`. El token de acceso lleva `sub` igual a `userId`
y `amr: ["handoff"]`. engine-auth comprueba el cliente como en `/api/login` y la sesión padre: que siga viva y sea de
esa cuenta. Solo la comprueba y copia sus grupos: cerrar la padre no cierra la nueva.

| engine-auth responde                                        | Zenith responde                           |
| ----------------------------------------------------------- | ----------------------------------------- |
| `account_disabled`, `unauthorized` (cuenta desconocida)     | 400, código 101                           |
| `invalid_grant` (la padre no está viva o es de otra cuenta) | 400, código 101                           |
| `bad_args`                                                  | 400, código 101                           |
| `invalid_client`, `unauthorized_client`, `invalid_target`   | 503, código 100: la configuración, al log |
| Sin socket o sin respuesta                                  | 503, código 100                           |

Si engine-auth emitió la sesión y luego algo falla en Zenith (el token no se puede comprobar, es de otra cuenta o no
se puede guardar la sesión), Zenith revoca el token de renovación emitido antes de responder: no queda ninguna sesión
huérfana en engine-auth.

## Iniciar sesión con un proveedor (authData)

Una app de Parse inicia sesión con Google, Apple o GitHub mandando `authData` a `POST /users`
(`Parse.User.logInWith`). Zenith lo acepta igual, pero quien comprueba la prueba del proveedor es engine-auth (0.2.3 o
posterior), con sus proveedores `oidc` (Google, Apple, cualquier OpenID Connect) y `oauth2` (GitHub y parecidos).
Zenith no guarda tokens del proveedor ni `authData` en `_User`.

Está apagado por defecto. Se enciende con la lista de proveedores, que necesita el socket de cuentas:

```ts title="zen.config.ts"
engineAuth: {
  accountSocket: "/run/engine-auth/account.sock",
  social: { providers: ["google", "apple", "github"] }, // los `id` de engine-auth
}
```

La clave de `authData` es el `id` del proveedor en el `config.json` de engine-auth: `authData.google` va al proveedor
`google`. Un proveedor que no está en la lista responde 252, como Parse Server con un adaptador apagado; uno de la
lista que engine-auth no tiene, 501, y Zenith lo avisa al arrancar.

```json title="config.json de engine-auth (extracto)"
"providers": [
  { "type": "oidc", "id": "google", "label": "Google",
    "issuer": "https://accounts.google.com", "clientId": "….apps.googleusercontent.com",
    "nativeClientIds": ["….apps.googleusercontent.com"], "autoCreate": true }
]
```

`autoCreate` deja que el primer inicio de sesión cree la cuenta; `nativeClientIds` acepta los ID tokens de las apps
nativas (el `aud` de iOS y Android es otro cliente). Los campos de `oauth2` (`authorizeUrl`, `tokenUrl`, `profileUrl`,
`mapping`…) están en la documentación de engine-auth.

### Lo que manda el cliente

| Proveedor                    | `authData.<proveedor>`                      | Lo que comprueba engine-auth                                                    |
| ---------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------- |
| Google (`oidc`)              | `{ id, id_token, nonce }`                   | La firma, `iss`, `aud`, la caducidad y el `nonce`                               |
| Apple (`oidc`)               | `{ id, token, nonce }`                      | Lo mismo: `token` es el ID token de Apple                                       |
| GitHub y cualquier `oauth2`  | `{ id, code, redirect_uri, code_verifier }` | Canjea el código en `tokenUrl` y lee el perfil                                  |
| Un `oauth2` con `tokenCheck` | `{ id, access_token }`                      | Pregunta al proveedor a qué app se emitió el token; si es a esta, lee el perfil |

GitHub entra con el flujo de código de OAuth: la app lleva al usuario a la página de autorización del proveedor, recibe
el `code` en su `redirect_uri` y lo manda aquí (con el `code_verifier` si usó PKCE); engine-auth lo canjea con su
`clientSecretFile`.

El `access_token` que mandaba el SDK de Parse para GitHub vale solo si el proveedor tiene `tokenCheck` en engine-auth
(0.3.1 o posterior), que necesita `clientSecretFile`:

```json title="config.json de engine-auth (extracto)"
{
  "type": "oauth2",
  "id": "github",
  "clientId": "…",
  "clientSecretFile": "/etc/engine-auth/github.secret",
  "tokenCheck": { "url": "https://api.github.com/applications/{clientId}/token", "clientIdPointer": "/app/client_id" }
}
```

Con `tokenCheck`, engine-auth pregunta al proveedor, con el secreto del cliente, para qué app se emitió el token, y lo
rechaza si no es la suya. Zenith manda el `access_token` solo si el `engine/status` de engine-auth (que guarda 60
segundos) dice que ese proveedor lo acepta: `accepts` incluye `"accessToken"`.

| `accepts` del proveedor en `engine/status`                          | `access_token`                        |
| ------------------------------------------------------------------- | ------------------------------------- |
| `["idToken", "code"]` (`oidc`)                                      | 404, 101, sin preguntar a engine-auth |
| `["code"]` (`oauth2` sin `tokenCheck`)                              | 404, 101, sin preguntar a engine-auth |
| `["code", "accessToken"]` (`oauth2` con `tokenCheck`)               | Se manda a engine-auth                |
| Sin `accepts` (engine-auth 0.3.0 o anterior), o sin `engine/status` | 404, 101, sin preguntar a engine-auth |

Sin esa comprobación valdría un token emitido para cualquier otra app: engine-auth solo leería el perfil con él.
Zenith también rechaza un `token` o `id_token` que no tiene forma de JWT, un ID token para un proveedor `oauth2` y un
`access_token` junto a un `code`.

`id` es el del usuario en el proveedor; Zenith comprueba que coincide con el de la identidad que da engine-auth y, si
no, responde 404, 101 y cierra lo que engine-auth abrió. El `nonce` es obligatorio con `oidc`: el cliente lo genera,
lo pone en la petición al proveedor y lo manda aquí.

```ts title="SDK"
try {
  const user = await ZenithUser.logInWith("google", { id: sub, id_token: idToken, nonce });
} catch (e) {
  if (!(e instanceof ZenithMfaRequiredError)) throw e;
  await ZenithUser.logInWithMfa(e.mfaToken, { code: await pedirCodigo() });
}
```

```bash title="curl"
curl -X POST http://localhost:1409/users \
  -H "X-Parse-Application-Id: miapp" -H "Content-Type: application/json" \
  -d '{"authData":{"github":{"id":"4242","code":"…","redirect_uri":"https://app.example.com/cb"}}}'
```

La respuesta es la de un registro: 201 si la cuenta es nueva y 200 si ya existía, con el usuario y su `sessionToken`.
Una cuenta nueva toma el correo verificado del proveedor como `email` y `username`, del ID token de engine-auth una vez
que Zenith comprueba su firma (contra el JWKS de engine-auth), su `iss`, su `aud` y que es del mismo usuario que el
token de acceso; si no, el perfil empieza sin correo. La sesión guarda
`createdWith.authProvider` con el proveedor y no cuenta como segundo factor: si `engineAuth.mfa` lo exige a ese
usuario, queda restringida como tras una contraseña ([Exigirlo](#exigirlo-a-una-parte-de-los-usuarios)). Con TOTP
activo, la respuesta es el 401, 210 con `mfaToken` del [inicio de sesión en dos pasos](#el-inicio-de-sesión-en-dos-pasos).

| Caso                                                                       | Respuesta            |
| -------------------------------------------------------------------------- | -------------------- |
| `authData` con más de un proveedor, o con `password`                       | 400, 142             |
| Un proveedor fuera de `engineAuth.social.providers`, o `anonymous`         | 400, 252             |
| `authData.<proveedor>` sin prueba, prueba rechazada o `id` que no coincide | 404, 101             |
| El proveedor no da un correo verificado y la cuenta sería nueva            | 400, 204             |
| El proveedor no responde o falla (5xx), también su `tokenCheck`            | 502, 100             |
| El correo ya es de otra cuenta (no se unen por correo)                     | 400, 203             |
| engine-auth no tiene ese proveedor, o Zenith no tiene `accountSocket`      | 501, -1 (o 400, 252) |
| Más de 10 peticiones por minuto desde la IP (con `/login`)                 | 429, 155             |

### Vincular y desvincular

Con la sesión del propio usuario, `PUT /users/<su id>` con `authData` vincula (`{ "<proveedor>": { …prueba } }`) o
desvincula (`{ "<proveedor>": null }`), como `user.linkWith` y `user._unlinkFrom` de Parse. El SDK de Zenith lo hace
con `ZenithUser.linkWith(proveedor, authData)` y `ZenithUser.unlinkFrom(proveedor)`. `GET /account/socials` lista lo
vinculado:

```json
{
  "results": [
    {
      "provider": "google",
      "id": "1078…",
      "email": "ana@example.com",
      "linked": true,
      "createdAt": "2026-12-15T10:00:00.000Z"
    }
  ]
}
```

| Caso                                                                          | Respuesta                             |
| ----------------------------------------------------------------------------- | ------------------------------------- |
| El perfil de otro usuario                                                     | 404, 101                              |
| `authData` junto a otro campo protegido (`emailVerified`, `ACL`…)             | 403, 119                              |
| La identidad ya es de otra cuenta, o la cuenta ya tiene otra de ese proveedor | 400, 208                              |
| Vincular con una sesión de hace más de 10 minutos (abajo)                     | 403, 210, `reason: "reauth_required"` |
| Desvincular la única forma de entrar en la cuenta                             | 403, 119                              |
| Sin `engineAuth.social`                                                       | 400, 252                              |
| Más de 30 cambios en 15 minutos (con las llaves de acceso)                    | 429, 155                              |

Zenith comprueba todo lo que puede antes de guardar (la sesión, el proveedor, la forma de la prueba y que el inicio de
sesión es reciente) y vincula al final, cuando `beforeSave`, la validación y la escritura del perfil han ido bien: una
escritura rechazada no vincula nada. Si lo rechaza engine-auth (208, 119, 101), la respuesta es ese error y los demás
campos de la misma escritura quedan guardados. Un `authData` igual al que tenga guardado el perfil se trata como
cualquier otro: Zenith ya no guarda `authData`. Si el `id` no coincide con la identidad que vinculó engine-auth, Zenith
deshace el vínculo solo si lo creó esta petición. La master key escribe `authData` como antes, sin vincular.

### Inicio de sesión reciente y aviso por correo

Añadir una forma de entrar (vincular un proveedor, registrar una llave de acceso) pide que la sesión se haya abierto
hace poco: 10 minutos por defecto, `engineAuth.reauthWindowSeconds` (de 60 a 86400). Así, una sesión robada no puede
añadirse su propia forma de entrar. Una sesión más antigua recibe 403, código 210, con `reason: "reauth_required"`: el
cliente vuelve a iniciar sesión y repite con la sesión nueva. Una sesión traspasada (`/account/handoff`) cuenta desde el
inicio de sesión de la que la originó. Desvincular, listar, renombrar y borrar no lo piden. La misma regla vale para
aprobar un dispositivo ([Claves de dispositivo](./23-claves-de-dispositivo.md)), y Cloud Code la aplica a sus propias
funciones con `Zen.Auth.requireRecentAuth` ([Cloud Code](./07-cloud-code.md)).

El SDK lanza esa respuesta como `ZenithReauthRequiredError`. `ZenithUser.withRecentAuth(acción, reentrar)` llama a
`reentrar` (vuelve a iniciar sesión) y repite la acción una vez. Vale también para las funciones de Cloud Code que
llaman a `Zen.Auth.requireRecentAuth`.

Con los correos de cuenta encendidos (`configureAccount`, los de recuperar la contraseña), cada vínculo nuevo y cada
llave registrada mandan un aviso al correo de la cuenta («Nueva forma de entrar en tu cuenta»). Si el correo falla,
queda en el log y la petición sigue.

:::note[Diferente de Parse]

- `authData` no se guarda en `_User` ni sale en `/users/me`: las identidades viven en engine-auth y se leen en
  `GET /account/socials`. Parse Server guarda los tokens del proveedor en el perfil.
- Vincular pide la sesión de Parse (`X-Parse-Session-Token`): un `Authorization: Bearer` de engine-auth no vale ahí.
- Dos cuentas con el mismo correo no se unen solas (203): el usuario entra con la que ya tiene y vincula el proveedor.
- El `nonce` es obligatorio con OpenID Connect, y solo valen los proveedores que tenga engine-auth.

:::

## Llaves de acceso (passkeys)

Una llave de acceso (WebAuthn) sirve para entrar sin contraseña o como segundo factor. Vive en engine-auth (0.2.3 o
posterior, su bloque `webauthn`) y Zenith la enciende con `engineAuth.passkeys: true`, que necesita `accountSocket`:

```json title="config.json de engine-auth (extracto)"
"webauthn": { "rpId": "example.com", "rpName": "Mi app", "origins": ["https://app.example.com"],
  "passwordless": true, "secondFactor": true }
```

Sin `engineAuth.passkeys`, o con un engine-auth sin `passkeys` en `capabilities`, todas estas rutas responden 501.

| Ruta                                      | Acceso   | Qué hace                                                |
| ----------------------------------------- | -------- | ------------------------------------------------------- |
| `POST /account/passkeys/register/options` | `user`   | Opciones para `navigator.credentials.create()`          |
| `POST /account/passkeys/register/verify`  | `user`   | Guarda la llave creada (`ceremony`, `response`, `name`) |
| `GET /account/passkeys`                   | `user`   | Las llaves del usuario                                  |
| `PUT /account/passkeys/:id`               | `user`   | Le cambia el nombre (1 a 64 caracteres)                 |
| `DELETE /account/passkeys/:id`            | `user`   | La borra                                                |
| `POST /login/passkey/options`             | `public` | Opciones para `navigator.credentials.get()`, sin cuenta |
| `POST /login/passkey`                     | `public` | Inicia sesión con la llave                              |
| `POST /login/mfa/webauthn/options`        | `public` | Opciones para la llave del segundo paso (`mfaToken`)    |

Las rutas `user` tocan solo las llaves de la cuenta de la sesión; una de otra cuenta responde 404, 101. Piden una
sesión de Parse completa: un `Bearer` responde 209 y una sesión limitada a una micro-app, 403, 119.

El orden en el cliente, con el SDK:

```ts title="SDK"
// Añadir una llave (con sesión)
const { ceremony, options } = await ZenithUser.passkeyRegisterOptions();
const cred = await navigator.credentials.create({
  publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
});
await ZenithUser.registerPasskey({ ceremony, response: cred.toJSON() }, "Portátil");

// Entrar sin contraseña
const login = await ZenithUser.passkeyLoginOptions();
const got = await navigator.credentials.get({
  publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(login.options),
});
await ZenithUser.logInWithPasskey({ ceremony: login.ceremony, response: got.toJSON() });

// Como segundo factor: logIn lanzó ZenithMfaRequiredError con "webauthn" en methods
const mfa = await ZenithUser.mfaPasskeyOptions(e.mfaToken);
const second = await navigator.credentials.get({
  publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(mfa.options),
});
await ZenithUser.logInWithMfa(e.mfaToken, { webauthn: { ceremony: mfa.ceremony, response: second.toJSON() } });
```

Cada `ceremony` vale una vez y unos minutos. Las opciones de entrada no nombran ninguna cuenta (Zenith nunca manda un
usuario a engine-auth, aunque llegue en el cuerpo), así que no dicen si una cuenta existe o tiene llaves. Una sesión
abierta solo con llave cuenta como segundo factor (`mfa: true`, también para `engineAuth.mfa`) cuando hubo
verificación de usuario: el `amr` de engine-auth lleva `hwk` y `user` (un PIN o la huella desbloqueó la llave). Sin
ella, cuenta como un solo factor, igual que una contraseña. engine-auth exige esa verificación para entrar sin
contraseña (la rechaza con `uv_required`, que Zenith responde con el 101 de siempre). Como segundo paso tras la
contraseña la pide como «preferida»: sin ella, el `amr` queda sin `user`, pero contraseña y llave siguen siendo dos
factores.

Registrar una llave pide un inicio de sesión reciente y avisa por correo
([Inicio de sesión reciente](#inicio-de-sesión-reciente-y-aviso-por-correo)).

| Caso                                                                                             | Respuesta                                 |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| Falta `ceremony` o `response`, o no es un objeto                                                 | 400, 142                                  |
| `ceremony` caducada o ya usada                                                                   | 400, 142, `reason: "ceremony_expired"`    |
| Cualquier llave rechazada (firma, desconocida, sin verificación de usuario, estado de la cuenta) | 404, 101, «The passkey was not accepted.» |
| Registrar con una sesión de hace más de 10 minutos                                               | 403, 210, `reason: "reauth_required"`     |
| Borrar la única forma de entrar                                                                  | 403, 119                                  |
| Más de 10 peticiones por minuto desde la IP (las rutas `public`)                                 | 429, 155                                  |

:::note[Diferente de Parse]

Parse Server no tiene llaves de acceso ni WebAuthn: son rutas propias de Zenith, fuera del formato de los SDK de Parse.
El segundo factor con llave sigue el paso de `/login/mfa`, como TOTP.

:::

## Iniciar sesión con segundo factor

Una cuenta puede pedir, además de la contraseña, el código de seis cifras de una app de autenticación (TOTP: Google
Authenticator, 1Password, Aegis…). El segundo factor vive en engine-auth (0.1.9 o posterior) y está apagado hasta que
su `config.json` lleva el bloque `mfa`:

```json
"mfa": { "totp": true, "providers": ["local"], "issuerLabel": "Mi empresa" }
```

`providers` dice qué cuentas pueden activarlo (`local`: las propias de engine-auth; las de LDAP no). `issuerLabel` es
el nombre que muestra la app de autenticación. Sin ese bloque, `GET /account/mfa` dice `available: false` y activarlo
responde 403 (código 119).

### El inicio de sesión en dos pasos

Con el segundo factor activo, `POST /login` con la contraseña correcta todavía no abre sesión:

```json
HTTP 401
{ "code": 210, "error": "Two-factor authentication code required.",
  "mfaToken": "…", "expiresIn": 300, "methods": ["totp", "recovery"] }
```

El cliente pide el código y lo manda con ese `mfaToken` a `POST /login/mfa`:

```ts title="SDK"
try {
  await ZenithUser.logIn("alice", "a-long-passphrase");
} catch (e) {
  if (!(e instanceof ZenithMfaRequiredError)) throw e;
  const code = await pedirCodigo(); // tu interfaz
  await ZenithUser.logInWithMfa(e.mfaToken, { code }); // o { recoveryCode }
}
```

```bash title="curl"
curl -X POST http://localhost:1409/login/mfa \
  -H "X-Parse-Application-Id: miapp" -H "Content-Type: application/json" \
  -d '{"mfaToken":"…","code":"123456"}'
```

La respuesta es la de `POST /login`: el usuario y su `sessionToken`. Si `methods` trae `webauthn`, el segundo paso
también vale con una llave de acceso ([Llaves de acceso](#llaves-de-acceso-passkeys)).

| Caso                                                                  | Respuesta                         |
| --------------------------------------------------------------------- | --------------------------------- |
| Falta `mfaToken`, o faltan `code`, `recoveryCode` y `webauthn`        | 400, código 142                   |
| Código erróneo o ya usado                                             | 400, código 210: reintenta        |
| `mfaToken` caducado (5 min), ya usado o con 5 códigos erróneos        | 400, código 101: vuelve a `login` |
| Demasiados códigos erróneos de la cuenta (10 en 15 min)               | 429                               |
| Más de 10 peticiones por minuto desde la IP (con `/login` y `/users`) | 429, código 155                   |

El `mfaToken` vale una sola vez, para este mismo servidor (el cliente de engine-auth de Zenith), y nunca va a un log.
Cada código TOTP vale una sola vez; un código de recuperación, también. Los triggers `beforeLogin` y `afterLogin`
corren en el segundo paso, cuando ya hay sesión.

:::note[Diferente de Parse]

Parse Server pide el segundo factor dentro de `authData.mfa` del propio `/login`. Zenith lo hace en dos peticiones,
como engine-auth, para que la contraseña no viaje dos veces: el código 210 es el `MFA_ERROR` de Parse.

:::

### Activarlo, regenerar los códigos y desactivarlo

Las rutas son del usuario de la sesión (acceso `user`). Necesitan una sesión de Parse completa: una sesión limitada a
una micro-app recibe 403 (código 119) y un token `Bearer` de otro servicio, 209.

| Ruta                                                | Qué hace                                                                    | SDK                                          |
| --------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------- |
| `GET /account/mfa`                                  | `{available, totp, pending, recoveryLeft, sessionMfa, required}`            | `ZenithUser.mfaStatus()`                     |
| `POST /account/mfa/totp/enroll`                     | `{secret, otpauthUri}`: el QR para la app                                   | `ZenithUser.enrollTotp()`                    |
| `POST /account/mfa/totp/confirm {code}`             | Lo activa con el primer código; `{recoveryCodes}`: 10 códigos, una sola vez | `ZenithUser.confirmTotp(code)`               |
| `POST /account/mfa/recovery {code \| recoveryCode}` | `{recoveryCodes}` nuevos; los anteriores dejan de valer                     | `ZenithUser.regenerateRecoveryCodes(factor)` |
| `POST /account/mfa/disable {code \| recoveryCode}`  | `{disabled}`                                                                | `ZenithUser.disableMfa(factor)`              |

`sessionMfa` dice si esta sesión pasó el segundo factor; `required`, si la política (abajo) se lo exige al usuario.
Activarlo no cambia la sesión que lo activó: la siguiente se abre ya con el código. Muestra los códigos de
recuperación una vez y pide guardarlos: Zenith no los guarda y engine-auth solo guarda su hash.

Zenith llama a las rutas `/api/mfa` de engine-auth con el token de acceso de la propia sesión, que guarda cifrado en
`_Session` junto al de renovación. No usa el socket de cuentas: sus operaciones `account/mfa-recovery` y
`account/mfa-disable` son de soporte y no piden código.

Si alguien pierde el teléfono y los códigos, el soporte lo quita en engine-auth: `engine-auth user mfa-off <correo>` o
`account/mfa-disable` por el socket.

### Exigirlo a una parte de los usuarios

`engineAuth.mfa` exige el segundo factor a quien tú digas, por ejemplo al personal del panel:

```ts
// zen.config.ts
engineAuth: {
  // …
  mfa: {
    enabled: true, // por defecto false
    requiredRoles: ["staff", "admin"], // nombres de `_Role` (también heredados) o grupos de engine-auth
    requiredUsers: ["k3J9xQ2a"], // objectId de `_User`
  },
},
```

Una sesión de esos usuarios que no pasó el segundo factor queda **restringida**: solo llega a `GET /users/me`,
`GET /sessions/me`, `POST /logout`, `GET /health`, `POST /login`, `POST /login/mfa` y a `GET /account/mfa`,
`/account/mfa/totp/enroll`, `/account/mfa/totp/confirm` y `/account/mfa/recovery`. Todo lo demás responde:

```json
HTTP 403
{ "code": 210, "error": "Two-factor authentication is required for this account. …", "mfaSetupRequired": true }
```

- `POST /login`, `GET /users/me` y `GET /sessions/me` traen `mfaSetupRequired: true` (y `/sessions/me`,
  `restricted: true`); en el SDK, `user.mfaSetupRequired`. El cliente puede llevar al usuario a activarlo nada más
  entrar.
- Tras confirmarlo, el usuario cierra sesión y entra otra vez con el código. engine-auth guarda cómo se abrió cada
  sesión (`amr`) y no la mejora a mitad de camino; Zenith tampoco.
- Una sesión pasada con `/account/handoff` hereda el segundo factor de la sesión que pidió el código.
- Un usuario al que se le exige no puede desactivarlo él mismo (403, código 119): lo hace el soporte.
- Con un `Bearer` de engine-auth vale lo mismo, leyendo su `amr`. La master key no se ve afectada.
- Un valor mal escrito (una clave desconocida, una lista que no es de nombres) para el arranque.

La compuerta `mfa-policy-gate` corre después de la de sesiones limitadas a una app y antes de la de clientes
(`tenant`). Si no puede leer los roles del usuario, responde 503: no deja pasar.

## Login como funciones de Cloud Code

Algunos clientes solo saben llamar a `POST /functions/<nombre>`, como el proveedor `parse` de engine-auth, que antes
hablaba con un Parse Server con estas funciones propias. Con la pieza `authFunctions` encendida, Zenith las sirve
sobre sus mismos usuarios y sesiones:

| Función                       | Entrada                | Respuesta (`result`)   |
| ----------------------------- | ---------------------- | ---------------------- |
| `loginUser`                   | `username`, `password` | `{sessionToken, user}` |
| `getCurrentUser` (con sesión) | nada                   | `{user}`               |
| `logoutUser`                  | `sessionToken`         | `{ok: true}`           |
| `requestPasswordReset`        | `email`                | `{}`                   |

`username` puede ser el nombre de usuario o el correo. `user` es `{objectId, username, email, fullName, active,
roles}`, con los roles de `_Role`. Los errores conservan los códigos de Parse: 101 con credenciales incorrectas y 209
con una sesión que no vale.

`requestPasswordReset` hace lo mismo que `POST /requestPasswordReset`: corre `beforePasswordResetRequest`, cuenta en
los mismos límites (155 al pasarlos) y responde `{}` exista o no la cuenta. Como la ruta, rechaza la petición
(código 1) si el servidor no conoce la IP del cliente o le llega por un proxy que no está en `trustedProxies`. Sin las cuentas configuradas en el servidor
responde 141 «not available», que estos clientes leen como «aquí no hay restablecimiento».

## Límites

| Qué                                                                                                       | Qué pasa                                                                                         |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `POST /requestPasswordReset` y `POST /verificationEmailRequest` sin configurar las cuentas en el servidor | 501                                                                                              |
| `ZenithUser.verifyEmail(token)` sin correo                                                                | Falla en el cliente con 108                                                                      |
| Usuarios anónimos ([Usuarios anónimos](#usuarios-anónimos))                                               | No existen                                                                                       |
| `authData` sin `engineAuth.social` (o sin `accountSocket`)                                                | 400, 252                                                                                         |
| `authData` de un proveedor que engine-auth no tiene                                                       | 501                                                                                              |
| Cambiar `password`, `username` o `email` con `PUT /users/<id>`                                            | 501: usa `/account/*`                                                                            |
| La función `requestPasswordReset` de `authFunctions` sin configurar las cuentas                           | 141                                                                                              |
| `POST /account/handoff` y `/account/handoff/redeem` sin `engineAuth.handoff`                              | 501                                                                                              |
| `/account/sessions…` sin `engineAuth.accountSocket` o con un engine-auth anterior a 0.1.13                | 501                                                                                              |
| `POST /account/username/check` sin `engineAuth.accountSocket` o con un engine-auth anterior a 0.1.14      | 501                                                                                              |
| Una sesión limitada a una micro-app fuera de esa app                                                      | 403, código 119                                                                                  |
| Una sesión restringida por `engineAuth.mfa` fuera de su sesión y del segundo factor                       | 403, código 210                                                                                  |
| Llaves de acceso sin `engineAuth.passkeys` o con un engine-auth sin `passkeys`                            | 501                                                                                              |
| Entrar con un enlace o un código por correo, o con SAML                                                   | No existe: [espera a engine-auth](../development/10-lo-que-falta.md#lo-que-espera-a-engine-auth) |
| Una ruta protegida con la pieza [`captcha`](./51-captcha.md), sin su respuesta                            | 400, código 450                                                                                  |
| Segundo factor por SMS                                                                                    | No existe                                                                                        |

`verifyEmail(token)` con un solo argumento sigue en el SDK, marcado como obsoleto, para que el código que ya lo usa
compile; falla al momento con `COMMAND_UNAVAILABLE` (108), sin mandar ninguna petición. Para verificar
el correo, la página del enlace llama a `ZenithUser.verifyEmail(email, token)`.

Los roles (`_Role` y los grupos de engine-auth) están en [Seguridad](./05-seguridad.md#roles).

## Problemas frecuentes

| Síntoma                            | Causa                                            | Solución                                                     |
| ---------------------------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| 503 en `/users` o `/login`         | Falta `engineAuth` en `zen.config.ts`            | Configurarlo y reiniciar                                     |
| 405 en `/login`                    | Se mandó con `GET`                               | `POST` con las credenciales en el cuerpo                     |
| 429 en `/login` o en `POST /users` | Más de 10 intentos por minuto por IP             | Esperar un minuto; en pruebas, abajo                         |
| 400 con código 204 al registrar    | Falta `email`                                    | Mandarlo                                                     |
| 503, código 100, con un `Bearer`   | Falta `libzutool_auth_core` (o `libzutool_auth`) | `SYNCBIN_LIB_DIR` (o `ZUTOOL_LIB_DIR`) o `engineAuth.libDir` |

### El límite de registros en pruebas

`POST /login` y `POST /users` comparten un contador por IP (`auth:<ip>`) de 10 peticiones por minuto; la undécima
responde 429 con código 155. El límite está fijo en el pipeline (`applyRateLimit`, en
`zenith-backend/src/core/pipeline.ts`): no hay un ajuste para subirlo. `rateLimit.requestsPerMinute` cambia el de las
demás rutas, no este. En pruebas que registran muchos usuarios:

- **Registra con la master key desde loopback.** Una petición con master key no pasa por el límite. Solo vale desde
  `127.0.0.1` y sin cabeceras de proxy, como en las pruebas locales.
- **Pon el contador a cero** entre bloques: `DELETE /ratelimit/auth:127.0.0.1` con la master key.
- **Agrupa:** reutiliza un usuario por archivo de pruebas en lugar de registrar uno por prueba.

Una API key, incluso con su propio límite, no salta este: una clave publicable va en cada cliente y no debe levantar
el freno contra la fuerza bruta.

## Usuarios en pruebas sin engine-auth

No hay un atajo que cree usuarios o sesiones sin engine-auth: cualquier camino así en el servidor podría acabar abierto
en producción. Hay dos formas:

- **Pruebas de integración:** el binario real de engine-auth, como las del monorepo (`ENGINE_AUTH_BIN` y
  `ZUTOOL_LIB_DIR`, con la ayuda `zenith-backend/tests/integration/_engine_auth_lab.ts`;
  [Pruebas](../development/02-pruebas.md#todo-en-local)).
- **Pruebas unitarias:** `user-manager.configure(engineAuth, { fetch, feature })` acepta un engine-auth falso (sus
  respuestas HTTP y el verificador de tokens), como hacen
  `zenith-backend/tests/unit/engine-auth-facade.test.ts` y `zenith-backend/tests/unit/session-handoff.test.ts`. Es
  una opción del código, no de `zen.config.ts`: un servidor arrancado con `zen dev` o en producción siempre usa el
  engine-auth y la biblioteca reales.

Sin `libzutool_auth_core` ni `libzutool_auth`, un proyecto con `engineAuth` ya arranca (la biblioteca se abre la primera vez que hace falta),
así que las pruebas que no tocan sesiones no la necesitan.

## Lo que no he comprobado

- La sesión por cookie en un Safari de Apple. En Chrome, Firefox y WebKit la prueba `sdk/Typescript/e2e/pq.e2e.mjs`
  entra, renueva, recarga y abre otra pestaña contra un Zenith real. La prueba de punta a punta del servidor (`tests/integration/device-cookie-e2e.test.ts`,
  engine-auth 0.4.0 real con su bloque `"sign": {}`, MongoDB y un servidor HTTP) firma las pruebas con la misma
  biblioteca `sign` de engine-auth, no con WebCrypto: inicio de sesión, renovación, rotación del token y de la cookie,
  la cookie reusada que revoca la sesión y la salida. El token corto que caduca y la gracia de 10 s se alcanzan
  moviendo las fechas de `_Session`, no esperando.
- El inicio de sesión con proveedores reales (Google, Apple, GitHub): las pruebas de integración usan engine-auth
  0.3.1 real con un proveedor OpenID Connect local (su JWKS y sus ID tokens firmados por la prueba, por `http` en
  loopback) y un `oauth2` local que imita el canje del código, el perfil y los correos de GitHub. El `code_verifier`
  (PKCE) del canje solo lo cubre una prueba unitaria.
- El `access_token` con `tokenCheck`: contra engine-auth 0.3.1 real y un `oauth2` local que imita
  `POST /applications/{clientId}/token` de GitHub (por `http` en loopback), no contra la API de GitHub. Vincular con un
  `access_token` (`PUT /users/<id>`) sigue el mismo camino en Zenith, pero solo el inicio de sesión tiene prueba con el
  engine-auth real.
- El aviso por correo de una forma de entrar nueva, con un correo falso que la prueba lee; no con un servidor SMTP.
- Las firmas de los ID tokens de engine-auth que Zenith comprueba: la prueba de integración, con las de engine-auth
  0.3.1; RS256 y EdDSA, solo por el código (WebCrypto), sin una prueba con claves de esos tipos.
- `Parse.User.logInWith` y `linkWith` del SDK de Parse: las pruebas mandan las peticiones que hacen, sin el SDK. La
  vinculación contra engine-auth real la prueban por el gestor de usuarios; el `PUT /users/<id>` por la CRUD, con un
  gestor falso.
- Las llaves de acceso con un navegador o una llave física: las pruebas usan un autenticador por software (ES256,
  atestación `none`). No he probado otros algoritmos, atestaciones ni `allowedAaguids`.
- Los usuarios anónimos con el SDK de Parse (`Parse.AnonymousUtils.logIn`): las pruebas mandan la petición que hace
  (`POST /users` con `authData.anonymous`) sin el SDK. El rechazo de un token anónimo real lo probaba una de
  integración contra engine-auth 0.2.1 con `anonymous.enabled`, que en 0.2.3 ya no existe; el refresco que trae un
  token anónimo y la vista de cuenta anónima en `/users/me` y en los flujos de cuenta, solo pruebas unitarias con un
  engine-auth falso.
- `auth_core` y la fachada `auth`, contra engine-auth 0.2.0 real solo en x86_64 Linux: el verificador con las dos
  bibliotecas y solo con la fachada (el CI, con engine-auth 0.3.1, ya solo prueba `auth_core`), y `engine/status` con y sin `mfa.totp`. El aviso de `ldap` lo cubre una prueba
  unitaria; `oidc` no lo comprueba Zenith, que no configura proveedores OIDC.

- Las sesiones (`/account/sessions…`), contra engine-auth 0.1.13 real solo con cuentas `local`, una instancia de
  Zenith y la base en memoria o en MongoDB: listar, cerrar una, cerrar las demás y las rutas de la master key. Que un
  cierre se lleve la familia de un traspaso lo cubre una prueba unitaria con un engine-auth falso.
- El modo de gracia contra engine-auth 0.1.16 real: `verifyBy` y `emailVerified` al registrarse, en `/login` y en
  `/users/me`; 202 y 204 al registrarse; `identifier_not_allowed`; y una cuenta caducada que barre engine-auth y
  borra la sincronización (adelantando su plazo en la base de engine-auth y esperando su barrido, porque `graceS` no
  baja de una hora). Esa prueba borra el `_User` directamente: el borrado por la CRUD, con sus triggers y LiveQuery,
  lo comprueban las pruebas unitarias. No he comprobado la sincronización con varias instancias reales a la vez, solo
  con dos en la misma prueba.
- Los nombres de usuario contra engine-auth 0.1.14 real: la comprobación, las tres razones al registrarse y al
  cambiarlo, y el aviso de una cuenta importada hasta que elige nombre. Con un `_User` creado al registrarse, el perfil
  guarda el nombre como lo mandó el cliente, no la forma que guarda engine-auth (`ＡＢＣ` frente a `ABC`); al cambiarlo
  con `POST /account/username`, sí la de engine-auth. La regla del SDK aproxima PRECIS y UTS #39 (sin la regla Bidi):
  coincide con los vectores de engine-auth, no la he contrastado con más nombres.
- Un usuario al que `engineAuth.mfa` exige el segundo factor no llega a sus sesiones hasta iniciar sesión con él: la
  política no las deja pasar, como al resto de rutas.
- El traspaso de sesión contra un engine-auth 0.1.6 real: las pruebas lo cubren con un engine-auth falso que sigue el
  contrato de `account/session-issue` tal como está descrito arriba.
- La función `requestPasswordReset` contra el proveedor `parse` de engine-auth: las pruebas la llaman directamente.
- El segundo factor con un proveedor LDAP en `mfa.providers`: las pruebas de punta a punta usan cuentas `local` de
  engine-auth (0.6.9 en el CI).
- La política `engineAuth.mfa` con roles heredados contra MongoDB: la prueba de punta a punta usa `requiredUsers`; los
  roles se cubren en las unitarias.

## Exportar y borrar los datos de una persona

Con la pieza `segmentation` (`features: { gdpr: true }`), dos rutas con acceso master atienden lo que pide el RGPD:

| Ruta                        | Qué hace                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET /gdpr/export/:userId`  | Su `_User`, sus objetos por clase y la ficha de sus archivos, sin credenciales (de sus sesiones, cuándo y cómo entró)               |
| `DELETE /gdpr/user/:userId` | Borra su cuenta de acceso, sesiones, claves, suscripciones push, archivos, objetos y, al final, su `_User`. Responde qué ha borrado |

Un objeto es suyo si lleva su id en `userId` o un puntero en `user`. Si algo falla a medias, responde con un error: repite
la petición y termina el trabajo. Con la pieza `compliance` queda anotado en `_AuditLog`, y siempre se emite el evento
`user.gdpr.erased`.

:::warning[Lo que se queda]

- Los archivos que subió para un cliente (`tenantId`) son del cliente: `keptFiles` dice cuántos son.
- Los objetos que la señalan con otro campo, como `owner` o `createdBy`, y los vectores: bórralos tú al recibir el evento.
- El registro de auditoría, que guarda su id, y las copias de seguridad hasta que caduquen.
- Las suscripciones push, si engine-push no está en marcha en esa máquina. El log lo avisa.
  :::

## Relacionado

- [Seguridad](./05-seguridad.md): ACL, CLP, roles, master key y API keys.
- [ADR-012](../investigations/adr/12-engine-auth.md): por qué los usuarios viven en engine-auth.
- Código: `zenith-backend/src/traits/auth/engine-auth.ts`.
