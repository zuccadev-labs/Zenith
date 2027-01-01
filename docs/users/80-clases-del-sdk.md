---
description: "Qué clase de @zuccadev-labs/zenith-client usar para cada cosa, con ejemplos de avisos, etiquetas, correo, calendario, ERP, automatizaciones, CSV y webhooks."
tipo: referencia
---

# Las clases del SDK

Qué clase usar para cada cosa y dónde está su guía. Todas salen de `@zuccadev-labs/zenith-client`.

## Datos y cuentas

| Clase                                          | Para qué                                      | Guía                                                                   |
| ---------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| `Zenith`                                       | Conectar con tu servidor                      | [Primeros pasos](./01-primeros-pasos.mdx)                              |
| `ZenithObject`, `ZenithBatch`                  | Guardar objetos, uno o varios a la vez        | [Objetos](./02-objetos.md)                                             |
| `ZenithQuery`                                  | Buscar                                        | [Consultas](./03-consultas.md)                                         |
| `ZenithUser`                                   | Registro, entrada, segundo factor y sesiones  | [Usuarios y sesiones](./04-usuarios-y-sesiones.md)                     |
| `ZenithFile`, `ZenithUpload`                   | Subir archivos, también grandes y a trozos    | [Archivos](./06-archivos.md)                                           |
| `ZenithCloud`, `ZenithJobs`                    | Llamar a tus funciones y a tus jobs           | [Cloud Code](./07-cloud-code.md)                                       |
| `query.subscribe()`, `ZenithChannel`           | Cambios al momento, canales y presencia       | [LiveQuery](./08-livequery.md), [Canales](./36-canales-y-presencia.md) |
| `ZenithTenantAdmin`, `ZenithTenantInvitations` | Los miembros de un cliente y sus invitaciones | [Micro-apps](./20-micro-apps.md)                                       |
| `ZenithGraphQL`, `ZenithSearch`                | GraphQL y búsqueda de texto                   | [GraphQL](./63-graphql.md), [Búsqueda](./44-busqueda.md)               |

Las sesiones se guardan en `localStorage` salvo que elijas otra cosa: `ZenithStorage.usePersistence("session")` o `"memory"`, o
un almacén tuyo con `ZenithStorage.setController(…)`. Los de fábrica son `WebStorageAdapter`, `MemoryStorageAdapter` y
`CookieStorageAdapter`.

## Con la sesión de una persona

Funcionan en el navegador o en el móvil. Cada persona ve solo lo suyo y lo de sus equipos.

### Avisos: `ZenithNotifications`

```ts title="SDK"
const notices = new ZenithNotifications();
const { results, unreadCount } = await notices.list({ unreadOnly: true });
if (results[0]) await notices.markRead(results[0].objectId);
await notices.markAllRead();

const live = notices.subscribe((n) => console.log(n.body), (e) => console.error(e));
live.abort(); // deja de escuchar
```

Quién los crea y en qué idioma: [Avisos](./66-trabajo-en-equipo.md#avisos).

### Favoritos y etiquetas: `ZenithFavoritesTags`

```ts title="SDK"
const marks = new ZenithFavoritesTags();
await marks.toggleFavorite("Deal", dealId); // lo pone, o lo quita si ya estaba
const tag = await marks.createTag({ name: "Urgente", color: "#e11d48" });
await marks.assignTag(tag.objectId, "Deal", dealId);
const tagged = await marks.getRecordsByTag(tag.objectId);
```

### Correo: `ZenithEmail`

```ts title="SDK"
const mail = new ZenithEmail();
const { results: threads } = await mail.listThreads({ status: "open", limit: 20 });
const { results: messages } = await mail.listMessages(threads[0].objectId);
await mail.send({
  channelId: threads[0].channelId,
  threadId: threads[0].objectId, // sin él, empieza un hilo nuevo
  to: [messages[0].from],
  subject: `Re: ${threads[0].subject}`,
  body: "Lo miramos hoy.",
});
```

Antes hay que [conectar el buzón](./68-correo-y-calendario.md#un-buzón).

### Calendario: `ZenithCalendar`

```ts title="SDK"
const calendar = new ZenithCalendar();
const from = "2027-01-11T09:00:00.000Z", to = "2027-01-11T10:00:00.000Z";
const { hasConflicts } = await calendar.checkConflicts(channelId, from, to);
if (!hasConflicts) await calendar.createEvent({ channelId, title: "Visita", startAt: from, endAt: to });
```

`bookSlot` reserva una [cita](./68-correo-y-calendario.md#un-calendario-con-citas) y es de la master key: llámalo desde tu
servidor o desde una función.

## Desde un servidor, con la master key

Estas llamadas las rechaza Zenith sin la master key. Úsalas en un proceso tuyo, en la misma máquina que Zenith, y **nunca en el
navegador**:

```ts title="Tu servidor"
Zenith.initialize({ appId: "miapp", serverURL: "http://127.0.0.1:1409", masterKey: process.env.ZENITH_MASTER_KEY });
```

### ERP: `ZenithERP`

```ts title="Tu servidor"
const chair = await ZenithERP.Products.create({ sku: "SILLA-1", name: "Silla", salePrice: 80, stockQty: 10 });
const order = await ZenithERP.Orders.create({
  type: "sale",
  customer: { __type: "Pointer", className: "_User", objectId: customerId },
  items: [{
    product: { __type: "Pointer", className: "Product", objectId: chair.objectId! },
    qty: 4,
    price: 80,
    tax: 21,
  }],
});
await ZenithERP.Orders.approve(order.objectId!);
await ZenithERP.Orders.fulfill(order.objectId!); // descuenta el stock
const { globalStock } = await ZenithERP.Inventory.getStock(chair.objectId!); // 6
```

Con la sesión de un cliente, `Orders.list()`, `Orders.get()`, `Invoices.list()` e `Invoices.get()` devuelven los suyos. Tu
servidor los lee todos con `Orders.list({}, { useMasterKey: true })`. Guía: [CRM y ERP](./65-crm-y-erp.md), que también cubre
`ZenithCRM`.

### Automatizaciones: `ZenithAutomation`

```ts title="Tu servidor"
const rules = new ZenithAutomation();
const rule = await rules.createRule({
  name: "Avisar de un trato grande",
  trigger: {
    event: "Deal.created",
    conditions: { and: [{ field: "amount", op: "gte", value: 10000 }] },
  },
  actions: [{ type: "send_notification", params: { userId: managerId, body: "Trato grande" } }],
});
const { log } = await rules.testRule(rule.objectId, { amount: 12000 });
const { results: runs } = await rules.getLogs(rule.objectId);
```

Los eventos y las acciones están en [Automatizaciones](./28-automatizaciones.md).

### CSV: `ZenithCSV`

```ts title="Tu servidor"
const csv = new ZenithCSV();
const check = await csv.import("Product", "sku,name,salePrice\nMESA-1,Mesa,120", { dryRun: true });
if (!check.errors.length) await csv.import("Product", "sku,name,salePrice\nMESA-1,Mesa,120");
```

`import` pide la master key. `export` y `schema` la usan si está en `Zenith.initialize`; sin ella van con la sesión de la
persona, y `export` da lo que ella puede leer de tus clases. Las del CRM y del ERP, solo con la master key. Guía:
[Objetos y CSV](./67-objetos-y-csv.md#exportar).

### Webhooks: `ZenithWebhooks`

```ts title="Tu servidor"
const webhooks = new ZenithWebhooks();
const hook = await webhooks.create({
  name: "Contabilidad",
  url: "https://example.com/zenith",
  events: ["Order.created"],
});
console.log(hook.secret); // solo se ve ahora: guárdalo en tu receptor
await webhooks.verify(hook.objectId);
const { results: failed } = await webhooks.messages(hook.objectId, "failed");
for (const m of failed) await webhooks.redeliver(hook.objectId, m.messageId);
```

Cómo se comprueba la firma al recibirlos: [Webhooks](./09-webhooks-y-hooks.md#recibirlos).

## El resto

| Clase                                                                      | Guía                                                         |
| -------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `ZenithWorkspaces`, `ZenithCollaboration`, `ZenithViews`                   | [Trabajo en equipo](./66-trabajo-en-equipo.md)               |
| `ZenithBlog`, `ZenithForum`                                                | [Blog y foro](./69-blog-y-foro.md)                           |
| `ZenithAgents`                                                             | [Agentes](./45-agentes.md)                                   |
| `ZenithFlags`                                                              | [Interruptores de función](./31-interruptores-de-funcion.md) |
| `ZenithInstallation`                                                       | [Push](./32-push.md)                                         |
| `ZenithMediaRoom`                                                          | [Medios en tiempo real](./12-medios-en-tiempo-real.md)       |
| `ZenithOffline` y sus almacenes, en `@zuccadev-labs/zenith-client/offline` | [Sin conexión](./55-sin-conexion.md)                         |

## Relacionado

- [Referencia rápida](./17-referencia-rapida.md): las rutas que hay detrás de estas clases.
- [Errores](./18-errores.md): lo que lanza el SDK cuando el servidor dice que no.
- [Los tipos de tu app](./49-tipos-de-tu-app.md): tus clases, con sus campos.
- Código: `sdk/Typescript/src/index.ts`.
