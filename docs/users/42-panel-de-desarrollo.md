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
cp dashboard.example.json dashboard.json   # pon aquí tus apps; en producción, internalTokenKeyFile (abajo)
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

| Opción                                                      | Para qué                                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `apps[].appId`, `serverURL`, `appName`                      | Qué app es y dónde responde. Dos apps con el mismo nombre: usa `appNameForURL` |
| `apps[].masterKey`                                          | Solo en desarrollo, con Zenith en la misma máquina que el panel                |
| `apps[].masterKeyTtl`                                       | Cada cuántos segundos se vuelve a pedir una clave que da una función (abajo)   |
| `apps[].internalTokenKey`, `internalTokenKeyFile`           | Con Zenith en producción o en otra máquina (abajo)                             |
| `apps[].preventSchemaEdits`, `preventDataExport`            | Prohíbe cambiar esquemas o exportar. Lo aplica el servidor del panel           |
| `apps[].columnPreference`, `classPreference`                | Columnas y filtros guardados que ve todo el equipo                             |
| `apps[].agent`                                              | Deja que el asistente lea filas y proponga cambios (abajo)                     |
| `apps[].config.className`, `config.editors`                 | Guarda vistas y filtros en Zenith, para todo el equipo (abajo)                 |
| `apps[].scripts`, `infoPanel`                               | Tus funciones de Cloud Code sobre las filas (abajo)                            |
| `apps[].mediaHosts`                                         | De qué servidores puede mostrar imágenes, vídeo y audio (abajo)                |
| `apps[].actionHosts`                                        | A qué servidores pueden llamar los botones del panel de información (abajo)    |
| `apps[].captcha`                                            | El CAPTCHA que pide tu Zenith para entrar con una cuenta (abajo)               |
| `apps[].production`, `iconName`                             | Marca de producción y el archivo del logotipo, dentro de `iconsFolder`         |
| `apps[].primaryBackgroundColor`, `secondaryBackgroundColor` | Dos colores para distinguir la app en la lista y en su menú                    |
| `users[].readOnly`, `users[].apps`                          | Quién solo mira, y qué apps ve cada cual                                       |
| `iconsFolder`                                               | La carpeta de los logotipos. Una para todo el panel, no una por app            |
| `host`, `port`, `mountPath`                                 | Dónde escucha: `127.0.0.1`, `4040` y la raíz                                   |
| `sslKey`, `sslCert`, `trustProxy`, `allowInsecureHTTP`      | HTTPS propio, un proxy delante, o aceptar HTTP desde fuera                     |
| `cookieSessionSecret`, `cookieSessionMaxAge`                | Clave de las sesiones (32 caracteres; la misma en cada réplica) y cuánto duran |

Las opciones de arriba del todo también van por variables (`ZENITH_DASHBOARD_PORT`, `ZENITH_DASHBOARD_HOST`…) o por
opciones de la línea de comandos; `--help` las lista. Gana la línea de comandos, después las variables y después el
archivo.

### La configuración como módulo

`--config` también acepta un archivo `.ts`, `.js` o `.mjs` que exporta la configuración por defecto (o una función que la
da). Así `masterKey` y `readOnlyMasterKey` pueden ser funciones, que leen la clave de donde la tengas:

```ts
export default {
  apps: [{
    appId: "miapp",
    serverURL: "http://127.0.0.1:1409",
    masterKey: async () => (await Deno.readTextFile("/run/secrets/miapp")).trim(),
    masterKeyTtl: 300,
  }],
};
```

La clave se guarda en memoria `masterKeyTtl` segundos; sin él, hasta que el panel se reinicie. Si la función falla, las
peticiones de esa app responden un error y el registro dice qué clave es, sin el motivo, que podría llevarla. El módulo
corre con los permisos del panel: trátalo como código tuyo.

### Vistas y filtros para todo el equipo

Sin configurar nada, las vistas, los filtros y los gráficos se quedan en el navegador de cada uno. Con

```json
{ "config": { "className": "DashboardConfig", "editors": ["ana"] } }
```

en una app, se guardan en esa clase de Zenith y los ve cada usuario del panel. `editors` dice quién los cambia; sin él,
todos menos los que solo miran. Las columnas, los atajos y el campo de los punteros van también ahí, pero cada cual ve
los suyos. En «Ajustes» pasas a Zenith lo que ya tenía tu navegador.

El panel crea la clase cerrada a tus clientes. Si ya existe y alguien puede llegar a ella sin la master key, no la usa y
te lo dice, porque una vista puede llamar a tus funciones con acceso master. Sus filas solo se cambian desde el panel,
con la forma que usa Parse Dashboard. Dale un nombre propio: una clase de tu app o de Zenith se rechaza.

**Cada fila va firmada.** Una regla, un `beforeSave` o quien tenga la master key pueden escribir en cualquier clase, así
que el panel firma lo que guarda y no usa una fila sin su firma o cambiada después. La clave sale de
`cookieSessionSecret`, que aquí es obligatorio y debe ser el mismo en cada réplica. **Si lo cambias, las filas dejan de
valer** hasta que un editor las revise.

**Si vienes de Parse Dashboard**, sus filas no llevan firma. Un editor las trae una vez: en «Ajustes», «Revisar» enseña
cada una entera, y las que marque quedan firmadas y las ven todos. Lee sobre todo las vistas que llaman a una
función: corren con acceso master para quien las abre.

La firma no evita que alguien con la master key borre una fila, o vuelva a poner un valor que ese mismo ajuste ya tuvo.

### Contraseñas y segundo factor

```bash
npm start -- --createUser   # pide usuario y contraseña y da su entrada para users[]
npm start -- --createMFA    # da el secreto y la dirección otpauth:// para la app de autenticación
```

Las contraseñas se guardan con scrypt. También valen los hashes bcrypt de tu Parse Dashboard y los argon2. En texto
plano solo valen en tu máquina: con `trustProxy`, `allowInsecureHTTP`, `sslKey` u otro `host`, el panel no arranca.

### Si tu Zenith pide un CAPTCHA para entrar

Los usuarios del panel (`users[]`) no pasan por Zenith, así que no lo ven. «Navegar como un usuario» entra con una cuenta
de Zenith: si protegiste `login` con la [pieza `captcha`](./51-captcha.md), dile al panel qué widget pintar:

```json
{ "captcha": { "provider": "turnstile", "siteKey": "TU_SITEKEY" } }
```

`provider` es el mismo que en Zenith (`turnstile`, `hcaptcha`, `recaptcha` o `recaptcha-v3`), y `siteKey`, la clave
pública, no el secreto. Añade el dominio del panel en la cuenta del proveedor y en `captcha.hostnames` de Zenith.

El widget sale cuando Zenith lo pide. Cada respuesta sirve para un intento: si la contraseña no era, hay que resolver
otro. Va en un marco aparte y solo la política de ese marco deja pasar al proveedor; su script, aun así, corre en el
dominio del panel, como en cualquier web que lo usa. Sin `captcha`, el diálogo dice que falta configurarlo.

### Zenith en producción o en otra máquina

En producción Zenith no acepta la master key por HTTP, tampoco desde la misma máquina: la ignora, y el
panel no puede leer nada con `masterKey` ni con `readOnlyMasterKey`. Y por la red no la acepta nunca. En los dos casos, dale al
panel la clave privada con la que Zenith firma sus tokens internos
(`internalTokenKeyFile`) y el panel firmará uno por petición, de cinco minutos como mucho y con el nombre de quien está
usando el panel. Si pones también `masterKey`, el panel usa el
token; quita `readOnlyMasterKey`, que en la misma máquina va delante para quien solo mira.

```json
{ "appId": "miapp", "serverURL": "http://127.0.0.1:1409", "internalTokenKeyFile": "/run/secrets/miapp-internal.pem" }
```

Es la clave privada RSA de la app, en PEM ([dónde vive](./05-seguridad.md#dónde-vive-la-clave)). En producción sin Vault,
`Zen-Internal-Token` viene apagado: enciéndelo con `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo`. Quien tenga ese archivo tiene
acceso master: guárdalo como la master key.

### Usuarios que solo miran

`users[].readOnly` necesita una credencial de Zenith que tampoco pueda escribir, porque con la master key quien mira
podría leerlo todo. Pon una de estas dos:

- `apps[].readOnlyMasterKey`, con el mismo valor que `readOnlyMasterKey` en tu `zen.config.ts`, si Zenith está en la
  misma máquina y no en producción.
- `internalTokenKey` o `internalTokenKeyFile`: el panel firma tokens de solo lectura.

Sin ninguna, el panel no arranca y te lo dice. Antes de usarla comprueba que tu Zenith la limita de verdad; uno antiguo
no lo hace, y entonces esos usuarios no ven nada. Quien solo mira no abre archivos ni ve los valores secretos.

## Qué puedes hacer

- **Ver las filas** de una clase: ordenar, filtrar, contar, pasar de página, mover y ocultar columnas. Un filtro también
  puede ir por otra clase, si esta la apunta o ella apunta a esta: pedidos de clientes de Vigo, o clientes con algún
  pedido sin pagar. «Lista sus valores distintos» enseña los valores de un campo en vez de las filas. El filtro y el
  orden están en la dirección de la página, así que un enlace lleva a otra persona a la misma vista (si tiene cuenta).
- **Cambiar un valor** en la propia celda (Intro o doble clic) o en su editor: hay uno para cada tipo de Parse, con
  buscador para los punteros, subida de archivos y permisos del objeto.
- **Seguir punteros y relaciones**, y añadir o quitar objetos de una relación.
- **Añadir, clonar y borrar** filas; cambiar un campo o borrar en todas las seleccionadas.
- **Exportar e importar** en CSV o JSON. La importación conserva los ids y las fechas: una fila cuyo `objectId` existe
  cambia ese objeto y las demás se añaden. Puedes pedir ids nuevos, saltar las filas que ya están o no importar nada si
  hay alguna, crear las columnas que falten y parar en el primer error. No corre los triggers de Cloud Code salvo que lo marques. Con un Zenith que
  aún no tiene `POST /zen/import`, y siempre en `_User`, las filas se guardan una a una y las fechas no se conservan.
- **Editar el esquema**: crear y borrar clases y campos, marcar campos obligatorios y sus valores por defecto, vaciar
  una clase.
- **Índices** de una clase: los que tiene de verdad en la base de datos, crear uno y borrar los tuyos.
- **Permisos de la clase** y campos protegidos, por usuario, rol o tenant.
- **Navegar como un usuario**: entras con su cuenta y ves y cambias solo lo que él puede. Sirve para probar permisos.

- **Fijar columnas** hasta la que elijas, y elegir **qué campo se ve en los punteros** a una clase en vez del id (el
  nombre de un cliente, por ejemplo). Está en el menú de la cabecera de cada columna y en «Columnas».

En «Ajustes» cambias o apagas los atajos: `R` actualiza las filas, `P` abre el panel de información, `S` ejecuta un script
en las filas elegidas y `U` sube el panel de información. Ahí también exportas los filtros y las columnas de cada clase
para pegarlos en `classPreference` y `columnPreference`.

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
- **Interruptores de función**: crearlos, encenderlos, elegir a quién llegan (porcentaje, personas, roles, segmentos o la
  beta) y probar qué recibiría una persona ([la guía](./31-interruptores-de-funcion.md)).
- **Dispositivos IoT**: registrarlos y cambiar su token, que se ve una sola vez
  ([la guía](./38-dispositivos-y-alertas.md)).
- **Datos**: qué entra en una copia de la app y qué se queda fuera
  ([la copia la hace `zen backup`](./48-copias-y-restauracion.md)); y, con la pieza `segmentation`, descargar todo lo de
  una persona o borrarla. El borrado pide escribir su id y no se puede deshacer. En «Segmentos» se crean por reglas, se ve
  quién está y se borran ([la guía](./24-roles-y-segmentos.md#segmentos)); en «Clases a medida», clases y campos con el
  servidor en marcha ([la guía](./67-objetos-y-csv.md)).
- **Motor**: la cola, las migraciones, las células, los límites de peticiones, el cifrado de campos y la auditoría.
- **Clientes**: tenants y sus miembros, licencias de tus micro-apps y el uso medido.
- **Asistente**: preguntas a un modelo que conoce los nombres y tipos de tus clases, no tus datos ni tus ajustes, y que
  no cambia nada. Sale si la pieza `ai` tiene un proveedor; lo que escribes le llega a él. Con `apps[].agent` hace
  [bastante más](#el-agente-de-datos).

Quien solo mira no tiene Registros, API keys, Datos ni Asistente.

### Vistas y gráficos

Una **vista** es una pregunta guardada, en tu navegador o [en Zenith](#vistas-y-filtros-para-todo-el-equipo). Puede ser:

- **Agrupar y medir**: cuántos, la suma, la media, el mínimo o el máximo de un campo, por cada valor de otro o por día,
  mes o año.
- **Un pipeline de agregación** sobre una clase.
- **Una función de Cloud Code** que devuelve una lista de objetos. Puede pedir un texto y un archivo al abrirse: le
  llegan en `params.text` y `params.fileData` (`{ name, type, size, data }`, con `data` en base64; hasta 700 KB). Corre
  con acceso master, así que quien solo mira no la abre.

Se ve como tabla, barras, línea, tarta o con un gráfico propio, y si quieres con el número de filas en el menú. El de
una función sale después de abrir la vista, porque contarla sería ejecutarla. En la
tabla, un valor con `__type` se dibuja según lo que es, con las mismas formas que en Parse Dashboard: `Pointer`, `Date`,
`File`, `GeoPoint`, y

```json
[
  { "__type": "Link", "url": "browser/Order", "isRelativeUrl": true, "urlQuery": "order=total", "text": "Pedidos" },
  { "__type": "Image", "url": "https://cdn.example.com/a.png", "width": "50", "height": "50", "alt": "Foto" },
  { "__type": "Video", "url": "https://cdn.example.com/a.mp4", "width": "320", "height": "240" }
]
```

Un `Link` solo lleva a `http(s)` o, con `isRelativeUrl`, a una página de la misma app.

**Imágenes de otros servidores.** El panel no carga nada de fuera hasta que lo permites, porque cada carga le dice a ese
servidor quién está mirando y desde dónde. Con `"mediaHosts": ["cdn.example.com", "*.example.org"]` en una app, muestra
imágenes, vídeo y audio de esos servidores, siempre por HTTPS, y nada más: ni scripts ni peticiones. De los demás da el
enlace.

**Los gráficos de una clase** se abren con el botón del gráfico y dibujan las filas en pantalla: barras, líneas, tarta,
anillo, radar o dispersión, con series, grupos y un segundo eje. Un **valor calculado** sale de los campos de cada fila:
suma, porcentaje, media, diferencia, razón o una fórmula, que puede usar los valores de encima:

```text
round((price - cost) / price * 100, 1)
score > 50 ? score : 0
```

Valen `+ - * / % ^`, las comparaciones (dan 1 o 0), `and`, `or`, `not`, `? :` y `round`, `floor`, `ceil`, `trunc`,
`abs`, `sign`, `min`, `max`, `sqrt`, `cbrt`, `exp`, `log`, `log10` y `log2`. Un campo que se llame como una función se
escribe con `$` delante. La fórmula se lee, no se ejecuta como código.

### Scripts y panel de información

Se declaran como en Parse Dashboard, en `apps[].scripts` y `apps[].infoPanel`, y llaman a tus funciones de Cloud Code con
el puntero de la fila en `params.object`:

```json
{
  "scripts": [
    { "title": "Devolver", "classes": ["Order"], "cloudCodeFunction": "refund", "showConfirmationDialog": true },
    {
      "title": "Reactivar",
      "classes": [
        { "name": "_User", "fields": [{ "name": "createdAt", "validator": "value => value > new Date('2026')" }] }
      ],
      "cloudCodeFunction": "reactivate",
      "executionBatchSize": 5
    }
  ],
  "infoPanel": [{ "title": "Cliente", "classes": ["_User"], "cloudCodeFunction": "customerSummary" }]
}
```

- Con `fields`, el script solo sale en esas columnas (`"*"`, en todas), y con `validator`, solo si el valor lo cumple. El
  validador corre en el mismo marco aislado que la consola y tiene un segundo para responder; si no, el script no se
  ofrece. La función recibe el campo en `params.selectedField`.
- Sobre varias filas, corre en la primera y después en las demás, de `executionBatchSize` en `executionBatchSize`. Si
  alguna falla, sigue con las otras y te dice cuáles.
- Si la función responde un `ScriptResponse`, el panel enseña su formulario una vez y llama con lo que escribas a
  `form.cloudCodeFunction` por cada fila (`{ object, payload, formData }`). Los elementos son `dropDown`, `checkbox`,
  `toggle` y `textInput`, como en Parse Dashboard.

El **panel de información** pregunta a su función por la fila en la que estás, o por dos o tres a la vez. La función
responde `{ panel: { segments: [{ title, items }] } }`, con los mismos elementos que en Parse Dashboard:

| `type`                    | Qué enseña                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| `text`, `table`           | Un texto, o `columns` y `rows`                                                                       |
| `keyValue`                | Una pareja, con más valores en `values`; cada uno puede llevar `url` e `isRelativeUrl`               |
| `image`, `video`, `audio` | La de `url`, si es un archivo de la app o su servidor está en `mediaHosts`; si no, el enlace         |
| `button`                  | Un botón que hace la petición de `action` (`url`, `method`, `headers`, `body`) y enseña la respuesta |
| `panel`                   | Otro panel dentro, que llama a su `cloudCodeFunction` al abrirlo                                     |

- `style` y `titleStyle` aceptan color, texto, borde, espacio y tamaño. Lo que sacaría un elemento de su sitio o
  cargaría una dirección no se aplica.
- Un botón que llama a tu Zenith (la `serverURL` de la app) va por el servidor del panel con tu acceso, y si no es un
  `GET` pregunta antes, con el método y la ruta. A otro servidor
  la petición sale del navegador, sin cookies: ponlo en `"actionHosts": ["api.example.com"]` y haz que acepte CORS. **No
  pongas claves en `headers`**: quien ve el panel las ve.
- `prefetchObjects` pide por adelantado las filas siguientes cuando bajas de una en una (o a saltos iguales);
  `prefetchStale` dice a los cuántos segundos caducan, y `prefetchImage`, `prefetchVideo` y `prefetchAudio` si trae
  también los archivos.
- «Desplazar solo» mueve el panel sin manos. Para fijar el ritmo, desplázalo con Comando o Control pulsado y suelta tras
  la espera que quieras; Escape lo para.

Scripts y paneles corren con acceso master y no salen para quien solo mira.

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
- Cerrar sesión la anula, y un código de un solo uso deja de valer al usarlo, en ese proceso y en un archivo junto a la
  configuración (`….signed-out.json`), que se lee al arrancar; si el panel no puede escribirlo o tienes varias réplicas,
  cada una recuerda solo las suyas.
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
- Las variables `PARSE_DASHBOARD_*`, `PORT` y `MOUNT_PATH` sirven aquí; `HOST`, no, porque algunas terminales ponen en ella
  el nombre de la máquina y el panel quedaría abierto a la red. Usa `ZENITH_DASHBOARD_HOST`.
- No hay `--dev`: en `127.0.0.1` el panel ya funciona sin HTTPS, y fuera pide usuarios, y HTTPS salvo con `allowInsecureHTTP`.
- `graphQLServerURL` y `enableSecurityChecks` no hacen falta: la consola usa el `/graphql` de tu `serverURL` y la sección
  de seguridad está siempre. `clientKey`, `javascriptKey`, `restKey`, `windowsKey`, `webhookKey` y `fileKey` no se usan.
- Un usuario nuevo de `_User` se registra con correo y contraseña, porque las cuentas viven en engine-auth.
- Los permisos de clase por puntero no se muestran si tu Zenith no los tiene.
- Los colores de una app son una marca junto a su nombre, no el fondo: el texto se lee con cualquiera.
- `enableResourceCache` no hace falta: el navegador ya guarda los archivos del panel, que cambian de nombre con cada
  versión, y una actualización se ve al recargar.
- Los botones del panel de información solo llaman a tu Zenith y a los servidores de `actionHosts`, y las imágenes, el
  vídeo y el audio solo se cargan de los archivos de la app y de `mediaHosts`.
- Las filas de `config.className` que escribió Parse Dashboard no se usan hasta que un editor las revisa.
- Los gráficos usan los colores del tema, no los que elijas por serie, y la media de un valor calculado es la de todos
  sus valores, no la suma repartida entre los campos.
- La consola de JavaScript no sube archivos: hazlo desde la clase.
- La sección de seguridad añade a `/security` un repaso propio de los permisos de tus clases, con un enlace a cada una.

## Lo que no tiene pantalla

Funciona por la API o desde Cloud Code, pero ninguno de los dos paneles lo enseña: el buzón compartido y los calendarios, los
agentes y sus conversaciones, las series temporales, las colecciones de vectores, los índices de búsqueda, las reglas de
alertas de IoT, las llamadas y sus grabaciones, y la CDN.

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
