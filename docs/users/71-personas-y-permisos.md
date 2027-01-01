---
description: "Ver quién tiene cuenta, decidir con casillas qué puede hacer cada rol, cerrar las sesiones de otra persona y consultar qué ha hecho el equipo, con su firma comprobada."
tipo: guia
---

# ¿Cómo decido quién puede hacer qué, y veo qué ha hecho cada uno?

En el [panel del negocio](./60-panel-del-negocio.md), en **Personas y seguridad**: Personas, Roles y Registro de
actividad.

## Qué hace falta

| Pantalla              | Pieza que hay que encender | Para verla   | Para cambiar algo                                                                       |
| --------------------- | -------------------------- | ------------ | --------------------------------------------------------------------------------------- |
| Personas              | Ninguna                    | `users:read` | `users:manage` (cerrar sesiones) y `accounts:manage` (crear, bloquear y borrar cuentas) |
| Roles                 | Ninguna                    | `roles:read` | `roles:manage`                                                                          |
| Registro de actividad | `compliance`               | `audit:read` | No se cambia ni se borra desde aquí                                                     |

`superadmin` y `admin` los tienen todos. `viewer` ve personas y roles, y no el registro: enseña desde qué dirección
trabaja cada uno, así que `audit:read` se da por su nombre y `*:read` no lo incluye. Zenith no cambia los roles que ya
existen: **si tu rol `admin` es de una versión anterior, añádele `audit:read` y `accounts:manage`** (lo hace un `superadmin`, porque nadie da lo
que no tiene).

Para el registro, pon además una clave fija en el servidor, la misma en todas las réplicas:

```bash title=".env"
AUDIT_SIGNING_KEY=…   # openssl rand -hex 32
```

## Dar acceso a alguien

1. La persona se registra en tu app, o [le creas tú la cuenta](#crear-bloquear-o-borrar-una-cuenta).
2. En **Personas**, búscala por su nombre o su correo y abre su ficha.
3. Pulsa «Dar un rol». Vale desde lo siguiente que haga.

Para quitárselo, «Quitar el rol» en el mismo sitio. Su cuenta y sus datos se quedan.

## Hacer un rol a medida

En **Roles**, «Nuevo rol». Empieza sin permisos; marca lo que permite y guarda. Afecta a todos los que ya lo tienen.

- **Todo en esta área** incluye lo que se le añada después. Al marcarla ocupa el lugar de las casillas de debajo.
- **Verlo todo** da la lectura de todas las áreas, menos los empleados con sus salarios y el registro.
- Una casilla que no puedes marcar es algo que tú no puedes hacer.
- Un rol que declara tu Cloud Code sale con la descripción que le diste
  ([Permisos propios](./05-seguridad.md#roles-y-permisos)).

Los roles que vienen con Zenith se cambian, y no se borran. El de acceso total (`superadmin`) no se toca desde aquí: lo
da quien lleva el servidor, con la master key.

### Lo que Zenith no deja hacer

Lo comprueba el servidor en cada petición, venga o no del panel:

- **Dar lo que no tienes**, a otro o a ti. Cuenta también lo que un rol toma de otros: si el rol A está en la lista
  `roles` del rol B, la gente de A tiene lo de B, y hace falta tener las dos cosas para gestionar A.
- **Quedarse sin nadie que gestione los roles.** Quitar el rol a la última persona, desmarcar ese permiso o borrar el rol
  es un 409. Una cuenta que ya no existe no cuenta.

Un rol puede no tener permisos de Zenith y abrir datos por las ACL de tu app (`role:nombre`). Eso Zenith no lo compara:
quien tiene `roles:manage` puede darlo.

## Crear, bloquear o borrar una cuenta

Con `accounts:manage`, en **Personas**.

- **Añadir una persona**: escribe su correo. Recibe un enlace para elegir su contraseña, que vale una vez y una semana como
  mucho; ni tú ves la contraseña ni el enlace. Sirve también con el registro cerrado. Si el correo no le llega, su ficha
  tiene «Mandar el correo otra vez». Hacen falta los correos de cuenta
  ([Usuarios y sesiones](./04-usuarios-y-sesiones.md)).
- **Bloquear la cuenta**: sale de todos sus dispositivos y no puede entrar de ninguna forma. Sus datos se quedan. Las claves
  que tenían sus dispositivos se revocan para siempre; al volver a abrir la cuenta, los autoriza otra vez.
- **Borrar la cuenta**: se van la cuenta, su `_User`, sus sesiones, sus instalaciones y su sitio en cada cliente. Lo que hizo
  en la app se queda, salvo lo que borre tu trigger de `_User`. No se puede deshacer, y el panel pide escribir su nombre.

Nadie bloquea ni borra la suya desde aquí, ni la de quien puede hacer más. Ten en cuenta:

- Quien entra con el directorio de la empresa o con Google tendrá una cuenta nueva si vuelve a entrar después de borrarlo.
  Para que no entre, bloquéalo.
- Si era la única persona al frente de un cliente, ese cliente se queda sin dueño: dale antes ese papel a otra.
- Un token de acceso de engine-auth que ya tenga otro programa, como un cliente MCP, vale hasta que caduca (15 minutos por
  defecto).

## Cerrar las sesiones de otra persona

Su ficha dice dónde tiene abierta la cuenta: el navegador y el sistema, cómo entró y cuándo estuvo activa. Puedes cerrar
una o todas. Úsalo si perdió el móvil o crees que hay alguien más en su cuenta.

Solo si puedes todo lo que puede esa persona: nadie cierra las sesiones de quien tiene más permisos (un 403, como al dar
roles). `viewer` lo ve todo y `admin` no, así que las de un `viewer` las cierra un `superadmin`. Cada uno cierra siempre
las suyas en Mi cuenta.

Zenith solo guarda esas dos palabras del dispositivo, y las dice el propio navegador: sirven para reconocerlo, no como
prueba.

## El registro de actividad

Apunta **lo que el equipo cambia por `/admin`** (clientes, licencias, planes, suscripciones, ventas, gestión, comunidad,
automatizaciones, mensajes, roles, sesiones y cuentas) y lo que se le deniega: quién, qué, sobre qué, cuándo, desde qué dirección y cómo acabó. Se filtra por persona,
por área, por resultado y por fechas.

No apunta:

- lo que se mira ni los valores que cambian (los del ERP, sí, en `ERP_Audit`);
- el contenido (`/zen/cms`), que tiene sus versiones;
- lo hecho con la master key o desde el panel de desarrollo;
- los intentos de quien no tiene ningún rol, que quedan solo en el log del servidor.

Cada línea lleva una firma, que se comprueba al leerla:

| Firma                 | Qué quiere decir                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| Comprobada            | Está como se escribió                                                                           |
| No coincide           | Alguien la cambió en la base de datos, o `AUDIT_SIGNING_KEY` es otra                            |
| No se puede comprobar | El servidor no tiene `AUDIT_SIGNING_KEY` y la firmó otro proceso, o el mismo antes de reiniciar |

Con MongoDB o FerretDB, cada línea lleva además un número. Si alguien borra una, queda el hueco y el panel avisa de cuántas
faltan. [Cuáles son](./70-cola-y-cache.md#comprobar-que-no-falta-nada) lo dice el servidor. Quien puede escribir en tu base de
datos todavía puede cambiarla entera por una copia antigua; si eso te preocupa, manda también el log del servidor
(`event.dataset: zenith.admin`) a otro sitio.

## Lo que no hace todavía

- Cambiar el correo o la contraseña de otra persona: la contraseña la cambia ella con «he olvidado mi contraseña».
- Descargar el registro, o decir aquí cuánto se guarda: crece sin límite salvo que pongas `compliance.retentionDays` en
  `zen.config.ts` ([cómo](./70-cola-y-cache.md)).
- Cambiar de qué otros roles toma permisos un rol: se hace en el panel de desarrollo.

## Lo que no he comprobado

- El registro con millones de líneas. Tiene índices por fecha, por persona y por área.
- El registro en ScyllaDB o SurrealDB: se ha probado con MongoDB y FerretDB. Allí las líneas no llevan número.
- Dos personas que borran, en el mismo instante, los dos últimos roles que gestionan los roles. Si pasara, la master key
  vuelve a dar `superadmin`.

## Relacionado

- [Panel del negocio](./60-panel-del-negocio.md).
- [Seguridad](./05-seguridad.md#roles-y-permisos): permisos y roles en la API.
- [Usuarios y sesiones](./04-usuarios-y-sesiones.md).
- [El registro de auditoría desde tu código](./70-cola-y-cache.md#el-registro-de-auditoría).
- Código: `zenith-dashboard-admin/src/team/`, `zenith-backend/src/traits/auth/account-admin.ts` y `zenith-backend/src/traits/admin/admin-people.ts`.
