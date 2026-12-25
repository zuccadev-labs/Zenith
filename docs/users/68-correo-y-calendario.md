---
description: "Conectar los buzones y calendarios de tus usuarios con un adaptador tuyo, archivar los hilos junto a sus contactos, dar citas y servir un feed iCal."
tipo: guia
---

# ¿Cómo junto el correo y las citas con mis clientes?

Con las piezas `emailSync` y `calendarSync`, que vienen encendidas. Zenith pone los datos (buzones, hilos, eventos, huecos),
los permisos y el enlace con los contactos del [CRM](./65-crm-y-erp.md). **La conexión con el proveedor la pones tú**: no trae
IMAP, SMTP, Gmail, Outlook, Google Calendar ni CalDAV.

| Sin adaptador                                        | Qué pasa                                 |
| ---------------------------------------------------- | ---------------------------------------- |
| Leer o enviar correo, o sincronizar un calendario    | Responde 501                             |
| Eventos, conflictos, huecos, reservas y el feed iCal | Funcionan: el calendario es el de Zenith |

Para mandar los correos de cuenta (verificación, contraseña) no hace falta nada de esto
([Producción](./13-produccion.md#correo-y-cuentas)).

## Poner un adaptador

Un adaptador son dos funciones, y se registra en el `engine` que devuelve `createZenithApp`. Este habla por HTTP con un
servicio de correo:

```ts title="main.ts"
import { createZenithApp } from "@zuccadev-labs/zenith";
import config from "./zen.config.ts";

const { engine, handler } = await createZenithApp(config);

const correo = async (ruta: string, token: string, init: RequestInit = {}) => {
  const res = await fetch(Deno.env.get("CORREO_URL") + ruta, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  if (!res.ok) throw new Error(`el servicio de correo respondió ${res.status}`);
  return await res.json();
};

// deno-lint-ignore no-explicit-any
(engine as any).emailSync.registerAdapter({
  provider: "custom",
  // Los mensajes que llegaron después de `since`.
  // deno-lint-ignore no-explicit-any
  fetchMessages: async (channel: any, since: Date) =>
    await correo(`/mensajes?desde=${since.toISOString()}`, channel.credentials.token),
  // deno-lint-ignore no-explicit-any
  sendMessage: async (channel: any, to: string[], subject: string, body: string, html?: string) => {
    const { id } = await correo("/mensajes", channel.credentials.token, {
      method: "POST",
      body: JSON.stringify({ from: channel.email, to, subject, body, html }),
    });
    return { messageId: id };
  },
});

Deno.serve({ port: 1409 }, handler!);
```

- Cada mensaje de `fetchMessages` lleva `from`, `to`, `subject`, `bodyText`, `messageId` y `sentAt`. Sin `from` o sin `subject` no
  se guarda. Uno con un `messageId` que ya está no se repite.
- Si la función falla, quien llamó recibe un 502 y no se guarda nada. El motivo de una lectura queda en `errorMsg` del canal.
- `provider` es uno de `imap`, `gmail`, `outlook`, `sendgrid`, `ses`, `mailgun` o `custom`.
- Los servidores que escribe un usuario (`imapHost`, `smtpHost`) tienen que ser públicos. Zenith los resuelve antes de cada
  conexión y te da las direcciones en `channel.resolvedHosts`: conecta con una de esas, no con el nombre.

:::note

Con `zen dev` y `zen compile` no hay forma de registrar un adaptador: arrancan ellos el motor y no te dan el `engine`. Hace
falta un `main.ts` propio como este.

:::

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
  "name": "Ventas", "email": "ventas@example.com", "provider": "custom", "credentials": { "token": "clave-del-buzon" }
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

### Las credenciales, cifradas

Pon `ZENITH_CHANNEL_SECRETS_KEY` en el entorno, con 32 caracteres o más (`openssl rand -hex 32`) y la misma en todas las
réplicas. Con ella, Zenith guarda cifradas las `credentials` de los buzones y de los calendarios, y solo las abre para
llamar a tu adaptador. Si un error del adaptador las repite, en `errorMsg` y en el log salen como `***`.

- **En producción, sin la clave** no se guardan: crear un canal con `credentials` responde 503. En desarrollo se guardan en
  claro, con un aviso en el log.
- **Las que ya estaban en claro** siguen funcionando. Se cifran al arrancar con la clave puesta, o la próxima vez que se usa
  el canal.
- **Guarda la clave aparte de las copias de la base.** Si la pierdes o la cambias, los canales responden 503 hasta que sus
  dueños vuelvan a escribir las `credentials`.

Nadie sincroniza solo: `syncInterval` es un dato para ti. Llama a `sync` desde un
[job programado](./07-cloud-code.md#jobs-programados) o desde el `main.ts`.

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
- Con un adaptador (`calendarSync.registerAdapter`, con `fetchEvents`, `createEvent`, `updateEvent` y `deleteEvent`), cada cambio va
  primero al proveedor. Si no lo acepta, 502 y aquí tampoco cambia.
- El feed iCal pide sesión, y las apps de calendario no mandan cabeceras: para suscribirse hace falta una ruta tuya que lo
  sirva.

## Lo que no he comprobado

- Ningún proveedor real de correo ni de calendario: el ejemplo ha corrido contra un servicio simulado.

## Relacionado

- Todas las rutas: [email](../referencia/40-email.md) y [calendario](../referencia/41-calendario.md).
