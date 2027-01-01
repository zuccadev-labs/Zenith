---
description: "Las rutas más usadas de Zenith en una sola página, con su acceso, y dónde está la referencia completa de la API."
tipo: referencia
---

# Referencia rápida

Las rutas que más vas a usar, agrupadas como en la documentación de Parse Server. Cada una lleva su acceso:
`public` (cualquiera), `user` (una sesión o una API key) o `master` ([Seguridad](./05-seguridad.md)). La
descripción completa de cada ruta, con parámetros, respuestas y ejemplos, está en la
[referencia de la API](../referencia/README.md).

## Objetos

| Método y ruta                                | Acceso | Qué hace                             |
| -------------------------------------------- | ------ | ------------------------------------ |
| `POST /classes/<Clase>`                      | public | Crea un objeto                       |
| `GET /classes/<Clase>/<objectId>`            | public | Lee un objeto                        |
| `PUT /classes/<Clase>/<objectId>`            | public | Actualiza un objeto                  |
| `DELETE /classes/<Clase>/<objectId>`         | public | Borra un objeto                      |
| `GET /classes/<Clase>`                       | public | Consulta objetos                     |
| `POST /classes/<Clase>/<objectId>/Increment` | public | Suma a un campo numérico             |
| `POST /batch`                                | public | Hasta 50 operaciones en una petición |
| `GET /aggregate/<Clase>`                     | master | Agrega o lista valores distintos     |

Son públicas como en Parse: sin sesión, deciden el CLP de la clase y el ACL de cada objeto
([Lecturas sin sesión](./05-seguridad.md#lecturas-sin-sesión)). Guía: [Objetos](./02-objetos.md) y
[Consultas](./03-consultas.md).

## Usuarios y sesiones

| Método y ruta                    | Acceso | Qué hace                                |
| -------------------------------- | ------ | --------------------------------------- |
| `POST /users`                    | public | Registra un usuario                     |
| `POST /login`                    | public | Inicia sesión                           |
| `POST /login/mfa`                | public | Segundo paso con el código TOTP         |
| `POST /verifyPassword`           | public | Comprueba una contraseña, sin sesión    |
| `POST /logout`                   | public | Cierra la sesión que manda la petición  |
| `GET /users/me`                  | public | El usuario de la sesión                 |
| `GET /sessions/me`               | public | La sesión actual                        |
| `GET /sessions`                  | user   | Tus sesiones en este Zenith             |
| `GET /sessions/<objectId>`       | user   | Una de tus sesiones                     |
| `DELETE /sessions/<objectId>`    | user   | Cierra una de tus sesiones              |
| `GET /users/<objectId>`          | public | El perfil propio (la master key, todos) |
| `PUT /users/<objectId>`          | public | Cambia el perfil propio                 |
| `POST /requestPasswordReset`     | public | Manda el enlace para otra contraseña    |
| `POST /verificationEmailRequest` | public | Manda el enlace de verificación         |
| `POST /account/handoff`          | public | Un código para pasar la sesión          |
| `POST /account/handoff/redeem`   | public | Canjea ese código por una sesión nueva  |
| `GET /account/mfa`               | user   | Estado del segundo factor               |
| `POST /account/mfa/totp/enroll`  | user   | Empieza a activarlo: secreto y QR       |
| `POST /account/mfa/totp/confirm` | user   | Lo activa; códigos de recuperación      |
| `POST /account/mfa/recovery`     | user   | Códigos de recuperación nuevos          |
| `POST /account/mfa/disable`      | user   | Lo desactiva con un código              |

`/logout`, `/users/me`, `/sessions/me`, `/users/<objectId>` y `/account/handoff` son públicas para el router y piden
la sesión dentro. Las de correo responden 501 sin las cuentas configuradas, y las de traspaso, sin
`engineAuth.handoff`. `POST /login` de una cuenta con segundo factor responde 401 (código 210) con un `mfaToken`
para `/login/mfa`. Las demás rutas de cuenta (`/account/*`) y la guía:
[Usuarios y sesiones](./04-usuarios-y-sesiones.md).

## Esquemas

| Método y ruta             | Acceso | Qué hace                                                                      |
| ------------------------- | ------ | ----------------------------------------------------------------------------- |
| `GET /schemas`            | master | Lista las clases                                                              |
| `POST /schemas/<Clase>`   | master | Crea una clase: campos, `classLevelPermissions` e `indexes`. 103 si ya existe |
| `GET /schemas/<Clase>`    | master | Lee una clase                                                                 |
| `PUT /schemas/<Clase>`    | master | Añade o quita campos, cambia los permisos o los índices                       |
| `DELETE /schemas/<Clase>` | master | Borra una clase vacía y su colección; con objetos, código 255                 |

`clp` sigue valiendo como nombre de `classLevelPermissions`, y las respuestas traen los dos.

## Cloud Code

| Método y ruta              | Acceso | Qué hace                                             |
| -------------------------- | ------ | ---------------------------------------------------- |
| `POST /functions/<nombre>` | public | Llama a una función; cada función decide quién puede |
| `POST /jobs/<nombre>`      | user   | Lanza un job (master key o key con `jobs:invoke`)    |
| `POST /hooks/functions`    | master | Registra una función que resuelve una URL externa    |
| `POST /hooks/triggers`     | master | Registra un trigger que resuelve una URL externa     |

Una función sin validador solo la llama la master key. Guía: [Cloud Code](./07-cloud-code.md) y
[Webhooks y hooks](./09-webhooks-y-hooks.md).

## Archivos

| Método y ruta                                    | Acceso | Qué hace                                    |
| ------------------------------------------------ | ------ | ------------------------------------------- |
| `POST /files/<nombre>`                           | user   | Sube un archivo                             |
| `POST /zen/uploads`                              | user   | Empieza una subida por partes               |
| `PATCH /zen/uploads/<id>`                        | user   | Añade bytes; con el último, crea el archivo |
| `HEAD /zen/uploads/<id>`                         | user   | Dice por dónde va                           |
| `DELETE /zen/uploads/<id>`                       | user   | La cancela                                  |
| `GET /zen/files/<nombre>/url`                    | user   | Pide una URL firmada                        |
| `GET /zen/files`                                 | user   | Lista los que subiste                       |
| `DELETE /zen/files/<nombre>`                     | user   | Borra uno que puedes escribir               |
| `PUT /zen/files/<nombre>/acl`                    | user   | Comparte el archivo                         |
| `GET /files/<objectId>/<nombre>?expires=…&sig=…` | public | Descarga con una URL firmada                |
| `GET /files/<nombre>`                            | master | Descarga por nombre                         |
| `DELETE /files/<nombre>`                         | master | Borra                                       |

`POST /files` y `/zen/uploads` figuran como `public` en la especificación porque `files.allowAnonymous` puede abrirlos; sin
esa opción piden sesión, API key o master key. Guía: [Archivos](./06-archivos.md).

## Tiempo real

| Método y ruta       | Acceso | Qué hace                                                                     |
| ------------------- | ------ | ---------------------------------------------------------------------------- |
| `GET /livequery`    | public | WebSocket de LiveQuery; pide la sesión dentro del socket                     |
| `GET /media/<sala>` | public | WebSocket de una sala de medios; pide la sesión al entrar                    |
| `/zen/calls/<sala>` | master | Llamadas grandes (`mediaSfu`): quién está, sacar, silenciar, cerrar y grabar |

Guía: [LiveQuery](./08-livequery.md) y [Medios en tiempo real](./12-medios-en-tiempo-real.md).

## Instalaciones y push

| Método y ruta                    | Acceso | Qué hace                                                                     |
| -------------------------------- | ------ | ---------------------------------------------------------------------------- |
| `POST /installations`            | public | Registra el dispositivo                                                      |
| `GET`, `PUT /installations/<id>` | public | Lee o cambia la instalación propia                                           |
| `POST /push`                     | master | Envía o programa un [push](./32-push.md) (pieza `push`, apagada por defecto) |

Guía: [Migrar desde Parse Server](./16-migrar-desde-parse-server.md#instalaciones-desde-el-dispositivo).

## Servidor

| Método y ruta       | Acceso | Qué hace                                                                           |
| ------------------- | ------ | ---------------------------------------------------------------------------------- |
| `GET /health`       | public | Si el servidor responde                                                            |
| `GET /ready`        | public | Si la base de datos y la caché responden                                           |
| `GET /version`      | public | La versión publicada del motor                                                     |
| `GET /openapi.json` | public | La especificación de este servidor                                                 |
| `GET /swagger`      | public | La misma especificación, para leerla en el navegador                               |
| `GET /zen/features` | master | Las piezas y si están encendidas ([Piezas](./10-piezas.md))                        |
| `GET /zen/api-keys` | user   | Las API keys: master key o `keys:manage` ([Seguridad](./05-seguridad.md#api-keys)) |

Todas, salvo `/openapi.json` y `/swagger`, piden el Application ID. Esas dos se cierran con `apiDocs: "master"`
([Producción](./13-produccion.md#antes-de-abrirlo-a-internet)).

## La especificación de tu servidor

Cada servidor sirve su propia especificación OpenAPI en `/openapi.json` y la enseña en `/swagger`. Describe
exactamente las rutas que ha montado, con las piezas que tienes encendidas, y añade `/functions/<nombre>` y
`/jobs/<nombre>` por cada función y job de tu Cloud Code.

Con las piezas por defecto, un servidor monta 374 rutas.
De ellas, 152 son `master`, 164 son `user` y 58 son públicas.
La especificación de este sitio describe 716 rutas con todas las piezas, y marca las de las piezas opcionales. Puedes descargarla en
[OpenAPI 3.1](pathname:///reference/openapi.json) o como
[colección de Postman](pathname:///reference/zenith.postman.json).

Para generarla sin arrancar el servidor:

```bash
zen generate openapi --out spec.json   # la especificación
zen generate docs                      # openapi.json y zenith.postman.json en --out; README.md y una página
                                       # por grupo de rutas en --md-out (./docs/referencia)
```

Dentro de un proyecto, `zen generate` lee `features` de `zen.config.ts`, así que describe tus rutas. El resto de
opciones está en [El comando zen](./19-cli-zen.md).

En la especificación, la `security` de cada operación dice su acceso:

| `security`                                                 | Acceso   |
| ---------------------------------------------------------- | -------- |
| `masterKey`                                                | `master` |
| `sessionToken`, `apiKeyBearer`, `apiKeyHeader`, `jwtRs256` | `user`   |
| vacía                                                      | `public` |

## Relacionado

- [Las clases del SDK](./80-clases-del-sdk.md): qué clase usar para cada cosa.
- [Referencia de la API](../referencia/README.md): cada ruta, con parámetros, respuestas y un ejemplo.
- [Errores](./18-errores.md).
- [Cómo se genera la OpenAPI](../development/03-openapi.md), por dentro, y
  [cómo se regenera la referencia del sitio](../development/03-openapi.md#la-referencia-del-sitio).
