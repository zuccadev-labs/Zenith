---
description: "Qué funciona igual que en Parse Server, qué cambia a propósito, qué falta todavía y cómo preparar una app de Parse para pasar a Zenith."
tipo: explicacion
---

# Migrar desde Parse Server

Los SDK de Parse hablan con Zenith por las mismas rutas y cabeceras, y casi todos los códigos de error coinciden. El
de JavaScript, que manda las credenciales y el método en el cuerpo en lugar de en cabeceras, también: está probado
con `parse` 8.7.0, en Deno y en Chrome (registro, objetos con `Parse.ACL`, consultas, archivos con `Parse.File`,
LiveQuery, `Parse.Config` y `Parse.Schema.purge`). Para LiveQuery, `Parse.liveQueryServerURL` apunta a `/livequery?appId=<tu
App ID>` ([LiveQuery](./08-livequery.md#con-el-sdk-de-parse-para-js)).
Lo que cambia, cambia sobre todo a propósito, para que el servidor no dependa de que el cliente se porte bien. Esta
página reúne las diferencias para que sepas qué revisar antes de cambiar de servidor.

## Lo que funciona igual

| Qué              | Rutas                                                                          |
| ---------------- | ------------------------------------------------------------------------------ |
| Objetos          | `/classes/<Clase>`, `/classes/<Clase>/<objectId>`, `/batch`, `/aggregate`      |
| Usuarios         | `POST /users`, `POST /login`, `POST /logout`, `/users/me`, `/sessions/me`      |
| Esquemas         | `/schemas`, `/schemas/<Clase>`                                                 |
| Cloud Code       | `/functions/<nombre>`, `/jobs/<nombre>`, triggers de objetos, archivos y login |
| Cloud Code Hooks | `/hooks/functions`, `/hooks/triggers`                                          |
| Archivos         | `/files/<nombre>`                                                              |
| Instalaciones    | `/installations`                                                               |
| LiveQuery        | El protocolo de LiveQuery por WebSocket, en `/livequery`                       |
| Cabeceras        | `X-Parse-Application-Id`, `X-Parse-Session-Token`, `X-Parse-Master-Key`        |
| Errores          | `{ "code": …, "error": "…" }`, con casi todos los números de Parse             |

Las cabeceras también se aceptan con el prefijo `Zen-` (`Zen-Application-Id`, `Zen-Session-Token`…). Los códigos
de error que no coinciden están en [Errores](./18-errores.md#diferencias-con-parse-server).

## Lo que cambia a propósito

| En Parse Server                                     | En Zenith                                              |
| --------------------------------------------------- | ------------------------------------------------------ |
| La master key vale desde cualquier sitio            | Solo desde la máquina del servidor                     |
| Un cliente crea una clase al guardar en ella        | La clase tiene que estar definida antes                |
| Un objeto sin ACL es público                        | Es solo de quien lo crea                               |
| Una función de Cloud Code la llama cualquiera       | Solo la master key, salvo que la abras                 |
| Las contraseñas están en `_User`                    | Las cuentas están en engine-auth; `_User` es el perfil |
| `GET /login?username=…`                             | Solo `POST /login`: responde 405 a `GET`               |
| Una REST API key única                              | API keys con scopes, lista de IP y rotación            |
| Crear y actualizar responden con unos pocos campos  | Responden con el objeto entero                         |
| Un hook `after*` que falla puede romper la petición | Se registra en el log y no deshace nada                |
| Sin sesión se lee un objeto sin ACL                 | Sin sesión solo se lee lo que tiene `*` en el ACL      |
| El CLP por defecto deja escribir sin sesión         | Escribir sin sesión pide un CLP `*` puesto a propósito |
| La URL de un archivo vale para siempre              | Es firmada, caduca en una hora y se renueva al leer    |
| Un archivo lo lee quien tenga su URL                | Solo quien sube, salvo `files.publicRead` o su ACL     |
| Cambiar la contraseña con `PUT /users/<id>`         | Responde 501: la contraseña está en engine-auth        |
| El registro (`POST /users`) cabe en un `/batch`     | Se manda solo: dentro de un lote responde 119          |

Cada fila tiene su explicación en la página del tema: [Seguridad](./05-seguridad.md) para la master key, el ACL,
los CLP, las lecturas sin sesión y las API keys; [Objetos](./02-objetos.md) para las respuestas;
[Cloud Code](./07-cloud-code.md) para las funciones; [Usuarios y sesiones](./04-usuarios-y-sesiones.md) para las
cuentas y el perfil; [Archivos](./06-archivos.md) para las URL; [Objetos](./02-objetos.md#lotes) para el registro
dentro de un lote.

### ¿Por qué?

Parse Server confía en que la master key no salga del servidor y en que el cliente no invente clases ni olvide un
ACL. Preferí que el servidor no dependa de eso. A cambio, una app de Parse que use la master key desde fuera, o que
cree clases desde el cliente, necesita cambios antes de migrar. Las decisiones están en
[ADR-012](../investigations/adr/12-engine-auth.md), [ADR-013](../investigations/adr/13-composition-and-access.md),
[ADR-014](../investigations/adr/14-classes-for-users.md) y [ADR-015](../investigations/adr/15-api-key-access-policy.md).

## Lo que falta

| Qué                                                       | Qué pasa hoy                                       |
| --------------------------------------------------------- | -------------------------------------------------- |
| Registro sin email, usuarios anónimos, `authData` y OAuth | No existen: engine-auth pide el email al registrar |
| `$select` y `$dontSelect`                                 | No existen                                         |
| Fechas, GeoPoints y relaciones con ScyllaDB               | Solo con MongoDB                                   |
| Lotes de más de 50 operaciones                            | Responden 400; un lote no es una transacción       |
| Listar `/sessions`                                        | No existe: las sesiones están en engine-auth       |
| Esquema GraphQL de Parse                                  | `/graphql` existe, con un esquema genérico         |
| Copiar los datos de una base de Parse                     | No hay herramienta                                 |

Recuperar la contraseña, verificar el correo y cambiar la contraseña, el email o el nombre de usuario van por
`/account/…` (`/account/resetPassword`, `/account/verifyEmail`, `/account/password`, `/account/email`,
`/account/username`), no por las rutas de Parse; sin un proveedor de correo configurado, las que envían correo
responden 501 ([Usuarios y sesiones](./04-usuarios-y-sesiones.md)).

`/config` y `/serverInfo` vienen con la pieza `parseConfig`, encendida por defecto. `DELETE /purge/<Clase>` vacía
una clase tuya con la master key, pero no las del servidor (`_User`, `_Role`…).

`POST /push` existe con la pieza `push` encendida (viene apagada) y solo para la master key: envía a las
instalaciones que eligen `channels` y `where`. LiveQuery pide una sesión para suscribirse y solo ve los cambios que
pasan por `/classes`, `/batch` y Cloud Code ([LiveQuery](./08-livequery.md)).

## Instalaciones desde el dispositivo

Un SDK de Parse da de alta su dispositivo al arrancar, antes de que nadie inicie sesión. Por eso `POST
/installations`, `GET /installations/<id>` y `PUT /installations/<id>` están abiertas sin credenciales, con estas
reglas:

- **Cada dispositivo ve solo la suya.** La identifica su `X-Parse-Installation-Id`, que todos los SDK de Parse
  mandan, y el usuario con el que se creó, si había sesión. Para cualquier otro no existe (código 101). Sin sesión,
  la cabecera es obligatoria para registrarla.
- **Registrar otra vez** el mismo `installationId` actualiza la instalación y responde 200, si es tuya. Si es de
  otro dispositivo, responde 409 y no la toca.
- **Campos que acepta:** `installationId`, `deviceType`, `deviceToken`, `pushType`, `GCMSenderId`, `channels`
  (también con `AddUnique` y `Remove`), `badge` (también con `Increment`), `appVersion`, `appName`,
  `appIdentifier`, `parseVersion`, `timeZone`, `localeIdentifier` y `user`, que solo puede apuntar a ti. Otro campo
  responde 400 con el código 105. El ACL lo pone el servidor.
- **`installationId` y `deviceType`** no cambian después de crearla.
- **Listar, contar y borrar** instalaciones es solo de la master key.

Con una API key sin sesión vale lo mismo que sin sesión; la key necesita `data:create` para registrar y
`data:write` para actualizar.

:::note[Diferente de Parse]
En Parse Server, quien conoce el `objectId` de una instalación la lee y la cambia. En Zenith, solo su dispositivo o
su usuario: un `objectId` filtrado no sirve para redirigir los push de otro.
:::

## Cómo se guardan los datos en MongoDB

Como en Parse Server: las fechas (`{"__type": "Date"}`, `createdAt` y `updatedAt`) son fechas BSON, los `GeoPoint`
son puntos GeoJSON con un índice `2dsphere`, y cada relación vive en su colección `_Join:<campo>:<Clase>`, con
`owningId` y `relatedId`. Lo que cambia respecto a una base de Parse Server son los nombres: `objectId` es `_id` y
`createdAt` y `updatedAt` se llaman así, no `_created_at` y `_updated_at`.

Hasta la versión 0.2, Zenith guardaba `createdAt` como texto y las fechas y los `GeoPoint` como el objeto JSON que
mandaba el cliente. La migración `002_parse_values_as_bson` los convierte al arrancar, una sola vez, y el servidor lee
los dos formatos, así que responde lo mismo antes y después. Un campo de texto que no es `createdAt` ni `updatedAt`
sigue siendo texto aunque parezca una fecha.

## Cómo preparar tu app

1. **Define tus clases** con `/schemas` o con `Zen.Cloud.defineSchema`, con sus CLP en `classLevelPermissions`
   ([Seguridad](./05-seguridad.md#permisos-de-clase-clp)).
2. **Revisa los ACL.** Si tu app contaba con que un objeto sin ACL fuera público, manda el ACL explícito
   (`{"*": {"read": true}}`).
3. **Abre tus funciones de Cloud Code** con `requireUser: true` o `public: true` ([Cloud Code](./07-cloud-code.md)).
4. **Saca la master key de los clientes.** Lo que hacían con ella pasa a una función de Cloud Code, a una API key
   o a un `Zen-Internal-Token`.
5. **Mueve las cuentas a engine-auth.** Las contraseñas pasan a engine-auth y el `objectId` de cada `_User` pasa a
   ser su `sub` de engine-auth ([Usuarios y sesiones](./04-usuarios-y-sesiones.md)).
6. **Revisa los roles.** `_Role` cuenta como en Parse, con `users` y `roles` como listas de punteros; los grupos
   de engine-auth cuentan también ([Roles](./05-seguridad.md#roles)).
7. **Revisa lo que se lee sin sesión.** Lo que deba verse sin sesión necesita `*` en su ACL, y escribir sin sesión,
   un CLP que lo diga ([Lecturas sin sesión](./05-seguridad.md#lecturas-sin-sesión)).
8. **Fija `publicServerURL`** para que las URL de los archivos salgan con la dirección pública
   ([Archivos](./06-archivos.md)).
9. **Compara los códigos de error** que tu app trata a mano con [Errores](./18-errores.md#diferencias-con-parse-server).

:::caution
Servir con Zenith una base MongoDB creada por Parse Server no está probado.
:::

## Relacionado

- [Primeros pasos](./01-primeros-pasos.mdx).
- [Referencia rápida](./17-referencia-rapida.md).
- [ADR-009](../investigations/adr/09-api-parity-closure.md): la paridad con la API de Parse.
