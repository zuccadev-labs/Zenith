---
description: "Generar los tipos TypeScript de las clases de tu app con zen types, usarlos con el SDK y comprobar en el CI que están al día."
tipo: guia
---

# ¿Cómo tengo los tipos de mis clases en TypeScript?

`zen types` lee los esquemas del servidor y escribe un archivo con los tipos de cada clase. Con él, el SDK conoce tus campos:
el editor los completa, y un nombre mal escrito o un valor de otro tipo no compila.

## Generar el archivo

```bash
export ZENITH_APP_ID=miapp ZENITH_MASTER_KEY=…

zen types --out src/zenith.types.ts --classes Post,Author,_User
```

Sin `--classes` salen todas las clases del servidor, también las de las piezas encendidas (`Contact`, `BlogPost`…). Guarda el
archivo en el repositorio y no lo edites. Solo lleva tipos: no añade nada a tu programa.

Una clase que nació al guardar un objeto, sin definir su esquema, no sale. Defínela antes con `/schemas` o con
`Zen.Cloud.defineSchema()`.

## Usarlo

Hace falta `@zuccadev-labs/zenith-client` posterior a la 0.7.0.

```ts title="src/posts.ts"
import { ZenithObject, ZenithQuery } from "@zuccadev-labs/zenith-client";
import type { Post } from "./zenith.types.js";

const post: Post = new ZenithObject("Post");
post.set("title", "Hola");
post.set("author", ZenithObject.pointer("Author", authorId));
await post.save();

const posts = await new ZenithQuery<Post>("Post")
  .equalTo("title", "Hola")
  .greaterThan("views", 10)
  .include("author")
  .find();

const author = posts[0].get("author");
if (author?.__type === "Object") console.log(author.name); // llegó entero, por el include
```

Cada clase es un tipo con su nombre (`_User` incluida). Los campos sueltos están en `ZenithClasses["Post"]`.

| En el esquema               | En TypeScript                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `required`                  | Campo sin `?`. El servidor lo exige al crear, pero una fila anterior puede no tenerlo |
| `Pointer`                   | El puntero a su clase, o el objeto si lo pides con `include`                          |
| `Relation`                  | Al leer, solo su clase. Se cambia con `AddRelation` y `RemoveRelation`                |
| `Date`                      | `{ __type: "Date", iso }`, como se guarda. `createdAt` y `updatedAt` son `Date`       |
| `File`, `GeoPoint`…         | El valor de Parse, con sus partes                                                     |
| `objectId` y las dos fechas | Se leen y no se escriben                                                              |
| `Object`, `Array`           | Cualquier contenido: el esquema no dice qué llevan                                    |

En una consulta puedes nombrar un campo o algo dentro de él (`"meta.color"`); lo de dentro no se comprueba. Sin tipos el SDK
funciona como siempre, con cualquier nombre y cualquier valor.

## Comprobarlo en el CI

`--check` no escribe nada. Termina con error si el archivo no es el que saldría ahora:

```bash
zen types --out src/zenith.types.ts --classes Post,Author,_User --check
```

Las mismas clases dan siempre el mismo archivo, byte a byte. El CI necesita un servidor con tus esquemas: levanta uno con tu
proyecto y una base vacía, aplica las migraciones (`zen migrate run`) y compara con ese, no con producción. La master key solo
vale desde localhost.

## Véase también

- [Objetos](./02-objetos.md#tipos-de-datos): los tipos de datos y su formato.
- [Consultas](./03-consultas.md): todo lo que puede pedir una consulta.
- [El comando zen](./19-cli-zen.md): las variables de entorno que lee.
