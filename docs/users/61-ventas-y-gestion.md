---
description: "Oportunidades, contactos, empresas, pedidos, facturas con numeración correlativa, cobros, devoluciones, productos, proveedores y empleados en el panel del negocio: quién los ve y qué hace cada paso."
tipo: guia
---

# ¿Cómo llevo las ventas y la gestión desde el panel?

En el [panel del negocio](./60-panel-del-negocio.md), con las listas de **Ventas** y de **Gestión**. Son los datos de tu
negocio, los del [CRM y el ERP](./20-micro-apps.md) de Zenith: los ve tu equipo según su rol, y tus clientes no.

## Qué hace falta

Las piezas `admin`, `crm` y `erp` encendidas. Si una está apagada, sus listas no salen. Después, los permisos del rol:

| Permiso            | Qué da                                                               |
| ------------------ | -------------------------------------------------------------------- |
| `crm:read`         | Ver oportunidades, interesados, contactos, empresas y actividad      |
| `crm:manage`       | Además, crearlos, cambiarlos, borrarlos y decidir quién los gestiona |
| `erp:read`         | Ver pedidos, facturas, productos y proveedores                       |
| `erp:manage`       | Además, crearlos, cambiarlos, mover existencias, cobrar y numerar    |
| `employees:read`   | Ver los empleados, con su salario                                    |
| `employees:manage` | Además, darlos de alta y cambiarlos                                  |

Los dos de empleados hay que darlos por su nombre o con `employees:*`: un patrón como `*:read` no los incluye.

Cada persona ve los datos de **todo el equipo**, no solo los suyos. «Gestionado por» dice de quién es cada uno, y esa
persona lo ve también en tu app con su cuenta.

## Las listas

Se busca por lo que se escribe, también por el nombre de la empresa o del contacto enlazado. Se filtra, se ordena al
pulsar una columna y va de 25 en 25. Al abrir una fila salen sus datos, lo que se puede hacer con ella y lo que tiene
relacionado.

### Ventas

- **Oportunidades**: en tablero, una columna por etapa con lo que suma en cada moneda, o en lista. Una tarjeta cambia
  de etapa al arrastrarla, y también con el teclado. Cada columna enseña las 50 últimas; el resto está en la lista.
- **Interesados**: quien ha mostrado interés. «Convertir en oportunidad» cierra el interesado como ganado y crea la
  oportunidad con su contacto y su importe.
- **Contactos** y **Empresas**: con su historial de llamadas, reuniones, tareas y notas, que se apuntan ahí mismo.
- **Actividad**: todo lo apuntado, y lo que queda pendiente.

### Gestión

- **Productos**: las existencias se cambian con «Cambiar existencias», que pide el motivo. Salen marcados los que
  están en su mínimo o por debajo, y «Mostrar: solo pocas existencias» deja solo esos. Un producto sin mínimo no
  avisa nunca.
- **Pedidos**: de venta a una empresa o de compra a un proveedor.
- **Facturas**: desde cero o desde un pedido de venta aprobado.
- **Proveedores** y **Empleados**.
- **Numeración**: las series de facturas y pedidos, para quien tenga `erp:manage`.

| Paso                          | Qué pasa                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| Pedido: aprobar               | Deja de poder editarse; se puede devolver a borrador                                           |
| Pedido: completar la venta    | Salen las unidades de las existencias. Si no hay bastantes, no se completa                     |
| Pedido: recibir la compra     | Entran las unidades                                                                            |
| Factura: marcar como enviada  | Recibe su número y deja de poder editarse. **El panel no la envía**: hazlo por tu medio        |
| Factura: registrar un cobro   | Entero o una parte. Al completar el total queda cobrada                                        |
| Factura: registrar devolución | Hasta lo cobrado, con su motivo. Preguntas si el cliente vuelve a deber ese importe o no       |
| Pedido o factura: cancelar    | Se queda en la lista como cancelado y no se reabre. Con algo cobrado, antes hay que devolverlo |

Una factura del panel es un registro para tu gestión: comprueba si en tu país necesitas además un programa de
facturación homologado.

## Cobros y devoluciones

Una factura enviada enseña su total, lo cobrado, lo devuelto y lo pendiente. Cada cobro y cada devolución queda en su
lista con la fecha, la forma de pago, la referencia y quién lo apuntó. No se editan ni se borran: un cobro mal apuntado
se corrige con una devolución.

Dos personas pueden cobrar la misma factura a la vez: la segunda recibe un aviso si ya no queda tanto pendiente. Nunca
se cobra más que el total ni se devuelve más que lo cobrado.

El panel apunta el dinero; no lo mueve. La devolución en la tarjeta o en el banco la haces tú.

## Numeración de facturas y pedidos

En **Numeración** hay tres clases de documento: facturas, pedidos de venta y pedidos de compra. Cada una tiene al menos
una serie, con su prefijo, su primer número y sus cifras: `2027-` desde el 1 con 5 cifras da `2027-00001`,
`2027-00002`… La serie marcada como habitual es la que se propone.

- **La factura recibe su número al enviarla**, no en el borrador. Si el número se diera al crearla, cancelar un borrador
  dejaría un hueco en la serie, y una serie con huecos hay que explicarla. Una factura enviada ya no se borra: cancelada,
  conserva su número.
- **El pedido lo recibe al crearlo**, porque un pedido no se borra nunca.
- Los números son seguidos, sin huecos ni repetidos, también con varias copias del servidor a la vez. Pertenecen al
  proyecto entero.
- El prefijo, el primer número y las cifras se pueden cambiar mientras la serie no se haya usado. Después, crea otra:
  por ejemplo, una por año. Si vienes de otro programa, empieza por el número siguiente al último que usaste.
- El prefijo no puede acabar en cifra: `2027` y el 1 se leerían como `202700001`.
- Lo que ya tenía número lo conserva.

Hace falta MongoDB, que es donde Zenith puede impedir que dos documentos tengan el mismo número. Con otra base, el
número sigue saliendo de la fecha y no es correlativo, y la página lo dice.

Que sean correlativos no significa que cumplan la ley de facturación de tu país: compruébalo con quien lleve tus
cuentas.

## Archivos CSV

En «Más acciones»:

- **Descargar**: todas las filas de la búsqueda y los filtros puestos, no solo la página.
- **Importar**: contactos, empresas, oportunidades, productos, proveedores y empleados. La primera fila lleva los
  nombres de las columnas, en español o en inglés. Antes de empezar ves cuántas filas están listas y qué le pasa a cada
  una de las otras. Hasta 2000 por archivo. Cada fila crea un registro nuevo; no actualiza los que ya hay.

Los enlaces a otros registros (la empresa de un contacto, por ejemplo) salen en el archivo con su nombre, pero al
importar no se usan: dos empresas pueden llamarse igual.

## Qué queda registrado

Cada cambio deja una línea en el registro del servidor con quién, qué y sobre qué, y los de gestión además un registro
en `ERP_Audit`, sin el valor del salario. Se consultan desde el [panel de desarrollo](./42-panel-de-desarrollo.md).

## Lo que no hace todavía

- Almacenes: cada producto tiene unas existencias, no unas por almacén. Zenith tiene las clases `Warehouse` e
  `Inventory`, pero los pedidos no dicen de qué almacén salen y sus movimientos no las tocan. Faltan el almacén en cada
  línea de pedido, las existencias por producto y almacén, los traspasos entre dos y llevar lo que ya hay a un primer
  almacén.
- Facturas rectificativas e impuestos por país.
- Enviar una factura o sacarla en PDF.
- Un CRM para cada uno de tus clientes: este es el tuyo.

## Lo que no he comprobado

- Más de 100 000 registros. Con 100 000, el tablero de oportunidades, la lista de tareas y el filtro de pocas
  existencias responden en menos de 100 ms en un equipo de desarrollo.
- Cuántos documentos por segundo aguanta una serie: los de una misma serie van de uno en uno.
- Importar 2000 filas de una vez con el límite de peticiones de un servidor en producción: si Zenith pide esperar, el
  panel espera y sigue.
- Lectores de pantalla y navegadores distintos de Chrome.

## Relacionado

- [Panel del negocio](./60-panel-del-negocio.md): instalarlo y dar acceso.
- [Seguridad](./05-seguridad.md): roles y permisos.
- [Acceso de cada pieza](../development/11-acceso-por-pieza.md): qué rutas abre cada permiso.
