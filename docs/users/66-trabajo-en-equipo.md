---
description: "Un equipo con roles que comparte registros, con notas, tareas, comentarios con menciones, avisos al momento, vistas guardadas, favoritos y etiquetas."
tipo: guia
---

# ¿Cómo trabaja un equipo sobre los mismos datos?

Con seis piezas que vienen encendidas y se usan juntas o por separado:

| Pieza           | Qué pone                                                    |
| --------------- | ----------------------------------------------------------- |
| `workspace`     | El equipo: sus miembros, sus roles y las invitaciones       |
| `collaboration` | Notas, tareas, comentarios y adjuntos en cualquier registro |
| `timeline`      | Todo lo anterior de un registro, en orden                   |
| `notifications` | Avisos a una persona, guardados y al momento                |
| `views`         | Tablas y tableros guardados con sus filtros                 |
| `favoritesTags` | Favoritos de cada uno y etiquetas personales o del equipo   |

Para quitar una: `features: { views: false }`. Las rutas piden un usuario con sesión, no una API key.

```bash title="Un atajo para las peticiones"
export ZEN=http://localhost:1409 APP=miapp       # TOKEN: el sessionToken del usuario; MASTER_KEY: la master key
pedir() { curl -sS -X "$1" "$ZEN$2" -H "X-Parse-Application-Id: $APP" -H "Content-Type: application/json" "${@:3}"; }
zen()   { pedir "$1" "$2" -H "X-Parse-Session-Token: $TOKEN" ${3:+-d "$3"}; }      # como el usuario
admin() { pedir "$1" "$2" -H "X-Parse-Master-Key: $MASTER_KEY" ${3:+-d "$3"}; }    # como el servidor
```

`ANA` y `BOB` son los `objectId` de dos usuarios, y `TOKEN` es de Ana.

## Crear el equipo

Un workspace es un nombre que eliges tú (`ventas`). Existe desde que tiene miembros. Al primero lo pone tu servidor; desde
ahí, un administrador invita a los demás:

```bash title="Un administrador y una invitación"
invitacion() { jq -r .inviteUrl | sed 's/.*token=//'; }

T=$(admin POST /zen/workspace/ventas/invitations '{ "email": "ana@example.com", "role": "admin" }' | invitacion)
admin POST /zen/workspace/invitations/accept "{ \"token\": \"$T\", \"userId\": \"$ANA\" }"

zen POST /zen/workspace/ventas/invitations '{ "email": "bob@example.com", "role": "member" }'
```

- **Zenith no manda el correo.** `inviteUrl` lleva el token una sola vez, en esa respuesta: envíalo tú. Vale 7 días.
- El invitado lo acepta con su sesión en `POST /zen/workspace/invitations/accept` y `{ "token": "…" }`. Su correo tiene
  que ser el de la invitación y estar verificado; si no, 403.
- Un `admin` cambia el equipo, un `member` lee y escribe lo compartido y un `guest` solo lee. A quien no es del equipo,
  el workspace le responde 404.
- El último administrador no puede dejar de serlo ni irse: 409. Antes nombra a otro. La master key sí puede quitarlo.

```bash title="Aceptar en nombre de Bob y compartir una venta"
T=$(admin POST /zen/workspace/ventas/invitations '{ "email": "bob@example.com" }' | invitacion)
admin POST /zen/workspace/invitations/accept "{ \"token\": \"$T\", \"userId\": \"$BOB\" }"

DEAL=$(zen POST /zen/crm/deals '{ "title": "Web de Ruiz", "stage": "proposal", "workspaceId": "ventas" }' | jq -r .objectId)
```

## Notas, tareas y comentarios

Cada uno se cuelga de un registro de cualquier clase, también tuya, con `targetClassName` y `targetId`. Los ve quien puede
leer ese registro, ni más ni menos; los cambia y los borra solo su autor.

```bash
zen POST /zen/notes "{
  \"title\": \"Llamada\", \"bodyText\": \"Quiere empezar en enero\", \"targetClassName\": \"Deal\", \"targetId\": \"$DEAL\"
}"
zen POST /zen/tasks "{
  \"title\": \"Mandar presupuesto\", \"priority\": \"high\", \"dueAt\": \"2027-01-10T09:00:00.000Z\",
  \"targetClassName\": \"Deal\", \"targetId\": \"$DEAL\"
}"
zen POST /zen/comments "{
  \"body\": \"@bob míralo\", \"targetClassName\": \"Deal\", \"targetId\": \"$DEAL\",
  \"mentions\": [{ \"objectId\": \"$BOB\", \"username\": \"bob\" }]
}"
curl -sS "$ZEN/zen/attachments?targetClassName=Deal&targetId=$DEAL" \
  -H "X-Parse-Application-Id: $APP" -H "X-Parse-Session-Token: $TOKEN" -F "file=@presupuesto.txt;type=text/plain"
zen GET /zen/timeline/Deal/$DEAL
```

- `dueAt` es un texto ISO 8601, no una fecha de Parse.
- **Un usuario solo se asigna tareas a sí mismo** (`assigneeId`). Repartirlas entre otros lo hace tu servidor con la
  master key, por ejemplo desde una función de Cloud Code que compruebe quién manda.
- `mentions` dice a quién avisar: Zenith no busca las `@` en el texto. Si alguien de la lista no existe, responde 400.
- Un adjunto pasa los mismos límites que [un archivo](./06-archivos.md). `GET /zen/attachments/Deal/<id>` da a quien puede
  leer el registro un enlace que dura una hora.

## Avisos

Zenith avisa solo cuando te asignan una tarea y cuando te mencionan. Los tuyos los crea tu servidor, con
[`Zen.Notifications`](./07-cloud-code.md#avisos-a-un-usuario-zennotifications) o con la master key:

```bash
admin POST /zen/notifications "{
  \"userId\": \"$BOB\", \"title\": \"Pedido nuevo\", \"body\": \"Ha entrado un pedido\", \"link\": \"/pedidos/1\"
}"
zen GET "/zen/notifications?isRead=false"
zen POST /zen/notifications/read-all
```

`GET /zen/notifications/stream` los trae al momento por _Server-Sent Events_. `EventSource` no deja mandar cabeceras, así
que en el navegador léelo con `fetch`:

```js title="En el navegador"
const res = await fetch(`${ZEN}/zen/notifications/stream`, {
  headers: { "X-Parse-Application-Id": APP, "X-Parse-Session-Token": token },
});
const lector = res.body.pipeThrough(new TextDecoderStream()).getReader();
let texto = "";
for (;;) {
  const { value, done } = await lector.read();
  if (done) break; // el servidor cerró: vuelve a conectar y pide la lista
  texto += value;
  const eventos = texto.split("\n\n");
  texto = eventos.pop();
  for (const e of eventos) if (e.startsWith("data: ")) console.log(JSON.parse(e.slice(6)));
}
```

**El idioma** de los avisos que escribe Zenith (los de tareas y menciones) es el de quien los recibe: el campo `locale` de
su usuario (`es`, `en-US`), o el `localeIdentifier` de su último dispositivo registrado. Si no hay ninguno, o no hay textos
en ese idioma, el del proyecto. Hay textos en español y en inglés:

```ts title="zen.config.ts"
notifications: { language: "en" }, // "es" por defecto
```

## Vistas, favoritos y etiquetas

```bash
zen POST /zen/views '{
  "name": "Ventas grandes", "objectType": "Deal", "type": "kanban", "kanbanFieldName": "stage",
  "isShared": true, "workspaceId": "ventas",
  "filters": [{ "fieldName": "amount", "operator": "gte", "value": "1000" }],
  "sorts": [{ "fieldName": "amount", "direction": "desc" }]
}'
zen GET "/zen/views?objectType=Deal"

zen POST /zen/favorites/toggle "{ \"targetClassName\": \"Deal\", \"targetId\": \"$DEAL\" }"

ETIQUETA=$(zen POST /zen/tags '{ "name": "Urgente", "color": "#e11d48", "workspaceId": "ventas" }' | jq -r .objectId)
zen POST /zen/tags/$ETIQUETA/assign "{ \"targetClassName\": \"Deal\", \"targetId\": \"$DEAL\" }"
zen GET /zen/tags/$ETIQUETA/records
```

- Una vista guarda **cómo** mirar los datos, no los datos: tu interfaz lee sus filtros y hace la consulta.
- Sin `workspaceId`, la etiqueta es solo tuya. Las del equipo las crean y borran sus administradores, y las pone
  cualquier miembro.

## Límites

- Con varias réplicas, el aviso al momento llega también a quien esté conectado a otra si
  [`liveQuery.fanout`](./08-livequery.md#varias-réplicas) es `mongo`, lo normal en producción. Con `local`, lo ve al pedir
  la lista.
- Cinco conexiones de avisos por usuario en cada réplica; la siguiente responde 429.
- 50 menciones por comentario y 100 filtros por vista.

## Relacionado

- Todas las rutas: [workspaces](../referencia/30-workspaces.md), [colaboración](../referencia/29-colaboracion.md),
  [línea de tiempo](../referencia/32-linea-de-tiempo.md), [notificaciones](../referencia/14-notificaciones.md),
  [vistas](../referencia/31-vistas.md), [favoritos](../referencia/37-favoritos.md) y
  [etiquetas](../referencia/38-etiquetas.md).
