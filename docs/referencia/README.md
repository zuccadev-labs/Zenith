---
title: "Referencia de la API"
description: "Cada ruta de la API de Zenith: acceso, parámetros, cuerpo, respuestas y un ejemplo con curl."
tipo: referencia
sidebar_position: 0
generado: zen generate docs
---

# Referencia de la API

Cada ruta que monta el motor, agrupada por etiqueta. Sale de la especificación OpenAPI con `zen generate docs`; no se edita a mano.
Documenta 448 rutas con todas las piezas: 302 se montan con las piezas por defecto y 146 son de piezas opcionales, marcadas en su página.

## Cómo se llama

Base URL: `http://localhost:1409`. Con `zen dev` las rutas cuelgan de la raíz; en un arranque con varias apps, del `mountPath` de cada una.

| Cabecera                                                  | Cuándo                                                               |
| --------------------------------------------------------- | -------------------------------------------------------------------- |
| `X-Parse-Application-Id` (o `Zen-Application-Id`)         | Siempre: el id de la app (aquí, `miapp`). También vale `?appId=`     |
| `X-Parse-Session-Token` o `Authorization: Bearer <token>` | Rutas de usuario: el token de sesión que devuelve `POST /login`      |
| `X-API-Key` o `Authorization: Bearer <key>`               | Rutas de usuario que admiten API key, con el scope que dice cada una |
| `X-Parse-Master-Key` (o `Zen-Master-Key`)                 | Rutas master. Solo se acepta desde localhost; fuera se rechaza       |
| `Content-Type: application/json`                          | Peticiones con cuerpo JSON                                           |

De ellas, 174 son master, 205 son de usuario y 69 son públicas.

## Errores

Un error llega con un estado HTTP acorde y el cuerpo `{ "code": <número>, "error": "<mensaje>" }`. Los códigos están en [Códigos de error](../users/18-errores.md).

## Descargas

| Archivo                                                          | Qué es                                         |
| ---------------------------------------------------------------- | ---------------------------------------------- |
| [openapi.json](pathname:///reference/openapi.json)               | La especificación OpenAPI 3.1 de estas rutas   |
| [zenith.postman.json](pathname:///reference/zenith.postman.json) | Colección de Postman, una carpeta por etiqueta |

Un servidor en marcha sirve su propia especificación en `/openapi.json` y la muestra en `/swagger`, con las funciones y jobs de Cloud Code que tenga registrados.

## Secciones

| Sección                                                    | Rutas | Qué cubre                                                                                                          |
| ---------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------ |
| [Usuarios y sesiones](./01-usuarios-y-sesiones.md)         | 31    | Registro, inicio y cierre de sesión, la sesión y el usuario actuales.                                              |
| [Recuperación de cuenta](./02-recuperacion-de-cuenta.md)   | 9     | Restablecer la contraseña y verificar el email. Todavía responden 501.                                             |
| [API keys](./03-api-keys.md)                               | 4     | Crear, listar, revocar y rotar las API keys de la app.                                                             |
| [Objetos](./04-objetos.md)                                 | 12    | Crear, leer, actualizar y borrar objetos de cualquier clase, operaciones en lote e instalaciones de dispositivos.  |
| [Esquemas y migraciones](./05-esquemas-y-migraciones.md)   | 8     | Clases, campos y CLP de cada clase; aplicar y revertir migraciones.                                                |
| [Archivos](./06-archivos.md)                               | 4     | Subir, descargar y borrar archivos, y descargarlos con una URL firmada.                                            |
| [Permisos de archivos](./07-permisos-de-archivos.md)       | 2     | Cambiar la ACL de un archivo y crear una URL de descarga firmada.                                                  |
| [Cloud Code](./08-cloud-code.md)                           | 3     | Ejecutar funciones de Cloud Code y encolar jobs.                                                                   |
| [Hooks de Parse Server](./09-hooks-de-parse-server.md)     | 8     | Hooks de funciones y de triggers que llaman a una URL externa, como en Parse Server.                               |
| [Webhooks](./10-webhooks.md)                               | 14    | Endpoints de webhook firmados: alta, pausa, reenvío, rotación del secreto e historial de entregas.                 |
| [LiveQuery](./11-livequery.md)                             | 1     | Suscripciones en tiempo real por WebSocket con el protocolo LiveQuery de Parse.                                    |
| [GraphQL](./12-graphql.md)                                 | 2     | Consultas y mutaciones GraphQL sobre el CRUD, con los permisos de quien llama.                                     |
| [Búsqueda](./13-busqueda.md)                               | 2     | Búsqueda de texto entre clases y sugerencias, sobre lo que quien llama puede leer.                                 |
| [Notificaciones](./14-notificaciones.md)                   | 6     | Notificaciones del usuario: listarlas, marcarlas como leídas y recibirlas por SSE.                                 |
| [Salas de medios](./15-salas-de-medios.md)                 | 1     | Señalización de salas de medios por WebSocket.                                                                     |
| [Especificación](./16-especificacion.md)                   | 2     | La especificación OpenAPI del servidor y su vista Swagger.                                                         |
| [Salud, métricas y logs](./17-salud-metricas-y-logs.md)    | 6     | Sondas de salud y disponibilidad, versión, métricas de Prometheus y el log del motor.                              |
| [Piezas en caliente](./18-piezas-en-caliente.md)           | 2     | Las piezas cargadas y su estado; encenderlas o apagarlas sin reiniciar.                                            |
| [Límite de peticiones](./19-limite-de-peticiones.md)       | 2     | Consultar y reiniciar el contador de peticiones de una clave.                                                      |
| [CDN](./20-cdn.md)                                         | 3     | Archivos públicos detrás de la CDN del cliente y su purga (pieza cdn).                                             |
| [Caché](./21-cache.md)                                     | 2     | Leer e invalidar valores de la caché.                                                                              |
| [Cola de jobs](./22-cola-de-jobs.md)                       | 3     | Encolar jobs, listarlos por estado y reintentar los fallidos.                                                      |
| [Celdas](./23-celdas.md)                                   | 4     | El proveedor de celdas, las celdas de una clase, su hibernación y las llamadas a sus métodos.                      |
| [Criptografía](./24-criptografia.md)                       | 2     | Hash de contraseñas con Argon2id y firmas HMAC.                                                                    |
| [Ejecución de scripts](./25-ejecucion-de-scripts.md)       | 2     | Ejecutar un script en un sandbox y ver las ejecuciones activas.                                                    |
| [Shell](./26-shell.md)                                     | 2     | Ejecutar comandos de una lista permitida y consultar el historial.                                                 |
| [CRM](./27-crm.md)                                         | 18    | Contactos, leads, deals y el resumen del pipeline.                                                                 |
| [ERP](./28-erp.md)                                         | 17    | Productos, stock, pedidos, facturas y empleados.                                                                   |
| [Colaboración](./29-colaboracion.md)                       | 15    | Notas, tareas, comentarios y adjuntos vinculados a cualquier registro.                                             |
| [Workspaces](./30-workspaces.md)                           | 6     | Miembros e invitaciones de un workspace.                                                                           |
| [Vistas](./31-vistas.md)                                   | 5     | Vistas guardadas con sus filtros, su orden y sus campos.                                                           |
| [Línea de tiempo](./32-linea-de-tiempo.md)                 | 1     | La actividad de un registro: notas, tareas, comentarios, adjuntos y actividades.                                   |
| [Objetos personalizados](./33-objetos-personalizados.md)   | 9     | Objetos y campos personalizados, sin escribir código.                                                              |
| [Blog](./34-blog.md)                                       | 9     | Posts, votos y acceso premium.                                                                                     |
| [CMS](./35-cms.md)                                         | 21    | Tipos de contenido, borradores, publicación, versiones y la lectura pública del contenido.                         |
| [Foro](./36-foro.md)                                       | 15    | Categorías, miembros, hilos y respuestas.                                                                          |
| [Favoritos](./37-favoritos.md)                             | 3     | Los favoritos del usuario y su orden.                                                                              |
| [Etiquetas](./38-etiquetas.md)                             | 8     | Etiquetas personales o de un workspace y su asignación a registros.                                                |
| [CSV](./39-csv.md)                                         | 3     | Importar y exportar registros en CSV.                                                                              |
| [Email](./40-email.md)                                     | 11    | Canales IMAP/SMTP, hilos, mensajes y envío.                                                                        |
| [Calendario](./41-calendario.md)                           | 15    | Canales de calendario, eventos, huecos y reservas, conflictos y feeds iCal.                                        |
| [Automatizaciones](./42-automatizaciones.md)               | 9     | Reglas IF-THEN, sus acciones, sus pruebas y su historial.                                                          |
| [Plugins](./43-plugins.md)                                 | 8     | Catálogo, instalación, configuración y estado de los plugins.                                                      |
| [Agentes ADK](./44-agentes-adk.md)                         | 6     | Agentes de IA disponibles, sus ejecuciones y sus sesiones de conversación.                                         |
| [Orquestador de agentes](./45-orquestador-de-agentes.md)   | 3     | Registrar agentes y lanzar ejecuciones.                                                                            |
| [IA](./46-ia.md)                                           | 2     | Completions de chat y generación aumentada con recuperación (RAG).                                                 |
| [Facturación con Stripe](./47-facturacion-con-stripe.md)   | 3     | Clientes, suscripciones y el webhook de Stripe.                                                                    |
| [Segmentos y RGPD](./48-segmentos-y-rgpd.md)               | 4     | Segmentos de usuarios, exportación de los datos de un usuario y derecho al olvido.                                 |
| [Cumplimiento](./49-cumplimiento.md)                       | 2     | Registro de auditoría y campos con datos personales.                                                               |
| [Claves E2EE](./50-claves-e2ee.md)                         | 3     | Claves públicas por dispositivo para el cifrado de extremo a extremo.                                              |
| [Salas SFrame](./51-salas-sframe.md)                       | 3     | Salas con cifrado SFrame: crearlas, unirse y rotar sus claves.                                                     |
| [WebAssembly](./52-webassembly.md)                         | 2     | Desplegar módulos WASM e invocar sus funciones.                                                                    |
| [Eventos](./53-eventos.md)                                 | 2     | Emitir eventos de dominio y reproducir el registro de eventos.                                                     |
| [IoT](./54-iot.md)                                         | 6     | Dispositivos, tokens MQTT, autenticación y autorización para EMQX, y telemetría.                                   |
| [Push](./55-push.md)                                       | 1     | Enviar notificaciones push.                                                                                        |
| [Clientes](./56-clientes.md)                               | 20    | Los clientes de un Zenith compartido, sus miembros, su OAuth y las API keys que administran ellos mismos.          |
| [Licencias](./57-licencias.md)                             | 8     | Las micro-apps declaradas, las licencias de cada cliente y las que ve un cliente.                                  |
| [Consumo](./58-consumo.md)                                 | 2     | El consumo de un mes por cliente, micro-app, credencial y operación, y el CSV para facturar.                       |
| [MCP](./59-mcp.md)                                         | 5     | El servidor MCP: funciones de Cloud Code como herramientas para agentes, y los metadatos OAuth de cada cliente.    |
| [Series temporales](./60-series-temporales.md)             | 3     | Escribir y consultar puntos, y la API de datasource de Grafana.                                                    |
| [Base vectorial](./61-base-vectorial.md)                   | 3     | Colecciones vectoriales: crearlas, insertar vectores y buscar.                                                     |
| [Web3](./62-web3.md)                                       | 4     | Sign-In With Ethereum, verificación de firmas y saldo de una dirección.                                            |
| [Workflows](./63-workflows.md)                             | 2     | Definir workflows y lanzarlos a mano.                                                                              |
| [Configuración de la app](./64-configuracion-de-la-app.md) | 3     | Los parámetros de la app (Parse Config), los que solo ve la master key, y la versión y funciones del servidor.     |
| [Administración](./65-administracion.md)                   | 36    | Clientes, licencias, consumo y usuarios para quien tiene el rol de administrador (pieza admin), sin la master key. |
| [Cifrado de campos](./66-cifrado-de-campos.md)             | 8     | Estado, migración de un campo a cifrado, rotación y reenvoltura de las claves de datos. Solo la master key.        |
| [Device Authorization](./67-device-authorization.md)       | 7     | Rutas de Device Authorization.                                                                                     |

## Piezas opcionales

Sus rutas no se montan con las piezas por defecto. Se encienden en `zen.config.ts`, con `features.<clave>: true`.

| Clave             | Rutas | Secciones                                                                |
| ----------------- | ----- | ------------------------------------------------------------------------ |
| `admin`           | 36    | [Administración](./65-administracion.md)                                 |
| `agents`          | 3     | [Orquestador de agentes](./45-orquestador-de-agentes.md)                 |
| `ai`              | 2     | [IA](./46-ia.md)                                                         |
| `cdn`             | 3     | [CDN](./20-cdn.md)                                                       |
| `cms`             | 21    | [CMS](./35-cms.md)                                                       |
| `compliance`      | 2     | [Cumplimiento](./49-cumplimiento.md)                                     |
| `e2ee_media`      | 6     | [Claves E2EE](./50-claves-e2ee.md), [Salas SFrame](./51-salas-sframe.md) |
| `edge`            | 2     | [WebAssembly](./52-webassembly.md)                                       |
| `events`          | 2     | [Eventos](./53-eventos.md)                                               |
| `fieldEncryption` | 8     | [Cifrado de campos](./66-cifrado-de-campos.md)                           |
| `gdpr`            | 4     | [Segmentos y RGPD](./48-segmentos-y-rgpd.md)                             |
| `iot`             | 6     | [IoT](./54-iot.md)                                                       |
| `licenses`        | 8     | [Licencias](./57-licencias.md)                                           |
| `mcp`             | 5     | [MCP](./59-mcp.md)                                                       |
| `metering`        | 2     | [Consumo](./58-consumo.md)                                               |
| `multiTenant`     | 20    | [Clientes](./56-clientes.md)                                             |
| `push`            | 1     | [Push](./55-push.md)                                                     |
| `saas`            | 3     | [Facturación con Stripe](./47-facturacion-con-stripe.md)                 |
| `timeseries`      | 3     | [Series temporales](./60-series-temporales.md)                           |
| `vectordb`        | 3     | [Base vectorial](./61-base-vectorial.md)                                 |
| `web3`            | 4     | [Web3](./62-web3.md)                                                     |
| `workflow`        | 2     | [Workflows](./63-workflows.md)                                           |
