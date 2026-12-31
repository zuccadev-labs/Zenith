---
description: "El panel para quien lleva el negocio: cada persona entra con su cuenta de tu app y ve los clientes, las licencias, las ventas y la gestión según su rol."
tipo: guia
---

# ¿Cómo doy a mi equipo un panel para llevar el negocio?

Con `zenith-dashboard-admin`. Tu equipo entra con **su propia cuenta de la app**, la misma que usa en ella, y ve lo que
su rol le permite. El panel no tiene master key ni usuarios propios: quien decide es Zenith, en cada petición.

Para clases, esquema, Cloud Code y registros está el otro, el [panel de desarrollo](./42-panel-de-desarrollo.md).

## Qué necesita tu Zenith

En `zen.config.ts`:

```ts title="zen.config.ts"
features: { admin: true },         // las rutas que dan acceso por rol; está apagada por defecto
trustedProxies: ["127.0.0.1"],     // la dirección desde la que llama el servidor del panel
engineAuth: { /* … */ },           // para que haya cuentas con las que entrar
```

Sin `admin`, el panel deja entrar pero no enseña el negocio, y lo dice. Sin `trustedProxies`, Zenith cree que todo tu
equipo entra desde la misma dirección y los intentos fallidos de uno acaban frenando a los demás.

Lo demás aparece según lo que tengas encendido: `multiTenant` (clientes), `licenses` (licencias y planes), `metering`
(consumo), `saas` (suscripciones de Stripe), `compliance` (registro de actividad), `crm`, `erp`, `cms` (contenido), `blogForum`, `workspace`, `automation`, `workflow`, `push`, `collaboration` (tareas) y `notifications`.

Cambiar la contraseña desde el panel necesita además los correos de cuenta
([Usuarios y sesiones](./04-usuarios-y-sesiones.md)), porque Zenith avisa a la persona por correo.

## Arrancarlo

Hacen falta Node (para construir la interfaz) y Deno (para el servidor), y una copia del repositorio:

```bash
cd zenith-dashboard-admin
npm ci && npm run build
cp dashboard.example.json dashboard.json   # pon aquí tus apps
export ZENITH_DASHBOARD_COOKIE_SESSION_SECRET="$(openssl rand -hex 32)"
npm start -- --config ../dashboard.json
```

Abre `http://127.0.0.1:4041`. Para una sola app en tu máquina no hace falta ni el archivo:

```bash
npm start -- --appId miapp --serverURL http://127.0.0.1:1409
```

## Configurarlo

```json title="dashboard.json"
{
  "cookieSessionSecret": "env:ZENITH_DASHBOARD_COOKIE_SESSION_SECRET",
  "apps": [
    { "appId": "miapp", "appName": "Mi app", "serverURL": "http://127.0.0.1:1409", "production": true }
  ]
}
```

| Opción                                                 | Para qué                                                                       |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `apps[].appId`, `serverURL`, `appName`                 | Qué app es y dónde responde. Dos apps con el mismo nombre: usa `appNameForURL` |
| `apps[].production`                                    | La marca como producción debajo de su nombre                                   |
| `apps[].captcha`                                       | El CAPTCHA que pide tu Zenith al entrar (abajo)                                |
| `host`, `port`, `mountPath`                            | Dónde escucha: `127.0.0.1`, `4041` y la raíz                                   |
| `sslKey`, `sslCert`, `trustProxy`, `allowInsecureHTTP` | HTTPS propio, un proxy delante, o aceptar HTTP desde fuera                     |
| `cookieSessionSecret`, `cookieSessionMaxAge`           | Clave de las sesiones (32 caracteres; la misma en cada réplica) y cuánto duran |

Es el formato de Parse Dashboard. Si pones `masterKey`, `readOnlyMasterKey`, `internalTokenKey` o `users`, el panel no
arranca y te dice que sobran.

Con varias apps, cada una tiene su propia sesión: entrar en una no abre las demás.

### Si tu Zenith pide un CAPTCHA para entrar

Si protegiste `login` con la [pieza `captcha`](./51-captcha.md), dile al panel qué widget pintar, dentro de la app:

```json
{ "captcha": { "provider": "turnstile", "siteKey": "TU_SITEKEY" } }
```

`provider` es el mismo que en Zenith (`turnstile`, `hcaptcha`, `recaptcha` o `recaptcha-v3`), y `siteKey`, la clave
pública, no el secreto. Añade el dominio del panel en la cuenta del proveedor y en `captcha.hostnames` de Zenith.

El widget sale en el primer intento, cuando Zenith lo pide, y cada respuesta sirve para uno. Corre en un marco aparte, el
único que puede hablar con el proveedor. Sin `captcha` nadie puede entrar con contraseña, y el panel lo dice; las
passkeys y el segundo factor no lo piden.

## Dar acceso a alguien

Un rol de Zenith. Al arrancar, Zenith crea estos, y se asignan desde
[Personas y seguridad](./71-personas-y-permisos.md) o con las rutas de [Roles y permisos](./05-seguridad.md). El primer
`superadmin` lo da quien lleva el servidor:

| Rol          | Clientes y dinero                                                 | Ventas, gestión y contenido                        |
| ------------ | ----------------------------------------------------------------- | -------------------------------------------------- |
| `superadmin` | Todo                                                              | Todo                                               |
| `admin`      | Todo menos cambiar los planes                                     | Todo, si el rol se creó con esta versión de Zenith |
| `billing`    | Licencias, suscripciones, devoluciones y consumo; ve los clientes | Nada                                               |
| `support`    | Ve los clientes                                                   | Nada                                               |
| `developer`  | Nada; publica y retira las versiones de las apps que repartes     | Nada                                               |
| `viewer`     | Lo ve todo, sin cambiarlo                                         | Lo ve todo menos los empleados, sin cambiarlo      |
| Ninguno      | Nada del negocio; solo sus avisos y cuenta                        | Nada                                               |

Zenith no toca los roles que ya existen: si tu `admin` es de antes, añádele `crm:*`, `erp:*`, `employees:*`, `cms:*`, `audit:read`, `automation:*`, `push:*`, `community:*`, `workspaces:*`, `system:*`, `logs:read`, `accounts:manage` y `payments:refund`.

Un rol tuyo también vale: cuentan sus permisos, no su nombre. Los cambios se notan al abrir la siguiente pantalla.

## Qué puedes hacer

- **Inicio**: cuántos clientes hay y cuántos están suspendidos, licencias activas, personas con cuenta y peticiones de
  tus clientes en el mes; el reparto por cliente, las oportunidades abiertas del equipo con su importe, tus tareas y tus avisos sin leer. Son
  datos leídos al abrirla. Lo que tu rol no alcanza no sale, y lo que falla dice por qué.
- **Clientes y dinero**: dar de alta, suspender y borrar clientes, su gente, sus licencias, los planes, el consumo con su
  archivo para facturar y las suscripciones de Stripe. Tiene su guía:
  [¿Cómo llevo mis clientes y lo que pagan?](./64-clientes-y-dinero.md).
- **Ventas y Gestión**: oportunidades, contactos, empresas, pedidos, facturas, productos y lo demás. Tienen su guía:
  [¿Cómo llevo las ventas y la gestión?](./61-ventas-y-gestion.md).
- **Contenido**: escribir, publicar y programar entradas, la biblioteca de archivos y los tipos. Tiene la suya:
  [¿Cómo escribo y publico contenido?](./62-contenidos.md).
- **Comunidad y automatización**: moderar el blog y el foro, los espacios de trabajo, tareas que se crean solas, los
  procesos de la app y los mensajes a los móviles. Tienen la suya:
  [¿Cómo automatizo tareas, aviso y modero?](./72-automatizacion-y-comunidad.md).
- **Apps que repartes**: publicar una versión para una parte de los equipos, ampliarla o retirarla, y mandar a un equipo
  que se actualice. Pide las piezas `apps` y `devices` y los permisos `apps:read`, `apps:publish`, `devices:read` y
  `devices:manage` ([catálogo y equipos](./21-catalogo-y-equipos.md)). Las versiones se crean desde tu proceso de
  publicación, no aquí.
- **Personas y seguridad**: quién tiene cuenta, qué permite cada rol, las sesiones de otra persona y lo que ha hecho el
  equipo. Tiene la suya: [¿Cómo decido quién puede hacer qué?](./71-personas-y-permisos.md).
- **Servidor**: si funciona, qué falla, los trabajos en segundo plano y su registro. Tiene la suya:
  [¿Cómo sé si el servidor funciona?](./73-el-servidor-en-el-panel.md).
- **Avisos**: los tuyos; marcarlos como leídos y borrarlos.
- **Mi cuenta**: contraseña, segundo factor con sus códigos de recuperación, llaves de acceso (passkeys) y sesiones
  abiertas, que puedes cerrar.

En español e inglés, con tema claro y oscuro, en el móvil y en el escritorio.

### Segundo factor y passkeys

Salen si tu Zenith los ofrece. Si un rol exige segundo factor (`engineAuth.mfa.requiredRoles`), quien no lo tenga lo
configura al entrar y no puede hacer nada más hasta entonces.

Una passkey pertenece a un dominio. Añade la dirección exacta del panel a `origins` en el bloque `webauthn` de
engine-auth; su dominio tiene que ser el `rpId` o un subdominio suyo
([Llaves de acceso](./04-usuarios-y-sesiones.md#llaves-de-acceso-passkeys)). En tu máquina entra por
`http://localhost:4041`, no por `127.0.0.1`.

## Seguridad

- **Zenith decide.** Cada petición lleva la sesión de quien está usando el panel, y nada más. Ocultar una sección es
  comodidad: quien la pida sin permiso recibe un 403 de Zenith.
- El token de sesión no llega al navegador. Va dentro de una cookie cifrada que JavaScript no puede leer, y cada
  escritura lleva un token contra peticiones de otras webs.
- El panel solo deja pasar las rutas que usan sus pantallas. El resto del motor no se alcanza desde él.
- Salir cierra también la sesión en Zenith. Si Zenith no responde, el panel sale igual y avisa de que allí puede seguir
  abierta.
- Una sesión cerrada en Zenith deja de valer en el panel en la petición siguiente.

## En un contenedor

```bash
docker build -f zenith-dashboard-admin/Dockerfile -t zenith-dashboard-admin .   # desde la raíz del repositorio
docker run -p 4041:4041 -v ./dashboard.json:/config/dashboard.json:ro zenith-dashboard-admin
```

Ahí escucha en todas las interfaces, así que pide HTTPS: `sslKey` y `sslCert`, o un proxy con TLS delante y
`trustProxy`.

## Lo que no hace todavía

- Las tareas de Inicio son las de cada persona, no las de todo el equipo.

## Lo que no he comprobado

- El panel contra un Zenith en otra máquina o con varias réplicas.
- Una passkey de un teléfono o una llave física de verdad: se ha probado con el autenticador virtual de Chrome.
- El CAPTCHA con un proveedor de verdad: se ha probado con un widget de prueba en lugar del suyo.
- Navegadores distintos de Chrome, y lectores de pantalla.

## Relacionado

- [Personas y permisos en el panel](./71-personas-y-permisos.md).
- [Automatización y comunidad en el panel](./72-automatizacion-y-comunidad.md).
- [El servidor en el panel](./73-el-servidor-en-el-panel.md).
- [Clientes y dinero en el panel](./64-clientes-y-dinero.md).
- [Ventas y gestión en el panel](./61-ventas-y-gestion.md).
- [Contenidos en el panel](./62-contenidos.md).
- [Usuarios y sesiones](./04-usuarios-y-sesiones.md): cuentas, segundo factor y llaves de acceso.
- [Seguridad](./05-seguridad.md): roles y permisos.
- [Panel de desarrollo](./42-panel-de-desarrollo.md).
- Código: `zenith-dashboard-admin/`, y `zenith-dashboard-core/` con lo que comparten los dos paneles.
