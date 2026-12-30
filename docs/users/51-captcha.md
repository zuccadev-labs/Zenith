---
description: "Pedir un CAPTCHA (Cloudflare Turnstile, hCaptcha o reCAPTCHA) en el registro, el inicio de sesión, el correo de contraseña y las funciones de Cloud Code que elijas."
tipo: guia
---

# ¿Cómo pido un CAPTCHA para frenar a los bots?

Con la pieza `captcha`. Tú dices en qué rutas y funciones hace falta; tu página pinta el widget del proveedor y manda su
respuesta en la cabecera `Zen-Captcha-Token`, y Zenith la comprueba con el proveedor antes de ejecutar nada. Viene
apagada.

## Encenderla

```ts title="zen.config.ts"
createZenithApp({
  // …
  features: { captcha: true },
  captcha: {
    provider: "turnstile", // o "hcaptcha", "recaptcha" (v2) o "recaptcha-v3"
    hostnames: ["www.example.com"],
    routes: ["signup", "login", "password_reset", "email_verification"],
    functions: ["contacto"],
  },
});
```

El secreto del proveedor solo se lee del entorno: `ZENITH_CAPTCHA_SECRET`. En un servidor con varias apps, cada una puede
nombrar su variable con `captcha.secretEnv`.

Zenith no arranca si falta el secreto, si `hostnames` está vacío, si no proteges nada o si, en producción, el secreto es
una de las claves de prueba del proveedor, que aceptan cualquier respuesta.

| En `routes`          | Protege                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `signup`             | `POST /users`: el registro, y también entrar con un proveedor (`authData`), que usa la misma ruta  |
| `login`              | `POST /login`, `POST /verifyPassword`, y la función `loginUser` si tienes la pieza `authFunctions` |
| `password_reset`     | `POST /requestPasswordReset`, y la función `requestPasswordReset` de `authFunctions`               |
| `email_verification` | `POST /verificationEmailRequest`                                                                   |

En `functions` van los nombres exactos de tus funciones de Cloud Code. Compruébalo llamando a cada una sin la cabecera:
tiene que responder 450. Un nombre mal escrito no protege nada: al arrancar, Zenith avisa en el log
de los que no corresponden a ninguna función.

## En tu página

```html title="Turnstile"
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<div class="cf-turnstile" data-sitekey="TU_SITEKEY" data-action="login" data-callback="resuelto"></div>
```

```ts title="SDK de Zenith"
await ZenithUser.logIn("ana", clave, { captchaToken });
await ZenithCloud.run("contacto", { texto }, { captchaToken });
```

`signUp`, `logInWith`, `requestPasswordReset` y `requestEmailVerification` aceptan la misma opción. Con otro cliente,
manda la cabecera `Zen-Captcha-Token`; no va en el cuerpo, así que no acaba en tus objetos.

**La acción importa** con Turnstile y reCAPTCHA v3: tiene que ser el nombre de la ruta (`login`, `signup`…) o, para una
función, su nombre con `_` en lugar de lo que no sea letra, número o `_`, y como mucho 32 caracteres (`contacto.enviar`
es `contacto_enviar`). Así la respuesta de un formulario no abre otro. hCaptcha y reCAPTCHA v2 no la dan.

Cada respuesta vale una vez. Si el inicio de sesión falla por la contraseña, pide otra al widget (`turnstile.reset()`)
antes de reintentar.

## Lo que se comprueba

- El proveedor la acepta: no ha caducado y nadie la ha usado.
- Se resolvió en uno de tus `hostnames`.
- La acción es la de esta ruta, si el proveedor la da.
- Con reCAPTCHA v3, la puntuación llega a `minScore` (0,5 si no dices otra).
- No se ha usado antes en ninguna réplica. Zenith guarda su hash 15 minutos, nunca la respuesta.

Solo el acceso master se lo salta. Una API key, una sesión abierta o un agente por MCP también tienen que resolverlo.

## Si algo falla

La respuesta es el código 450 (`CAPTCHA_FAILED`) y `reason` dice por qué:

| `reason`      | HTTP | Qué hacer                                                                    |
| ------------- | ---- | ---------------------------------------------------------------------------- |
| `missing`     | 400  | Pintar el widget y mandar su respuesta                                       |
| `rejected`    | 400  | Pedir otra respuesta al widget y repetir                                     |
| `unavailable` | 503  | Reintentar en un momento: el proveedor no contesta, o no reconoce tu secreto |

Cuando es culpa de la configuración (un sitio que no está en `hostnames`, una acción distinta o un secreto que el
proveedor no acepta), el log del servidor dice cuál.

### Cuando el proveedor no contesta

`onUnavailable` decide, y por defecto es `"refuse"`: nadie se registra ni entra hasta que vuelva. Con `"allow"` la
petición pasa y queda un aviso en el log; siguen valiendo los límites por dirección y por cuenta. Elígelo si te importa
más que tus usuarios entren que parar bots durante la caída. Un secreto que el proveedor no reconoce no cuenta como
caída: se rechaza siempre.

`timeoutMs` es cuánto se le espera: 5 segundos.

## Otro proveedor

`provider` acepta un objeto con `name` y `verify({ token, secret, remoteIp, timeoutMs })`, que devuelve
`{ result: "passed", hostname }`, `refused`, `unavailable` o `misconfigured`. Con `actions: true`, Zenith exige además
que `action` coincida.

## La dirección del usuario

Zenith manda al proveedor la dirección IP del cliente cuando la conoce, porque le sirve para juzgar la respuesta. Con
`sendClientIp: false` no la manda. Dilo en tu política de privacidad: el widget ya habla con el proveedor desde el
navegador.

## Límites

- `POST /login/mfa` y las llaves de acceso no lo piden: el segundo paso necesita el `mfaToken` del primero, y una llave
  no se adivina.
- Protege las puertas de Zenith. Si publicas engine-auth en Internet, sus propias rutas (`/api/login`, `/api/signup`) no
  pasan por aquí.
- Con `login` protegido, lo que inicia sesión sin un navegador delante (un cliente que usa `loginUser`, por ejemplo) deja
  de poder entrar. Los dos paneles, el
  [de desarrollo](./42-panel-de-desarrollo.md#si-tu-zenith-pide-un-captcha-para-entrar) y el
  [del negocio](./60-panel-del-negocio.md#si-tu-zenith-pide-un-captcha-para-entrar), pintan el widget si les das su clave
  de sitio.

## Probarlo

Turnstile, hCaptcha y reCAPTCHA v2 publican claves de prueba que no necesitan cuenta. Con ellas, `hostnames` tiene que
llevar el sitio que contestan: `example.com`, `dummy-key-pass` y `testkey.google.com`. Turnstile no devuelve la acción
con su clave de prueba, así que ahí la petición se rechaza: prueba el recorrido entero con hCaptcha o con una clave tuya.

## Lo que no he comprobado

- reCAPTCHA v3 contra Google: no tiene claves de prueba. Su respuesta está probada con un doble.
- Una respuesta de un navegador real con claves de producción. Contra los tres proveedores solo he usado las de prueba.

## Relacionado

- [Usuarios y sesiones](./04-usuarios-y-sesiones.md), [Seguridad](./05-seguridad.md#límites-de-peticiones) y
  [Errores](./18-errores.md).
- Código: `zenith-backend/src/traits/captcha/`.
