---
description: "Desde el panel del negocio: una tarea cuando se gana una venta, los procesos de la app y sus fallos, mensajes a los móviles, moderar el blog y el foro, y quién está en cada espacio de trabajo."
tipo: guia
---

# ¿Cómo automatizo tareas, aviso a mis usuarios y modero la comunidad?

En el [panel del negocio](./60-panel-del-negocio.md), en **Comunidad** y en **Automatización y mensajes**.

## Qué hace falta

| Pantalla                   | Pieza que hay que encender                     | Para verla        | Para cambiar algo                                 |
| -------------------------- | ---------------------------------------------- | ----------------- | ------------------------------------------------- |
| Automatizaciones           | `automation` (viene encendida)                 | `automation:read` | `automation:manage`; para escribirlas, `crm:read` |
| Procesos                   | `workflow`                                     | `automation:read` | `automation:manage`                               |
| Mensajes a móviles         | `push`, con engine-push ([Push](./32-push.md)) | `push:read`       | `push:send`                                       |
| Blog, Foro, Acceso de pago | `blogForum` (viene encendida)                  | `community:read`  | `community:manage`                                |
| Espacios de trabajo        | `workspace` (viene encendida), y MongoDB       | `workspaces:read` | `workspaces:manage`                               |

`superadmin` los tiene todos, y `admin` también si el rol se creó con esta versión. Zenith no cambia los roles que ya
existen: si el tuyo es de antes, márcalos en [Roles](./71-personas-y-permisos.md). `viewer` lo ve todo. `push:send` llega
al móvil de todo el mundo, así que se da por su nombre (o con `push:*`): un patrón como `*:send` no lo incluye.

## Automatizar una tarea

«Nueva automatización» y tres respuestas:

1. **Cuando**: se añade o cambia una oportunidad, un interesado, un contacto o una empresa.
2. **Solo si**: hasta cinco condiciones, y se tienen que cumplir todas. Al cambiar una oportunidad solo se mira **lo que
   acaba de cambiar**: «Fase es Ganada» actúa al pasar a ganada, y no cada vez que alguien edita una que ya lo estaba.
3. **Entonces**: dar una tarea a alguien o avisarle. Solo a personas del equipo que ven ventas.

La tarea sale en su Inicio y el aviso en Avisos, y los dos abren la ficha de la que hablan. El historial dice cada vez que
actuó y qué falló.

Las automatizaciones hechas en el servidor también salen, con «Hecha en el servidor». Pueden cambiar cualquier dato o
llamar a otro sistema, así que desde aquí solo se encienden y se apagan, y no se enseñan sus datos; un fallo sí puede nombrar el servidor al que llaman. Se
escriben con la master key: [Automatizaciones](./28-automatizaciones.md).

## Seguir un proceso

Los [procesos (workflows)](./30-workflows.md) se definen en el servidor. Aquí ves cuándo empieza cada uno, sus pasos y
su historial con el motivo de cada fallo. Puedes encenderlo y apagarlo, **reintentar** uno que falló (sigue desde el paso
que falló) y **lanzarlo ahora** si es manual o con horario. Uno que espera a que pase algo no se lanza a mano: le
faltarían los datos.

## Enviar un mensaje a los móviles

1. «Nuevo mensaje»: texto, título si quieres, para quién y cuándo.
2. «Repasar» dice a cuántos móviles les llegaría ahora. Si no hay ninguno, no sigue.
3. «Enviarlo». Sale enseguida y no se puede retirar. Uno programado se puede cancelar hasta su hora.

Va a todos los que tienen la app o a una [audiencia guardada](./32-push.md#audiencias-guardadas), que se crea en el panel
de desarrollo. Pulsar dos veces, o reintentar tras perder la conexión, no lo envía dos veces.

En la lista, «Entregados» son los móviles a los que el servicio de Google o de Apple aceptó entregarlo. No dice si alguien
lo leyó.

## Moderar el blog y el foro

- **Blog**: publicar, retirar (deja de verse y su autor lo conserva), dejarlo para quien paga o borrarlo. El texto es de
  su autor y no se edita aquí.
- **Foro**: cerrar una conversación, fijarla, borrarla con sus respuestas o borrar una respuesta. Se ven también las de
  categorías privadas.
- **Categorías**: crearlas y cambiarlas. Hacer privada una la esconde a quien no es miembro.
- **Acceso de pago**: deja leer a alguien lo que es para quien paga, sin suscripción, para siempre o hasta un día.

## Espacios de trabajo

Los crea tu app. Aquí añades a alguien sin invitarlo, cambias su papel, lo suspendes o lo sacas, y retiras invitaciones.
Un espacio que tiene un administrador activo no se queda sin ninguno: quitar al último es un error, aunque dos personas
lo hagan a la vez.

## Lo que no hace todavía

- **Atención al cliente.** Zenith no tiene tickets, así que no hay pantalla. Un formulario de contacto que acaba en una
  tarea es [Cloud Code](./07-cloud-code.md) de tu app.
- Crear audiencias o enviar solo a un rol: con la master key.
- Avisar a alguien de que se retiró su artículo o se cerró su conversación.
- Borrar una categoría del foro.
- Gestionar los miembros de una categoría privada.
- Invitar por correo a un espacio de trabajo.
- Automatizaciones sobre pedidos o facturas.

## Lo que no he comprobado

- Un envío real a Google o Apple: las pruebas usan un engine-push de mentira.
- Miles de procesos: la lista trae hasta 1000 de una vez.
- Los espacios de trabajo fuera de MongoDB: la lista necesita agregación.

## Relacionado

- [Panel del negocio](./60-panel-del-negocio.md) y [Personas y permisos](./71-personas-y-permisos.md).
- [Automatizaciones](./28-automatizaciones.md), [Workflows](./30-workflows.md) y [Push](./32-push.md) en el servidor.
- [Blog y foro](./69-blog-y-foro.md) y [Trabajo en equipo](./66-trabajo-en-equipo.md) en tu app.
- Las rutas y su control: [Acceso por pieza](../development/11-acceso-por-pieza.md#automatización-mensajes-y-comunidad-del-operador).
- Código: `zenith-dashboard-admin/src/engage/` y `zenith-backend/src/traits/admin/admin-engage.ts`.
