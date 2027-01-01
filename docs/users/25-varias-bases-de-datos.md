---
description: "Cómo guardar unas clases en otra base de datos MongoDB: qué se declara, qué funciona entre bases, qué no, y cómo mover una clase que ya tiene datos."
tipo: guia
---

# ¿Cómo guardo unas clases en otra base de datos?

Con la pieza `classDatabases`: declaras bases MongoDB adicionales y las clases que viven en cada una. Sirve para
separar cargas, por ejemplo las conversaciones de una IA en una base y el negocio en otra. Viene apagada; sin ella,
todo va a `databaseURI`.

## Declarar las bases

```ts title="zen.config.ts"
features: { classDatabases: true },
databases: {
  ai: { uri: Deno.env.get("AI_DATABASE_URI"), classes: ["Conversation", "Message"] },
  // Sin uri, se lee ZENITH_DATABASE_STATS_URI
  stats: { classes: ["PageView"] },
},
```

- La URI es `mongodb://` o `mongodb+srv://` y nombra la base en su ruta: `mongodb://db:27017/ai`. Es un secreto:
  ponla en el entorno. Zenith no la escribe en ningún log ni error.
- Cada clase vive en una sola base. Las que no listas siguen en la principal, igual que las que empiezan por `_`
  (`_User`, `_Session`, `_Role`, `_SCHEMA`…): esas no se pueden mover.
- Tu app no cambia: `/classes`, el SDK, `Zen.DB`, los permisos (CLP y ACL), las clases de cada cliente
  (`tenantScoped`) y los campos cifrados funcionan igual en cualquier base.

El arranque se detiene si:

- `databases` está declarado y la pieza está apagada;
- una clase está repetida, empieza por `_` o su nombre no es válido;
- falta la URI, no es de MongoDB, no nombra una base o es la misma base que otra;
- una base no responde;
- una clase tiene todavía objetos en otra de las bases declaradas: nadie los leería ahí.

Si listas una clase que nadie ha definido, el arranque lo avisa en el log: suele ser una errata.

## Qué funciona entre bases

| Operación                                                | Entre dos bases                                                                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `include`                                                | Sí                                                                                                                        |
| `$inQuery`, `$notInQuery`, `$select`, `$dontSelect`      | Sí                                                                                                                        |
| Relaciones y `$relatedTo`                                | Sí. Los miembros se guardan con la clase que tiene el campo                                                               |
| LiveQuery                                                | Sí. Los avisos salen de Zenith, no de la base                                                                             |
| Migraciones, exportar y borrar los datos de una persona  | Sí, sobre las clases de cada base                                                                                         |
| `/aggregate` con `$lookup`, `$graphLookup`, `$unionWith` | Solo entre clases de la misma base; si no, 400 con el código 102                                                          |
| Transacciones                                            | No. Con varias bases, un lote con `transaction: true` responde 400 con el código 108, aunque sus clases estén en la misma |

Zenith resuelve `include`, las subconsultas y las relaciones clase por clase, con los permisos de quien pregunta. Por
eso funcionan entre bases, pero cada clase es una consulta más. Una escritura que toca dos clases son dos escrituras:
si la segunda falla, la primera queda hecha.

## Mover una clase que ya tiene datos

Con la app parada, copia la colección y las de sus relaciones (`_Join:<campo>:<Clase>`) y bórralas del origen:

```bash
mongodump --uri "$MAIN_URI" --collection Message --archive |
  mongorestore --uri "$AI_SERVER" --archive --nsFrom 'shop.Message' --nsTo 'ai.Message'
```

`shop` y `ai` son los nombres de las dos bases. `$AI_SERVER` es la URI de destino **sin** la base en la ruta
(`mongodb://db:27017`): con ella, `mongorestore` no copia nada y no avisa. Los índices también se copian. Comprueba el número de objetos, borra la colección del origen,
declara la clase en `databases` y arranca. Para volver atrás, haz lo mismo al revés **antes** de quitar la clase de la
lista: si quitas la base entera de la configuración, Zenith no puede saber que quedaban datos en ella.

## En producción

- `/ready` responde 503 si falla cualquiera de las bases; el log dice cuál. Una base caída no detiene las consultas a
  las clases de las demás.
- Al parar el servidor, las conexiones se cierran cuando termina el trabajo en segundo plano.
- Haz copia de seguridad de todas las bases. Copiadas en momentos distintos, un puntero puede apuntar a un objeto que
  la otra copia no tiene.
- `zen parse import` copia todo a una sola base: importa primero y mueve después las clases.

## Límites

- Solo MongoDB, tanto la base principal como las demás.
- El reparto es por clase. No hay forma de mandar unos objetos de una clase a una base y otros a otra, ni a los datos
  de cada cliente a la suya.
- Se decide al arrancar: cambiarlo pide reiniciar.
- Dos nombres del mismo servidor (`localhost` y `127.0.0.1`) no se reconocen como la misma base.

## Lo que no he comprobado

- Bases en servidores distintos: las pruebas usan tres bases del mismo MongoDB, y un proxy para cortar una.
- `mongodb+srv://` y un replica set como base adicional.

## Relacionado

- [Producción](./13-produccion.md#la-base-de-datos): la base principal.
- [Piezas](./10-piezas.md): cómo se enciende una pieza.
- [Cifrado de campos](./22-cifrado-de-campos.md): las claves de los campos cifrados se quedan en la base principal.
