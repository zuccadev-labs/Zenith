---
description: "Guardar medidas con su hora, consultarlas por intervalos y verlas en Grafana: en MongoDB o en ScyllaDB, con retención."
tipo: guia
---

# ¿Cómo guardo medidas en el tiempo y las consulto?

Con la pieza `timeseries`. Una medida es un número con su hora y unas etiquetas: la temperatura de una sala, el uso de
CPU de una máquina. Luego pides los puntos, o su media, suma, mínimo, máximo o cuenta por intervalos.

```ts title="zen.config.ts"
export default defineConfig({
  features: { timeseries: true },
  timeseries: { retentionDays: 90 },
});
```

Con eso, los puntos van a una colección de series temporales (`_TimeSeries`) en la base de MongoDB de la app: todas
las réplicas leen los mismos y siguen ahí al reiniciar. Sin `retentionDays` no se borran nunca.

Las rutas son de la master key: llámalas desde tu servidor.

## Escribir

```bash
curl -X POST http://localhost:1409/timeseries/write \
  -H "X-Parse-Application-Id: $APP_ID" -H "X-Parse-Master-Key: $MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "metric": "temperatura", "value": 21.5, "tags": { "sala": "norte" } }'
```

La hora es `timestamp`, en milisegundos Unix o como fecha ISO 8601; sin ella, ahora. Para muchos, manda hasta 5000 de
una vez en `points`. La respuesta llega cuando la base de datos los tiene; si falla, recibes el error.

Cada combinación de métrica y etiquetas es una serie. Usa etiquetas con pocos valores (la sala, el modelo) y no algo
distinto en cada punto, como un id de petición: miles de series cortas ocupan más y se leen más despacio.

## Consultar

```json title="POST /timeseries/query"
{
  "metric": "temperatura",
  "from": "2026-12-01T00:00:00Z",
  "to": "2026-12-02T00:00:00Z",
  "tags": { "sala": "norte" },
  "aggregator": "avg",
  "interval": "1h"
}
```

| Pides                         | Recibes                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------- |
| Sin `aggregator`              | `points`, del más antiguo al más nuevo. `truncated: true` si hay más que `limit` |
| Con `aggregator`              | `value` y `count` de todo el rango. Sin puntos, `avg`, `min` y `max` son `null`  |
| Con `aggregator` e `interval` | `buckets`: `{ timestamp, value, count }` de cada intervalo que tiene puntos      |

- `aggregator` es `avg`, `sum`, `min`, `max` o `count`, y junta todas las series que cumplen `tags`.
- `interval` es `"30s"`, `"5m"`, `"1h"`, `"1d"` o un número de milisegundos. Los intervalos empiezan en múltiplos
  exactos en UTC: con `"1d"`, a medianoche UTC.
- `limit` es 10 000 por defecto y 50 000 como mucho, igual que el número de intervalos.

`GET /timeseries/metrics` da los nombres de las métricas que tienen puntos.

## Verlo en Grafana

`POST /timeseries/grafana` recibe y devuelve lo que usan las fuentes de datos JSON de Grafana: `targets` (el nombre de
la métrica en `target`), `range` e `intervalMs`, y contesta `[{ target, datapoints: [[valor, hora]] }]`. Cada punto es
la media del intervalo, o el `aggregator` que ponga el target.

La fuente de datos tiene que mandar la master key, que solo vale desde la misma máquina
([Seguridad](./05-seguridad.md)): pon Grafana al lado de Zenith.

## Guardarlas en ScyllaDB

Si escribes mucho y ya tienes ScyllaDB o Cassandra, da su dirección:

```ts title="zen.config.ts"
timeseries: {
  uri: Deno.env.get("TIMESERIES_URI"), // scylla://usuario:clave@host1:9042,host2/medidas?datacenter=dc1
  retentionDays: 90,
  replicationFactor: 3,
},
```

Zenith crea el keyspace y las tablas `ts_readings` y `ts_series` si faltan. `datacenter` es `datacenter1` si no lo
dices, y `tls=true` cifra la conexión. `replicationFactor` solo cuenta al crear el keyspace: 1 por defecto, y en un
clúster de producción lo normal es 3. Si ScyllaDB no responde, Zenith no arranca.

Cambia tres cosas:

- Dos puntos de la misma serie en el mismo milisegundo son uno: queda el último.
- `retentionDays` se guarda con cada punto, así que un cambio solo vale para los nuevos. En MongoDB vale para todos.
- Las medias y sumas las calcula Zenith leyendo los puntos del rango, no la base. Pide rangos acotados.

La base principal sigue siendo MongoDB ([Producción](./13-produccion.md)). Pasar de una a otra no mueve los puntos.

## Si vienes de una versión anterior

Hasta la 0.9.1, las consultas solo veían lo escrito por ese proceso desde que arrancó. Los puntos también se copiaban en
la colección `_TimeSeriesPoint`, que Zenith ya no usa ni lee: siguen ahí si los quieres.

## Lo que no he comprobado

- El rendimiento con millones de puntos, ni ScyllaDB en un clúster: está probada contra un solo nodo.
- Un panel de Grafana de verdad: la prueba manda el mismo cuerpo que sus fuentes JSON.

## Relacionado

- [Rutas de series temporales](../referencia/58-series-temporales.md).
- Código: `zenith-backend/src/traits/timeseries/`.
