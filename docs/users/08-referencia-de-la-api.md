---
description: "Dónde está la especificación OpenAPI de Zenith, cómo se genera y cómo se lee el acceso de cada ruta."
tipo: referencia
---

# ¿Qué rutas expone un servidor y dónde está su especificación?

Cada servidor sirve su propia especificación en `/openapi.json` y la muestra en `/swagger`. Documenta exactamente
las rutas que ha montado su router, con las piezas que tenga encendidas. La de este sitio es la de un proyecto con
las piezas por defecto: 261 rutas.

## Resumen

| Formato              | Dónde                                                                 |
| -------------------- | --------------------------------------------------------------------- |
| Portal Redoc         | [API (Redoc)](pathname:///reference/index.html)                       |
| OpenAPI 3.1          | [openapi.json](pathname:///reference/openapi.json)                    |
| Colección de Postman | [zenith.postman.json](pathname:///reference/zenith.postman.json)      |
| Markdown por sección | [api/](pathname:///reference/README.md), un archivo por etiqueta (45) |

En un servidor en marcha: `http://localhost:1337/openapi.json` y `http://localhost:1337/swagger`. La de un servidor
en marcha añade además `/functions/<nombre>` y `/jobs/<nombre>` por cada función y job de Cloud Code que tenga
registrados; la que genera `zen generate` no los conoce.

## Generarla

```bash
zen generate docs                     # openapi.json, api/*.md, zenith.postman.json e index.html en ./docs
zen generate openapi --out spec.json  # solo la especificación
zen generate schema [--json]          # los nombres de components.schemas, o el JSON con --json
zen generate sdk                      # interfaces TypeScript en sdk/Typescript/src/types/zenith.generated.ts
```

| Subcomando | Escribe                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs`     | En `--out` (por defecto `./docs`): `openapi.json`, `api/` con un Markdown por etiqueta, la colección de Postman `zenith.postman.json` y el portal Redoc `index.html`. Es el único que genera Postman y Redoc |
| `openapi`  | Solo la especificación: `<--out>/openapi.json`, o `--out` tal cual si acaba en `.json`                                                                                                                       |
| `schema`   | Nada: imprime `components.schemas`                                                                                                                                                                           |
| `sdk`      | `sdk/Typescript/src/types/zenith.generated.ts`, relativo a la carpeta actual, con una interfaz por esquema                                                                                                   |

Opciones: `--out`, `--app-id` (por defecto `ZENITH_APP_ID` o `my_app`), `--title`, `--version` y `--url`, la URL
del servidor que figura en la especificación y en Postman. `--url` toma `ZENITH_SERVER_URL` o, sin ella,
`http://localhost:1337`.

Dentro de un proyecto, `zen generate` lee `features` y `topology` de `zen.config.ts`, así que documenta las rutas
de ese proyecto. Fuera de un proyecto usa las piezas por defecto y lo avisa. No arranca el servidor ni necesita
base de datos: compone los traits y lee sus rutas (`zenith-backend/src/openapi.ts`).

La de este sitio se regenera desde una carpeta sin `zen.config.ts`:

```bash
zen generate docs --out site/static/reference --app-id miapp
```

`tools/docs-coverage.ts` falla si la versionada no coincide con la que genera el motor.

## El acceso de cada ruta

La `security` de cada operación dice quién puede llamarla ([Acceso y API keys](./04-acceso-y-api-keys.md)):

| `security`                                                 | Acceso                                                                            |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `masterKey`                                                | `master`: la master key, desde localhost                                          |
| `sessionToken`, `apiKeyBearer`, `apiKeyHeader`, `jwtRs256` | `user`: una sesión, un token de engine-auth o una API key con el scope de la ruta |
| vacía                                                      | `public`: el router no pide credenciales                                          |

Con las piezas por defecto, de las 261 rutas, 113 son `master`, 127 son `user` y 21 son públicas. Las `master`
lo son a propósito: denegar por defecto y abrir ruta por ruta, cuando el handler comprueba de quién es cada
dato ([ADR-013](../investigations/adr/13-composition-and-access.md)). Qué está abierto y por qué lo demás no, pieza
por pieza, está en [Acceso y API keys](./04-acceso-y-api-keys.md#qué-rutas-están-abiertas-a-usuarios).

Que una ruta sea pública para el router no quiere decir que la pueda usar cualquiera: algunas comprueban el acceso
en su propio manejador. Las dos de WebSocket, `GET /livequery` y `GET /media/:roomId`, son públicas para poder abrir el
socket, y piden la sesión dentro del protocolo; las de instalaciones, el webhook de Stripe y `/iot/mqtt/*` se
autentican por la instalación, la firma o el secreto compartido ([LiveQuery](./13-livequery.md),
[Medios en tiempo real](./11-medios-en-tiempo-real.md)).

| Ruta                                                           | Quién puede                                                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /functions/:functionName`                                | Lo decide cada función: solo master, salvo `requireUser`, roles o `public: true`                                                                       |
| `POST /logout`, `GET /users/me`, `GET /sessions/me`            | Quien envía una sesión                                                                                                                                 |
| `GET /files/:objectId/:filename`                               | Quien tiene una URL firmada válida (`expires` y `sig`)                                                                                                 |
| `POST /files/:filename`                                        | Un usuario con sesión, una API key con `files:write` o la master key; sin credenciales, solo con `files.allowAnonymous` ([Archivos](./03-archivos.md)) |
| `GET /zen/files/:filename/url`, `PUT /zen/files/:filename/acl` | Un usuario o una API key con `files:read` / `files:write`, sobre los archivos que su ACL le deja leer o cambiar ([Archivos](./03-archivos.md))         |

## Ver también

- [Cómo se genera la OpenAPI](../development/03-openapi.md), por dentro.
- [Errores](./09-errores.md).
