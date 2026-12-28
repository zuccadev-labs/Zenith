---
description: "Las celdas distribuidas pasan de celld, archivado, a workerd: mismo proyecto y mismo cliente, otro binario."
tipo: adr
estado: aceptada
fecha: 2026-12-24
---

# ADR-025 — Las celdas distribuidas corren en workerd, no en celld

Sustituye al proveedor `celld` de [ADR-019](./19-cells.md) (su decisión 4). El resto de ADR-019 sigue igual.

## Contexto

ADR-019 dejó dos proveedores: `local`, en el proceso de Zenith, y `celld`, experimental, para varios nodos. El
repositorio de celld se archivó el 2026-12-10 y su trabajo se unió a workerd, el runtime de Cloudflare Workers
(Apache-2.0). workerd sirve ahora un proyecto `wrangler.json` por sí solo, guarda los Durable Objects en SQLite y tiene
un clúster experimental sobre un bucket. Seguir con celld es depender de un binario sin parches de seguridad.

## Decisión

1. **Un proveedor `workerd` sustituye a `celld`**, detrás de `cells.workerd.experimental: true`. La API de las celdas
   no cambia: mismas clases, mismo _router_, mismo cliente HTTP y mismo token `ZENITH_CELLS_TOKEN`.
2. **La versión se fija en un sitio**, la constante `WORKERD_VERSION` (la del paquete de npm). `startWorkerd` rechaza
   otra salvo con `anyVersion`.
3. **Zenith no descarga ni supervisa workerd.** Quien opera instala el paquete y da la ruta (`WORKERD_BIN`).
   `startWorkerd` es para desarrollo y pruebas.
4. **El token es un secreto declarado** (`secrets.required` en `wrangler.json`): workerd lo lee de su entorno y no
   arranca sin él. No va en los argumentos, ni en el proyecto, ni en un archivo. La clave del clúster viaja igual.
   `startWorkerd` no le pasa a workerd el entorno de Zenith.
5. **Los módulos de JavaScript corren sin empaquetar** (`no_bundle`), así que ya no hace falta `esbuild` salvo con
   TypeScript o imports.
6. **`provider: "celld"` detiene el arranque.** Las piezas retiradas del catálogo solo avisan, porque no hacían nada;
   esto decide dónde está el estado. Ignorarlo abriría celdas vacías en `local`, unas distintas en cada réplica. Lo
   mismo con un proveedor desconocido, que antes caía en `local` sin decirlo. Un bloque `cells.celld` sobrante, con
   otro proveedor, solo avisa.
7. **Una celda inalcanzable no es un error de la celda.** workerd marca con `remote` los errores del código de la
   celda; los que llegan sin esa marca y con `retryable` u `overloaded` salen como 502 `remote`. Zenith no repite la
   llamada, porque pudo ejecutarse.

## Opciones consideradas

| Opción                                                     | A favor                                                      | En contra                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| workerd como binario externo (la elegida)                  | El sucesor directo; el proyecto y el cliente casi no cambian | Binario de 148 MiB; el clúster es experimental también en workerd      |
| Quedarse en celld 0.6.3                                    | Ya estaba hecho                                              | Archivado: sin correcciones                                            |
| Quitar lo distribuido y dejar solo `local`                 | Menos código                                                 | Ninguna salida para varias réplicas                                    |
| Un arriendo propio sobre MongoDB para el proveedor `local` | Sin otro binario; las celdas verían la IA y `db` de Zenith   | Hay que escribir y probar el _fencing_ y la replicación de cada SQLite |

## Consecuencias

- Las exportaciones `*Celld*` desaparecen y las sustituyen las `*Workerd*`. `celldDeploy` no tiene equivalente: cada
  nodo sirve el proyecto de su disco.
- El estado de un bucket de celld no se traslada.
- workerd no es un _sandbox_ reforzado, según su propio README: las celdas siguen siendo código de confianza.
- El listener no tiene TLS: loopback, o un proxy con `https` delante. El tráfico entre nodos va sin cifrar: red
  privada.
- Quedaron pendientes los _service bindings_ de vuelta a Zenith, KV y Queue en este proveedor y los WebSockets desde
  `Zen.Cells`. Desde el 2026-12-25 están ([Celdas](../../users/11-celdas.md#la-vuelta-a-zenith)). Decidí tres cosas:
  - una credencial propia por llamada, y no `Zen-Internal-Token`, que es la master key de la app en todas las rutas;
  - un solo código para los dos proveedores: las funciones de `portable.ts` y `kv.ts` corren en Zenith y se copian al
    proyecto generado, así que un binding no puede comportarse distinto en cada uno;
  - `workerd.capnp` en lugar de `wrangler.json` cuando las celdas llaman a Zenith, porque con `wrangler.json` workerd
    rechaza las direcciones privadas y no hay forma de abrir solo una.
- **R2** (2026-12-28) está sobre la pieza `storage`, sin otro servicio:
  - cada contenido se escribe una vez, con un nombre al azar, y un registro en la base apunta a él. Cambiar de contenido
    es una escritura condicional: dos réplicas no mezclan un objeto y ninguna clave llega al almacenamiento;
  - los contenidos vuelven a Zenith por una ruta propia, sin cargarse en memoria, en lugar de subir el límite de 1 MiB de
    todas las llamadas;
  - esa ruta escribe el final del contenido. workerd cierra bien una petición aunque se rompa el _stream_ que la
    alimenta, y sin esa marca Zenith guardaba medio archivo como si estuviera entero.
- **D1** (2026-12-28) es una celda interna por base: el escritor único que hace falta ya lo da la celda, en los dos
  proveedores. Las llamadas pasan por Zenith en lugar de ir de celda a celda, como hace KV, para que decida
  `cells.grants` y no el proyecto generado. Cuesta una vuelta más por llamada; `batch()` la reparte.
- **`_CellData`** apunta qué celdas guardan datos de cada cliente, antes de que tengan ninguno. workerd no sabe listar sus
  celdas, y sin eso no habría forma de borrarlas con el cliente.
- **Workflows** (2026-12-28): una celda por instancia, y solo la ejecuta su alarma. Así corre una vez aunque la llamen
  varias réplicas, y siempre como el servidor en el cliente que la creó. Mientras corre hay otra alarma 10 s por delante:
  si el proceso muere, esa sigue. No uso la pieza `workflow`, que ejecuta grafos guardados y no código.
- **Cron:** una sola celda lleva los horarios de la app. En `local` cada réplica tiene la suya, y ahí decide además un
  registro en la base (`_CellCron`).
- Desde el 2026-12-28, `env.AI.stream` va por la misma ruta: Zenith responde un JSON por línea y la última dice que
  terminó, así que un corte no se confunde con el final. Descarté un WebSocket propio: HTTP ya da el ritmo y la
  cancelación, y la credencial es la misma. En `local` la celda lee los mismos eventos, con los mismos límites, sin
  pasar por la red.
- Desde el 2026-12-28, la identidad de un WebSocket se renueva mientras está abierto. La comprueba el lado de Zenith, que
  tiene la sesión, y la celda recibe la nueva en una llamada aparte, por el _router_ y con su token: meterla entre los
  mensajes obligaba a dar formato a todos. No alargué los 5 minutos ni le di a la celda nada con que renovarla ella. Si la
  sesión ya no vale, la identidad termina en el acto y el WebSocket se cierra (4001 o 4003, como en LiveQuery), porque
  dejarlo abierto seguiría enviando a quien perdió el acceso.
- Desde el 2026-12-28, Zenith cuenta y limita las peticiones que hace a cada clase, en su lado y no en el proveedor: así es
  igual en los dos y las réplicas comparten la cuenta. A cambio no ve lo que las celdas se piden entre ellas. No hay límite
  de CPU, porque ninguno de los dos la da por llamada.

## Verificación

Con workerd 1.20261217.1 en Linux x86-64, en una máquina compartida y con carga:

| Qué                                            | Resultado                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 100 llamadas concurrentes a una celda          | 100 números distintos y consecutivos                                                                 |
| `kill -9` del único nodo y arranque            | Todo lo confirmado sigue ahí                                                                         |
| Sin token, con otro o sin `Bearer`             | 401; un WebSocket tampoco se abre                                                                    |
| Dos nodos, `kill -9` del dueño                 | El otro sirve la celda entre 18,1 y 20,0 s después (8 veces); ninguna escritura confirmada se pierde |
| Dos nodos, `SIGTERM` del dueño                 | 0,2 s (1 vez)                                                                                        |
| Dueño parado con `SIGSTOP` más que su arriendo | El otro toma la celda; al reanudarlo, el viejo no confirma nada y termina con código 1 (1 vez)       |

`tests/integration/cells-workerd.test.ts` repite las cuatro primeras filas, con 50 llamadas, y arranca una app
de Zenith sobre workerd. Se omite sin `WORKERD_BIN`, y la de dos nodos, sin `ZENITH_TEST_WORKERD_BUCKET`.

## Lo que no he comprobado

El clúster lo probé contra un servidor S3 mínimo, en memoria, escrito para la prueba y fuera del repositorio, y el
2026-12-24 contra RustFS 1.1.0 (el relevo tardó 18 s): no contra S3 ni R2. Tampoco nodos en máquinas distintas, cortes de red, más de dos nodos, Kubernetes, el
empaquetado con `esbuild` ni otra plataforma. Por eso sigue siendo experimental.

## Referencias

- [workerd](https://github.com/cloudflare/workerd): README y `workerd serve --help` de la 1.20261217.1
- [celld](https://github.com/denoland/celld), archivado
- Guía de uso: [Celdas](../../users/11-celdas.md#proveedor-workerd-experimental)
