---
description: "Llevar un proyecto de zen a producción: el binario, el modo producción, los plugins, la base de datos, varias réplicas y las variables de entorno del motor."
tipo: guia
---

# Producción

Para producción compilas el proyecto en un binario con `zen compile`, que arranca ya en modo producción. Este modo
endurece el arranque: Cloud Code y plugins quedan fijados dentro del binario y nada inseguro tiene un valor por
defecto.

## Compilar el binario

```bash
zen compile --output miapp-server
```

Genera un único binario con `zen.config.ts`, `cloud/` y `plugins/` dentro. El binario no lleva el `.env`: al
arrancar lee `ZENITH_APP_ID`, `ZENITH_MASTER_KEY` y `ZENITH_DATABASE_URI` del entorno.

`zen deploy` compila el mismo binario y, según el destino, hace algo más:

```bash
zen deploy                  # solo el binario, en ./zenith-server
zen deploy --target docker  # además, docker build con tu ./Dockerfile
zen deploy --target k8s     # además, escribe k8s/zenith-deploy.yaml, sin aplicarlo
```

El manifiesto es un punto de partida: [lo que le falta](./19-cli-zen.md#lo-que-falta-en-el-manifiesto-de-kubernetes).

Las opciones de cada destino están en [El comando zen](./19-cli-zen.md#zen-deploy).

## Qué cambia en modo producción

El binario de `zen compile` arranca en modo producción. Fuera de él, lo activas con `--mode=production` o con
`ZENITH_MODE=production`.

| Qué                                                                    | En desarrollo                                          | En producción                                       |
| ---------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------- |
| Cloud Code                                                             | Se importa de `cloud/` al arrancar                     | El que `zen compile` enlazó en el binario           |
| Plugins                                                                | Se comprueban y se importan de `plugins/`              | Los del binario, comprobados al compilar            |
| `plugins.lock.json`                                                    | Opcional; si existe, se respeta                        | Obligatorio si hay plugins `.ts` o `.js`            |
| Un plugin alterado o roto                                              | Detiene el arranque                                    | Detiene el arranque                                 |
| Key de arranque (`sk_live_`)                                           | Si no hay keys y hay terminal (`ZENITH_BOOTSTRAP_KEY`) | No se crea                                          |
| RustFS sin credenciales                                                | Usa `admin`/`admin`, con un aviso                      | Sin credenciales: el almacenamiento falla al usarse |
| Límites de peticiones                                                  | En memoria (`rateLimit.store: "memory"`)               | En MongoDB (`"mongo"`)                              |
| Fan-out de LiveQuery                                                   | Local (`liveQuery.fanout: "local"`)                    | MongoDB (`"mongo"`)                                 |
| `trustedProxies` vacío                                                 | Nada                                                   | Aviso al arrancar                                   |
| Master key por HTTP                                                    | Encendida, solo desde la máquina                       | Apagada salvo `ZENITH_MASTER_KEY_HTTP=on`           |
| Una línea de log por petición                                          | Sí                                                     | No, salvo `ZENITH_REQUEST_LOG=on`                   |
| Secretos de webhooks sin `WEBHOOK_SECRETS_KEY`                         | En claro, con aviso                                    | Crear un endpoint o rotar su secreto falla          |
| Credenciales de buzones y calendarios sin `ZENITH_CHANNEL_SECRETS_KEY` | En claro, con aviso                                    | Guardarlas falla (503)                              |
| `ZENITH_WEBHOOKS_ALLOW_PRIVATE`                                        | Abre `http` y destinos privados                        | Se ignora, con aviso                                |

Cambiar `cloud/` o un plugin exige compilar otra vez: el binario no lee la carpeta `plugins/` que tenga al lado.

## Plugins: lock y firmas

`zen plugins-lock` escribe `plugins.lock.json` con el SHA-256 de cada plugin. En producción solo se cargan los
plugins que figuran en él con ese hash.

```bash
zen plugins-lock
```

Si usas un trust store de autores (`zen plugin`), cada plugin necesita además su `<archivo>.manifest.json`
firmado:

```bash
zen plugin sign plugins/my-plugin.ts --author=acme
```

El trust store del proyecto es `.zenith/trusted-keys.json` (`zen plugin trust`) y va en git: sin él, una compilación del CI no
comprueba las firmas.

Un plugin sin manifiesto, con una firma que no cuadra o con un hash distinto detiene el arranque.

:::tip

En desarrollo, `ZENITH_ALLOW_UNVERIFIED_PLUGINS=true` salta un plugin que no pasa sus comprobaciones, con un aviso
en el log. En producción esa variable no cuenta.

:::

## La base de datos

La base de MongoDB de la app es la que nombra la ruta de `databaseURI`: `shop` en
`mongodb://db:27017/shop?replicaSet=rs0`. Si la URI no nombra ninguna, se usa el `appId`. Con el `.env` de
`zen init` las dos coinciden.

En esa base van tus clases, la colección `_GlobalConfig` con las claves de firma y la del fan-out de LiveQuery. Un
nombre que MongoDB no acepta (con `.`, `/`, `$` o espacios) detiene el arranque. Sin `databaseURI`, el motor se
conecta a `mongodb://localhost:27017`.

Si MongoDB no responde, las peticiones que lo necesitan reciben un 503 con el código 100 en vez de esperar: la
primera vez en unos 12 segundos, lo que se tarda en saber que no está, y después en 5. En cuanto vuelve, todo sigue sin
reiniciar. Cambia esos tiempos en la propia dirección, por ejemplo con `?serverSelectionTimeoutMS=10000`. Una consulta
larga no se corta.

Para guardar unas clases en otra base, mira [Varias bases de datos](./25-varias-bases-de-datos.md).

:::caution

La base principal tiene que ser MongoDB: ahí viven las cuentas, las claves y la configuración. Con otra dirección
(`scylla://`, por ejemplo) Zenith no arranca. ScyllaDB sirve hoy para las [series temporales](./37-series-temporales.md), y SurrealDB como almacén
aparte de una micro-app.

:::

## Antes de abrirlo a Internet

- **El proxy.** Si hay un proxy inverso o un balanceador delante, su dirección va en `trustedProxies`; si no,
  todos los clientes comparten su límite por IP ([Seguridad](./05-seguridad.md#detrás-de-un-proxy)).
- **La master key.** En producción la API no la acepta: el acceso master es `Zen-Internal-Token` o una API key
  con scope `*`. Para crear la primera key, arranca un momento con `ZENITH_MASTER_KEY_HTTP=on`, ejecuta
  `zen api-keys create` en la máquina del servidor y vuelve a arrancar sin la variable. Después, `grep zenith.master`
  en los logs de esa ventana muestra cada uso y cada rechazo
  ([Comprobar quién usó el acceso master](./05-seguridad.md#comprobar-quién-usó-el-acceso-master)).
- **El tamaño de las peticiones.** `maxBodyBytes` vale 1 MiB por defecto. Súbelo solo si tus objetos lo necesitan.
- **La documentación de la API.** `/openapi.json` y `/swagger` son públicas y nombran todas tus rutas y funciones.
  Con `apiDocs: "master"` solo lee la especificación quien tiene acceso master, y `/swagger` deja de existir.
- **HSTS.** El motor lo pone en las peticiones `https:`, también las que un proxy de `trustedProxies` marca con
  `X-Forwarded-Proto: https`. Si el proxy ya lo hace, `ZENITH_HSTS=off`.
- **MongoDB.** Tiene que ser un _replica set_ (aunque sea de un nodo): lo piden las transacciones y LiveQuery entre
  réplicas. Las keys viven en otra base, `zenith_api_keys`, así que el usuario de Zenith necesita `readWrite` en las
  dos.
- **El puerto.** El servidor escucha en todas las interfaces; detrás de un proxy en la misma máquina, cierra su
  puerto en el firewall.
- **Los logs del proxy.** Si el proxy registra las cabeceras de cada petición, quita las de credenciales
  (`X-Parse-Session-Token`, `X-Parse-Master-Key`, `Zen-Api-Key`…): Caddy, por ejemplo, solo oculta `Authorization` y
  `Cookie`.
- **La red.** El chart de Helm trae la `NetworkPolicy` encendida: la API solo recibe del controlador de ingress y
  de su namespace, gRPC solo de las otras réplicas, y la salida a Internet nunca llega a `169.254.169.254` ni a las
  redes privadas. Declara tu base de datos en `networkPolicy.egress.mongodb.hosts` (por etiqueta o
  por CIDR), y Redis en `egress.redis.hosts`. Un servicio del clúster que nombres por URL en `env` se abre solo; uno que solo
  esté en un Secret, no.

## Reiniciar sin cortes

Al recibir `SIGTERM`, Zenith termina las peticiones que tiene en curso, 10 segundos como mucho, y después los trabajos
de la cola y las entregas de webhooks, 5 como mucho; lo que no acabe lo repite otra réplica.
Da al proceso más tiempo que ese antes de matarlo (`TimeoutStopSec` en systemd,
`terminationGracePeriodSeconds` en Kubernetes). Los proyectos compilados con `zen` lo hacen desde la 0.5.1.

Con una sola réplica quedan los segundos que tarda en arrancar: haz que tu proxy espere y reintente
([ejemplo con Caddy](../development/09-rendimiento.md#reinicios)).

## Copias de seguridad

Programa las copias de tu MongoDB, las de la base de engine-auth y las del bucket o la carpeta de archivos: son las que vuelven
a un instante concreto. Para mudar una app o guardar una copia que se abra en otro servidor está `zen backup`
([Copias y restauración](./48-copias-y-restauracion.md)). Qué copiar exactamente, cómo levantarlo todo en otra máquina y qué se
pierde sin cada clave está en [Recuperación ante desastres](./79-recuperacion-ante-desastres.md): ensáyalo antes de abrir.

## Varias réplicas

Para correr varias copias del servidor detrás de un balanceador, revisa esta lista:

- **Límites de peticiones** en MongoDB: `rateLimit: { store: "mongo" }` (por defecto en producción), para que
  todas las réplicas compartan la cuenta ([Seguridad](./05-seguridad.md#límites-de-peticiones)).
- **LiveQuery** con `liveQuery: { fanout: "mongo" }` (por defecto en producción), para que un cambio llegue a los
  clientes de todas las réplicas ([LiveQuery](./08-livequery.md)). Los eventos van a `_LiveQueryEvent` con el
  objeto entero, datos personales incluidos, y se borran a los 10 minutos (`liveQuery.eventTtlSeconds`). Cuenta con
  ellos en tu política de retención y en las copias de seguridad de la base.
- **`FILE_SIGNING_KEY` y `AUDIT_SIGNING_KEY`**, iguales en todas: si no, una URL firmada por una réplica no vale en
  otra.
- **Los archivos subidos** en un [bucket S3](./06-archivos.md#en-un-bucket-s3) (`ZENITH_FILES_S3_BUCKET`), o
  `ZENITH_FILES_DIR` en una carpeta compartida por todas. Si no, un archivo subido a una réplica no está en las demás. El
  chart de Helm no se genera con más de una réplica si no le dices dónde los comparten.
- **Las [celdas](./11-celdas.md)** con el proveedor `workerd`: en `local`, cada réplica tiene las suyas.
- **`WEBHOOK_SECRETS_KEY`**, igual en todas, para que cada réplica lea los secretos de los webhooks.
- **`ZENITH_CHANNEL_SECRETS_KEY`**, igual en todas, si usas [buzones o calendarios](./68-correo-y-calendario.md#las-credenciales-cifradas), o el servicio de IA o el bucket de cada organización.
- **`engineAuth.sessionKey`**, igual en todas, para que cualquier réplica abra las sesiones
  ([Usuarios y sesiones](./04-usuarios-y-sesiones.md)).
- **`Zen-Internal-Token`**: en producción sin Vault está apagado salvo `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo`
  ([Seguridad](./05-seguridad.md#acceso-master-por-red)).

**Qué pasa si una se cae.** El 2027-01-02 lo probé con dos réplicas y un _replica set_ de tres nodos, con 12 clientes escribiendo:
corté una réplica y el nodo principal de MongoDB con `kill -9`, y paré la otra con `SIGTERM`. Repitiendo cada petición con el mismo
[`Zen-Request-Id`](./02-objetos.md) no se perdió ni se duplicó ningún objeto, y los contadores cuadraron. MongoDB tardó unos
12 segundos en elegir otro nodo principal: mientras tanto, 503. Los trabajos de la cola que quedaron a medias se hicieron
después; la espera de 5 minutos hasta repetirlos la adelanté a mano.

## Correo y cuentas

Recuperar la contraseña, verificar el correo y cambiar los datos de acceso necesitan tres cosas en `zen.config.ts`.
Sin alguna de ellas, esas rutas responden 501 ([Usuarios y sesiones](./04-usuarios-y-sesiones.md)):

```ts
engineAuth: {
  // …
  accountSocket: "/run/engine-auth/engine-auth.sock", // la API local de cuentas de engine-auth 0.1.5+
  passwordMinLength: 15, // el mismo que el passwordMinLength de engine-auth, que por defecto es 15
},
email: {
  adapter: "ses", // Amazon SES (API v2); o un EmailAdapter propio
  from: "Zucca <no-reply@zucca.dev>",
  ses: { region: "eu-west-1" },
},
accountLinks: {
  resetPassword: "https://www.zucca.dev/_/acceso/restablecer?token={token}&email={email}",
  verifyEmail: "https://www.zucca.dev/_/acceso/verificar?token={token}&email={email}",
},
```

- **engine-auth** confía en quien llega a su socket: dale `socketGroup` en su `config.json` y mete en ese grupo solo
  al usuario del servidor Zenith.
- **Correo confirmado a tiempo.** Recomiendo `"emailVerification": {"mode": "grace", "graceS": 86400}` en el
  `config.json` de engine-auth (0.1.15 o posterior): la cuenta nueva entra en el acto y tiene un día para confirmar su
  correo; si no, engine-auth la borra y Zenith borra su `_User`, sus sesiones y sus membresías
  ([Confirmar el correo a tiempo](./04-usuarios-y-sesiones.md#confirmar-el-correo-a-tiempo)).
- **SES** lee las credenciales de `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY` (o del rol de la máquina), nunca del
  config. El usuario de IAM solo necesita `ses:SendEmail` sobre la identidad del dominio, con `ses:FromAddress`
  fijado al remitente. El dominio necesita los registros DKIM de SES y un dominio MAIL FROM propio
  (`mail.<dominio>`), y conviene una política DMARC.
- **El mismo adaptador** sirve `Zen.Cloud.sendEmail`.

## Cambiar una clave del entorno

Estas cinco se cambian sin perder lo que ya cifraron o firmaron: `WEBHOOK_SECRETS_KEY`, `ZENITH_CHANNEL_SECRETS_KEY`,
`ZENITH_SFU_SECRETS_KEY`, `FILE_SIGNING_KEY` y `AUDIT_SIGNING_KEY`.

1. Pon la clave nueva en su variable y la que había en la misma con `_PREVIOUS`:

   ```sh
   WEBHOOK_SECRETS_KEY=…            # la nueva: openssl rand -hex 32
   WEBHOOK_SECRETS_KEY_PREVIOUS=…   # la que había
   ```

2. Reinicia todas las réplicas. Al arrancar, Zenith vuelve a cifrar con la nueva lo que guardó con la otra y lo dice en el log:
   `[webhooks] WEBHOOK_SECRETS_KEY: 3 endpoint(s) sealed with the new key.`
3. Quita la variable `_PREVIOUS` y reinicia. Cuándo, según la clave:

| Clave                                                  | Cuándo quitar la anterior                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `ZENITH_CHANNEL_SECRETS_KEY`, `ZENITH_SFU_SECRETS_KEY` | Cuando el arranque haya terminado en todas las réplicas                                 |
| `WEBHOOK_SECRETS_KEY`                                  | A los 4 días: hasta entonces puede quedar un evento por entregar cifrado con ella       |
| `FILE_SIGNING_KEY`                                     | Cuando caduquen las URLs ya entregadas: 7 días como mucho                               |
| `AUDIT_SIGNING_KEY`                                    | Cuando ya no necesites comprobar las entradas firmadas con ella: no se vuelven a firmar |

Mientras se reinician una a una, una réplica que aún no tiene la clave nueva no abre lo que otra ya ha vuelto a cifrar: los
webhooks se reintentan solos, y un buzón puede fallar esos minutos. Si la clave se ha filtrado, cambia también lo que
protegía: los secretos de los webhooks y las credenciales de los buzones.

## Variables de entorno

Las que lee el motor en cualquier proyecto. Las de un proyecto `zen` (`ZENITH_APP_ID`, `ZENITH_MASTER_KEY`,
`ZENITH_DATABASE_URI`, `ZENITH_PORT`) las lee su `zen.config.ts` ([El comando zen](./19-cli-zen.md)). Las de la
imagen del servidor multi-app (`APP1_MASTER_KEY`, `MONGO_URI`, `ENGINE_AUTH_*`…) las lee la configuración de prueba que
lleva dentro; están en el README del chart de Helm (`k8s/helm/zenith/README.md`).

### La imagen con tu configuración

La imagen `ghcr.io/zuccadev-labs/zenith-backend` arranca dos aplicaciones de prueba. Para que arranque las tuyas, monta un
archivo y di dónde está con `ZENITH_APPS_CONFIG`:

```ts title="apps.config.ts"
export const apps = [{
  mountPath: "/",
  config: {
    appId: "tienda",
    masterKey: Deno.env.get("TIENDA_MASTER_KEY"),
    port: 1409,
    serverURL: "https://api.example.com",
    databaseURI: Deno.env.get("TIENDA_MONGO_URI"),
    features: {},
  },
  cloud: "/etc/zenith/cloud.ts",
}];
```

```ts title="cloud.ts"
export default (Zen) => {
  Zen.Cloud.define("hola", () => "hola", { public: true });
};
```

```sh
docker run -p 1409:1409 -v "$PWD:/etc/zenith:ro" -e ZENITH_APPS_CONFIG=/etc/zenith/apps.config.ts \
  -e TIENDA_MASTER_KEY -e TIENDA_MONGO_URI ghcr.io/zuccadev-labs/zenith-backend:0.21.0
```

El Cloud Code recibe `Zen` como argumento: no importes el paquete, que cargaría una segunda copia del motor y el arranque
se detiene. Quien escribe ese archivo ejecuta código en el servidor, así que móntalo de solo lectura. En Kubernetes, los
dos archivos van en `extraConfig` del chart. Si prefieres un solo binario, usa `zen compile`
([El comando zen](./19-cli-zen.md)).

### Modo, archivos y firmas

| Variable                                 | Para qué                                                                               | Sin ella                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `ZENITH_MODE`                            | `production` activa el modo producción                                                 | Desarrollo                                        |
| `ZENITH_FILES_DIR`                       | Carpeta del contenido de `/files`                                                      | `./.zenith-storage`                               |
| `ZENITH_FILES_S3_*`                      | Bucket S3 para el contenido de `/files` ([Archivos](./06-archivos.md#en-un-bucket-s3)) | La carpeta de arriba                              |
| `FILE_SIGNING_KEY`, `AUDIT_SIGNING_KEY`  | Firman las URLs de archivos y la auditoría de `compliance`                             | Una clave aleatoria por proceso, con aviso        |
| `ZENITH_ALLOW_UNVERIFIED_PLUGINS`        | `true` salta un plugin que no pasa sus comprobaciones                                  | El arranque se detiene                            |
| `ZENITH_LOGS_PATH`                       | `Zen.Logger` escribe también en `<carpeta>/zenith.log`                                 | Solo la salida estándar                           |
| `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY` | Credenciales del almacenamiento de objetos                                             | `admin`/`admin` en desarrollo; nada en producción |

### Seguridad y secretos

| Variable                                                            | Para qué                                                                                                                                                                                     | Sin ella                                                                    |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `ZENITH_RATE_LIMIT_STORE`                                           | `memory` o `mongo`; manda sobre `rateLimit.store`                                                                                                                                            | `rateLimit.store`                                                           |
| `ZENITH_RATE_LIMIT_PER_MINUTE`                                      | Peticiones por minuto desde una IP, sin API key; manda sobre `rateLimit.requestsPerMinute`. Súbelo si mucha gente comparte IP (una oficina, una red móvil). El de iniciar sesión sigue en 10 | 100                                                                         |
| `ZENITH_INTERNAL_TOKEN_KEYSTORE`                                    | `mongo` enciende `Zen-Internal-Token` en producción sin Vault                                                                                                                                | Apagado en producción sin Vault                                             |
| `ZENITH_INTERNAL_TOKEN_ONE_TIME`                                    | `on`: cada `Zen-Internal-Token` vale una vez, entre todas las réplicas                                                                                                                       | Vale hasta que caduca                                                       |
| `ZENITH_MASTER_KEY_HTTP`                                            | `on`/`off`: la API acepta o no la master key; manda sobre la config                                                                                                                          | `masterKeyOverHttp`; si no, encendida en desarrollo y apagada en producción |
| `ZENITH_MAX_BODY_BYTES`                                             | Tamaño máximo del cuerpo; manda sobre `maxBodyBytes`                                                                                                                                         | `maxBodyBytes`, 1 MiB                                                       |
| `ZENITH_HSTS`                                                       | `off` quita `Strict-Transport-Security`; manda sobre `hsts`                                                                                                                                  | `hsts`, encendido                                                           |
| `ZENITH_TENANT_SAFETY_RPS`                                          | Peticiones por segundo de un cliente en cada réplica, con cualquier licencia                                                                                                                 | 300                                                                         |
| `ZENITH_JOB_STATUS_RETENTION_DAYS`                                  | Días que se guarda cada `_JobStatus`; `0`, para siempre                                                                                                                                      | 30 días                                                                     |
| `ZENITH_FINISHED_RETENTION_DAYS`                                    | Días que se guarda lo que ya terminó: trabajos de la cola (con los fallidos), mensajes de webhooks, sus intentos y los envíos de push; `0`, para siempre. Lo que espera no se borra          | 90 días                                                                     |
| `VAULT_ADDR`, `VAULT_TOKEN` o `VAULT_TOKEN_FILE`, `VAULT_NAMESPACE` | Vault para Transit y la clave de `Zen-Internal-Token`. Zenith renueva el token mientras Vault lo permita; con `VAULT_TOKEN_FILE` lo lee de un archivo que mantiene un Vault Agent            | Sin Vault                                                                   |

### Integraciones

| Variable                                                                                                                        | Para qué                                                                                                                                                                                                                                                                                | Sin ella                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `ZENITH_CHANNEL_SECRETS_KEY`                                                                                                    | Cifra las credenciales de los buzones y calendarios ([Correo y calendario](./68-correo-y-calendario.md#las-credenciales-cifradas))                                                                                                                                                      | En producción, guardar un canal con credenciales falla (503); en desarrollo, en claro con aviso       |
| `WEBHOOK_SECRETS_KEY`                                                                                                           | Cifra los secretos de los webhooks ([Webhooks](./09-webhooks-y-hooks.md))                                                                                                                                                                                                               | En producción, crear un endpoint o rotar su secreto falla; en desarrollo, secretos en claro con aviso |
| `ZENITH_WEBHOOKS_ALLOW_PRIVATE`, `ZENITH_WEBHOOKS_VERIFY`                                                                       | Destinos privados y verificación de endpoints, para desarrollo; el primero se ignora en producción                                                                                                                                                                                      | Solo `https` público; verificación obligatoria                                                        |
| `ZENITH_EGRESS_ALLOW_HTTP`, `ZENITH_EGRESS_ALLOW_PRIVATE`                                                                       | `http` a destinos públicos y cualquier destino privado en `Zen.Cloud.httpRequest`, para desarrollo; el segundo se ignora en producción                                                                                                                                                  | Solo `https` público                                                                                  |
| `ZENITH_EGRESS_ALLOW_HOSTS`                                                                                                     | Destinos internos de `Zen.Cloud.httpRequest`, separados por comas: un origen exacto (`http://127.0.0.1:1409`, también por `http`), o un host, `host:puerto`, `[ipv6]:puerto` o CIDR de /8 (IPv4) o /32 (IPv6) como mucho (solo `https`, nunca link-local). Los metadatos de nube, nunca | Ninguno                                                                                               |
| `ZENITH_WEBHOOKS_ALLOW_HOSTS`                                                                                                   | Destinos internos de webhooks y hooks, con las reglas de `ZENITH_EGRESS_ALLOW_HOSTS`; vale en producción                                                                                                                                                                                | Solo `https` público                                                                                  |
| `ZENITH_SFU_SECRET`, `ZENITH_SFU_SECRETS_KEY`                                                                                   | El secreto del LiveKit del proyecto, y la clave que cifra los de cada cliente ([Medios](./12-medios-en-tiempo-real.md#conectar-livekit))                                                                                                                                                |                                                                                                       |
| `ZENITH_WEBHOOK_KEY` (o `PARSE_SERVER_WEBHOOK_KEY`), `ZENITH_HOOKS_SECRET`                                                      | Cabecera y firma de los Cloud Code Hooks                                                                                                                                                                                                                                                | Sin cabecera ni firma                                                                                 |
| `ZENITH_AUDIT_HMAC_KEY`                                                                                                         | Clave (32 caracteres como mínimo) del HMAC de los emails en la auditoría de invitaciones ([Micro-apps](./20-micro-apps.md))                                                                                                                                                             | 32 bytes al azar guardados en `_AuditKey`                                                             |
| `ZENITH_LIVEQUERY_FANOUT`                                                                                                       | `local` o `mongo`; manda sobre `liveQuery.fanout`. También comparte las salas de medios                                                                                                                                                                                                 | `liveQuery.fanout`                                                                                    |
| `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_METER_EVENTS`                                                                | Pieza `billing` ([Facturación](./14-facturacion.md))                                                                                                                                                                                                                                    | Apagada en desarrollo; en producción no arranca                                                       |
| `ZENITH_IOT_MQTT_SECRET`                                                                                                        | Secreto compartido con EMQX en `/iot/mqtt/*`                                                                                                                                                                                                                                            | 503 en producción; en desarrollo funciona, con aviso                                                  |
| `ZENITH_CDN_ORIGIN_SECRET`                                                                                                      | Secreto que tu CDN manda en `Zen-CDN-Secret`: `/cdn/files/*` no cuenta para el límite por IP ([CDN](./27-cdn.md))                                                                                                                                                                       | La CDN cuenta para el límite por IP                                                                   |
| `ZENITH_CDN_TOKEN`, `ZENITH_CDN_SECRET`, `ZENITH_CDN_ACCESS_KEY_ID`, `ZENITH_CDN_SECRET_ACCESS_KEY`, `ZENITH_CDN_SESSION_TOKEN` | Credenciales para purgar la CDN, según el proveedor; `cdn.purge.credentials` cambia el prefijo o las lee de Vault ([CDN](./27-cdn.md#purgar))                                                                                                                                           | Con `cdn.purge`, el arranque se detiene y dice cuál falta                                             |
| `ZENITH_CELLS_DIR`, `ZENITH_CELLS_TOKEN`                                                                                        | Carpeta de las celdas y token de workerd ([Celdas](./11-celdas.md))                                                                                                                                                                                                                     | `.zenith/cells`; sin token                                                                            |
| `ENGINE_PUSH_SOCKET`                                                                                                            | Socket de engine-push (pieza `enginePush`)                                                                                                                                                                                                                                              | `$XDG_RUNTIME_DIR/zutool/engine-push.sock`                                                            |

Si tu Cloud Code llama al propio motor (`http://127.0.0.1:1409/functions/…`) o a servicios internos con
`Zen.Cloud.httpRequest`, pon `ZENITH_EGRESS_ALLOW_HOSTS` antes de actualizar a una versión con la política de salida:
sin él, esas llamadas se rechazan. Nombra el origen exacto (`ZENITH_EGRESS_ALLOW_HOSTS=http://127.0.0.1:1409`), no
`ZENITH_EGRESS_ALLOW_PRIVATE`, que en producción se ignora.

Sin `XDG_RUNTIME_DIR`, el socket de engine-push es `<tmp>/zutool-<uid>/engine-push.sock`.

### Caché

| Variable                                          | Para qué                                      | Sin ella                      |
| ------------------------------------------------- | --------------------------------------------- | ----------------------------- |
| `cacheURI` (`REDIS_URI` en el servidor multi-app) | Redis o LuxDB para la pieza `cache`, por RESP | Caché en memoria, por proceso |

`cacheURI` tiene la forma `redis://[usuario:contraseña@]host:puerto[/db]`, o `rediss://` con TLS (con una CA
privada, pásala con `DENO_CERT`). Las claves van bajo `zenith:<appId>:`, así que varias apps comparten servidor y
`clear()` solo borra las suyas.

Si el servidor de caché no responde al arrancar, en producción el arranque se detiene; en desarrollo se avisa y la
caché se queda en memoria. Ya arrancado, un fallo de lectura cuenta como fallo de caché y uno de escritura se salta,
con un aviso. `/ready` lo comprueba.

### Métricas, logs y trazas

| Variable                                                                                                                                 | Para qué                                                                                            | Sin ella                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `ZENITH_METRICS_PORT`, `ZENITH_METRICS_HOST`                                                                                             | Un listener aparte para `/metrics`                                                                  | Sin listener                                   |
| `PROMETHEUS_REMOTE_WRITE_URL`, `PROMETHEUS_BEARER_TOKEN`, `PROMETHEUS_BASIC_AUTH`, `PROMETHEUS_TENANT_ID`, `PROMETHEUS_PUSH_INTERVAL_MS` | Empuja las métricas de cada app a un receptor de remote_write                                       | No se empujan                                  |
| `LOKI_URL`, `LOKI_BEARER_TOKEN`, `LOKI_BASIC_AUTH`, `LOKI_TENANT_ID`                                                                     | Manda el log estructurado a Loki                                                                    | Solo la salida estándar y `zen logs`           |
| `OTLP_URL`, `OTLP_HEADERS`, `OTEL_SERVICE_NAME`                                                                                          | Manda la traza de cada petición a un colector de OpenTelemetry                                      | Sin trazas                                     |
| `ZENITH_REQUEST_LOG`                                                                                                                     | `on`/`off`: una línea por petición (método, ruta y Application ID, nunca la query ni las cabeceras) | Encendida en desarrollo, apagada en producción |

En producción, Prometheus, Loki y el colector solo aceptan URLs `https`: con una `http`, el servidor no arranca. Más
detalle en [Métricas](../development/04-metricas.md). Qué hacer cuando salta cada alerta está en
[Alertas](./74-alertas.md).

Con `OTLP_URL=https://otel.example:4318`, cada petición manda un _span_ por OTLP/HTTP en JSON a `/v1/traces` (o a la
ruta que pongas). `OTLP_HEADERS` lleva las credenciales del colector, como `authorization=Bearer%20<token>`.

- **Lleva** el método, la plantilla de la ruta (`/classes/:className/:objectId`), el estado, la duración y la app.
  Nunca la URL, una cabecera, un id ni quién la hizo.
- **Sigue la traza de quien llama** si manda la cabecera `traceparent` del W3C, y no guarda la petición si quien llama
  dice que no la guarda. La cabecera sigue en lo que la petición llama con `Zen.Cloud.httpRequest` y en los
  hooks de `/hooks`; con `fetch` a secas, no.
- **Nunca frena una petición.** Los spans esperan en memoria, 2048 como mucho, y salen cada 5 segundos. Los que el
  colector no acepta se pierden, con un aviso en el log.
- No hay spans de cada consulta a la base ni de cada trigger.

Las trazas del propio Deno (`OTEL_DENO`) también funcionan, pero escriben la URL entera de cada petición, con los
tokens que lleve, y un binario de `zen compile` solo las manda si se compiló con esa variable.

### mTLS entre nodos (`grpc`)

Solo se leen si la topología incluye `grpc` ([Piezas](./10-piezas.md#grpc-entre-nodos)).

| Variable                                                            | Para qué                                                                      | Sin ella                                          |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------- |
| `ZENITH_TLS_CA_PATH`, `ZENITH_TLS_CERT_PATH`, `ZENITH_TLS_KEY_PATH` | CA, certificado y clave del nodo; el mismo vale de servidor y de cliente      | `/etc/zenith/tls/ca.pem`, `node.pem` y `node.key` |
| `ZENITH_PEER_SPKI_PINS`                                             | Pines SPKI (`sha256-<base64>`, separados por comas) de los nodos de confianza | Obligatorio en producción                         |
| `ZENITH_TLS_REQUIRE_CLIENT`                                         | `false` deja de pedir certificado al cliente                                  | Certificado de cliente obligatorio                |
| `ZENITH_TLS_MIN_VERSION`                                            | `TLSv1.2` o `TLSv1.3`                                                         | `TLSv1.3`                                         |

Si faltan los certificados, en producción el arranque se detiene; en desarrollo, gRPC funciona sin TLS, con un
aviso. Sin pines, en desarrollo vale cualquier certificado firmado por la CA, también con un aviso. El cliente
comprueba el pin del servidor en el handshake, y el servidor el del cliente antes de cada llamada.

## Relacionado

- [Actualizar y soporte](./75-actualizar-y-soporte.md): cambiar de versión y volver atrás.
- [Configuración](../referencia/00-configuracion.md): cada clave de `zen.config.ts`.
- [El comando zen](./19-cli-zen.md): `zen compile`, `zen deploy` y `zen plugins-lock`.
- [Seguridad](./05-seguridad.md): master key, API keys y `Zen-Internal-Token`.
- [ADR-007](../investigations/adr/07-production-readiness.md) y [ADR-002](../investigations/adr/02-mtls.md).
