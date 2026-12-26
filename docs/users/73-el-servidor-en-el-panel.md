---
description: "Desde el panel del negocio: si el servidor funciona, qué responde y qué falla, los trabajos en segundo plano, los programados y el registro, con permisos aparte."
tipo: guia
---

# ¿Cómo sé si el servidor funciona, sin entrar en él?

En el [panel del negocio](./60-panel-del-negocio.md), en **Servidor**: Estado y tráfico, Trabajos en segundo plano y
Registro del servidor.

## Qué hace falta

| Pantalla                  | Para verla    | Para cambiar algo |
| ------------------------- | ------------- | ----------------- |
| Estado y tráfico          | `system:read` | Nada que cambiar  |
| Trabajos en segundo plano | `system:read` | `system:manage`   |
| Registro del servidor     | `logs:read`   | Nada que cambiar  |

No hay que encender ninguna pieza. Los trabajos de la cola salen con `queue`, que viene encendida.

`superadmin` los tiene todos, y `admin` también si el rol se creó con esta versión; si es de antes, márcalos en
[Roles](./71-personas-y-permisos.md). `viewer` ve el estado y los trabajos, y no el registro: es texto libre y puede nombrar
a personas, así que `logs:read` se da por su nombre y `*:read` no lo incluye.

## Estado y tráfico

- **Si funciona**: responde y llega a la base de datos y, si es externa, a la caché, con lo que tarda cada una.
- **Para revisar**: trabajos de la cola que se rindieron y programados que fallaron en el último día.
- **Lo que ha respondido** desde que arrancó: peticiones, rechazadas (contraseña mala, sin permiso, algo que no existe),
  fallidas (un error del servidor) y tiempo medio. Se ordena por las más usadas, las que han fallado o las más lentas.

Son cifras **del servidor que responde y desde que arrancó**. Con varias réplicas, cada una tiene las suyas, y se pierden al
reiniciar. Para tener historia y avisos, conecta Prometheus a `/metrics` ([Producción](./13-produccion.md)).

## Trabajos en segundo plano

- **La cola**: lo que tu app deja para un momento después. El que falla lo intenta solo otra vez y, tras unas cuantas, se
  rinde. Con «Reintentar» vuelve a la cola desde el principio: hazlo cuando lo que falló esté resuelto.
- **Los programados**: los que tu app hace a una hora. «Lanzarlo ahora» no mueve su próxima vez. El que corre para cada
  cliente no se lanza a mano.
- **Cómo han ido** los programados, con lo que dijo cada uno.

El panel dice el nombre de cada trabajo y su error, nunca los datos que lleva. Quién reintentó o lanzó algo queda en el
[registro de actividad](./71-personas-y-permisos.md#el-registro-de-actividad), si está encendido.

## Registro del servidor

Lo que escriben Zenith y tu Cloud Code, de lo más nuevo a lo más antiguo. Empieza enseñando errores y advertencias; se
filtra por texto, nivel y fechas. Las credenciales salen tapadas.

Tal como viene, guarda en memoria las últimas mil líneas del servidor que responde. Para tener las de todas las réplicas y
que no se pierdan al reiniciar, guárdalo en la base de datos (MongoDB):

```ts title="zen.config.ts"
logs: { store: true, ttlDays: 7 }
```

## Lo que no hace todavía

- Gráficas ni comparar con ayer: las cifras no se guardan.
- Avisarte cuando algo falla. Eso lo hace Prometheus con Alertmanager, o una sonda sobre `/ready`.
- Crear, cambiar o parar trabajos programados: en el [panel de desarrollo](./42-panel-de-desarrollo.md) o en tu código.
- Borrar trabajos de la cola.
- Ver el registro en directo: `zen logs`.

## Lo que no he comprobado

- El registro con millones de líneas: buscar un texto las recorre, y contar también.
- El estado de engine-auth o engine-push: no se miran aquí.

## Relacionado

- [Panel del negocio](./60-panel-del-negocio.md) y [Personas y permisos](./71-personas-y-permisos.md).
- [Producción](./13-produccion.md) y [Cola y caché](./70-cola-y-cache.md).
- Las rutas y su control: [Acceso por pieza](../development/11-acceso-por-pieza.md#el-servidor-para-el-operador).
- Código: `zenith-dashboard-admin/src/operate/` y `zenith-backend/src/traits/admin/admin-operate.ts`.
