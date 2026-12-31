---
description: "Cómo usar PostgreSQL como base de datos de Zenith con FerretDB: cómo se arranca, qué cambia respecto a MongoDB, cómo pasar los datos y cuánto rinde."
tipo: guia
---

# ¿Puedo usar PostgreSQL en lugar de MongoDB?

Sí, con [FerretDB 2](https://www.ferretdb.com/) delante. FerretDB habla el protocolo de MongoDB y guarda los datos en
PostgreSQL con la extensión DocumentDB. Zenith se conecta a él como a un MongoDB: tu app, el SDK y Cloud Code no cambian.

No vale un PostgreSQL cualquiera: necesita esa extensión. Tampoco lee tablas que ya tengas.

## Arrancarlo

Para probar, en una sola imagen (PostgreSQL y FerretDB juntos):

```bash
docker run -d --name ferretdb -p 127.0.0.1:27017:27017 \
  -e POSTGRES_USER=zenith -e POSTGRES_PASSWORD="$CLAVE" \
  -v ferretdb:/var/lib/postgresql/data ghcr.io/ferretdb/ferretdb-eval:2
```

```bash title=".env"
ZENITH_DATABASE_URI=mongodb://zenith:<la clave>@127.0.0.1:27017/mi_app
```

Esa imagen es de prueba. En producción, sigue la guía de instalación de FerretDB: PostgreSQL y FerretDB por separado.

FerretDB manda datos de uso a sus autores si no dices lo contrario. Para apagarlo, `FERRETDB_TELEMETRY=disable`.

## Qué cambia

Zenith pregunta al servidor qué sabe hacer y se adapta solo; no hay nada que configurar.

| Función                                      | En PostgreSQL                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| LiveQuery, canales y avisos entre réplicas   | Cada réplica lee los cambios de las demás cada 250 ms, no al instante. En una sola, igual |
| Series temporales                            | Se guardan sin comprimir. La retención funciona                                           |
| Búsqueda de texto (`$text`)                  | «café» y «cafe» son distintas, y la puntuación es otra. Sin `$caseSensitive` (error 102)  |
| Cercanía (`$nearSphere`)                     | Igual                                                                                     |
| Dos escrituras que se bloquean               | PostgreSQL deshace una y Zenith la repite                                                 |
| Orden por un campo dentro de una lista       | Puede no ser el de MongoDB con listas vacías o de varios elementos                        |
| Permanencia en salas y canales, con réplicas | Usa el reloj de cada réplica, no el de la base: deben tener la hora sincronizada          |
| Transacciones (`/batch`)                     | No hay: responden 108, como en un MongoDB sin réplicas                                    |

### Muchas altas con la misma clave única

Si varias altas con el mismo valor en un índice único llegan a la vez, PostgreSQL las hace esperarse entre sí. Entra una, y a
las demás las suelta poco a poco: con 50 a la vez medimos 39 segundos, con las conexiones ocupadas. Zenith lo evita dentro de
cada proceso, porque envía una detrás de otra las que llevan la misma clave. Quedan las que coinciden entre réplicas, o las que
escribe otro programa. Para que esas esperen menos, baja en PostgreSQL `deadlock_timeout`, que es de 1 segundo:

```sql
ALTER SYSTEM SET deadlock_timeout = '100ms';
SELECT pg_reload_conf();
```

Con ese valor, los 39 segundos bajaron a entre 2 y 8.

## Pasar los datos de MongoDB

Con las herramientas de MongoDB (`mongodump`, `mongorestore` y `mongosh`). Prueba antes con una copia: el corte dura lo que
tarden los pasos 2 y 3.

1. Para Zenith, para que nadie escriba.
2. Copia los datos. Las series temporales hay que dejarlas fuera: FerretDB no las tiene y pararían la copia entera.

   ```bash
   mongodump --uri "$ORIGEN" --archive=copia.bin
   mongorestore --uri "$SERVIDOR_DESTINO" --archive=copia.bin --nsExclude '*._TimeSeries' --nsExclude '*.system.*'
   ```

   `ORIGEN` es la URI con la base (`mongodb://…/mi_app`) y `SERVIDOR_DESTINO`, la de FerretDB sin ella. Si tienes
   colecciones temporales propias, exclúyelas igual.

3. Copia los índices que falten. FerretDB rechaza los de texto tal como los guarda MongoDB, y `mongorestore` se para ahí
   y **deja otros sin crear, también únicos**. Sale como `Failed: … createIndex error`, con los documentos ya copiados. No
   sigas sin este paso:

   ```js title="indices.js"
   // Crea en DESTINO los índices de ORIGEN que falten. Los de texto se declaran de nuevo.
   const from = connect(process.env.ORIGEN), to = connect(process.env.DESTINO);
   let made = 0, failed = 0;
   for (const { name: c, type } of from.getCollectionInfos()) {
     if (type !== "collection" || c.startsWith("system.")) continue;
     const have = new Set(to.getCollection(c).getIndexes().map((i) => i.name));
     for (
       const {
         key,
         v,
         ns,
         name,
         textIndexVersion,
         weights,
         "2dsphereIndexVersion": _g,
         language_override,
         default_language,
         ...options
       } of from.getCollection(c).getIndexes()
     ) {
       if (have.has(name)) continue;
       const fields = {};
       for (const [f, kind] of Object.entries(key)) {
         if (f === "_fts") { for (const w of Object.keys(weights)) fields[w] = "text"; }
         else if (f !== "_ftsx") fields[f] = kind;
       }
       try {
         to.getCollection(c).createIndex(fields, {
           name,
           ...options,
           ...(weights ? { weights, default_language } : {}),
         });
         made++;
       } catch (e) {
         failed++;
         print(`${c}.${name}: ${e.message}`);
       }
     }
   }
   print(`índices creados: ${made}, con error: ${failed}`);
   ```

   ```bash
   ORIGEN='mongodb://…/mi_app' DESTINO='mongodb://…/mi_app' mongosh --nodb indices.js
   ```

   Tiene que acabar en `con error: 0`.

4. Cambia `ZENITH_DATABASE_URI` y arranca Zenith. Guarda la base de MongoDB hasta que estés seguro.

Las muestras de las series temporales no se copian: Zenith empieza de cero con ellas. Si usas engine-auth, sus cuentas están
en su propia base y no cambian.

## Rendimiento

Con 20 000 objetos, 16 peticiones a la vez y los dos servidores en el mismo ordenador, que estaba ocupado con otras cosas
(2026-12-31). Fíjate en la diferencia entre columnas, no en los números: en un servidor tranquilo son otros.

| Operación por HTTP                | MongoDB 9, mediana | PostgreSQL 17, mediana |
| --------------------------------- | ------------------ | ---------------------- |
| Leer un objeto                    | 48–77 ms           | 59–109 ms              |
| 20 objetos ordenados por un campo | 69–144 ms          | 269–317 ms             |
| Contar 500                        | 27–39 ms           | 52–55 ms               |
| Búsqueda de texto                 | 44–72 ms           | 80–103 ms              |
| Cambiar un objeto                 | 56–65 ms           | 75–83 ms               |
| Crear un objeto                   | 18–37 ms           | 26–31 ms               |

**Ordenar es lo que más se nota.** FerretDB 2.7 usa el índice para filtrar, pero no para ordenar: lee todo lo que cumple el
filtro y luego lo ordena. En una consulta suelta, pedir los 20 primeros de 20 000 tardó 76 ms, y 4 ms en MongoDB; crece con
los objetos que cumplan. En clases grandes, acota la consulta (por fecha, por dueño) antes de ordenar.

## Qué hemos comprobado

Las pruebas de integración de Zenith corren también sobre FerretDB en cada cambio. La migración de arriba la hicimos con una
base de Zenith de 20 000 objetos con fechas, punteros, relaciones, posiciones, ACL y 162 índices: mismos documentos, mismos
índices y mismos resultados en consultas por rango, texto, expresión regular, puntero y relación. En las de cercanía, los
objetos que están en el mismo punto pueden salir en otro orden.

No hemos probado bases de muchos gigas ni una instalación de producción, con PostgreSQL y FerretDB por separado. Antes de
usarlo en producción, prueba tu carga y tus copias.

## Sigue por aquí

- [Varias bases de datos](./25-varias-bases-de-datos.md): unas clases en una base y otras en otra.
- [Producción](./13-produccion.md)
