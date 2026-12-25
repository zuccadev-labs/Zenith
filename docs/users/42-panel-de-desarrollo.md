---
description: "El panel para quien desarrolla: ver y cambiar tus clases, sus filas, su esquema y sus permisos desde el navegador, sin que la master key salga del servidor."
tipo: guia
---

# ¿Cómo veo y cambio mis datos desde el navegador?

Con el panel de desarrollo, `zenith-dashboard-dev`. Hace lo que Parse Dashboard con tus clases y se configura igual:
el mismo JSON, con los mismos nombres. La diferencia está en la master key: **no llega nunca al navegador**. El panel
trae un pequeño servidor que la guarda y la pone en cada petición a Zenith.

## Arrancarlo

Hacen falta Node (para construir la interfaz) y Deno (para el servidor), y una copia del repositorio:

```bash
cd zenith-dashboard-dev
npm ci && npm run build
cp dashboard.example.json dashboard.json   # pon aquí tus apps
export MY_APP_MASTER_KEY=…  ZENITH_DASHBOARD_COOKIE_SESSION_SECRET="$(openssl rand -hex 32)"
export ZENITH_DASHBOARD_ADMIN_PASSWORD_HASH='…'   # lo da --createUser
npm start -- --config ../dashboard.json
```

Abre `http://127.0.0.1:4040`. Para una sola app en tu máquina no hace falta ni el archivo:

```bash
ZENITH_DASHBOARD_MASTER_KEY=… npm start -- --appId miapp --serverURL http://127.0.0.1:1409
```

Sin usuarios, el panel solo escucha en tu máquina y entra cualquiera que esté sentado en ella.

## Configurarlo

```json
{
  "apps": [
    {
      "appId": "miapp",
      "appName": "Mi app",
      "serverURL": "http://127.0.0.1:1409",
      "masterKey": "env:MIAPP_MASTER_KEY",
      "production": true
    }
  ],
  "users": [
    { "user": "ana", "pass": "$scrypt$…", "mfa": "env:MFA_DE_ANA" },
    { "user": "soporte", "pass": "$scrypt$…", "readOnly": true, "apps": [{ "appId": "miapp" }] }
  ],
  "useEncryptedPasswords": true
}
```

`"env:NOMBRE"` lee el valor de una variable de entorno: así el archivo no lleva secretos.

| Opción                                                 | Para qué                                                                       |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `apps[].appId`, `serverURL`, `appName`                 | Qué app es y dónde responde. Dos apps con el mismo nombre: usa `appNameForURL` |
| `apps[].masterKey`                                     | Solo si Zenith está en la misma máquina que el panel                           |
| `apps[].internalTokenKey`, `internalTokenKeyFile`      | Si Zenith está en otra máquina (abajo)                                         |
| `apps[].preventSchemaEdits`, `preventDataExport`       | Prohíbe cambiar esquemas o exportar. Lo aplica el servidor del panel           |
| `apps[].columnPreference`, `classPreference`           | Columnas y filtros guardados que ve todo el equipo                             |
| `apps[].agent`                                         | Deja que el asistente lea filas y proponga cambios (abajo)                     |
| `apps[].production`, `iconName`, `iconsFolder`         | Marca de producción y logotipo                                                 |
| `users[].readOnly`, `users[].apps`                     | Quién solo mira, y qué apps ve cada cual                                       |
| `host`, `port`, `mountPath`                            | Dónde escucha: `127.0.0.1`, `4040` y la raíz                                   |
| `sslKey`, `sslCert`, `trustProxy`, `allowInsecureHTTP` | HTTPS propio, un proxy delante, o aceptar HTTP desde fuera                     |
| `cookieSessionSecret`, `cookieSessionMaxAge`           | Clave de las sesiones (32 caracteres; la misma en cada réplica) y cuánto duran |

Las opciones de arriba del todo también van por variables (`ZENITH_DASHBOARD_PORT`, `ZENITH_DASHBOARD_HOST`…) o por
opciones de la línea de comandos; `--help` las lista. Gana la línea de comandos, después las variables y después el
archivo.

### Contraseñas y segundo factor

```bash
npm start -- --createUser   # pide usuario y contraseña y da su entrada para users[]
npm start -- --createMFA    # da el secreto y la dirección otpauth:// para la app de autenticación
```

Las contraseñas se guardan con scrypt. También valen los hashes bcrypt de tu Parse Dashboard y los argon2. En texto
plano solo valen en tu máquina: con `trustProxy`, `allowInsecureHTTP`, `sslKey` u otro `host`, el panel no arranca.

### Zenith en otra máquina

Zenith no acepta la master key por la red. Dale al panel la clave privada con la que Zenith firma sus tokens internos
(`internalTokenKeyFile`) y el panel firmará uno por petición, de cinco minutos como mucho y con el nombre de quien está
usando el panel. Está explicado en [Seguridad](./05-seguridad.md).

### Usuarios que solo miran

`users[].readOnly` necesita una credencial de Zenith que tampoco pueda escribir, porque con la master key quien mira
podría leerlo todo. Pon una de estas dos:

- `apps[].readOnlyMasterKey`, con el mismo valor que `readOnlyMasterKey` en tu `zen.config.ts`, si Zenith está en la
  misma máquina.
- `internalTokenKey` o `internalTokenKeyFile`: el panel firma tokens de solo lectura.

Sin ninguna, el panel no arranca y te lo dice. Antes de usarla comprueba que tu Zenith la limita de verdad; uno antiguo
no lo hace, y entonces esos usuarios no ven nada. Quien solo mira no abre archivos ni ve los valores secretos.

## Qué puedes hacer

- **Ver las filas** de una clase: ordenar, filtrar, contar, pasar de página, mover y ocultar columnas. El filtro y el
  orden están en la dirección de la página, así que un enlace lleva a otra persona a la misma vista (si tiene cuenta).
- **Cambiar un valor** en la propia celda (Intro o doble clic) o en su editor: hay uno para cada tipo de Parse, con
  buscador para los punteros, subida de archivos y permisos del objeto.
- **Seguir punteros y relaciones**, y añadir o quitar objetos de una relación.
- **Añadir, clonar y borrar** filas; cambiar un campo o borrar en todas las seleccionadas.
- **Exportar e importar** en CSV o JSON. La importación conserva los ids y las fechas: una fila cuyo `objectId` existe
  cambia ese objeto y las demás se añaden. No corre los triggers de Cloud Code salvo que lo marques. Con un Zenith que
  aún no tiene `POST /zen/import`, y siempre en `_User`, las filas se guardan una a una y las fechas no se conservan.
- **Editar el esquema**: crear y borrar clases y campos, marcar campos obligatorios y sus valores por defecto, vaciar
  una clase.
- **Índices** de una clase: los que tiene de verdad en la base de datos, crear uno y borrar los tuyos.
- **Permisos de la clase** y campos protegidos, por usuario, rol o tenant.
- **Navegar como un usuario**: entras con su cuenta y ves y cambias solo lo que él puede. Sirve para probar permisos.

El botón derecho sobre una celda (o la tecla de menú) da más: copiar, filtrar por ese valor, ver las sesiones de un
usuario… La interfaz está en español e inglés, con tema claro y oscuro.

### Las otras secciones

El menú solo enseña lo que tu Zenith tiene, según su `/serverInfo`.

- **Cloud Code**: quién puede llamar a cada función y con qué parámetros, los triggers y rutas de tu código, y el propio
  código si pones `cloudCodeSource` en `zen.config.ts`; ejecutar funciones y jobs con sus parámetros, ponerles horario (cada tantos minutos, una vez o con
  cron), pausarlo, ver el resultado de cada ejecución, y crear, cambiar y borrar los hooks.
- **Registros**: por nivel y periodo, con búsqueda, en vivo y con descarga.
- **Config**: los parámetros con su tipo y si son solo para la master key. Guarda los valores anteriores que cambiaste
  desde ese navegador (`cloudConfigHistoryLimit`) y vuelves a uno con un botón.
- **Consola**: peticiones REST, GraphQL y JavaScript con el SDK de Parse. Mientras navegas como un usuario, van con su
  sesión.
- **Push**: enviar a todos, a una audiencia, a unos canales o a una consulta, ahora o más tarde; lo enviado, con cuántos
  llegaron, y las audiencias. Sale con la pieza `push` encendida.
- **Seguridad**: qué clases están abiertas a cualquiera y qué ajustes conviene cerrar. Con `security.enableCheck` en
  `zen.config.ts` añade el informe del propio Zenith. Solo lee; no prueba ataques.

En `_User`, «Ver sesiones» lista las de un usuario y las cierra. Necesita `engineAuth.accountSocket`.

### Lo propio de Zenith

Bajo «Zenith» están las secciones que Parse Dashboard no tiene. Cada una sale si su pieza está encendida.

- **Salud**: si Zenith y sus dependencias están listos, y el tráfico, los errores y la latencia, leídos de `/metrics`
  cada cinco segundos mientras la página está abierta. No guarda historia: para eso está
  [Producción](./13-produccion.md).
- **Piezas**: encender y apagar las que tu Zenith tiene cargadas. Apagarla deja sin sus rutas a todos los clientes de la
  app.
- **API keys**: crearlas con sus permisos, rotarlas y revocarlas. La clave se ve una sola vez.
- **Webhooks**: direcciones, verificación, envíos de prueba, entregas con su respuesta y rotación del secreto.
- **Automatizaciones**: reglas, sus ejecuciones y una prueba. La prueba **ejecuta las acciones de verdad**.
- **Motor**: la cola, las migraciones, las células, los límites de peticiones, el cifrado de campos y la auditoría.
- **Clientes**: tenants y sus miembros, licencias de tus micro-apps y el uso medido.
- **Asistente**: preguntas a un modelo que conoce los nombres y tipos de tus clases, no tus datos ni tus ajustes, y que
  no cambia nada. Sale si la pieza `ai` tiene un proveedor; lo que escribes le llega a él. Con `apps[].agent` hace
  [bastante más](#el-agente-de-datos).

Quien solo mira no tiene Registros, API keys ni Asistente.

### Vistas y gráficos

Una vista es una pregunta sobre una clase: cuántos, la suma, la media, el mínimo o el máximo de un campo, por cada valor
de otro o por día, mes o año. También puedes escribir el pipeline de agregación. Se ve como tabla, barras o línea y se
guarda en tu navegador, no en Zenith. No se puede agrupar por un puntero: Zenith pierde a qué objeto apunta.

### Scripts y panel de información

Se declaran como en Parse Dashboard, en `apps[].scripts` y `apps[].infoPanel`, y llaman a tus funciones de Cloud Code con
el puntero de la fila en `params.object`:

```json
{
  "scripts": [
    { "title": "Devolver", "classes": ["Order"], "cloudCodeFunction": "refund", "showConfirmationDialog": true }
  ],
  "infoPanel": [{ "title": "Cliente", "classes": ["_User"], "cloudCodeFunction": "customerSummary" }]
}
```

La función del panel responde `{ panel: { segments: [{ title, items }] } }`. Corren con acceso master y no salen para
quien solo mira.

### El agente de datos

Con `"agent": true` en una app, el asistente también lee sus filas y propone cambios: añadir, cambiar o borrar objetos y
crear clases. Está apagado mientras no lo pongas, porque **las filas que lee van al proveedor de modelos** que configuraste
en Zenith.

- Cada cambio espera a que lo aceptes en pantalla, donde ves la petición, los datos exactos y cuántas filas toca. Se
  aceptan de uno en uno: no hay un «sí a todo».
- Lo que aceptas es una lista de objetos fijada al proponerlo: una fila que coincida más tarde no entra.
- Una fila puede llevar texto que intente darle órdenes al modelo. Como mucho conseguirá una propuesta que tú verás, así
  que léela antes de aceptarla.
- Límites: 50 filas por lectura, 12 pasos por pregunta, 100 objetos por propuesta. En `_User` y `_Role` solo lee, y las
  demás clases del servidor no las ve.
- Con `preventDataExport` solo cuenta filas, no las lee; con `preventSchemaEdits` no crea clases. Quien solo mira no lo
  tiene.

En Parse Dashboard es `agent.models`, con la clave del modelo en el panel. Aquí los modelos y sus claves van en
`aiConfig.providers` de Zenith ([Modelos de IA](./41-modelos-de-ia.md)).

## Seguridad

- La master key, la clave de los tokens y los tokens de sesión de tus usuarios se quedan en el servidor del panel. Las
  respuestas de Zenith pasan por un filtro que tapa lo que tenga forma de token, con cualquier nombre. Las sesiones
  solo se leen como filas: ni agregados, ni CSV, ni filtros por el token.
- Las clases donde Zenith guarda su estado (`_SCHEMA`, `_GlobalConfig`, las claves de API y de tenant…) y las tablas de
  relaciones son suyas: el panel no las muestra, ni las abre ni las cambia.
- Quien es `readOnly` solo puede hacer las consultas de una lista cerrada. Todo lo demás se rechaza en el servidor del
  panel, también `/batch`, `/graphql` y las funciones.
- Tras varios intentos fallidos desde una dirección, esa dirección espera. Muchos intentos contra un usuario hacen más
  lentas sus entradas, pero la contraseña y el código buenos siempre entran.
- Cerrar sesión la anula en ese proceso y en un archivo junto a la configuración (`….signed-out.json`), que se lee al
  arrancar; si el panel no puede escribirlo o tienes varias réplicas, cada una recuerda solo las suyas.
- Las sesiones van en una cookie cifrada que JavaScript no puede leer, y cada escritura lleva un token contra peticiones
  de otras webs.
- Cuando alguien con acceso completo deja el equipo, revisa también las API keys (`GET /zen/api-keys`) y los roles: las
  que creó siguen valiendo aunque ya no entre en el panel.
- El JavaScript de la consola corre en un marco con un origen propio y sin red: no llega a la página, a su sesión ni a
  otras webs. Lo que pide a Zenith sale por el panel, con los permisos de tu cuenta. Aun así, **no pegues código que no
  entiendas**: puede cambiar tus datos igual que tú.
- El acceso de escritura es el de la master key: **ninguna ACL lo frena**. Da `readOnly` a quien no lo necesite.

## En un contenedor

```bash
docker build -f zenith-dashboard-dev/Dockerfile -t zenith-dashboard-dev .   # desde la raíz del repositorio
docker run -p 4040:4040 -v ./dashboard.json:/config/dashboard.json:ro zenith-dashboard-dev
```

Ahí escucha en todas las interfaces, así que pide usuarios con contraseña cifrada y HTTPS: `sslKey` y `sslCert`, o un
proxy con TLS delante y `trustProxy`. Para que cerrar sesión valga también tras recrear el contenedor, monta la
carpeta entera en `/config` y deja que el usuario 1993 escriba en ella.

## Diferencias con Parse Dashboard

- Escucha en `127.0.0.1` si no dices otra cosa; Parse Dashboard, en `0.0.0.0`.
- Un usuario nuevo de `_User` se registra con correo y contraseña, porque las cuentas viven en engine-auth.
- Los permisos de clase por puntero no se muestran si tu Zenith no los tiene.
- Los colores de fondo por app (`primaryBackgroundColor`) no se usan: distínguelas con `iconName` y `production`.
- El panel de información muestra textos, pares y tablas. De una imagen, un vídeo o un audio da el enlace, y no ejecuta
  botones ni subpaneles.
- Un script no puede pedir datos con un formulario (`ScriptResponse`).
- Una vista es sobre una clase: no puede venir de una función de Cloud Code.
- La consola de JavaScript no sube archivos: hazlo desde la clase.
- La sección de seguridad añade a `/security` un repaso propio de los permisos de tus clases, con un enlace a cada una.

## Lo que no he comprobado

- El panel contra un Zenith en otra máquina: los tokens firmados están probados con un Zenith real, pero en la misma.
- Un envío push a un teléfono de verdad: se ha probado con un doble de engine-push, que no manda nada.
- `internalTokenKeyFile` con una clave leída de Vault.
- Navegadores distintos de Chrome, y lectores de pantalla.

## Relacionado

- [Seguridad](./05-seguridad.md): la master key y los tokens internos.
- [Migrar desde Parse Server](./16-migrar-desde-parse-server.md).
- Código: `zenith-dashboard-dev/` (la interfaz) y `zenith-dashboard-core/` (el servidor y lo que compartirá con otros
  paneles).
