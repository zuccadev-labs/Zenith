---
description: "Crear, leer, actualizar y borrar objetos con /classes o ZenithObject; operaciones sobre campos, tipos de datos, punteros y lotes."
tipo: guia
---

# Objetos

Un objeto es un registro de una clase: un conjunto de campos con nombre, como `{ "title": "Comprar leche", "done":
false }`. Lo creas, lo lees, lo cambias y lo borras con `ZenithObject` del SDK de cliente o con la ruta
`/classes/<Clase>`, igual que en Parse Server.

Los ejemplos usan la clase `Todo` de [Primeros pasos](./01-primeros-pasos.mdx), con la sesión de un usuario ya
iniciada. Por curl, `$SESSION` es su token de sesión.

## Crear un objeto

```ts title="SDK"
import { ZenithObject } from "@zuccadev-labs/zenith-client";

const todo = new ZenithObject("Todo");
todo.set({ title: "Comprar leche", done: false, priority: 2 });
await todo.save();
console.log(todo.id, todo.createdAt);
```

```bash title="curl"
curl -X POST http://localhost:1409/classes/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" \
  -d '{"title": "Comprar leche", "done": false, "priority": 2}'
```

Responde 201 con el objeto guardado y su dirección en la cabecera `Location`:

```json
{
  "title": "Comprar leche",
  "done": false,
  "priority": 2,
  "ACL": { "<id de alice>": { "read": true, "write": true } },
  "createdAt": "2026-12-03T10:00:00.000Z",
  "updatedAt": "2026-12-03T10:00:00.000Z",
  "objectId": "6750c0ffee0000000000abcd"
}
```

El servidor pone `objectId`, `createdAt` y `updatedAt`; si los mandas, los ignora. Sin `ACL`, el objeto es solo de
quien lo crea ([Seguridad](./05-seguridad.md#acl)).

:::note[Diferente de Parse]
Parse Server responde solo con `objectId` y `createdAt`; Zenith devuelve el objeto entero. Y un objeto sin ACL no
es público: es de su creador.
:::

## Leer un objeto

```ts title="SDK"
const todo = await new ZenithQuery("Todo").get("6750c0ffee0000000000abcd");
todo.get("title"); // "Comprar leche"
```

```bash title="curl"
curl http://localhost:1409/classes/Todo/6750c0ffee0000000000abcd \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION"
```

Si el objeto no existe, o existe pero no puedes leerlo, responde 404 con el código 101. Las dos respuestas son
iguales a propósito: así nadie averigua qué objetos existen.

Sin sesión también se lee, como en Parse: solo los objetos cuyo ACL dice `*` lectura y si el CLP de la clase lo
deja ([Lecturas sin sesión](./05-seguridad.md#lecturas-sin-sesión)). Los campos de tipo archivo vuelven con una URL
firmada nueva si puedes leer el archivo ([Archivos](./06-archivos.md#enlazar-un-archivo-desde-un-objeto)).

Si ya tienes el objeto en memoria, `todo.fetch()` lo vuelve a leer del servidor.

## Actualizar un objeto

Cambia los campos que quieras y guarda. Solo viajan los campos que has tocado; los demás se quedan como estaban.

```ts title="SDK"
todo.set("done", true);
await todo.save();
```

```bash title="curl"
curl -X PUT http://localhost:1409/classes/Todo/6750c0ffee0000000000abcd \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" -d '{"done": true}'
```

Responde 200 con el objeto entero, ya actualizado. Para cambiarlo necesitas permiso de escritura en su ACL; sin él,
la respuesta es el mismo 404 de antes.

## Operaciones sobre campos

Una operación cambia un campo en el servidor sin que tengas que leerlo antes. Sirve para contadores y listas que
varios clientes tocan a la vez.

| Operación   | SDK                             | JSON                                      |
| ----------- | ------------------------------- | ----------------------------------------- |
| `Increment` | `todo.increment("priority", 1)` | `{"__op": "Increment", "amount": 1}`      |
| Restar      | `todo.decrement("priority")`    | `{"__op": "Increment", "amount": -1}`     |
| `AddUnique` | `todo.addUnique("tags", ["a"])` | `{"__op": "AddUnique", "objects": ["a"]}` |
| `Remove`    | `todo.remove("tags", ["a"])`    | `{"__op": "Remove", "objects": ["a"]}`    |
| `Add`       | No tiene método                 | `{"__op": "Add", "objects": ["a"]}`       |
| `Delete`    | `todo.unset("tags")`            | `{"__op": "Delete"}`                      |

```ts title="SDK"
todo.increment("priority");
todo.addUnique("tags", ["casa", "compras"]);
await todo.save();
```

```bash title="curl"
curl -X PUT http://localhost:1409/classes/Todo/6750c0ffee0000000000abcd \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" \
  -d '{"priority": {"__op": "Increment", "amount": 1}, "tags": {"__op": "AddUnique", "objects": ["casa"]}}'
```

- `Increment`, `AddUnique`, `Remove` y `Delete` se aplican de forma atómica en la base de datos.
- `Add` calcula la lista nueva y la guarda entera: dos `Add` simultáneos pueden perder uno. Si los elementos no se
  repiten, usa `AddUnique`.
- Cada operación sobre una lista admite hasta 1000 elementos.
- Al crear un objeto, una operación se convierte en su valor: `Increment` de 1 guarda `1`.
- `SetOnInsert` (`{"__op": "SetOnInsert", "amount": <valor>}`) solo vale al crear: en un objeto que ya existe no cambia nada.
- **Una parte de un campo `Object`:** nombra el camino, `{"stats.partidas": {"__op": "Increment", "amount": 1}}`. Solo se
  escribe esa parte, así que dos escrituras a la vez en partes distintas no se pisan. Vale en un `PUT` con MongoDB, no al
  crear, ni en las clases del servidor, ni en un campo cifrado. Si el campo no es un `Object`, 111.

Para sumar a un solo campo también tienes `POST /classes/Todo/<objectId>/Increment` con `{"priority": 1}`, que
responde `{"priority": <valor nuevo>}`.

## Relaciones

Una **relación** une un objeto con muchos otros de una misma clase, como los comentarios que le gustan a alguien.
Se cambia con `AddRelation` y `RemoveRelation`, con hasta 100 punteros cada vez:

```bash title="curl"
curl -X PUT http://localhost:1409/classes/Post/6750c0ffee0000000000abcd \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" -d '{"likes": {"__op": "AddRelation", "objects": [
    {"__type": "Pointer", "className": "Comment", "objectId": "6750c0ffee0000000000c001"}]}}'
```

El campo vuelve como `{"__type": "Relation", "className": "Comment"}`, y los objetos de la relación se buscan con
`$relatedTo` ([Consultas](./03-consultas.md#objetos-de-una-relación)). Los SDK de Parse mandan un `Batch` con las dos
operaciones cuando añades y quitas a la vez; también se acepta. El SDK de Zenith no tiene métodos para relaciones:
manda el JSON con `set`.

- Todos los objetos de una relación son de la misma clase: la del primero que se añadió, o la `targetClass` del
  campo en el esquema. Otra clase responde 400 con el código 111.
- Solo añades objetos que puedes leer. Uno que no puedes leer, o que no existe, responde 404 con el código 101 y
  no se guarda nada. Los usuarios (`_User`) son la excepción: un cliente solo puede leer su propio perfil, así que sus ids
  se guardan sin buscarlos, como en Parse, y la respuesta es la misma exista o no el usuario. Con la master key, un
  usuario que no existe responde 101.
- Añadir dos veces el mismo objeto no lo repite.
- Funciona con MongoDB. Cada relación se guarda, como en Parse Server, en la colección `_Join:<campo>:<Clase>`, con
  un documento `{owningId, relatedId}` por miembro.

## Borrar un objeto

```ts title="SDK"
await todo.destroy();
```

```bash title="curl"
curl -X DELETE http://localhost:1409/classes/Todo/6750c0ffee0000000000abcd \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION"
```

Responde 200 con `{}`. Borrar necesita permiso de escritura, como actualizar.

## Repetir una petición sin escribir dos veces

Si se corta la conexión, no sabes si el servidor llegó a escribir. Manda en `POST`, `PUT` y `DELETE` de `/classes` un
identificador tuyo, distinto en cada escritura (un UUID), y repite la petición con el mismo:

```bash title="curl"
curl -X POST http://localhost:1409/classes/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Zen-Request-Id: 0c8a1f0e-5a51-4c37-9a6e-1f1f6d1c2b3a" \
  -H "Content-Type: application/json" -d '{"title": "Comprar pan"}'
```

La segunda no escribe nada y responde 400 con el código 159, como Parse Server, y con lo que dijo la primera:

```json
{
  "code": 159,
  "error": "Duplicate request",
  "result": { "objectId": "6750c0ffee0000000000abcd", "createdAt": "2026-12-25T10:00:00.000Z" }
}
```

- Si la primera sigue en marcha, responde 409 con el código 159, `"pending": true` y sin `result`: repite en unos
  segundos.
- Una escritura rechazada se olvida: puedes corregirla y mandarla con el mismo identificador.
- El identificador es de quien llama, del método y de la ruta: el de otro usuario es otra petición. Lleva de 8 a 128
  letras, dígitos, `-` o `_`.
- Se recuerda 30 días. Cámbialo con `idempotency: { ttlSeconds: 86400 }` en la configuración de la app, o apágalo con
  `idempotency: false`. También vale la cabecera de Parse, `X-Parse-Request-Id`. `/batch` no la mira.
- Si el proceso del servidor muere justo entre escribir y anotarlo, la repetición de un `POST` encuentra el objeto; la
  de un `PUT` se aplica otra vez pasados dos minutos, y un `Increment` contaría dos veces.

:::note[Diferente de Parse]

En Parse Server esto se enciende con `idempotencyOptions` y la respuesta 159 no trae `result`. Aquí está encendido y
solo actúa cuando la petición lleva la cabecera.

:::

## No pisar un cambio más nuevo

Con `Zen-If-Updated-At`, un `PUT` o un `DELETE` solo se aplica si el objeto sigue siendo el que leíste. Manda el
`updatedAt` que tienes:

```bash title="curl"
curl -X PUT http://localhost:1409/classes/Todo/6750c0ffee0000000000abcd \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Zen-If-Updated-At: 2026-12-25T10:00:00.000Z" \
  -H "Content-Type: application/json" -d '{"done": true}'
```

Si otro lo cambió, responde 409 con el código 650 y no escribe. En MongoDB la comprobación y la escritura son una sola
operación.

## Tipos de datos

Un campo puede guardar cualquier valor JSON. El esquema de la clase dice qué tipo espera cada uno:

| Tipo       | Ejemplo                                                          |
| ---------- | ---------------------------------------------------------------- |
| `String`   | `"Comprar leche"`                                                |
| `Number`   | `2`, `3.5`                                                       |
| `Boolean`  | `true`                                                           |
| `Array`    | `["casa", "compras"]`                                            |
| `Object`   | `{"color": "azul"}`                                              |
| `Pointer`  | `{"__type": "Pointer", "className": "_User", "objectId": "…"}`   |
| `Date`     | `{"__type": "Date", "iso": "2026-12-03T10:00:00.000Z"}`          |
| `GeoPoint` | `{"__type": "GeoPoint", "latitude": 40.41, "longitude": -3.70}`  |
| `Relation` | `{"__type": "Relation", "className": "Comment"}` (solo lectura)  |
| `Polygon`  | `{"__type": "Polygon", "coordinates": [[0, 0], [0, 1], [1, 1]]}` |
| `File`     | `{"__type": "File", "name": "foto.png"}`                         |
| `Bytes`    | `{"__type": "Bytes", "base64": "aGk="}`                          |
| `ACL`      | `{"*": {"read": true}}`                                          |

Al guardar, el servidor comprueba, como Parse Server, que cada campo que mandas lleva el tipo que declara el
esquema, o `null`. Si no, responde 400 con el código 111 y el mensaje de Parse:

```json
{ "code": 111, "error": "schema mismatch for Todo.done; expected Boolean but got String" }
```

Un `Pointer` y una `Relation` con `targetClass` solo aceptan objetos de esa clase (`*_User`, `relation<Comment>` en
el mensaje). Las operaciones también se comprueban: `Increment` solo en un `Number`; `Add`, `AddUnique` y `Remove`
solo en un `Array`; `AddRelation`, `RemoveRelation` y `Batch` solo en una `Relation` de su clase; `Delete` en
cualquier campo. Lo que cambia un trigger `beforeSave` pasa por la misma comprobación. Un campo obligatorio
(`required`) que falta responde 142.

Solo se comprueba lo que se escribe. Un objeto guardado antes con un valor de otro tipo se sigue leyendo, y se pueden
cambiar sus otros campos; el campo con el valor de otro tipo se comprueba cuando lo escribes. Los campos que el
esquema no declara, y los de un tipo que Parse no conoce, no se comprueban. `users` y `roles` de `_Role` aceptan
también un array de Pointers, la otra forma que lee Zenith para los miembros de un rol.

:::note[Diferente de Parse]
Un campo `Date` acepta también un texto ISO 8601 con hora y zona, como manda el SDK de Zenith un `Date` de
JavaScript. Parse Server lo rechaza con 111. El texto se guarda como texto (ver [Fechas](#fechas)).
:::

Un campo con `sensitive: true` en el esquema se guarda cifrado y se lee en claro (pieza `fieldEncryption`); sus
consultas se limitan a la igualdad, ver [Cifrado de campos](./22-cifrado-de-campos.md).

Los nombres de campo empiezan por una letra y llevan letras, números o `_`, hasta 128 caracteres. Dentro de un
`Object`, una clave no puede empezar por `$` ni llevar un punto (código 121).

### Fechas

Una fecha va en el formato de Parse, `{"__type": "Date", "iso": "…"}`, con hora y zona (`Z` o `+01:00`). MongoDB la
guarda como fecha, así que se ordena y se compara como tal, y vuelve en el mismo formato. Un `iso` que no es una
fecha responde 400 con el código 111. `createdAt` y `updatedAt` también se guardan como fechas, pero vuelven como
texto ISO 8601, como en Parse.

Los SDK de Parse mandan así un `Date` de JavaScript. El SDK de Zenith manda un `Date` como texto, que se guarda como
texto: para tener una fecha, pon el objeto `{__type, iso}`.

Un `GeoPoint` se guarda como punto GeoJSON, el que usan las consultas geográficas
([Consultas](./03-consultas.md#consultas-geográficas)), y vuelve también como `GeoPoint`. Un `Polygon`,
`{"__type": "Polygon", "coordinates": [[<latitud>, <longitud>], …]}`, necesita tres puntos distintos como poco (111 si no) y
vuelve cerrado, con el primero repetido al final, como en Parse.

## Punteros

Un **puntero** enlaza un objeto con otro. Por ejemplo, el dueño de una tarea:

```ts title="SDK"
todo.set("owner", user); // un objeto guardado se manda como su puntero
await todo.save();
```

Si solo tienes el id, usa `ZenithObject.pointer("_User", id)`. Un objeto sin guardar todavía no tiene puntero: `save()`
falla con el código 104 y no manda nada.

```json title="JSON"
{ "owner": { "__type": "Pointer", "className": "_User", "objectId": "k8Jd2…" } }
```

Al consultar, `include` cambia el puntero por el objeto al que apunta, si puedes leerlo
([Consultas](./03-consultas.md#incluir-objetos-relacionados)). Sin `include`, `getObject` da el objeto al que apunta el campo,
listo para traerlo:

```ts title="SDK"
const owner = await todo.getObject("owner")?.fetch(); // undefined si el campo no es un puntero
```

Si mandas el objeto entero (`{"__type": "Object", "className": "_User", "objectId": "…", …}`, lo que devuelve `include`),
Zenith guarda solo su puntero, también dentro de una lista.

:::note[Diferente de Parse]
Parse Server rechaza ese objeto entero con el código 111. Además, Parse anota el tipo de un campo la primera vez que lo
guardas, y después rechaza un puntero a otra clase. Zenith solo comprueba los campos que declara el esquema: declara el
`Pointer` con su `targetClass` si quieres que siempre apunte a la misma clase.
:::

## Lotes

`POST /batch` manda varias operaciones en una sola petición:

```bash title="curl"
curl -X POST http://localhost:1409/batch \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" -d '{
    "requests": [
      {"method": "POST", "path": "/classes/Todo", "body": {"title": "Pan", "done": false}},
      {"method": "PUT", "path": "/classes/Todo/6750c0ffee0000000000abcd", "body": {"done": true}}
    ]
  }'
```

Responde una lista con un resultado por operación, en el mismo orden: `{"success": …}` o
`{"error": {"code": …, "error": "…"}}`.

- De 1 a 50 operaciones por lote. Con el SDK, `ZenithBatch.run(operaciones)`, y `ZenithBatch.run(operaciones, { transaction: true })`
  para que se guarden todas o ninguna.
- Rutas de `/classes`, `/users/<objectId>` y `/roles`, con `POST`, `GET`, `PUT` o `DELETE`. La ruta puede llevar el
  prefijo de montaje (`/parse/classes/…`, `/parse/users/…`), como la mandan los SDK de Parse. Otra ruta responde
  el código 102 en su operación.
- `/users/<objectId>` es el perfil `_User` y `/roles` es `_Role`, con las mismas reglas que fuera del lote: con su
  sesión, cada usuario lee y guarda solo su perfil
  ([Usuarios y sesiones](./04-usuarios-y-sesiones.md#leer-y-cambiar-el-propio-perfil)), y los roles son de la
  master key ([Seguridad](./05-seguridad.md)). Un cambio en `_Role` dentro de un lote se ve en la petición
  siguiente, como uno hecho fuera.
- El registro (`POST /users`) y `/users/me` no entran en un lote: su operación responde el código 119 y las demás
  siguen.
- Las operaciones se ejecutan una a una: si una falla, las anteriores ya están hechas y las siguientes se intentan
  igual. Para guardar todas o ninguna, pide una [transacción](#todas-o-ninguna).
- Cada operación pasa por los mismos permisos que si llegara sola, y una API key necesita el scope de cada una.

:::note[Diferente de Parse]
Parse Server acepta el registro dentro de un lote. En Zenith el registro va a engine-auth con un límite de 10 por
minuto y dirección, y un lote de 50 lo saltaría: mándalo en una petición propia.
:::

### Todas o ninguna

Con `"transaction": true` junto a `requests`, el lote se guarda entero o no se guarda nada:

```json
{ "transaction": true, "requests": [{ "method": "POST", "path": "/classes/Order", "body": { "total": 20 } }] }
```

Si todo va bien, la respuesta es la lista de siempre. Si una operación falla, la respuesta es su error, y no queda nada
escrito.

- **Necesita MongoDB como replica set** (o un clúster fragmentado). Con un solo servidor, con otra base de datos, con la
  pieza `fieldEncryption` o con clases repartidas en varias bases, responde 400 con el código 108 antes de escribir.
- **`afterSave`, `afterDelete`, los eventos y LiveQuery** salen cuando ya está guardado. Si no se guarda, no salen.
- **`beforeSave` y `beforeDelete` pueden correr más de una vez.** Si otra escritura cambia el mismo objeto a la vez, el lote
  se repite. Lo que hagan fuera de la base de datos (un correo, un cobro) no se deshace: hazlo en `afterSave`.
- Si el conflicto sigue tras varios intentos, responde 409 con el código 650: repite la petición.
- Cambiar el `authData` de un usuario dentro de una transacción responde 119: las cuentas están en engine-auth.

:::note[Diferente de Parse]
Cuando una transacción falla, Parse Server responde 500 con «Internal server error.». Zenith responde el error de la
operación que falló.
:::

## Relacionado

- [Consultas](./03-consultas.md): buscar objetos.
- [Seguridad](./05-seguridad.md): quién puede leer y cambiar cada objeto.
- [Cloud Code](./07-cloud-code.md): validar o cambiar un objeto antes de guardarlo.
- [Errores](./18-errores.md).
