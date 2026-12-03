---
description: "Buscar objetos con ZenithQuery o GET /classes: restricciones, orden, paginación, campos, conteo, include y subconsultas."
tipo: guia
---

# Consultas

Una consulta busca los objetos de una clase que cumplen unas condiciones. Con el SDK de cliente la escribes con
`ZenithQuery`; por HTTP, con `GET /classes/<Clase>` y un `where` en JSON, como en Parse Server. Solo recibes los
objetos que puedes leer.

## Tu primera consulta

```ts title="SDK"
import { ZenithQuery } from "@zuccadev-labs/zenith-client";

const pending = await new ZenithQuery("Todo")
  .equalTo("done", false)
  .descending("priority")
  .limit(20)
  .find();
```

```bash title="curl"
curl -G http://localhost:1337/classes/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  --data-urlencode 'where={"done": false}' \
  --data-urlencode 'order=-priority' \
  --data-urlencode 'limit=20'
```

Responde `{"results": [ … ]}` con los objetos, en el orden pedido. `first()` devuelve solo el primero, o
`undefined` si no hay ninguno.

## Restricciones

| SDK                                    | Operador en `where`   | Encuentra                               |
| -------------------------------------- | --------------------- | --------------------------------------- |
| `equalTo("done", false)`               | `{"done": false}`     | Igual a                                 |
| `notEqualTo("done", true)`             | `$ne`                 | Distinto de                             |
| `greaterThan("priority", 1)`           | `$gt`                 | Mayor que                               |
| `greaterThanOrEqualTo("priority", 1)`  | `$gte`                | Mayor o igual                           |
| `lessThan("priority", 3)`              | `$lt`                 | Menor que                               |
| `lessThanOrEqualTo("priority", 3)`     | `$lte`                | Menor o igual                           |
| `containedIn("tags", ["casa"])`        | `$in`                 | Alguno de los valores                   |
| `notContainedIn("tags", ["trabajo"])`  | `$nin`                | Ninguno de los valores                  |
| `containsAll("tags", ["casa", "hoy"])` | `$all`                | Una lista que los tiene todos           |
| `exists("owner")`                      | `{"$exists": true}`   | El campo tiene valor                    |
| `doesNotExist("owner")`                | `{"$exists": false}`  | El campo no está                        |
| `startsWith("title", "Com")`           | `$regex` con `^`      | Empieza por (sin distinguir mayúsculas) |
| `contains("title", "leche")`           | `$regex`              | Contiene (sin distinguir mayúsculas)    |
| `matches("title", /^com/i)`            | `$regex` y `$options` | Expresión regular                       |

Varias restricciones en la misma consulta se cumplen todas a la vez. Para «una u otra», combina consultas:

```ts title="SDK"
const urgent = new ZenithQuery("Todo").greaterThan("priority", 2);
const home = new ZenithQuery("Todo").containedIn("tags", ["casa"]);
const either = await ZenithQuery.or(urgent, home).find();
```

```json title="where"
{ "$or": [{ "priority": { "$gt": 2 } }, { "tags": { "$in": ["casa"] } }] }
```

También existen `ZenithQuery.and` (`$and`) y, solo en JSON, `$nor`. Cada uno admite de 1 a 50 consultas.

Para buscar dentro de un `Object`, usa la ruta con puntos: `{"meta.color": "azul"}`. Para buscar por un puntero,
compáralo con el puntero entero:

```ts title="SDK"
new ZenithQuery("Todo").equalTo("owner", ZenithObject.pointer("_User", user.id!));
```

### Límites de `where`

- Una lista (`$in`, `$nin`, `$all`) lleva hasta 1000 valores.
- Una expresión regular tiene hasta 256 caracteres, y `$options` admite `i`, `m`, `x` y `s`.
- Hasta 6 niveles de anidamiento.
- No puedes filtrar por `ACL`.

Cualquier otro operador responde 400 con el código 102. No existen `$select`, `$dontSelect`, `$relatedTo`, `$text`
ni `$where`, y tampoco hay agregaciones (`/aggregate`) ni `distinct`.

:::caution
Las consultas geográficas (`$nearSphere`, `$within`) pasan la validación, pero no funcionan como en Parse: el
`GeoPoint` se guarda como un objeto normal y Zenith no crea el índice geoespacial que MongoDB necesita.
:::

## Orden

```ts title="SDK"
query.descending("priority").ascending("title");
```

```bash title="curl"
--data-urlencode 'order=-priority,title'
```

Un `-` delante ordena de mayor a menor. Puedes ordenar por varios campos, separados por comas.

## Paginación

`limit` dice cuántos objetos quieres y `skip` cuántos te saltas:

```ts title="SDK"
const page3 = await new ZenithQuery("Todo").ascending("createdAt").skip(40).limit(20).find();
```

| Parámetro | Por defecto | Rango                                               |
| --------- | ----------- | --------------------------------------------------- |
| `limit`   | 100         | Un valor mayor que 1000 se queda en 1000            |
| `skip`    | 0           | De 0 a 100 000; fuera de ahí, 400 con el código 118 |

Un `limit` que no es un entero no negativo responde 400 con el código 117. Para recorrer muchos objetos,
`query.each(callback)` pide páginas de 100 hasta acabar.

## Elegir los campos

`keys` (en el SDK, `select`) devuelve solo los campos que pides, más `objectId`, `createdAt` y `updatedAt`:

```ts title="SDK"
const titles = await new ZenithQuery("Todo").select(["title", "done"]).find();
```

```bash title="curl"
--data-urlencode 'keys=title,done'
```

## Contar

```ts title="SDK"
const count = await new ZenithQuery("Todo").equalTo("done", false).count();
```

```bash title="curl"
curl -G http://localhost:1337/classes/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  --data-urlencode 'where={"done": false}' --data-urlencode 'count=1' --data-urlencode 'limit=0'
```

Responde `{"results": [], "count": 7}`. El conteo solo incluye los objetos que puedes leer, y necesita que el
permiso de clase `count` te deje ([Seguridad](./05-seguridad.md#permisos-de-clase-clp)).

## Incluir objetos relacionados

`include` cambia un puntero por el objeto al que apunta, en la misma respuesta:

```ts title="SDK"
const todos = await new ZenithQuery("Todo").include("owner").find();
todos[0].get("owner").username;
```

```bash title="curl"
--data-urlencode 'include=owner'
```

Varios campos van separados por comas (`include=owner,project`). Si no puedes leer el objeto apuntado, el campo
se queda como puntero. `GET /classes/Todo/<objectId>?include=owner` también lo acepta.

:::note[Diferente de Parse]
`include` llega a un solo nivel: `owner` funciona, `owner.team` no (responde 400 con el código 105). Para el
segundo nivel, haz otra consulta.
:::

## Subconsultas

`matchesQuery` encuentra los objetos cuyo puntero apunta a algo que cumple otra consulta:

```ts title="SDK"
const projects = new ZenithQuery("Project").equalTo("archived", false);
const live = await new ZenithQuery("Todo").matchesQuery("project", projects).find();
```

```json title="where"
{ "project": { "$inQuery": { "className": "Project", "where": { "archived": false } } } }
```

`doesNotMatchQuery` (`$notInQuery`) hace lo contrario. La subconsulta corre con tus permisos: solo cuenta los
objetos de `Project` que puedes leer.

- Hasta 5 subconsultas por consulta, contando las anidadas.
- Una subconsulta puede encontrar hasta 1000 objetos. Si encuentra más, la consulta responde 400 en vez de cortar
  la lista: estrecha su `where`.

## Qué objetos ves

Una consulta nunca devuelve un objeto que no puedes leer. El filtro se aplica en la base de datos, antes de
paginar, así que `limit`, `skip` y `count` cuentan solo lo legible. Además:

- la clase tiene que estar definida en el esquema;
- su permiso de clase `find` te tiene que dejar consultar;
- las clases que empiezan por `_` (`_User`, `_Session`…) son solo de la master key.

Si algo de esto falla, la respuesta es 403 con el código 119. Más en [Seguridad](./05-seguridad.md).

## Relacionado

- [Objetos](./02-objetos.md): tipos de datos y punteros.
- [LiveQuery](./08-livequery.md): recibir los cambios de una consulta en tiempo real.
- [Errores](./18-errores.md).
