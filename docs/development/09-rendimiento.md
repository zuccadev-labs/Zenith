---
description: "Cuántas peticiones por segundo atiende un proceso de Zenith, medido con k6; cómo repetirlo y cómo probar el chart en Kubernetes con kind."
tipo: guia
---

# ¿Qué se ha medido del rendimiento?

Un proceso de Zenith atiende unas **800 peticiones por segundo** en el equipo de la prueba, sin errores. A 400 por
segundo, el 95 % responde en 5 ms o menos. Por encima del tope no falla: responde más despacio.

| Peticiones por segundo pedidas | Percentil 95 | Errores |
| ------------------------------ | ------------ | ------- |
| 200                            | 2,9 ms       | 0       |
| 400                            | 5 ms         | 0       |
| 600                            | 19 ms        | 0       |
| 800                            | 87 ms        | 0       |
| 1000 (por encima del tope)     | 330 ms       | 0       |

A 1000 por segundo, k6 dejó 84 peticiones sin lanzar porque las anteriores no habían vuelto.

Medido el 2026-12-30 con el código de la 0.16.0 y las piezas por defecto, un proceso de Deno y MongoDB en el mismo equipo (8
núcleos, 22 GB), con pocos datos y un índice en el campo que se consulta. La mezcla es de un 40 % de lecturas de un objeto, un 30 % de consultas, un 20 % de altas y un 10 % de cambios.

:::tip

Declara los [índices de tus clases](../users/07-cloud-code.md). Sin el suyo, una consulta lee la clase entera, y el tope baja según crecen los datos.

:::

La 0.8.0 dio unas 590 el 2026-12-24, sin ese índice y con el equipo ocupado en otros trabajos: las dos medidas no se comparan.
La 0.5.1 dio unas 540, con el equipo más ocupado (carga media de 14), así que parte de la mejora puede ser del equipo.
Con la 0.5.0 el tope eran unas 310: el 40 % de la CPU se iba en buscar la ruta de cada petición entre todas las
montadas. La 0.5.1 las busca con un índice.

### Seis horas seguidas

Un proceso, 200 peticiones por segundo durante 6 horas, el 2026-12-30: **4,25 millones de peticiones y ningún error**. La
memoria queda en 202 MB desde la tercera hora, sin crecer.

No es una medida limpia de velocidad: el equipo hacía a la vez otros trabajos, y k6 dejó 69 520 peticiones (1,6 %) sin
lanzar porque no daba abasto. En el conjunto, la mitad responde en 2,3 ms o menos, pero el percentil 95 sube a 902 ms, por
encima del objetivo de 300 ms. Una lectura de control por minuto indica cuándo:

| Hora | Carga media del equipo (8 núcleos) | Minutos con lecturas de más de 100 ms | Pico de memoria |
| ---- | ---------------------------------- | ------------------------------------- | --------------- |
| 1    | 32                                 | 33 de 60                              | 434 MB          |
| 2    | 16                                 | 8 de 60                               | 383 MB          |
| 3    | 7                                  | 0                                     | 214 MB          |
| 4    | 11                                 | 5 de 60                               | 215 MB          |
| 5    | 6                                  | 0                                     | 209 MB          |
| 6    | 3                                  | 0                                     | 209 MB          |

Un proceso usa un solo núcleo para tu código. Para atender más, añade réplicas
([Varias réplicas](../users/13-produccion.md#varias-réplicas)).

## Lo que cambió en la 0.6.0

Las piezas leían colecciones enteras para quedarse con una página, y casi ninguna tenía índices. Medido contra
MongoDB 8, antes y después:

| Operación                                              | 0.5.1   | 0.6.0  |
| ------------------------------------------------------ | ------- | ------ |
| Vuelta de la cola con 200 000 trabajos en espera       | 1516 ms | 0,6 ms |
| Página de 20 notificaciones, con 100 000 guardadas     | 26,8 ms | 2,7 ms |
| Espacios de trabajo de un usuario, con 50 000 miembros | 18,4 ms | 0,4 ms |

La cola da una vuelta por segundo en cada réplica, y esa lectura gastaba además 900 MB de memoria. Los espacios de
trabajo se consultan en cada petición de CRM, correo y calendario.

## Lo que cambió en la 0.8.0

El calendario y el consumo por cliente leían los datos para sumarlos o compararlos en Zenith. Ahora lo hace MongoDB:

| Operación                                       | 0.7.0   | 0.8.0  |
| ----------------------------------------------- | ------- | ------ |
| Consumo de un mes con 120 000 contadores        | 2236 ms | 665 ms |
| Conflictos de un evento, en un canal con 30 000 | 615 ms  | 12 ms  |
| Eventos de un día, en ese canal                 | 397 ms  | 10 ms  |
| Página de eventos, en ese canal                 | 422 ms  | 78 ms  |

La 0.7.0, además, sumaba mal ese mes: leía solo los 100 000 primeros contadores.

## Repetir la medida

Necesitas Deno, MongoDB y k6 (vale su imagen de Docker, `grafana/k6`).

```bash
cd zenith-backend
ZENITH_MODE=production ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno run -A --unstable-kv tests/load/server.ts
```

En otra terminal:

```bash
docker run --rm --network host -v "$PWD/tests/load:/t:ro" grafana/k6 run -e RATES=100,400,800 -e SECONDS=12 /t/api.js
```

`server.ts` levanta una app con una clase abierta y sube el límite de peticiones por IP, porque k6 lo manda todo desde
una. `api.js` pide un ritmo fijo en cada escalón, responda como responda el servidor: así un servidor lento no parece
mejor de lo que es.

:::caution

No lances k6 contra un servidor en producción ni contra uno que no sea tuyo.

:::

## En Kubernetes

```bash
tools/kind-test/run.sh
```

Crea un clúster de Kubernetes dentro de Docker con [kind](https://kind.sigs.k8s.io), instala el chart con dos réplicas
y, con tráfico encima, comprueba:

1. una actualización de versión, que no debe perder ninguna petición;
2. un pod que muere sin avisar;
3. MongoDB sin responder durante 20 segundos, que no debe reiniciar los pods;
4. el autoescalado, que debe añadir réplicas.

Al terminar lo borra todo. Es gratis y necesita unos 4 GB de memoria.

Resultado del 2026-12-24 con la 0.5.1:

| Prueba                                  | Peticiones | Perdidas | Qué pasó                                    |
| --------------------------------------- | ---------- | -------- | ------------------------------------------- |
| Actualizar de versión, 50 por segundo   | 3750       | 0        | Percentil 95 de 4 ms                        |
| Matar un pod sin avisar, 50 por segundo | 1251       | 0        | Percentil 95 de 3 ms                        |
| MongoDB sin responder 20 segundos       | —          | —        | Salen del servicio y vuelven, sin reinicios |
| Autoescalado, 300 por segundo           | 30 001     | 0        | De 2 a 4 réplicas                           |

El clúster tiene un solo nodo, así que esto no prueba la caída de una máquina ni la red de un proveedor.

## Reinicios

Al recibir `SIGTERM`, Zenith deja de aceptar conexiones, termina las peticiones que tiene en curso (10 segundos como
mucho) y para los trabajos en segundo plano. Hasta la 0.5.0, un proyecto compilado con `zen` moría en el acto.

Con un solo proceso quedan los segundos que tarda en arrancar. Si tienes Caddy delante, haz que espere y reintente:

```text title="Caddyfile"
reverse_proxy 127.0.0.1:1409 {
	lb_try_duration 15s
	lb_try_interval 250ms
}
```

## Lo que no he medido

- Muchas conexiones de LiveQuery a la vez.
- Inicios de sesión: dependen de engine-auth, que gasta CPU a propósito al comprobar cada contraseña.
- Bases con millones de objetos: tus índices pesan más que Zenith.

El plan original, con objetivos que nunca se midieron, está en el
[archivo](./archivo/08-plan-de-rendimiento-original.md).
