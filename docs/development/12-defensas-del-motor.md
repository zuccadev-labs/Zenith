---
description: "Las defensas del motor frente a una petición hostil: master key y proxies, coste de las API keys, tamaño del cuerpo, expresiones regulares de LiveQuery, límites de GraphQL, mensajes de error, cabeceras, Zen-Internal-Token y red."
tipo: explicacion
---

# ¿Cómo se defiende el motor de una petición hostil?

Con una defensa en cada punto donde una petición puede costar trabajo o dar acceso de más, casi todas antes de que
la ruta corra: en el pipeline (`zenith-backend/src/core/pipeline.ts`) y en el router (`core/router.ts`). Este
documento explica qué hace cada una y por qué la decidí así. Lo que configura quien despliega está en
[Seguridad](../users/05-seguridad.md) y en [Producción](../users/13-produccion.md).

## Master key y proxies

La master key estática solo vale si el socket es de loopback y la petición no trae ninguna cabecera de proxy
(`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `True-Client-IP`): `PROXY_HEADERS` en
`pipeline.ts`. Antes bastaba el socket, y con `trustedProxies` vacío un Nginx en la misma máquina convertía
cualquier petición de Internet en local.

En desarrollo viene encendida; en producción, apagada (`staticMasterKeyEnabled` en `pipeline.ts`).
`ZENITH_MASTER_KEY_HTTP=on|off` manda sobre `masterKeyOverHttp`. Primero la dejé encendida en todos los modos, porque
`zen api-keys` la usa para crear la primera key y en producción sin Vault `Zen-Internal-Token` también viene apagado.
Lo cambié: una credencial estática que da acceso total no debe estar abierta por defecto en un servidor de
producción. La primera key se crea con un interruptor de emergencia explícito: se enciende un momento, se crea la key
y se apaga. El arranque en producción avisa mientras está encendida y si `trustedProxies` está vacío
(`proxyBootWarnings`).

## El coste de una API key

Un valor con forma de key (`sk_`, `pk_`, `rk_`) se verifica antes que el límite por IP, porque una key válida tiene
su propio límite. Con Argon2id (64 MiB, t=3) eso dejaba a cualquiera, conociendo el id público de una key, ocupar
memoria y núcleos con cada petición, y los fallos no contaban en ningún límite.

- **El hash.** El secreto son 32 caracteres aleatorios uniformes, unos 190 bits: contra eso un diccionario no
  sirve, y un hash lento no añade nada. Decidí guardar `sha256$v1$` + SHA-256 de una etiqueta de dominio, el id y
  el secreto, comparado en tiempo constante (`security/api-keys/manager.ts`). Sin _pepper_: sería un secreto del
  servidor que, perdido o cambiado, invalida todas las keys, y con esa entropía no protege nada más.
- **La migración.** Una key guardada con Argon2id se verifica con Argon2id, como mucho dos a la vez
  (`LEGACY_VERIFY_CONCURRENCY`), y la primera verificación correcta la reescribe en SHA-256
  (`ApiKeyStore.upgradeHash`, condicionado al hash anterior). No hace falta ninguna migración manual.
- **Los fallos.** Cada key que no vale cuenta en `keyfail:<ip>` del almacén de límites. Con 20 en un minuto, esa IP
  recibe 429 en cada petición con key sin que se verifique ninguna (`MAX_KEY_FAILURES_PER_MINUTE`).

## El tamaño del cuerpo

Ninguna ruta acotaba lo que leía con `req.json()`, `req.text()` o `req.formData()`, tampoco las públicas (`/login`,
`POST /users`, `/functions/*`). En lugar de un lector acotado en cada uno de los ~120 sitios, el router lee el
cuerpo hasta el límite de la ruta antes de llamarla (`core/body-limit.ts`): cubre todas las rutas, las de Cloud Code
incluidas, y no toca los handlers. Un `Content-Length` mayor se rechaza sin leer; uno ausente o falso se cuenta
según llega. Pasado el límite, 413 con el código 116 de Parse (`OBJECT_TOO_LARGE`).

El límite por defecto es 1 MiB (`maxBodyBytes`, `ZENITH_MAX_BODY_BYTES`). Una ruta declara otro en su definición
(`maxBodyBytes`, como la importación de CSV con 10 MiB) o `"own"` si acota el cuerpo ella misma mientras lo lee
(`POST /zen/attachments`). `POST /files/:filename` está en una lista de `body-limit.ts` porque su pieza aún no lo
declara.

## Expresiones regulares en LiveQuery

LiveQuery evalúa `$regex` en el proceso del servidor con cada escritura, y el motor de V8 hace backtracking. La
comprobación anterior (sin grupos cuantificados anidados ni referencias) dejaba pasar `a*a*a*a*a*b`, que tarda
segundos con una cadena de `a`. Decidí no adivinar qué expresiones son seguras: solo acepto texto literal, con `^` y
`$` opcionales, escapes de metacaracteres y bloques `\Q…\E` (lo que generan `startsWith`, `endsWith` y `contains`
de los SDK), con `$options: "i"`, y lo evalúo con `startsWith`, `endsWith` e `includes`, sin motor de expresiones
(`traits/realtime/match.ts`). Un campo de más de 1000 caracteres no coincide.

## Límites de GraphQL

Los campos raíz (cada uno una llamada al CRUD) se contaban sobre la selección de la operación, así que
`{ ... on Query { … } }` o un fragmento con nombre ejecutaban cualquier número. Ahora `measure()` en
`traits/graphql/graphql.trait.ts` expande los fragmentos, mide cada uno una sola vez (la validación ya rechaza los
ciclos) y comprueba los campos raíz (50), la profundidad (15) y los campos seleccionados en total (2000, cada alias
y cada uso de un fragmento). Medir cuesta lo que mide el documento, no lo que mediría expandido.

En el esquema tipado, un campo dentro de una lista es una consulta por objeto. `traits/graphql/parse-operations.ts` lo
cuenta al ejecutar: 200 conexiones, 10 000 objetos en las anidadas, 50 escrituras con las de los objetos anidados y ocho
lecturas a la vez. El esquema se construye una vez por conjunto de clases visibles, no por petición (16 en memoria, unos
115 ms con 200 clases), y cada réplica mira las clases guardadas cada 5 segundos como mucho.

## Mensajes de error

Un error que el código no pensó para el cliente (un fallo del driver, un `TypeError`) llevaba su mensaje a la
respuesta: en `POST /functions/:name`, en el ERP y en `errRes`, que comparten 19 piezas. Ahora solo sale tal cual un
`ZenithError`, un error con `httpStatus` o uno con un código de Parse (`response.error`); el resto responde con un
mensaje genérico y el detalle va al log.

## Registros con dueño

- **Correo.** Los hilos y mensajes heredan el ACL del canal al escribirse, pero cambiarlo no los tocaba: quitar a un
  usuario de un buzón compartido le dejaba leer el correo ya sincronizado y el que seguía llegando a esos hilos.
  Cambiar el ACL o el workspace del canal los reescribe ahora en todos sus hilos y mensajes, un hilo reutilizado
  toma el acceso actual del canal, y la lista de mensajes filtra por el ACL de cada uno.
- **Invitaciones.** El enlace de una invitación servía a cualquier usuario con sesión. La ruta compara ahora el
  email del `_User` de quien acepta con el invitado; la master key y el código del servidor pueden nombrar a
  cualquiera.
- **iCalendar.** `recurrence`, `meetingUrl` y los emails de los asistentes iban al feed sin escapar, y el escape de
  texto no trataba `\r`: un evento podía cerrar su `VEVENT` y añadir otros en un feed compartido.
  `traits/calendar/ics.ts` escapa cada valor según su tipo (RFC 5545), descarta un `RRULE`, una URL o un email que
  no lo son, pliega las líneas a 75 octetos, y las rutas rechazan esos valores al escribir.
- **Eventos que se repiten.** La regla puede venir en una invitación de cualquiera, y una hecha para eso tiene al servidor
  recorriendo siglos. `traits/calendar/recurrence.ts` cuenta los pasos, no el tiempo: 200.000 por evento y un límite para todos los de
  una petición, cediendo el turno a las demás. Lo que no se llega a mirar se dice (`incomplete`), y un conflicto sin
  comprobar cuenta como conflicto. Las fechas de un objeto iCalendar tienen su propio límite.
- **IMAP y SMTP.** Un host comprobado al escribirlo podía resolver después a una dirección interna. Si no lo
  escribió la master key, el motor lo resuelve otra vez antes de cada conexión y pasa las direcciones comprobadas al
  adaptador en `channel.resolvedHosts`. Los adaptadores del motor (IMAP, SMTP y CalDAV) conectan solo a esas
  direcciones, siempre con TLS y con el certificado comprobado contra el nombre; en CalDAV van en
  `channel.resolvedAddresses`. Quien no es la master key solo puede usar los puertos del correo.

## Zen-Internal-Token

`aud` era opcional, así que un token firmado para otra app, o cualquier JWT firmado con la misma clave, era un token
master. Ahora `aud` tiene que ser el Application ID e `iss` `zenith-internal`. La cabecera lleva `kid` (los 16
primeros caracteres del SHA-256 en base64url de la clave pública), y el servidor acepta la clave actual y, durante
una rotación, `previousPublicKey`. `ZENITH_INTERNAL_TOKEN_ONE_TIME=on` guarda cada `jti` hasta que caduca, con un
máximo de 10 000: con la caché llena rechaza tokens nuevos en lugar de olvidar uno que podría repetirse.

## Acceso master de solo lectura

`readonly: true` en el token, o `readOnlyMasterKey`, deja `ctx.masterKey` y además `ctx.readOnly`. Lo aplican tres
capas de `src/security/read-only.ts`:

1. **El router**, cerrado por defecto: una ruta solo responde si declara `readOnly`, sea cual sea su método y su
   `access`. Una prueba falla si un `GET` del motor no lo declara. Los valores son `true`, `false`, `"mask-urls"`
   (además deja solo el origen de las URL) y `"as-is"` (sin censurar: un CSV, métricas o nombres de campos).
2. **La respuesta** JSON se censura por el nombre del campo, y todo lo que hay en `headers` y las credenciales de una
   URL. La que no es JSON se
   rechaza, salvo en una ruta `"as-is"`.
3. **El CRUD** rechaza las escrituras, las clases del motor y las preguntas sobre secretos y campos `sensitive`, que
   también censura. Las listas de CRM y ERP usan las mismas comprobaciones (`listQuery`). Así cubre `/batch`,
   `/graphql`, las exportaciones, subconsultas e `include`. Una clase nueva de una pieza queda cerrada hasta que se
   añade a `READABLE_PIECE_CLASSES`.
4. **Los agregados** pasan por una lista de etapas y expresiones permitidas que sigue, de etapa en etapa, qué campos son
   de tipo simple. Un valor que puede ser un objeto solo se devuelve entero, para que la censura encuentre sus nombres.
   Un operador nuevo se añade a la lista solo si no puede sacar un secreto de debajo de su nombre.

Si se combina con una sesión o con una API key `*`, gana lo más restrictivo.

## Cabeceras y red

Cada respuesta lleva `nosniff`, `no-referrer`, `X-Frame-Options: DENY`, una CSP con `sandbox` y HSTS por `https:`
(`applySecurityHeaders` en `pipeline.ts`). El flujo de notificaciones admite 5 conexiones por usuario y 10 000 por
proceso. En el chart de Helm la `NetworkPolicy` viene encendida, con gRPC solo entre réplicas y la salida a Internet
sin `169.254.0.0/16`, loopback ni CGNAT.

## Lo que no he comprobado

- Las pruebas de cada defensa están en `zenith-backend/tests/unit/` (`pipeline-master-key`, `api-keys-verify-cost`,
  `body-limit`, `security-headers`, `livequery-match`, `graphql-access`, `email-access`, `calendar-access`,
  `workspace-invitations`, `internal-token`, `user-routes-access`). No he medido el coste de leer el cuerpo en el
  router frente a dejarlo en streaming.
- La `NetworkPolicy` se aplicó el 2026-12-24 en un clúster con Cilium: bloqueó una base de datos que no estaba
  declarada y dejó pasar las declaradas. No he probado una por una las reglas de entrada.
- Un adaptador de correo que no usa `channel.resolvedHosts` y resuelve el nombre otra vez sigue expuesto a DNS
  rebinding entre la comprobación y la conexión.
- La caché de `jti` es de cada proceso: con varias réplicas, un token de un solo uso podría usarse una vez en cada
  una.

## Relacionado

- [Seguridad](../users/05-seguridad.md) y [Producción](../users/13-produccion.md): lo que configura quien despliega.
- [Acceso por pieza](./11-acceso-por-pieza.md): qué abre cada pieza a los usuarios.
- `CHANGELOG.md`, sección `Security` de la versión sin publicar.
