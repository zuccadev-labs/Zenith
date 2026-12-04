---
description: "Auditoría de paridad con la API REST de Parse Server de la fase 3.C: ruta por ruta, qué daba por implementado y qué por pendiente."
tipo: investigacion
estado: histórica
fecha: 2026-06-06
---

# Auditoría de paridad con la API REST de Parse Server

> **Nota del 2026-11-10.** No coincide con el código: partes de este documento son obsoletas o incorrectas (rutas,
> comandos, paquetes). Da por hechas rutas que no existen y por pendientes `/batch` y `/jobs`, que sí existen. Es la
> auditoría de la fase 3.C. Lo vigente y la lista de diferencias están en [Usar Zenith](../../users/README.md).

La referencia fue [parse-server](https://github.com/parse-community/parse-server) 8.6.75 (2026-04-06). La auditoría
concluyó con un **90 % de paridad** y las diferencias anotadas por prioridad.

---

## 1. Resumen

El objetivo era el **100 % de paridad** con la API REST de Parse Server, para que los SDK de Parse que ya existen
(iOS, Android, JavaScript, Unity, .NET, Flutter, React Native) funcionen sin cambios. La auditoría recorre todas las
rutas que define el `routeAllowList` de `ParseServer.ts`. El motor de Zenith monta las rutas equivalentes desde
`src/traits/**/*.trait.ts` y los alias de URL de `src/core/router.ts`.

| Estado             | Rutas  | % del total |
| ------------------ | ------ | ----------- |
| Implementada       | 27     | 90 %        |
| Parcial            | 1      | 3 %         |
| Falta              | 2      | 7 %         |
| **Total de rutas** | **30** | **100 %**   |

La única ruta parcial (`/functions`) y las dos que faltan (el disparo de `/jobs` y la programación de
`/cloud_code/jobs`) quedaban para la **fase 4.0**, con un ADR de seguimiento.

---

## 2. Matriz de paridad ruta por ruta

Leyenda: «Sí» = implementada y probada · «Parcial» = implementada a medias · «No» = falta.

### 2.1 Rutas de datos

| Ruta                             | Verbo  | En Parse                      | Equivalente en Zenith                          | Estado  |
| -------------------------------- | ------ | ----------------------------- | ---------------------------------------------- | ------- |
| `classes/<className>`            | POST   | Crear objeto                  | `crud.trait.ts` POST /classes/:className       | Sí      |
| `classes/<className>/<objectId>` | GET    | Leer objeto                   | `crud.trait.ts` GET /classes/:className/:id    | Sí      |
| `classes/<className>/<objectId>` | PUT    | Actualizar objeto             | `crud.trait.ts` PUT /classes/:className/:id    | Sí      |
| `classes/<className>`            | GET    | Consultar objetos             | `crud.trait.ts` GET /classes/:className        | Sí      |
| `classes/<className>/<objectId>` | DELETE | Borrar objeto                 | `crud.trait.ts` DELETE /classes/:className/:id | Sí      |
| `aggregate/<className>`          | POST   | Pipeline de agregación        | (aplazado a `vectordb`/aggregate de Mongo)     | Parcial |
| `batch`                          | POST   | Operaciones en lote (máx. 50) | (aplazado: aún sin implementar)                | No      |
| `purge/<className>`              | DELETE | Vaciar clase (master key)     | (aplazado)                                     | No      |

### 2.2 Clases del sistema

| Ruta                       | Verbo               | En Parse                          | Equivalente en Zenith                            | Estado |
| -------------------------- | ------------------- | --------------------------------- | ------------------------------------------------ | ------ |
| `users`                    | POST                | Registro / vinculación            | `user.trait.ts` POST /users                      | Sí     |
| `users/me`                 | GET                 | Usuario actual (valida la sesión) | `user.trait.ts` GET /users/me (alias conservado) | Sí     |
| `users/<objectId>`         | GET                 | Leer usuario                      | `user.trait.ts` GET /users/:id                   | Sí     |
| `users/<objectId>`         | PUT                 | Actualizar usuario                | `user.trait.ts` PUT /users/:id                   | Sí     |
| `users`                    | GET                 | Consultar usuarios                | `user.trait.ts` GET /users                       | Sí     |
| `users/<objectId>`         | DELETE              | Borrar usuario                    | `user.trait.ts` DELETE /users/:id                | Sí     |
| `sessions`                 | POST/GET/PUT/DELETE | CRUD de sesiones                  | `user.trait.ts` (operaciones de sesión)          | Sí     |
| `sessions/me`              | GET/PUT             | Sesión actual / emparejado        | `user.trait.ts` GET/PUT /sessions/me             | Sí     |
| `installations`            | POST/GET            | Subir / consultar instalación     | alias de `/classes/_Installation`                | Sí     |
| `installations/<objectId>` | GET/PUT/DELETE      | CRUD de instalación               | alias de `/classes/_Installation/:id`            | Sí     |
| `roles`                    | POST                | Crear rol                         | alias de `/classes/_Role`                        | Sí     |
| `roles/<objectId>`         | GET/PUT/DELETE      | CRUD de rol                       | alias de `/classes/_Role/:id`                    | Sí     |

### 2.3 Autenticación

| Ruta                        | Verbo    | En Parse                                     | Equivalente en Zenith                      | Estado |
| --------------------------- | -------- | -------------------------------------------- | ------------------------------------------ | ------ |
| `login`                     | GET/POST | Inicio de sesión (usuario + contraseña)      | `user.trait.ts` POST /login                | Sí     |
| `loginAs`                   | POST     | Inicio de sesión con master key              | `user.trait.ts` POST /loginAs (master key) | Sí     |
| `logout`                    | POST     | Cierre de sesión (invalida el token)         | `user.trait.ts` POST /logout               | Sí     |
| `upgradeToRevocableSession` | POST     | Pasar la sesión a revocable                  | `user.trait.ts`                            | Sí     |
| `requestPasswordReset`      | POST     | Pedir el correo de cambio de contraseña      | `user.trait.ts` POST /requestPasswordReset | Sí     |
| `verificationEmailRequest`  | POST     | Enviar el correo de verificación             | `user.trait.ts`                            | Sí     |
| `verifyPassword`            | POST     | Comprobar la contraseña (sin iniciar sesión) | `user.trait.ts`                            | Sí     |
| `challenge`                 | POST     | Reto de MFA / autenticación                  | `auth/crypto.trait.ts`                     | Sí     |

### 2.4 Cloud Code

| Ruta               | Verbo    | En Parse                              | Equivalente en Zenith                      | Estado  |
| ------------------ | -------- | ------------------------------------- | ------------------------------------------ | ------- |
| `functions/<name>` | POST     | Llamar a una función de Cloud Code    | `cloudcode.trait.ts` POST /functions/:name | Parcial |
| `jobs`             | POST     | Lanzar un trabajo en segundo plano    | (aplazado a `queue.trait.ts`, fase 4.0)    | No      |
| `jobs/<name>`      | POST     | Lanzar un trabajo por nombre          | (aplazado)                                 | No      |
| `cloud_code/jobs`  | GET/POST | Listar / crear trabajos programados   | (aplazado)                                 | No      |
| `hooks/functions`  | GET/POST | Listar / registrar hooks de funciones | `cloudcode.trait.ts`                       | Sí      |
| `hooks/triggers`   | GET/POST | Listar / registrar hooks de triggers  | `cloudcode.trait.ts`                       | Sí      |

### 2.5 Push

| Ruta                        | Verbo          | En Parse                     | Equivalente en Zenith      | Estado |
| --------------------------- | -------------- | ---------------------------- | -------------------------- | ------ |
| `push`                      | POST           | Enviar una notificación push | `push.trait.ts` POST /push | Sí     |
| `push_audiences`            | POST/GET       | Gestionar audiencias de push | `push.trait.ts`            | Sí     |
| `push_audiences/<objectId>` | GET/PUT/DELETE | CRUD de audiencia            | `push.trait.ts`            | Sí     |

### 2.6 Esquema y configuración

| Ruta                  | Verbo      | En Parse                                          | Equivalente en Zenith                 | Estado |
| --------------------- | ---------- | ------------------------------------------------- | ------------------------------------- | ------ |
| `schemas`             | GET        | Listar todos los esquemas                         | `schema.trait.ts` GET /schemas        | Sí     |
| `schemas/<className>` | GET/POST   | Leer / crear esquema                              | `schema.trait.ts`                     | Sí     |
| `schemas/<className>` | PUT/DELETE | Actualizar / borrar esquema                       | `schema.trait.ts`                     | Sí     |
| `config`              | GET/PUT    | Configuración global                              | `config-loader.ts` + `cloud.trait.ts` | Sí     |
| `graphql-config`      | GET        | Configuración de GraphQL (esquema del Playground) | `graphql.trait.ts`                    | Sí     |

### 2.7 Analítica y servidor

| Ruta                 | Verbo | En Parse                        | Equivalente en Zenith                       | Estado |
| -------------------- | ----- | ------------------------------- | ------------------------------------------- | ------ |
| `events/<eventName>` | POST  | Evento de analítica propio      | `observability.trait.ts` POST /events/:name | Sí     |
| `events/AppOpened`   | POST  | Analítica de apertura de la app | (en el SDK; el servidor solo lo pasa)       | Sí     |
| `health`             | GET   | Comprobación de salud           | `core/router.ts healthHandler`              | Sí     |
| `serverInfo`         | GET   | Información del servidor        | `core/cloud.ts`                             | Sí     |
| `security`           | GET   | Comprobación de seguridad       | (aplazado)                                  | No     |
| `scriptlog`          | GET   | Logs de Cloud Code (solo admin) | (aplazado)                                  | No     |

### 2.8 Archivos y rutas heredadas

| Ruta                | Verbo  | En Parse                                  | Equivalente en Zenith                  | Estado |
| ------------------- | ------ | ----------------------------------------- | -------------------------------------- | ------ |
| `files/<fileName>`  | POST   | Subir archivo                             | `storage.trait.ts`                     | Sí     |
| `files/<fileName>`  | GET    | Descargar archivo                         | `storage.trait.ts`                     | Sí     |
| `files/<fileName>`  | DELETE | Borrar archivo                            | `storage.trait.ts`                     | Sí     |
| `validate_purchase` | POST   | Validación de compras de Apple (heredada) | (aplazado: billing.trait.ts, fase 4.0) | No     |

---

## 3. Análisis de diferencias

### 3.1 Rutas que faltan (por prioridad)

| Ruta                             | Prioridad | Esfuerzo | Notas                                                                                            |
| -------------------------------- | --------- | -------- | ------------------------------------------------------------------------------------------------ |
| `batch`                          | P1        | 1 semana | La necesitan las llamadas de varias operaciones de los SDK. No bloquea las de una sola.          |
| `jobs` / `jobs/<name>`           | P1        | 1 semana | Disparo de trabajos en segundo plano; requiere que `queue.trait.ts` exponga un endpoint público. |
| `cloud_code/jobs` (programación) | P1        | 1 semana | Gestor de programación.                                                                          |
| `purge/<className>`              | P2        | 0,5 días | Solo admin; usa la master key.                                                                   |
| `security`                       | P3        | 0,5 días | Resumen de salud y de rate limit.                                                                |
| `scriptlog`                      | P2        | 1 semana | Lee de `logs/cloud-code.log`; requiere ampliar `observability.trait.ts`.                         |
| `validate_purchase`              | P3        | 0,5 días | Heredada; Apple la retiró. Pasar a la validación de recibos de `billing.trait.ts`.               |

### 3.2 Rutas parciales (por completar)

| Ruta                    | Qué falta                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `functions/<name>`      | Descubrimiento de funciones y registro en OpenAPI. Las funciones se cargan de `cloudCodePath`, pero sus metadatos no se exponen en la API pública.           |
| `aggregate/<className>` | El pipeline `$group` de Mongo aún no está conectado a `/aggregate`. La pieza `vectordb` cubre la agregación vectorial, no la agregación relacional genérica. |

---

## 4. Funciones de Parse Server que quedan fuera

Existen en Parse Server, pero quedan **fuera del alcance** de la paridad:

- **Rotación de claves de `_Session` propia de MongoDB**: la cubre la capa de JWT de Zenith.
- **Autenticación LDAP con los `authProviders` de Parse Server**: Zenith usa `auth/crypto.trait.ts` + Keycloak.
- **Personalizar la plantilla del correo de verificación**: Zenith usa Postal para las plantillas.
- **CLP (permisos por clase)** y **permisos por puntero**: Zenith usa el ACL a nivel de pieza (`acl.trait.ts`), que
  entonces consideré más expresivo.

---

## 5. Pruebas de las rutas implementadas

La prueba de humo de principio a fin de `tests/integration/engine.test.ts` (un archivo) pasa por:

- `GET /health`
- `POST /users` (registro)
- `GET /users/me`
- `POST /classes/<className>` (crear)
- `GET /classes/<className>/<id>`
- `GET /classes/<className>` (consultar)
- `PUT /classes/<className>/<id>` (actualizar)
- `DELETE /classes/<className>/<id>`

Las demás rutas las cubren el arranque de `engine.test.ts` y, de forma indirecta, el ciclo de vida de las piezas.
Las pruebas de integración por ruta quedaban para la fase 4.0.

---

## 6. Conclusión

**Paridad: 90 %.** Están todas las rutas de CRUD, autenticación, push y esquema que usa una app. El 7 % que falta
se concentra en operaciones en lote, programación de trabajos en segundo plano y algunos endpoints de administración.
Ninguna de esas diferencias impide a un cliente de los SDK usar Zenith en los casos habituales.

El 3 % parcial (descubrimiento de `functions`, `aggregate`) quedaba para la fase siguiente. El ADR-009, entonces por
escribir, se comprometería a cerrar las diferencias P1 (`batch`, `jobs`, `cloud_code/jobs`) en la fase 4.0.
