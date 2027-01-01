---
description: "Guardar y consultar datos en el dispositivo con el SDK de cliente, y escribir sin conexión sin perder ni duplicar nada."
tipo: guia
---

# ¿Cómo hago que mi app funcione sin conexión?

Con `ZenithOffline`, una parte aparte del SDK de cliente. Guarda objetos en el dispositivo, los consulta sin red y deja
las escrituras en una cola que sobrevive a una recarga y sale en orden cuando vuelve la conexión. La idea es la del
almacén local de Parse: `pin`, `unpin`, consultar lo local y `saveEventually`. Si no la importas, tu app no la carga;
si la importas, añade unos 8 kB comprimidos.

```ts
import { Zenith, ZenithObject, ZenithQuery } from "@zuccadev-labs/zenith-client";
import { ZenithOffline } from "@zuccadev-labs/zenith-client/offline";

Zenith.initialize({ appId: "myapp", serverURL: "https://api.example.com" });
export const offline = new ZenithOffline(); // una sola vez, después de initialize

const todo = new ZenithObject("Todo").set({ title: "Comprar leche", done: false });
await offline.saveEventually(todo); // guardado en el dispositivo; sale en cuanto pueda

await offline.query(new ZenithQuery("Todo").equalTo("done", false)); // sin red: ya incluye ese objeto
```

El servidor tiene que ser una versión de Zenith con [`Zen-Request-Id`](./02-objetos.md#repetir-una-petición-sin-escribir-dos-veces).
Con una anterior, una escritura cuya respuesta se pierde puede aplicarse dos veces.

## Guardar objetos en el dispositivo

Guardas los objetos con un nombre, y luego los consultas o los sueltas por ese nombre. Sin nombre se usa uno común.

```ts
const mine = await new ZenithQuery("Todo").equalTo("done", false).find();
await offline.pin(mine, "inicio");

await offline.query(new ZenithQuery("Todo").ascending("title"), "inicio"); // solo los de "inicio"
await offline.query(new ZenithQuery("Todo").include("list")); // todos; include sigue los punteros guardados

await offline.unpin(mine[0], "inicio");
await offline.unpinAll("inicio");
```

`offline.query` evalúa en el dispositivo las condiciones habituales: comparaciones, listas, `or`,
`startsWith`, `endsWith`, `contains`, subconsultas y orden. Lo que solo sabe resolver el servidor (geografía, texto completo, relaciones y las demás expresiones regulares) falla
con el código 102 en vez de devolver una lista equivocada.

Las escrituras que esperan ya se ven en lo que lees: un objeto borrado con `destroyEventually` desaparece, y uno nuevo
sale con `id` sin definir hasta que el servidor le da el suyo.

## Escribir sin conexión

```ts
const list = new ZenithObject("List").set("name", "Compra");
const milk = new ZenithObject("Todo").set({ title: "Leche", list });
await offline.saveEventually(milk); // guarda antes la lista, que también es nueva

milk.set("done", true);
await offline.saveEventually(milk); // aunque el primer guardado no haya salido
await offline.destroyEventually(otro);
```

La promesa se resuelve cuando la escritura está a salvo en el dispositivo, no cuando llega al servidor. Para saber qué
pasó después:

```ts
offline.on("change", () => pintarOtraVez()); // cambió algo guardado, aquí o en otra pestaña
offline.on("sent", ({ write, objectId }) => {}); // el servidor la aplicó
offline.on("failed", (write) => avisar(write.error)); // el servidor la rechazó

await offline.pending(); // las que esperan, y las rechazadas con su `error`
await offline.retry(write.id, { title: "Otro título" }); // otra vez, con otros campos si quieres
await offline.discard(write.id); // olvidarla
```

- **Orden.** Salen de una en una, en el orden en que las hiciste. Una rechazada (por permisos o por un dato no
  válido) no para la cola: solo espera lo que depende de un objeto nuevo que no se pudo crear.
- **Una sola vez.** Cada escritura lleva su identificador. Si el servidor la aplicó y la respuesta se perdió, el
  siguiente intento recibe la respuesta de la primera. El servidor recuerda los identificadores 30 días.
- **Varias pestañas.** Comparten la cola y solo una envía a la vez.
- **Reintentos.** Sin conexión lo intenta otra vez, como mucho cada minuto, y al momento cuando el navegador avisa de
  que hay red. Un error 500 se repite hasta ocho veces antes de contar como rechazo.
- **Mientras un objeto nuevo no tenga `objectId`**, sigue guardándolo con `saveEventually`: un `save()` crearía otro.

El registro, las contraseñas y los proveedores (`authData`) necesitan conexión: nunca se guardan en el dispositivo.

## Cuando otro cambió el mismo objeto

Decides qué pasa si el servidor tiene una versión más nueva que la que tenías al escribir:

| `conflict`              | Qué hace                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `"client"`, por defecto | Aplica tu escritura. Solo cambia los campos que tocaste; en cada campo gana el último que escribe |
| `"server"`              | Deja la versión del servidor, olvida tu escritura y avisa con el evento `overruled`               |
| Una función             | Recibe `{ write, server }` y devuelve `"client"`, `"server"` o los campos que hay que guardar     |

```ts
new ZenithOffline({
  conflict: ({ write, server }) =>
    write.className === "Nota" ? { texto: `${server.get("texto")}\n${write.fields?.texto ?? ""}` } : "client",
});
```

`"server"` y la función usan [`Zen-If-Updated-At`](./02-objetos.md#no-pisar-un-cambio-más-nuevo): lo comprueba el
servidor en el mismo paso en que escribe. Tus propias escrituras seguidas sobre un objeto no son un conflicto.
Los incrementos y las operaciones de lista se aplican sobre lo que haya en el servidor, así que con `"client"` no
pisan lo de nadie.

:::note[Diferente de Parse]
En los SDK de Parse gana siempre la última escritura y no hay `conflict`. Lo demás se llama igual, pero cuelga de
`offline` y no del objeto: `offline.pin(objeto)` en vez de `objeto.pin()`.
:::

## Mostrar primero lo guardado

`offline.find` pregunta al servidor y guarda la respuesta. La próxima vez te da antes la guardada:

```ts
const todos = await offline.find(new ZenithQuery("Todo").descending("createdAt"), {
  onStored: (guardados) => pintar(guardados), // al momento, si los hay
});
pintar(todos); // lo del servidor; sin conexión, otra vez lo guardado
```

Sin conexión y sin nada guardado, falla como `find()`. Guarda las últimas 100 consultas; lo cambias con `maxQueries`.

Para tener una consulta siempre al día, únela a [LiveQuery](./08-livequery.md):

```ts
const { subscription, stop } = offline.follow(new ZenithQuery("Todo").equalTo("done", false), "pendientes");
offline.on("change", async () => pintar(await offline.query(new ZenithQuery("Todo"), "pendientes")));
```

Cada evento cambia lo guardado, y tras un corte vuelve a pedir la respuesta entera.

## De quién son los datos guardados

- **Cada usuario tiene lo suyo.** El siguiente que entra en el mismo dispositivo no ve nada del anterior. Con
  [clientes](./20-micro-apps.md), tampoco se mezcla lo de uno con lo de otro.
- **`ZenithUser.logOut()` lo borra todo**, también lo que no ha salido. Compruébalo antes:

  ```ts
  const left = (await offline.pending()).length;
  if (left === 0 || await confirmar(`Hay ${left} cambios sin enviar`)) await ZenithUser.logOut();
  ```

- **Si la sesión caduca o el servidor la cierra**, se borra lo guardado y se queda la cola. Sale cuando ese mismo
  usuario vuelve a entrar.
- **Sin sesión**, los datos son del dispositivo y siguen ahí cuando alguien entra y sale.
- Inicia sesión con `ZenithUser` (`logIn`, `signUp` o `become`). Con un token suelto, `ZenithOffline` no sabe de quién
  son los datos y falla con el código 206.

Los datos no van cifrados en el dispositivo: quien tenga acceso a él puede leerlos mientras la sesión siga abierta.

## Dónde se guarda

| Dónde corre  | Almacén                                                   |
| ------------ | --------------------------------------------------------- |
| Navegador    | IndexedDB, sin configurar nada                            |
| React Native | `new AsyncStorageOfflineStore(AsyncStorage)`, con el tuyo |
| Node y Deno  | Memoria: se pierde al cerrar el proceso                   |

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AsyncStorageOfflineStore, ZenithOffline } from "@zuccadev-labs/zenith-client/offline";

const offline = new ZenithOffline({ store: new AsyncStorageOfflineStore(AsyncStorage) });
```

Para otro almacén, escribe un `OfflineStore`: `read` devuelve entradas por prefijo y `transact` lee y escribe en un
solo paso.

Si no queda sitio, o el navegador no deja guardar, `saveEventually` falla y el objeto conserva sus cambios. `find` sigue
respondiendo con lo que dé el servidor.

El navegador puede borrar IndexedDB si le falta espacio. Si tu app guarda trabajo que no puede perderse, pide que lo
conserve con `await navigator.storage.persist()`.

## Lo que no he comprobado

- Un Safari de Apple: las pruebas de abajo corren en Chrome, Firefox y WebKit (el motor de Safari, en Linux).
- El almacén de AsyncStorage: la versión 2, en un [emulador de Android](./56-react-native.md#lo-que-no-he-comprobado); la 3,
  solo su forma, en Node.
- No he medido el almacén con decenas de miles de objetos. `offline.query` los lee todos en cada consulta.

| Prueba contra un Zenith y un MongoDB de verdad         | Dónde                    |
| ------------------------------------------------------ | ------------------------ |
| Cortar la red, recargar y volver                       | Chrome, Firefox y WebKit |
| Perder la respuesta después de que el servidor escriba | Chrome, Firefox y WebKit |
| Dos pestañas, con Web Locks y sin ellos                | Chrome, Firefox y WebKit |
| Cambio de usuario, cierre de sesión y consulta en vivo | Chrome, Firefox y WebKit |

Se repiten con `npm run e2e` en `sdk/Typescript`, y con `tools/browser-e2e.sh e2e` en los otros dos, que necesita Docker.
