---
description: "Cuántas peticiones por segundo atiende un proceso de Zenith, medido con k6; cómo repetirlo y cómo probar el chart en Kubernetes con kind."
tipo: guia
---

# ¿Qué se ha medido del rendimiento?

Un proceso de Zenith atiende unas **540 peticiones por segundo** en el equipo de la prueba, sin errores. A 100 por
segundo responde en 9 ms (mediana) y 28 ms (percentil 95). Por encima del tope no falla: responde más despacio.

| Peticiones por segundo pedidas | Mediana | Percentil 95 | Errores |
| ------------------------------ | ------- | ------------ | ------- |
| 100                            | 9 ms    | 28 ms        | 0       |
| 400                            | 69 ms   | 201 ms       | 0       |
| 800 (por encima del tope)      | 823 ms  | 2,1 s        | 0       |

Medido el 2026-12-24 con la 0.5.1 y las piezas por defecto, un proceso de Deno 2.9.9 y MongoDB 8 en el mismo equipo
(8 núcleos, 22 GB). El equipo estaba ocupado con otros trabajos (carga media de 14), así que en uno libre saldrá algo
más. La mezcla es de un 40 % de lecturas de un objeto, un 30 % de consultas, un 20 % de altas y un 10 % de cambios.

Con la 0.5.0 el tope eran unas 310: el 40 % de la CPU se iba en buscar la ruta de cada petición entre todas las
montadas. La 0.5.1 las busca con un índice.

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

No he repetido la prueba de peticiones por segundo con la 0.6.0.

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
