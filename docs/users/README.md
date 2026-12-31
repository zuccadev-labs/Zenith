---
description: "Qué es Zenith, en qué se parece y en qué se diferencia de Parse Server, y por dónde empezar."
---

# Usar Zenith

Zenith es un backend para tus apps: guarda objetos, gestiona usuarios y archivos, ejecuta tu código de servidor y
avisa de los cambios en tiempo real. Corre en Deno y habla la API de Parse Server, así que si conoces Parse ya
sabes usarlo.

## Zenith en cinco minutos

- **Tus datos son objetos** de clases, como en Parse: `Todo`, `Project`, `_User`. Los guardas y los consultas con
  `/classes` o con el SDK de cliente.
- **Las clases se definen antes de usarlas.** Un cliente no puede inventarse una clase al guardar.
- **Todo empieza cerrado.** Un objeto sin ACL es de quien lo crea, una función de Cloud Code solo la llama la
  master key hasta que la abres, y la master key solo vale desde la máquina del servidor.
- **Los usuarios viven en engine-auth**, un servidor de identidad aparte. Zenith no guarda contraseñas.
- **El motor se compone de piezas** que enciendes o apagas: CRM, facturación, celdas, webhooks, LiveQuery…
- **`zen`** crea el proyecto, lo arranca en desarrollo y lo compila en un solo binario para producción.

Las diferencias con Parse, una por una, están en [Migrar desde Parse Server](./16-migrar-desde-parse-server.md).

## Por dónde empezar

| Si quieres…                                                      | Lee                                                                                 |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Tener un servidor funcionando en 15 minutos                      | [Primeros pasos](./01-primeros-pasos.mdx)                                           |
| Guardar y buscar datos desde tu app                              | [Objetos](./02-objetos.md) y [Consultas](./03-consultas.md)                         |
| Registrar usuarios y proteger sus datos                          | [Usuarios y sesiones](./04-usuarios-y-sesiones.md) y [Seguridad](./05-seguridad.md) |
| Ejecutar código en el servidor                                   | [Cloud Code](./07-cloud-code.md)                                                    |
| Ver los cambios en tiempo real                                   | [LiveQuery](./08-livequery.md)                                                      |
| Llevarlo a producción                                            | [Producción](./13-produccion.md)                                                    |
| Servir varias apps en un puerto, cada una con su base de datos   | [Varias apps en un servidor](./76-varias-apps.md)                                   |
| Pasar una app de Parse Server a Zenith                           | [Migrar desde Parse Server](./16-migrar-desde-parse-server.md)                      |
| [Panel de desarrollo](./42-panel-de-desarrollo.md)               | ¿Cómo veo y cambio mis datos desde el navegador?                                    |
| [Panel del negocio](./60-panel-del-negocio.md)                   | ¿Cómo doy a mi equipo un panel para llevar el negocio?                              |
| [Clientes y dinero](./64-clientes-y-dinero.md)                   | ¿Cómo llevo mis clientes y lo que pagan desde el panel?                             |
| [Automatización y comunidad](./72-automatizacion-y-comunidad.md) | ¿Cómo automatizo tareas, aviso a mis usuarios y modero la comunidad?                |
| [El servidor en el panel](./73-el-servidor-en-el-panel.md)       | ¿Cómo sé si el servidor funciona, sin entrar en él?                                 |
| [Personas y permisos](./71-personas-y-permisos.md)               | ¿Cómo decido quién puede hacer qué, y veo qué ha hecho cada uno?                    |
| [Ventas y gestión](./61-ventas-y-gestion.md)                     | ¿Cómo llevo las ventas y la gestión desde el panel?                                 |
| [Contenidos en el panel](./62-contenidos.md)                     | ¿Cómo escribo y publico contenido desde el panel?                                   |
| Consultar una ruta o un código de error                          | [Referencia rápida](./17-referencia-rapida.md) y [Errores](./18-errores.md)         |
| Copiar una app entera y restaurarla en otra                      | [Copias y restauración](./48-copias-y-restauracion.md)                              |

## Servidor y cliente

Son dos paquetes distintos: el de servidor crea y ejecuta tu backend; el de cliente habla con uno que ya está en
marcha.

|             | Servidor                                                    | Cliente                              |
| ----------- | ----------------------------------------------------------- | ------------------------------------ |
| Para qué    | Crear y ejecutar tu backend                                 | Que una app hable con tu backend     |
| Paquetes    | `@zuccadev-labs/zenith` y `@zuccadev-labs/zenith-cli` (JSR) | `@zuccadev-labs/zenith-client` (npm) |
| Dónde corre | Deno 2.4 o posterior                                        | Navegador, Node, Deno y React        |

`npm create @zuccadev-labs/zenith` (paquete `@zuccadev-labs/create-zenith`) crea un proyecto desde npm. El único SDK
de cliente completo es el de TypeScript. Para dispositivos IoT hay una biblioteca MQTT para Arduino y ESP32
(`sdk/arduino` del repositorio); las carpetas de los demás lenguajes están vacías: en [Android](./57-android.md),
[iOS](./58-ios.md) y [Flutter](./59-flutter.md) se usa el SDK oficial de Parse.

## Documentos

| Documento                                                          | Pregunta que responde                                                |
| ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| [Primeros pasos](./01-primeros-pasos.mdx)                          | ¿Cómo levanto un servidor y guardo mis primeros datos?               |
| [Objetos](./02-objetos.md)                                         | ¿Cómo creo, leo, cambio y borro objetos?                             |
| [Consultas](./03-consultas.md)                                     | ¿Cómo busco objetos?                                                 |
| [Tipos de tu app](./49-tipos-de-tu-app.md)                         | ¿Cómo tengo los tipos de mis clases en TypeScript?                   |
| [Usuarios y sesiones](./04-usuarios-y-sesiones.md)                 | ¿Cómo se registran e inician sesión los usuarios?                    |
| [Seguridad](./05-seguridad.md)                                     | ¿Quién puede leer, cambiar y llamar a qué?                           |
| [Archivos](./06-archivos.md)                                       | ¿Cómo subo, sirvo y comparto archivos?                               |
| [Cloud Code](./07-cloud-code.md)                                   | ¿Cómo ejecuto mi código en el servidor?                              |
| [LiveQuery](./08-livequery.md)                                     | ¿Cómo recibo los cambios de una clase en tiempo real?                |
| [Webhooks y hooks](./09-webhooks-y-hooks.md)                       | ¿Cómo aviso a otros sistemas o dejo que una URL resuelva Cloud Code? |
| [Piezas](./10-piezas.md)                                           | ¿Qué piezas tiene el motor y cómo se encienden?                      |
| [Celdas](./11-celdas.md)                                           | ¿Dónde guardo el estado que pertenece a una sola cosa?               |
| [Medios en tiempo real](./12-medios-en-tiempo-real.md)             | ¿Qué hay de vídeo, audio y streaming?                                |
| [Producción](./13-produccion.md)                                   | ¿Cómo compilo, despliego y configuro un servidor real?               |
| [Facturación con Stripe](./14-facturacion.md)                      | ¿Cómo cobro con Stripe?                                              |
| [Tienda](./15-tienda.md)                                           | ¿Cómo monto una tienda con el plugin de e-commerce?                  |
| [Migrar desde Parse Server](./16-migrar-desde-parse-server.md)     | ¿Qué funciona igual que en Parse Server y qué cambia?                |
| [Referencia rápida](./17-referencia-rapida.md)                     | ¿Qué rutas tiene un servidor y quién puede llamarlas?                |
| [Las clases del SDK](./80-clases-del-sdk.md)                       | ¿Qué clase del SDK uso para cada cosa?                               |
| [Errores](./18-errores.md)                                         | ¿Qué significa cada código de error?                                 |
| [El comando zen](./19-cli-zen.md)                                  | ¿Qué hace cada comando de `zen`?                                     |
| [Micro-apps](./20-micro-apps.md)                                   | ¿Cómo vendo varias apps a varios clientes desde un solo Zenith?      |
| [Catálogo y equipos](./21-catalogo-y-equipos.md)                   | ¿Cómo publico apps y actualizo los equipos de mis usuarios?          |
| [Cifrado de campos](./22-cifrado-de-campos.md)                     | ¿Cómo guardo cifrados los datos sensibles?                           |
| [Claves de dispositivo](./23-claves-de-dispositivo.md)             | ¿Cómo da acceso una persona a su CLI, su portátil o su móvil?        |
| [Roles y segmentos](./24-roles-y-segmentos.md)                     | ¿Cómo sabe una app qué roles y segmentos tiene su usuario?           |
| [Varias bases de datos](./25-varias-bases-de-datos.md)             | ¿Cómo guardo unas clases en otra base de datos?                      |
| [PostgreSQL](./77-postgresql.md)                                   | ¿Puedo usar PostgreSQL en lugar de MongoDB?                          |
| [Directorio de la empresa (LDAP)](./78-ldap.md)                    | ¿Cómo entran los empleados con su cuenta de la empresa?              |
| [Recuperación ante desastres](./79-recuperacion-ante-desastres.md) | ¿Cómo vuelvo a levantar Zenith si pierdo el servidor?                |
| [Varias apps en un servidor](./76-varias-apps.md)                  | ¿Cómo sirvo varias apps desde un solo servidor?                      |
| [CMS](./26-cms.md)                                                 | ¿Cómo publico contenido con borradores, versiones e idiomas?         |
| [Imágenes](./47-imagenes.md)                                       | ¿Cómo sirvo imágenes a su tamaño?                                    |
| [CDN](./27-cdn.md)                                                 | ¿Cómo pongo mi CDN delante de los archivos?                          |
| [Automatizaciones](./28-automatizaciones.md)                       | ¿Cómo automatizo algo cuando cambian mis datos?                      |
| [Alertas](./74-alertas.md)                                         | ¿Qué hago cuando salta una alerta?                                   |
| [Actualizar y soporte](./75-actualizar-y-soporte.md)               | ¿Cómo actualizo Zenith y qué versiones tienen soporte?               |
| [Rutas para paneles](./43-api-para-paneles.md)                     | ¿Qué rutas usa un panel de administración?                           |
| [Scripts y comandos](./35-scripts-y-comandos.md)                   | ¿Cómo ejecuto un script o un comando en el servidor?                 |
| [Vectores](./29-vectores.md)                                       | ¿Cómo busco por significado y no por palabras?                       |
| [Workflows](./30-workflows.md)                                     | ¿Cómo encadeno pasos y los lanzo a una hora o desde fuera?           |
| [Interruptores de función](./31-interruptores-de-funcion.md)       | ¿Cómo enciendo una función solo para algunos?                        |
| [Canales y presencia](./36-canales-y-presencia.md)                 | ¿Cómo mando mensajes entre clientes y sé quién está conectado?       |
| [Dispositivos y alertas](./38-dispositivos-y-alertas.md)           | ¿Cómo recibo medidas de dispositivos y aviso cuando algo va mal?     |
| [Notificaciones push](./32-push.md)                                | ¿Cómo envío una notificación push?                                   |
| [Series temporales](./37-series-temporales.md)                     | ¿Cómo guardo medidas en el tiempo y las consulto?                    |
| [Eventos y Kafka](./39-eventos-y-kafka.md)                         | ¿Cómo guardo los eventos y los mando a Kafka?                        |
| [gRPC](./40-grpc.md)                                               | ¿Cómo llamo a Zenith por gRPC?                                       |
| [GraphQL](./63-graphql.md)                                         | ¿Cómo uso GraphQL?                                                   |
| [CAPTCHA](./51-captcha.md)                                         | ¿Cómo pido un CAPTCHA para frenar a los bots?                        |
| [SMS](./52-sms.md)                                                 | ¿Cómo envío un SMS?                                                  |
| [Modelos de IA](./41-modelos-de-ia.md)                             | ¿Cómo uso un modelo de IA en mi app?                                 |
| [Agentes](./45-agentes.md)                                         | ¿Cómo creo un agente?                                                |
| [Búsqueda](./44-busqueda.md)                                       | ¿Cómo busco en varias clases a la vez?                               |
| [Sin conexión](./55-sin-conexion.md)                               | ¿Cómo hago que mi app funcione sin conexión?                         |
| [Android](./57-android.md)                                         | ¿Cómo uso Zenith en una app Android?                                 |
| [iOS](./58-ios.md)                                                 | ¿Cómo uso Zenith en una app iOS?                                     |
| [Flutter](./59-flutter.md)                                         | ¿Cómo uso Zenith en una app Flutter?                                 |
| [React Native y Expo](./56-react-native.md)                        | ¿Cómo uso Zenith en React Native o Expo?                             |
| [CRM y ERP](./65-crm-y-erp.md)                                     | ¿Cómo llevo clientes, ventas y pedidos?                              |
| [Trabajo en equipo](./66-trabajo-en-equipo.md)                     | ¿Cómo trabaja un equipo sobre los mismos datos?                      |
| [Objetos propios y CSV](./67-objetos-y-csv.md)                     | ¿Cómo dejo que mis usuarios creen sus propios objetos?               |
| [Correo y calendario](./68-correo-y-calendario.md)                 | ¿Cómo junto el correo y las citas con mis clientes?                  |
| [Blog y foro](./69-blog-y-foro.md)                                 | ¿Cómo monto un blog o un foro?                                       |
| [Cola y caché](./70-cola-y-cache.md)                               | ¿Cómo hago trabajo en segundo plano y aguanto un servicio lento?     |

La referencia completa de cada ruta está en [Referencia de la API](../referencia/README.md). Cada clave de
`zen.config.ts`, en [Configuración](../referencia/00-configuracion.md). Lo que falta o falla,
con su prioridad, está en [Lo que falta](../development/10-lo-que-falta.md). Los documentos que describían un
servicio alojado que no existe están en [el archivo](./archivo/README.md).

La guía para agentes de IA está en [Agentes](../agents/README.md).
