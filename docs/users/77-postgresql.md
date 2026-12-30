---
description: "Cómo usar PostgreSQL como base de datos de Zenith con FerretDB: cómo se arranca, qué cambia respecto a MongoDB y qué no hay."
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

## Qué hemos comprobado

Las pruebas de integración de Zenith corren también sobre FerretDB en cada cambio. No hemos medido su rendimiento ni
probado una migración de datos de MongoDB a PostgreSQL. Antes de usarlo en producción, prueba tu carga y tus copias.

## Sigue por aquí

- [Varias bases de datos](./25-varias-bases-de-datos.md): unas clases en una base y otras en otra.
- [Producción](./13-produccion.md)
