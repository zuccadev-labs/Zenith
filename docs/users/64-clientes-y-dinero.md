---
description: "Dar de alta clientes, su gente y sus licencias, cambiar planes, ver el consumo y descargarlo para facturar, y llevar las suscripciones de Stripe desde el panel del negocio."
tipo: guia
---

# ¿Cómo llevo mis clientes y lo que pagan desde el panel?

En el [panel del negocio](./60-panel-del-negocio.md), en **Clientes y dinero**: Clientes, Licencias, Planes, Consumo y
Suscripciones. Un cliente es una empresa o un equipo que usa tu app, con su gente y sus datos aparte de los demás
([Micro-apps](./20-micro-apps.md)). No es lo mismo que una empresa de Ventas, que es una ficha de tu CRM.

## Qué hace falta

La pieza `admin` y la de cada pantalla. La que esté apagada no sale en el menú.

| Pantalla      | Pieza         | Para verla      | Para cambiarla                                            |
| ------------- | ------------- | --------------- | --------------------------------------------------------- |
| Clientes      | `multiTenant` | `tenants:read`  | `tenants:manage`                                          |
| Licencias     | `licenses`    | `licenses:read` | `licenses:manage`                                         |
| Planes        | `licenses`    | `licenses:read` | `plans:manage`                                            |
| Consumo       | `metering`    | `usage:read`    | No se cambia                                              |
| Suscripciones | `saas`        | `licenses:read` | `licenses:manage`; `payments:refund` para devolver dinero |

`superadmin` lo tiene todo; `admin`, todo salvo los planes; `billing` da licencias y suscripciones, y ve a los clientes
sin cambiarlos; `viewer` solo mira. Zenith no cambia los roles que ya existen: si tus roles `admin` y `billing` son de una
versión anterior, un `superadmin` tiene que añadirles `payments:refund`. Quien administra **un cliente** no entra aquí: su rol vale dentro de su empresa.

## Dar de alta un cliente

1. En **Clientes**, pulsa «Nuevo cliente» y escribe su nombre. El identificador sale del nombre; puedes cambiarlo
   entonces, y ya no después.
2. En su ficha, añade a su gente de una de estas dos formas:
   - **Invitar**, con un email y un rol. La persona acepta desde tu app, habiendo entrado con ese email verificado.
     **Zenith no envía el correo**: avísala tú. La invitación caduca en 7 días; caben 100 pendientes por cliente y 30
     nuevas por hora.
   - **Añadir a alguien con cuenta**, que entra al momento. Pide además `users:read`, para buscar a la persona.
3. Dale una licencia, si tu app las usa.

El rol dentro del cliente es una palabra de tu app: `member`, `admin`, `owner` u otra. Si una app declara que un rol no
puede quedarse vacío (`ownerRoles`), el panel no deja cambiárselo a la última persona que lo tiene.

## Suspender y borrar

Son dos pasos distintos.

- **Suspender**: su gente deja de poder usar la app. No se borra nada y se reactiva cuando quieras.
- **Borrar sus datos**: solo aparece en un cliente ya suspendido y pide escribir su nombre. Se van sus registros, sus
  archivos, su contenido, el acceso de su gente y sus claves, y sus licencias quedan retiradas. Su consumo se queda,
  para facturarlo. No tiene vuelta atrás, y el identificador puede no volver a servir.

Zenith comprueba las dos cosas por su cuenta: si alguien llama al servidor sin pasar por el panel, con el cliente activo
recibe un 409 y con otro nombre un 400.

## El servicio de IA de un cliente

En la ficha del cliente, si el servidor lo permite (pieza `ai` y [`aiConfig.tenantConnections`](./41-modelos-de-ia.md)).
Eliges el servicio y el modelo, y pegas la clave del cliente. Se ve con `tenants:read` y se cambia con `tenants:manage`.

- **La clave no vuelve a salir**: ni en la pantalla ni en la respuesta del servidor. Para cambiar solo el modelo, déjala
  vacía. Si cambian el servicio o la dirección, hay que escribirla otra vez.
- **Al guardar no se prueba.** Una clave equivocada falla en la primera llamada de tu app.
- **Quitarlo** borra la clave de Zenith, no del servicio: revócala también allí.

## El almacén de archivos de un cliente

En la ficha del cliente, si el servidor lo permite
([`files.tenantStorage`](./06-archivos.md#el-bucket-de-cada-organización)). Escribes la dirección del servidor S3 (vacía para
AWS), el bucket, la región y las dos partes de la clave. Desde entonces, lo que se sube para ese cliente va a su bucket. Se ve
con `tenants:read` y se cambia con `tenants:manage`.

- **Al guardar se prueba**: escribe, lee y borra un archivo pequeño. Si no puede, dice por qué y no guarda nada.
- **La clave no vuelve a salir.** Déjala vacía para conservarla; si cambian el bucket o la dirección, hay que escribirla otra
  vez.
- **No se puede cambiar de bucket ni quitarlo** mientras tenga archivos del cliente.

## Licencias y planes

Una licencia dice qué plan de qué app tiene un cliente, desde cuándo y hasta cuándo. Las apps y sus planes los declara
el código del servidor ([`Zen.Apps.define`](./20-micro-apps.md)).

- Cada límite sigue al del plan, tiene una cantidad propia o no tiene tope. Dar más de lo que da el plan, o quitar un
  tope, pide `plans:manage`: sin él, el panel dice hasta cuánto llegas.
- **Personas** es cuánta gente puede tener el cliente. Si ya tiene más, nadie sale, pero no entra nadie nuevo.
- **Días que aún vale después de caducar**: para que un pago que se retrasa no deje fuera al cliente. Mientras, la lista
  dice «Caducada, aún vale».
- **Suscripción que la paga**: la licencia acaba donde acaba lo pagado y se renueva con cada cobro. Necesita el webhook de
  Stripe. No cambia el plan, y retirar la licencia no cancela la suscripción.
- Suspender una licencia se deshace; retirarla la deja en la lista como retirada.
- En **Planes**, un cambio llega a todos los clientes que lo tienen. Antes de guardar dice a cuántos. «Volver al de la
  app» lo deshace.

Los cambios valen en medio minuto como mucho.

## Consumo y facturas

**Consumo** cuenta las peticiones de cada cliente en un mes: atendidas, con error y rechazadas (por pasar de un límite o
no tener permiso). «Descargar para facturar» baja el detalle en CSV, de todos o de un solo cliente desde su ficha. Lo que
hace tu equipo dentro de un cliente no se factura.

Lo último puede tardar unos segundos en salir: Zenith apunta las peticiones por tandas.

## Suscripciones

Con la pieza `saas` y la clave de Stripe en el servidor ([Facturación](./14-facturacion.md)). Una suscripción es **de
una persona**, no de un cliente. Solo alarga las licencias en las que la elijas como pago.

- **Nueva suscripción**: eliges a la persona y uno de los precios recurrentes de tu cuenta de Stripe. Se cobra en la
  tarjeta que tenga allí; si no tiene ninguna, Stripe lo rechaza salvo que empiece con días gratis.
  Si dos personas del equipo lo hacen a la vez, solo entra una; la otra recibe un aviso. Antes de cobrar, Zenith mira
  también en Stripe si esa persona ya la tiene.
- **Cambiar el precio**: cambia al momento. La diferencia por los días que quedan se cobra entonces o, si el precio nuevo es
  menor, se queda para pagar sus próximas facturas. Si la tarjeta falla, no cambia nada.
- **Cancelar**: sigue hasta el final de lo pagado y no se renueva. No devuelve dinero.
- **Facturas**: las 24 últimas de esa persona, con el enlace a la de Stripe y lo que se devolvió de cada una.
- **Devolver dinero**, desde una factura pagada: todo o una parte, a la tarjeta con la que pagó. La suscripción sigue. Si
  otra persona del equipo ha devuelto algo mientras tanto, no se devuelve nada y te avisa.

Si el servidor se apaga a mitad de una suscripción nueva, esa persona no se puede suscribir durante cinco minutos como
mucho. Al volver a intentarlo, Zenith encuentra la que Stripe hubiera creado y no cobra otra vez. Si se apagó justo al
crear el cliente en Stripe, puede quedar allí uno repetido, sin suscripción ni cobros: bórralo desde Stripe.

Esto protege lo que se hace desde el panel. `POST /billing/subscriptions`, con la master key, crea lo que le pidas aunque
se repita.

Sin la clave, la pantalla lo dice y solo enseña lo que ya había. La lista se pone al día con el
[webhook](./14-facturacion.md#el-webhook): sin él, una baja hecha en Stripe no se ve aquí.

## Lo que no hace todavía

- Enviar el correo de una invitación.
- Las claves de acceso (API keys) de un cliente: las crea su administrador en tu app.
- Crear precios, o cambiar una suscripción que tiene varios: se hace en Stripe.
- Enseñar cuánto se va a cobrar antes de cambiar de precio.
- Paginar el consumo en el servidor: baja una línea por cliente del mes entero.

## Lo que no he comprobado

- Dinero real: el cambio de precio y la devolución se han probado contra Stripe en su modo de prueba, y las pantallas,
  contra un Stripe simulado.
- El consumo de un mes con miles de clientes en el navegador.
- Borrar un cliente con millones de registros: la petición espera hasta que acaba.

## Relacionado

- [Panel del negocio](./60-panel-del-negocio.md): instalarlo y dar acceso.
- [Micro-apps](./20-micro-apps.md): clientes, licencias y consumo en la API.
- [Facturación con Stripe](./14-facturacion.md).
- Código: `zenith-dashboard-admin/src/customers/` y `zenith-backend/src/traits/admin/admin-customers.ts`.
