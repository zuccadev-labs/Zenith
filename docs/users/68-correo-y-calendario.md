---
description: "Conectar los buzones (IMAP y SMTP) y los calendarios (CalDAV) de tus usuarios, archivar los hilos junto a sus contactos, dar citas y servir un feed iCal."
tipo: guia
---

# ¿Cómo junto el correo y las citas con mis clientes?

Con las piezas `emailSync` y `calendarSync`, que vienen encendidas. Zenith guarda los buzones, los hilos y los eventos, cuida
los permisos y enlaza cada uno con los contactos del [CRM](./65-crm-y-erp.md).

| `provider`                   | Quién se conecta                                                            |
| ---------------------------- | --------------------------------------------------------------------------- |
| `imap`                       | Zenith: lee por IMAP y envía por SMTP                                       |
| `caldav`                     | Zenith: lee y escribe por CalDAV                                            |
| `gmail`, `outlook`, `google` | Zenith, si la persona [conecta su cuenta](#conectar-con-google-o-microsoft) |
| `sendgrid`, `custom`…        | [Un adaptador tuyo](#otro-proveedor-un-adaptador-tuyo); sin él, 501         |

Los eventos, conflictos, huecos, reservas y el feed iCal funcionan sin ninguno: el calendario es el de Zenith. Y para mandar
los correos de cuenta (verificación, contraseña) no hace falta nada de esto ([Producción](./13-produccion.md#correo-y-cuentas)).

## Un buzón

```bash title="Un atajo para las peticiones"
export ZEN=http://localhost:1409 APP=miapp       # TOKEN: el sessionToken del usuario; MASTER_KEY: la master key
pedir() { curl -sS -X "$1" "$ZEN$2" -H "X-Parse-Application-Id: $APP" -H "Content-Type: application/json" "${@:3}"; }
zen()   { pedir "$1" "$2" -H "X-Parse-Session-Token: $TOKEN" ${3:+-d "$3"}; }      # como el usuario
admin() { pedir "$1" "$2" -H "X-Parse-Master-Key: $MASTER_KEY" ${3:+-d "$3"}; }    # como el servidor
```

```bash
zen POST /zen/crm/contacts '{ "name": "Marta Ruiz", "email": "marta@example.com" }'

BUZON=$(zen POST /zen/email/channels '{
  "name": "Ventas", "email": "ventas@example.com", "provider": "imap",
  "imapHost": "imap.example.com", "smtpHost": "smtp.example.com", "credentials": { "password": "clave-del-buzon" }
}' | jq -r .objectId)

zen POST /zen/email/channels/$BUZON/sync                      # {"synced": 1, "threads": 1}
HILO=$(zen GET /zen/email/threads | jq -r '.results[0].objectId')
zen GET /zen/email/threads/$HILO/messages

zen POST /zen/email/send "{
  \"channelId\": \"$BUZON\", \"to\": [\"marta@example.com\"], \"subject\": \"Re: Presupuesto\", \"body\": \"Va adjunto\",
  \"threadId\": \"$HILO\"
}"
```

El hilo queda enlazado al contacto con ese correo (`targetClassName` y `targetId`), entre los que el dueño del buzón puede
leer. El buzón es de quien lo crea, y sus hilos se ven como él: con `workspaceId`, los ve
[su equipo](./66-trabajo-en-equipo.md). Las `credentials` nunca vuelven en una respuesta.

### Conectar por IMAP y SMTP

| Campo                  | Qué es                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `credentials`          | `{ "user", "password" }`. Sin `user`, es el email del buzón. Si para enviar son otros, `"smtp": { "user", "password" }`        |
| `imapPort`, `smtpPort` | 993 y 465 si no los pones. Un usuario solo puede usar los puertos del correo: 993 y 143 para leer; 465, 587 y 2525 para enviar |
| `imapTls`, `smtpTls`   | `implicit` (TLS desde el principio) o `starttls`. Sin ellos se elige por el puerto: STARTTLS en 143, 25, 587 y 2525            |

**Siempre va cifrado** y con el certificado comprobado contra el nombre del host: la contraseña no se manda antes. No hay forma de
apagarlo.

- **Se lee la bandeja de entrada**, sin marcar nada como leído. La primera vez, los últimos 7 días; después, solo lo nuevo.
- **Un adjunto llega sin su contenido:** nombre, tipo y tamaño, con `url` vacía. Del texto se guarda hasta 1 MB y del HTML
  hasta 2 MB; si se corta, el mensaje lleva `truncated: true`.
- **`bodyHtml` lo escribe cualquiera.** No lo metas en tu página: enséñalo en un `<iframe sandbox>`, sin `allow-scripts` ni
  `allow-same-origin`, o usa `bodyText`.
- **Un hilo se arma con las cabeceras** (`References`, `In-Reply-To`), no con el asunto.
- **Enviar no deja copia en «Enviados»** del buzón; sí en el hilo. Las direcciones que el servidor rechaza salen en `rejected`.
- **Gmail y otros que dan contraseñas de aplicación** van por aquí, con una de ellas en `password`.

### Las credenciales, cifradas

Pon `ZENITH_CHANNEL_SECRETS_KEY` en el entorno, con 32 caracteres o más (`openssl rand -hex 32`) y la misma en todas las
réplicas. Con ella, Zenith guarda cifradas las `credentials` de los buzones y de los calendarios, y solo las abre para
conectarse o llamar a tu adaptador. Si un error del adaptador las repite, en `errorMsg` y en el log salen como `***`.

- **En producción, sin la clave** no se guardan: crear un canal con `credentials` responde 503. En desarrollo se guardan en
  claro, con un aviso en el log.
- **Las que ya estaban en claro** siguen funcionando. Se cifran al arrancar con la clave puesta, o la próxima vez que se usa
  el canal.
- **Guarda la clave aparte de las copias de la base.** Si la pierdes o la cambias, los canales responden 503 hasta que sus
  dueños vuelvan a escribir las `credentials`.

## Conectar con Google o Microsoft

La persona pulsa un botón, da permiso en la página de su proveedor y su buzón o su calendario queda conectado, sin escribir
ninguna contraseña. Registra antes tu aplicación en Google Cloud o en Microsoft Entra, con la página de tu app a la que
vuelven, y ponla en la configuración:

```ts title="zen.config.ts"
channelOAuth: {
  redirectURIs: ["https://app.example.com/conectado"], // las mismas que registraste, letra por letra
  google: { clientId: Deno.env.get("GOOGLE_CLIENT_ID")!, clientSecret: Deno.env.get("GOOGLE_CLIENT_SECRET")! },
  microsoft: { clientId: Deno.env.get("MS_CLIENT_ID")!, clientSecret: Deno.env.get("MS_CLIENT_SECRET")! },
},
```

Hace falta [`ZENITH_CHANNEL_SECRETS_KEY`](#las-credenciales-cifradas), también en desarrollo.

```ts title="En tu página, con la sesión de la persona"
// 1. El botón. Para el calendario, /zen/calendar/channels/connect
const { url } = await pedir("POST", "/zen/email/channels/connect", {
  provider: "google", // o "microsoft"
  redirectURI: "https://app.example.com/conectado",
});
location.href = url;

// 2. En /conectado, con lo que trae la dirección. Si la persona dijo que no, trae `error` en vez de `code`.
const vuelta = new URLSearchParams(location.search);
const buzon = await pedir("POST", "/zen/email/channels/connect/finish", {
  state: vuelta.get("state"),
  code: vuelta.get("code"),
});
```

| Proveedor   | Correo | Calendario                                         |
| ----------- | ------ | -------------------------------------------------- |
| `google`    | Sí     | Sí, el principal de la cuenta                      |
| `microsoft` | Sí     | No: el suyo no habla CalDAV, solo su API (`Graph`) |

- **Solo lo termina quien lo empezó**, con su sesión y en 10 minutos. Una master key o una API key no pueden.
- **El permiso se guarda cifrado** y no vuelve a salir. Zenith lo renueva solo, y lo manda únicamente a los servidores de ese
  proveedor, aunque alguien cambie el host del canal.
- **Si la persona lo retira**, leer o enviar responde 400 con `reason: "reconnect_required"`, y el canal queda en `error`. Repite
  los dos pasos con `channelId` en el primero: se arregla el mismo canal, sin perder sus hilos.
- **Conectar otra vez la misma cuenta** no hace un segundo canal.
- **Un adaptador tuyo** para `gmail`, `outlook` o `google` va por delante del de Zenith, y recibe
  `credentials: { user, accessToken }`.

Los demás `reason` son `bad_state` (no lo empezó esa persona, o tardó), `bad_code`, `scope_missing` (dejó un permiso sin marcar),
`other_account`, `redirect_not_allowed` y `not_offered`.

**En Google**, los permisos de correo y calendario piden una revisión de Google antes de abrirlos a todo el mundo. Mientras la
aplicación esté «en pruebas», solo entran las personas que apuntes, y el permiso caduca a los 7 días. Google enseña las casillas
de los permisos sin marcar: si la persona no marca la del correo o la del calendario, la respuesta es `scope_missing`.

## Que se lea solo

Nadie sincroniza por su cuenta: hace falta un job. `syncInterval` es un dato para ti.

```ts title="cloud/main.ts"
import { Zen } from "@zuccadev-labs/zenith";

// Cada cinco minutos, los buzones y los calendarios activos y los que fallaron la última vez.
Zen.Cloud.job("sincronizar", async () => {
  const where = { status: { $in: ["active", "error"] } };
  for (const [clase, pieza] of [["EmailChannel", Zen.Email], ["CalendarChannel", Zen.Calendar]] as const) {
    for (const { objectId } of await Zen.DB.find(clase, { where })) {
      // `more`: se acabó el tiempo de una vuelta (un minuto) y queda por leer.
      for (let vuelta = 0; vuelta < 10; vuelta++) {
        const hecho = await pieza.sync(objectId).catch((e) => console.warn(`${clase} ${objectId}: ${e.message}`));
        if (!hecho?.more) break;
      }
    }
  }
});
Zen.Cloud.schedule("sincronizar", { every: "5m", job: "sincronizar" });
```

- **Repetirla no duplica nada**, y un corte a la mitad tampoco pierde nada: la siguiente sigue donde quedó.
- **Un canal lo lee una réplica a la vez.** Si ya hay otra en marcha, responde `busy: true` y no hace nada.
- **Si falla**, quien llamó recibe un 502 y el motivo queda en `errorMsg` del canal, sin la contraseña.
- **Al cambiar el servidor o las credenciales** se empieza otra vez desde el principio, sin repetir lo que ya está.

## Un calendario por CalDAV

Con `provider: "caldav"`, el calendario es el de tu servidor (Nextcloud, Radicale, Fastmail…): lo que cambia allí llega con la
sincronización, y lo que cambias aquí va primero allí.

```bash
CAL=$(zen POST /zen/calendar/channels '{
  "name": "Visitas", "email": "ana@example.com", "provider": "caldav", "timezone": "Europe/Madrid",
  "url": "https://dav.example.com/ana/visitas/", "credentials": { "password": "clave-del-calendario" }
}' | jq -r .objectId)

zen POST /zen/calendar/channels/$CAL/sync                     # {"synced": 12, "created": 12, "updated": 0}
zen GET "/zen/calendar/events?channelId=$CAL&from=2027-02-01&to=2027-03-01"
zen PUT /zen/calendar/channels/$CAL '{ "credentials": { "password": "la-nueva" } }'
```

- **`url` es la del calendario**, no la del servidor ni la del usuario: Zenith no la busca. Tiene que ser `https`, y no sigue
  redirecciones, porque la contraseña iría a otro sitio.
- **Se lee** lo que no ha terminado hace más de 7 días; después, solo lo que cambia. Lo que se borra allí queda aquí con
  `status: "cancelled"`. Un evento que no se puede leer se cuenta en `skipped`, y los demás siguen.
- **Un evento que se repite es una sola fila**, con su `recurrence` y las fechas de la primera vez. Al pedir un rango trae
  `occurrences`, las veces que cae en él (366 como mucho), y cuenta para los conflictos. Una ocasión que alguien cambió es otra
  fila.
- **Hay un límite de repeticiones por petición**, de sobra para 2000 eventos que se repiten en un año entero. Si no se han mirado
  todas, la respuesta lo dice: `incomplete: true` y, en el evento que no se terminó, `occurrencesIncomplete: true`. Entonces
  `conflicts` responde `hasConflicts: true` aunque no haya encontrado ninguno, y crear un evento, `conflictsDetected` y
  `conflictsIncomplete`: nunca dice que está libre sin haberlo mirado.
- **Al cambiar un evento** se conserva lo que Zenith no conoce de él, como los avisos. Si alguien lo cambió a la vez, se vuelve a
  intentar encima de lo suyo.
- **Con asistentes, el servidor puede mandarles la invitación**: depende de cómo esté configurado.
- **Los huecos y las reservas** son solo de Zenith: no van al servidor.
- **Sin `url`**, un canal `caldav` es un calendario de Zenith, como antes.

## Un calendario con citas

```bash
CAL=$(zen POST /zen/calendar/channels '{
  "name": "Visitas", "email": "ana@example.com", "provider": "custom", "timezone": "Europe/Madrid"
}' | jq -r .objectId)

zen POST /zen/calendar/events "{
  \"channelId\": \"$CAL\", \"title\": \"Visita\", \"startAt\": \"2027-02-01T10:00:00Z\", \"endAt\": \"2027-02-01T11:00:00Z\",
  \"attendees\": [{ \"email\": \"marta@example.com\" }]
}"
zen POST /zen/calendar/conflicts "{
  \"channelId\": \"$CAL\", \"startAt\": \"2027-02-01T10:30:00Z\", \"endAt\": \"2027-02-01T12:00:00Z\"
}"

HUECO=$(zen POST /zen/calendar/channels/$CAL/slots '{
  "title": "Demo", "startAt": "2027-02-02T10:00:00Z", "endAt": "2027-02-02T10:30:00Z"
}' | jq -r .objectId)
admin POST /zen/calendar/slots/$HUECO/book '{ "email": "luis@example.com", "name": "Luis" }'

zen GET /zen/calendar/ics/channel/$CAL
```

- Un evento que choca con otro **se crea igual**, con `conflictsDetected: true`. Pregunta antes con `conflicts`.
- Reservar pide la master key: la página de reservas es pública, así que ponla detrás de una función tuya con
  [CAPTCHA](./51-captcha.md). Zenith no avisa al invitado.
- Con un proveedor, cada cambio va primero a él. Si no lo acepta, 502 y aquí tampoco cambia.
- El feed iCal pide sesión, y las apps de calendario no mandan cabeceras: para suscribirse hace falta una ruta tuya que lo
  sirva.

## Otro proveedor: un adaptador tuyo

Un adaptador de correo son dos funciones, y se registra al cargar Cloud Code. Va igual con `zen dev` y en el binario de
`zen compile`. Este habla por HTTP con un servicio de correo:

```ts title="cloud/main.ts"
import { Zen } from "@zuccadev-labs/zenith";

const correo = async (ruta: string, token: string, init: RequestInit = {}) => {
  const res = await fetch(Deno.env.get("CORREO_URL") + ruta, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  if (!res.ok) throw new Error(`el servicio de correo respondió ${res.status}`);
  return await res.json();
};

Zen.Email.registerAdapter({
  provider: "custom",
  // Los mensajes que llegaron después de `since`.
  fetchMessages: (channel, since) => correo(`/mensajes?desde=${since.toISOString()}`, channel.credentials.token),
  sendMessage: async (channel, to, subject, body, html) => {
    const { id } = await correo("/mensajes", channel.credentials.token, {
      method: "POST",
      body: JSON.stringify({ from: channel.email, to, subject, body, html }),
    });
    return { messageId: id };
  },
});
```

- Cada mensaje de `fetchMessages` lleva `from`, `to`, `subject`, `bodyText`, `messageId` y `sentAt`. Sin `from` o sin `subject` no
  se guarda. Uno con un `messageId` que ya está no se repite.
- Si la función falla, quien llamó recibe un 502 y no se guarda nada. El motivo de una lectura queda en `errorMsg` del canal.
- `provider` es uno de `imap`, `gmail`, `outlook`, `sendgrid`, `ses`, `mailgun` o `custom`. Uno tuyo para `imap` o `caldav`
  sustituye al de Zenith.
- Un calendario es igual, con `Zen.Calendar.registerAdapter` y `fetchEvents`, `createEvent`, `updateEvent` y `deleteEvent`.
- Para leer por páginas desde donde quedó, como hacen los de Zenith, pon `syncMessages` (correo) o `syncEvents` (calendario).
- Los servidores que escribe un usuario (`imapHost`, `smtpHost`) tienen que ser públicos. Zenith los resuelve antes de cada
  conexión y te da las direcciones en `channel.resolvedHosts`: conecta con una de esas, no con el nombre.

El calendario de Microsoft (Graph) y el feed de solo lectura (`ical`) no los lee Zenith: necesitan un adaptador tuyo.

## Con los motores de syncbin

Zenith trae sus propios conectores de IMAP, SMTP y CalDAV. En su lugar puedes usar `engine-mail` y `engine-calendar`, las
mismas piezas que usan otras aplicaciones de syncbin:

```ts title="zen.config.ts"
channelEngines: {
  mail: true, // engine-mail 0.1.0 o posterior
  calendar: { libDir: "/opt/engine-calendar/features" }, // engine-calendar 0.3.0 o posterior
},
```

Sin `libDir`, la biblioteca se busca en `SYNCBIN_LIB_DIR`; si no está, Zenith no arranca. `ca` es el certificado (PEM) de tu
propia autoridad, si tus servidores no usan uno público.

- **No cambia nada para tus usuarios:** los mismos canales, rutas, permisos y credenciales cifradas.
- **Puedes ir y volver.** Un buzón o un calendario que cambia de conector no repite mensajes ni eventos.
- **Un usuario no puede llegar a tu red interna:** el motor solo conecta con direcciones públicas. Las privadas valen si la
  dirección la escribió la master key.
- **Hasta 8 cuentas a la vez** por proceso; las demás esperan su turno.
- **Un adaptador tuyo gana** a los dos.

## Lo que no he comprobado

- **Conectar con una cuenta real de Microsoft**, y **renovar el permiso** de una de Google cuando caduca: eso solo ha corrido
  contra servicios simulados. Con una cuenta real de Google sí he conectado, leído y enviado correo, y leído, creado y borrado
  eventos (2026-12-29), con los conectores de Zenith y con los motores de syncbin.
- **Contra servidores reales** han corrido Dovecot, Mailpit y Radicale, en contenedores, con los conectores de Zenith y con los
  motores de syncbin. No lo he probado con Fastmail, iCloud, Nextcloud, Exchange ni ningún otro servicio de correo o
  de calendario.
- **CalDAV sin `sync-token`** (se compara por `ctag` y `etag`) solo lo he probado contra un servidor simulado.
- **Que un servidor mande las invitaciones** a los asistentes: Radicale no lo hace.
- **El adaptador de ejemplo** ha corrido contra un servicio simulado.
- **Las reglas de repetición** se leen por día, semana, mes y año, con sus filtros habituales. Una por hora, por número de semana
  o por día del año (`BYHOUR`, `BYWEEKNO`, `BYYEARDAY`) cuenta solo como su primera fecha.

## Relacionado

- Todas las rutas: [email](../referencia/40-email.md) y [calendario](../referencia/41-calendario.md).
