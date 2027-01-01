---
description: "Buscar objetos con ZenithQuery o GET /classes: restricciones, fechas, consultas geográficas, relaciones, orden, paginación, conteo, include, subconsultas y agregaciones."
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
curl -G http://localhost:1409/classes/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  --data-urlencode 'where={"done": false}' \
  --data-urlencode 'order=-priority' \
  --data-urlencode 'limit=20'
```

Responde `{"results": [ … ]}` con los objetos, en el orden pedido. `first()` devuelve solo el primero, o
`undefined` si no hay ninguno.

## Restricciones

| SDK                                       | Operador en `where`   | Encuentra                                          |
| ----------------------------------------- | --------------------- | -------------------------------------------------- |
| `equalTo("done", false)`                  | `{"done": false}`     | Igual a                                            |
| `notEqualTo("done", true)`                | `$ne`                 | Distinto de                                        |
| `greaterThan("priority", 1)`              | `$gt`                 | Mayor que                                          |
| `greaterThanOrEqualTo("priority", 1)`     | `$gte`                | Mayor o igual                                      |
| `lessThan("priority", 3)`                 | `$lt`                 | Menor que                                          |
| `lessThanOrEqualTo("priority", 3)`        | `$lte`                | Menor o igual                                      |
| `containedIn("tags", ["casa"])`           | `$in`                 | Alguno de los valores                              |
| `notContainedIn("tags", ["trabajo"])`     | `$nin`                | Ninguno de los valores                             |
| `containsAll("tags", ["casa", "hoy"])`    | `$all`                | Una lista que los tiene todos                      |
| `containsAllStartingWith("tags", ["ca"])` | `$all` con `$regex`   | Una lista con algún texto que empieza por cada uno |
| `exists("owner")`                         | `{"$exists": true}`   | El campo tiene valor                               |
| `doesNotExist("owner")`                   | `{"$exists": false}`  | El campo no está                                   |
| `startsWith("title", "Com")`              | `$regex` con `^`      | Empieza por (sin distinguir mayúsculas)            |
| `contains("title", "leche")`              | `$regex`              | Contiene (sin distinguir mayúsculas)               |
| `matches("title", /^com/i)`               | `$regex` y `$options` | Expresión regular                                  |

Varias restricciones en la misma consulta se cumplen todas a la vez, también las de un mismo campo; en él, `equalTo` y
repetir la misma restricción sustituyen a lo anterior. Para «una u otra», combina consultas:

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

- Una lista (`$in`, `$nin`, `$all`, `$containedBy`) lleva hasta 1000 valores.
- Una expresión regular tiene hasta 256 caracteres, y `$options` admite `i`, `m`, `x` y `s`.
- Hasta 6 niveles de anidamiento.
- No puedes filtrar por `ACL`.

Cualquier otro operador responde 400 con el código 102. No existe `$where`. Las subconsultas (`$inQuery`,
`$notInQuery`, `$select` y `$dontSelect`) están en [Subconsultas](#subconsultas).

### Fechas

Compara una fecha con otra en el formato de Parse, también `createdAt` y `updatedAt`:

```json title="where"
{ "due": { "$lt": { "__type": "Date", "iso": "2026-12-31T00:00:00.000Z" } } }
```

`$lt`, `$lte`, `$gt`, `$gte`, `$ne`, `$in` y `$nin` aceptan fechas. Para `createdAt` y `updatedAt` vale también el
texto ISO 8601.

En `$lt`, `$lte`, `$gt` y `$gte` puedes dar la fecha en relación con el momento de la consulta: `now`, `in 2 weeks` o
`1 day 3 hours ago`, con `year`, `week`, `day`, `hour`, `minute` y `second`. En LiveQuery cuenta desde cada evento.

```json title="where"
{ "createdAt": { "$gt": { "$relativeTime": "3 days ago" } } }
```

### Consultas geográficas

Sobre un campo `GeoPoint`:

| Operador en `where`                                                   | Encuentra                                          |
| --------------------------------------------------------------------- | -------------------------------------------------- |
| `{"$nearSphere": <GeoPoint>}`                                         | Todos, del más cercano al más lejano               |
| Lo anterior más `$maxDistanceInKilometers`, `…InMiles` o `…InRadians` | Los que están a esa distancia como mucho           |
| `{"$within": {"$box": [<suroeste>, <noreste>]}}`                      | Los que están dentro del rectángulo                |
| `{"$geoWithin": {"$polygon": [<GeoPoint>, …]}}`                       | Los que están dentro del polígono (3 puntos o más) |
| `{"$geoWithin": {"$centerSphere": [<GeoPoint>, <radianes>]}}`         | Los que están dentro del círculo                   |

Sobre un campo `Polygon`, `{"$geoIntersects": {"$point": <GeoPoint>}}` encuentra los polígonos que contienen el punto: las
zonas de reparto que llegan a una dirección, por ejemplo.

```json title="where"
{
  "location": {
    "$nearSphere": { "__type": "GeoPoint", "latitude": 40.41, "longitude": -3.70 },
    "$maxDistanceInKilometers": 10
  }
}
```

Un campo declarado `GeoPoint` en el esquema tiene su índice `2dsphere` desde que se declara; si falta, la primera
consulta con `$nearSphere` lo crea, como Parse Server. Los lados de `$box` y `$polygon` son arcos sobre la esfera,
no líneas rectas en el mapa: en distancias grandes, el borde no coincide con el de Parse. Con `count`, `$nearSphere`
cuenta los objetos dentro de la distancia máxima. Un campo `Polygon` no tiene índice si no lo declaras
(`"indexes": {"zona": {"zona": "2dsphere"}}`): con muchos objetos, hazlo. Con él, un polígono cuyos lados se cruzan responde
111 al guardarlo.

### Buscar palabras

`$text` busca palabras en un campo de texto, sin distinguir mayúsculas ni acentos, con el índice de texto de MongoDB:

```json title="where"
{ "titulo": { "$text": { "$search": { "$term": "bicicleta", "$language": "es" } } } }
```

Con `keys=$score` cada objeto trae en `score` cuánto se parece, y `order=$score` pone primero los que más. `$caseSensitive` y
`$diacriticSensitive` en `true` distinguen mayúsculas y acentos. Sin `$language`, las palabras se leen como inglés.

- **El índice:** MongoDB admite uno de texto por clase. Si no hay, la primera búsqueda lo crea sobre su campo, como Parse
  Server, y en una clase grande tarda. Para buscar en varios campos, decláralo antes con todos:
  `"indexes": {"palabras": {"titulo": "text", "texto": "text"}}`.
- **Se busca en todos los campos del índice**, no solo en el que nombras. Buscar en uno que el índice no tiene responde 102
  (Parse Server busca en los otros sin decirlo). Si el índice incluye un campo que el CLP te oculta (`protectedFields`), la
  búsqueda responde 119, porque un acierto contaría lo que hay en él.
- **Dónde va:** uno por consulta, arriba o dentro de `$and`. No vale en `$nor` ni junto a `$nearSphere`, y dentro de un `$or`
  los campos de las otras condiciones necesitan índice. Todo eso es un 102.

Para buscar mientras se escribe, por trozos de palabra o con erratas, está la pieza de [búsqueda](./44-busqueda.md).

### Objetos de una relación

`$relatedTo` encuentra los objetos de una relación ([Objetos](./02-objetos.md#relaciones)):

```json title="where"
{
  "$relatedTo": {
    "object": { "__type": "Pointer", "className": "Post", "objectId": "6750c0ffee0000000000abcd" },
    "key": "likes"
  }
}
```

Solo con objetos que puedes leer, dueño incluido: si no puedes leer el `Post`, o no existe, responde 404 con el
código 101. Cuenta como una de las 5 subconsultas, y una relación de más de 10 000 objetos responde 400.

Al revés, para encontrar los objetos cuya relación contiene a otro, compara el campo con su puntero (en el SDK de Parse,
`query.equalTo("likes", usuario)`). También valen `$in`, `$ne` y `$nin` con punteros:

```json title="where"
{ "likes": { "__type": "Pointer", "className": "_User", "objectId": "6750c0ffee0000000000abcd" } }
```

Solo cuentan los objetos que puedes leer. En una relación de usuarios, sin la master key solo puedes preguntar por ti:
otro usuario no da resultados, exista o no. En Parse Server puedes preguntar por cualquiera.

## Campos cifrados

Un campo `sensitive` (pieza `fieldEncryption`) solo admite `$exists` y, si es `searchable`, la igualdad (`$eq`,
`$in`, `$ne`, `$nin`). Cualquier otra restricción, ordenar por él o mirar dentro de él responde 102
([Cifrado de campos](./22-cifrado-de-campos.md#consultas)).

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

| Parámetro | Por defecto | Rango                                                                       |
| --------- | ----------- | --------------------------------------------------------------------------- |
| `limit`   | 100         | Más de 1000 se queda en 1000 (`maxLimit`); la master key recibe lo que pide |
| `skip`    | 0           | De 0 a 100 000; fuera de ahí, 400 con el código 118                         |

Un `limit` que no es un entero no negativo responde 400 con el código 117. Para recorrer muchos objetos,
`query.each(callback)` pide páginas de 100, por `objectId`, hasta acabar: el callback puede borrarlos sin saltarse
ninguno. Como en Parse, no admite una consulta con orden, `skip` o `limit`.

## Elegir los campos

`keys` (en el SDK, `select`) devuelve solo los campos que pides, más `objectId`, `createdAt` y `updatedAt`:

```ts title="SDK"
const titles = await new ZenithQuery("Todo").select(["title", "done"]).find();
```

```bash title="curl"
--data-urlencode 'keys=title,done'
```

`excludeKeys` (en el SDK, `exclude`) hace lo contrario: trae todos los campos menos los que nombras. `objectId`, `createdAt`,
`updatedAt` y `ACL` no se pueden excluir.

Un punto llega dentro de un [objeto incluido](#incluir-objetos-relacionados):

```ts title="SDK"
await new ZenithQuery("Post").include("author").select(["title", "author.name"]).find();
await new ZenithQuery("Post").includeAll().exclude(["body", "author.email"]).find();
```

Nombrar un campo protegido no lo enseña. Las dos opciones valen también al leer un objeto por su id.

## Ver por qué una consulta va lenta

Con la master key, `explain` devuelve en `results` cómo ejecuta MongoDB la consulta en vez de los objetos: qué índice usa y
cuántos objetos lee. Vale `queryPlanner` (solo el plan), `executionStats` (la ejecuta y cuenta) o `allPlansExecution`,
que es lo mismo que `true`:

```bash title="curl"
curl -G http://localhost:1409/classes/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  --data-urlencode 'where={"done":false}' --data-urlencode 'explain=executionStats'
```

Si `totalDocsExamined` es mucho mayor que `nReturned`, a la clase le falta un índice. `hint` obliga a usar uno, por su nombre
o por sus campos (`hint={"done":1}`); si no existe, responde 102.

Sin la master key, `explain` responde 119 y `hint` no se tiene en cuenta: a través de un índice que deja objetos fuera, un
cliente sabría a cuáles les falta un campo que no puede ver. Con [PostgreSQL](./77-postgresql.md), el plan tiene la forma de
FerretDB, no la de MongoDB.

### ¿Puedo leer de una réplica?

Sí, con MongoDB: `readPreference` en la URL, o `query.readPreference("SECONDARY_PREFERRED")` en el SDK de Parse. Vale `PRIMARY`,
`PRIMARY_PREFERRED`, `SECONDARY`, `SECONDARY_PREFERRED` o `NEAREST`; otro valor responde 102. `SECONDARY`
equivale a `SECONDARY_PREFERRED`: sin réplicas, contesta el principal en vez de dejar la petición esperando. Quita trabajo al nodo principal en
listados y recuentos grandes, pero una réplica puede ir un momento por detrás: no la uses para leer lo que acabas de escribir, ni
donde un permiso recién quitado deba notarse al instante.

Se aplica a los objetos de la clase y a `count`. Los de `include`, las subconsultas, `getObject` y todo lo de una transacción se
leen siempre del principal.

## Contar

```ts title="SDK"
const count = await new ZenithQuery("Todo").equalTo("done", false).count();
```

```bash title="curl"
curl -G http://localhost:1409/classes/Todo \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  --data-urlencode 'where={"done": false}' --data-urlencode 'count=1' --data-urlencode 'limit=0'
```

Responde `{"results": [], "count": 7}`. El conteo solo incluye los objetos que puedes leer, y necesita que el
permiso de clase `count` te deje ([Seguridad](./05-seguridad.md#permisos-de-clase-clp)). Con MongoDB lo cuenta la
base de datos, sin traer los objetos.

Toda lectura en MongoDB tiene un tiempo máximo en el servidor, 15 segundos por defecto
(`ZENITH_MONGO_MAX_TIME_MS`). Una consulta que lo pasa responde 504 con el código 124: estréchala o añade un índice.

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

- Un punto baja un nivel: `include=project.owner` trae el proyecto y, dentro, su dueño. Incluye también `project`,
  como en Parse.
- Un campo con una lista de punteros se incluye entero: cada puntero que puedes leer se cambia por su objeto.
- `include=*` o `includeAll=true` (en el SDK, `includeAll()`) incluye todos los punteros del objeto, un nivel.
- Cada objeto incluido pasa por el permiso de clase `get`, por su ACL y por los campos protegidos de su clase, igual que si
  lo leyeras solo.
- Hasta 20 rutas por consulta y 2000 objetos incluidos por respuesta; más responde 400 con el código 102.

## Agregar y valores distintos

Con la master key, `GET /aggregate/<Clase>` agrega con MongoDB:

```bash title="curl"
curl -G http://localhost:1409/aggregate/Score -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER" \
  --data-urlencode 'pipeline=[{"match": {"points": {"$gt": 1}}}, {"group": {"objectId": "$player", "total": {"$sum": "$points"}}}]'
```

Responde `{"results": [{"objectId": "a", "total": 2}, …]}`. Como en Parse, las etapas pueden ir sin `$`, `match`
toma un `where` de Parse y la clave de `group` se llama `objectId`. Hasta 20 etapas, y solo las
que leen clases: las que escriben o leen el servidor, y los operadores que ejecutan JavaScript (`$function`,
`$accumulator`, `$where`), responden 400 con el código 102. Puedes unir clases con `$lookup`, `$graphLookup` y
`$unionWith`; una [colección interna](05-seguridad.md#colecciones-internas) responde 119. `distinct=<campo>` (con `where` opcional) devuelve los valores distintos de un campo.
Sin la master key, la ruta responde 403: una agregación no pasa por las ACL.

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

`$select` compara un campo cualquiera, no solo un puntero, con un campo de los objetos que cumplen otra consulta. Por
ejemplo, los aficionados cuya ciudad es la de algún equipo con más de la mitad de victorias:

```json title="where"
{
  "hometown": {
    "$select": {
      "query": { "className": "Team", "where": { "winPct": { "$gt": 0.5 } } },
      "key": "city"
    }
  }
}
```

`$dontSelect` hace lo contrario: los objetos cuyo campo no coincide con ningún valor. Con el SDK de Parse para JS
son `matchesKeyInQuery` y `doesNotMatchKeyInQuery`. `key` admite una ruta con puntos (`info.country`); los objetos
de la subconsulta sin ese campo no aportan valor. Las fechas y los punteros se comparan como en `$in`. Como
`$inQuery`, la subconsulta corre con tus permisos: un objeto de `Team` que no puedes leer no aporta su ciudad, ni
para incluir ni para excluir.

`$select` lleva exactamente `query` y `key`. Tanto `query` como `$inQuery` llevan `className` y `where`, y si quieres `limit`,
`skip` y `order`: así buscas los comentarios de los dos artículos con más votos. Otra
forma responde 400 con el código 102; un `key` que no es un nombre de campo válido, o que es `ACL`, con el 105.

- Hasta 5 subconsultas por consulta, contando las anidadas y las de `$select`.
- Una subconsulta puede encontrar hasta 1000 objetos. Si encuentra más, la consulta responde 400 en vez de cortar
  la lista: estrecha su `where`.

## Qué objetos ves

Una consulta nunca devuelve un objeto que no puedes leer. El filtro se aplica en la base de datos, antes de
paginar, así que `limit`, `skip` y `count` cuentan solo lo legible. Además:

- la clase tiene que estar definida en el esquema;
- su permiso de clase `find` te tiene que dejar consultar;
- las clases que empiezan por `_` (`_User`, `_Role`…) son solo de la master key. De `_Session`, cada usuario lista las
  suyas ([Sesiones](./04-usuarios-y-sesiones.md)).

Si algo de esto falla, la respuesta es 403 con el código 119. Más en [Seguridad](./05-seguridad.md).

## Relacionado

- [Objetos](./02-objetos.md): tipos de datos y punteros.
- [LiveQuery](./08-livequery.md): recibir los cambios de una consulta en tiempo real.
- [Errores](./18-errores.md).
