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
  se trata como anónimo.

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
    // provider: "local" (por defecto) o el id de un proveedor LDAP de engine-auth
    // sessionLength: en segundos; por defecto 90 días, el máximo de engine-auth
  },
};
```

Zenith comprueba los tokens en local, contra las claves públicas de engine-auth (su JWKS) en caché, con la biblioteca
`libzutool_auth`. Si no está en `$ZUTOOL_LIB_DIR`, indica su carpeta con `libDir`.

:::note[¿Por qué engine-auth?]

Quería un solo emisor de identidad para todo el ecosistema y que un servidor sin él no arrancara a medio proteger.
La decisión está en [ADR-012](../investigations/adr/12-engine-auth.md).

:::

## Registrar un usuario

`username`, `password` y `email` son obligatorios.

```ts title="SDK"
import { Zenith, ZenithUser } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "miapp", serverURL: "http://localhost:1337" });

const user = new ZenithUser();
user.username = "alice";
user.email = "alice@example.com";
user.password = "a-long-passphrase";
await user.signUp(); // a partir de aquí, alice tiene sesión
```

```bash title="curl"
curl -X POST http://localhost:1337/users \
  -H "X-Parse-Application-Id: miapp" -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"a-long-passphrase","email":"alice@example.com"}'
```

Responde 201:

```json
{ "objectId": "6750c3…", "createdAt": "2026-12-03T10:00:00.000Z", "sessionToken": "r:9f2c…" }
```

La cuenta se crea en engine-auth y el perfil en la clase `_User`. Su `objectId` es el identificador de la cuenta en
engine-auth (el `sub` de sus tokens), así que las ACL y los punteros a `_User` funcionan como siempre.

| Falta o sobra                                   | Respuesta |
| ----------------------------------------------- | --------- |
| Sin `email`                                     | 400, 204  |
| Sin `password`                                  | 400, 201  |
| Un campo que empieza por `_` o lleva `$` o `.`  | 400, 105  |
| Más de 10 intentos por minuto desde la misma IP | 429, 155  |

:::note[Diferente de Parse]

El email es obligatorio, porque engine-auth identifica las cuentas por él: su `POST /api/signup` lo pide (lo
comprobé con engine-auth 0.1.1, que responde «Enter a valid e-mail address.» sin él). Registrar solo con usuario y
contraseña, como Parse, necesita ese cambio en engine-auth antes que en Zenith. Tampoco hay usuarios anónimos ni
registro con `authData` (Facebook, Apple…).

:::

## Iniciar sesión

Con el nombre de usuario o con el email.

```ts title="SDK"
const alice = await ZenithUser.logIn("alice", "a-long-passphrase");
```

```bash title="curl"
curl -X POST http://localhost:1337/login \
  -H "X-Parse-Application-Id: miapp" -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"a-long-passphrase"}'
```

La respuesta trae el usuario y su `sessionToken`.

:::note[Diferente de Parse]

`GET /login` responde 405: las credenciales no van en la URL, porque acaban en los logs de acceso y en el historial
del navegador. Los SDK de Parse ya usan `POST`.

:::

## Usar la sesión

El SDK guarda la sesión y la manda en cada petición. Con curl, añade `X-Parse-Session-Token: r:…` (o
`Authorization: Bearer r:…`).

```ts title="SDK"
await ZenithUser.currentAsync(); // el usuario guardado en el almacenamiento del SDK
await ZenithUser.become(token); // retomar una sesión a partir de su token
```

```bash title="curl"
curl http://localhost:1337/users/me \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION"
```

`GET /users/me` devuelve el usuario y `GET /sessions/me`, la sesión. `ZenithUser.current()` solo mira la memoria: al
cargar la página vale `null` hasta que `currentAsync()` lee el almacenamiento. En React tienes `useZenithUser`, de
`@zuccadev-labs/zenith-client/react`.

## Cerrar sesión

```ts title="SDK"
await ZenithUser.logOut();
```

```bash title="curl"
curl -X POST http://localhost:1337/logout \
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
curl -X PUT http://localhost:1337/users/$USER_ID \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" -d '{"nickname": "Ali"}'
```

| Petición                                                            | Respuesta                              |
| ------------------------------------------------------------------- | -------------------------------------- |
| `GET` o `PUT /users/<su id>` con su sesión                          | 200, sin `authData` ni datos de acceso |
| El perfil de otro usuario, también con `include`                    | 404, código 101                        |
| `password`, `username` o `email`                                    | 501, código 108: van por `/account/*`  |
| `emailVerified`, `authData`, `ACL`, `roles`, `sessionToken`         | 403, código 119                        |
| Listar `/users`, borrar o crear con `/classes/_User`                | Solo la master key                     |
| Un perfil cuyo ACL puso la master key y no deja escribir a su dueño | 404, código 101                        |

Cambiar la contraseña, el nombre de usuario o el email no se hace en el perfil: son los datos con los que
engine-auth da acceso, y cambiarlos solo en `_User` dejaría el perfil diciendo una cosa y el login otra. Se cambian con
las rutas de la cuenta, que siguen.

## Recuperar la contraseña, verificar el correo y cambiar los datos de acceso

Con la sesión del usuario (`X-Parse-Session-Token`), salvo las tres primeras, que son públicas:

| Ruta                             | Cuerpo                        | Qué hace                                                                                   |
| -------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------ |
| `POST /requestPasswordReset`     | `email`                       | Envía un enlace para elegir otra contraseña. Responde `{}` exista o no la cuenta           |
| `POST /account/resetPassword`    | `email`, `token`, `password`  | Pone la contraseña nueva con el código del enlace y cierra todas las sesiones de la cuenta |
| `POST /verificationEmailRequest` | `email`                       | Envía el enlace de verificación. Responde `{}` exista o no la cuenta                       |
| `POST /account/verifyEmail`      | `email`, `token`              | Marca el correo como verificado (`emailVerified`)                                          |
| `POST /account/password`         | `currentPassword`, `password` | Cambia la contraseña; mantiene esta sesión, cierra las demás y avisa por correo            |
| `POST /account/email`            | `email`, `currentPassword`    | Cambia el correo; el nuevo queda sin verificar y recibe el enlace, y el anterior, un aviso |
| `POST /account/username`         | `username`                    | Cambia el nombre de usuario (3 a 64 letras, dígitos, `.`, `_` o `-`)                       |

- **Los enlaces** apuntan a páginas de tu app (`accountLinks` en [Producción](./13-produccion.md)), con el código y el
  correo en la URL. La página los envía a `/account/resetPassword` o `/account/verifyEmail`. El código sirve una vez:
  15 minutos para la contraseña y 24 horas para el correo, con un número limitado de intentos.
- **Nada delata si un correo tiene cuenta**: las peticiones responden igual. Hay un límite de 3 correos por hora y
  dirección, y de 10 por hora y IP.
- **La contraseña** necesita al menos los caracteres de `engineAuth.passwordMinLength` (8 por defecto). Cambiar la
  contraseña o el correo pide la actual: una sesión robada no basta para quedarse con la cuenta.
- **`Zen.Cloud.beforePasswordResetRequest`** corre antes de enviar el enlace: si lanza un error, la petición se
  rechaza con ese mensaje.

| Error                                    | Código    |
| ---------------------------------------- | --------- |
| Falta el correo / el correo no es válido | 204 / 125 |
| El enlace es incorrecto o ha caducado    | 142       |
| La contraseña actual no es correcta      | 101       |
| El correo o el usuario ya existen        | 203 / 202 |
| Demasiadas peticiones                    | 155 (429) |
| Sin configurar en el servidor            | 501       |

## Login como funciones de Cloud Code

Algunos clientes solo saben llamar a `POST /functions/<nombre>`, como el proveedor `parse` de engine-auth, que antes
hablaba con un Parse Server con estas funciones propias. Con la pieza `authFunctions` encendida, Zenith las sirve
sobre sus mismos usuarios y sesiones:

| Función                       | Entrada                | Respuesta (`result`)   |
| ----------------------------- | ---------------------- | ---------------------- |
| `loginUser`                   | `username`, `password` | `{sessionToken, user}` |
| `getCurrentUser` (con sesión) | nada                   | `{user}`               |
| `logoutUser`                  | `sessionToken`         | `{ok: true}`           |
| `requestPasswordReset`        | `email`                | 141: aún no disponible |

`username` puede ser el nombre de usuario o el correo. `user` es `{objectId, username, email, fullName, active,
roles}`, con los roles de `_Role`. Los errores conservan los códigos de Parse: 101 con credenciales incorrectas y 209
con una sesión que no vale.

## Límites

| Qué                                                                                                       | Qué pasa                     |
| --------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `POST /requestPasswordReset` y `POST /verificationEmailRequest` sin configurar las cuentas en el servidor | 501                          |
| MFA                                                                                                       | No existe                    |
| `ZenithUser.verifyEmail` y `ZenithUser.linkWith`                                                          | Fallan en el cliente con 108 |
| Usuarios anónimos, `authData`, OAuth                                                                      | No existen                   |
| Cambiar `password`, `username` o `email` con `PUT /users/<id>`                                            | 501: usa `/account/*`        |
| La función `requestPasswordReset` de `authFunctions`                                                      | 141: usa la ruta             |

`verifyEmail` y `linkWith` siguen en el SDK, marcados como obsoletos, para que el código que ya los usa compile;
fallan al momento con `COMMAND_UNAVAILABLE` (108), sin mandar ninguna petición. Para verificar el correo, la página del
enlace llama a `POST /account/verifyEmail`.

Los roles (`_Role` y los grupos de engine-auth) están en [Seguridad](./05-seguridad.md#roles).

## Problemas frecuentes

| Síntoma                            | Causa                                 | Solución                                 |
| ---------------------------------- | ------------------------------------- | ---------------------------------------- |
| 503 en `/users` o `/login`         | Falta `engineAuth` en `zen.config.ts` | Configurarlo y reiniciar                 |
| 405 en `/login`                    | Se mandó con `GET`                    | `POST` con las credenciales en el cuerpo |
| 429 en `/login` o en `POST /users` | Más de 10 intentos por minuto por IP  | Esperar un minuto                        |
| 400 con código 204 al registrar    | Falta `email`                         | Mandarlo                                 |

## Relacionado

- [Seguridad](./05-seguridad.md): ACL, CLP, roles, master key y API keys.
- [ADR-012](../investigations/adr/12-engine-auth.md): por qué los usuarios viven en engine-auth.
- Código: `zenith-backend/src/traits/auth/engine-auth.ts`.
