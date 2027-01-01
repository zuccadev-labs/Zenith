---
description: "Cómo sale la especificación OpenAPI de la misma lista de rutas que monta el router, y cómo se comprueba."
tipo: explicacion
---

# ¿Cómo se genera la especificación de la API?

De la misma lista de rutas que monta el router, así que la especificación no puede documentar una ruta que no
existe ni callar una que sí. Una versión anterior de este documento afirmaba que el servidor y el generador ya
compartían la fuente; no era cierto, y el generador perdía entre el 26 % y el 38 % de las rutas. Lo corregí el
2026-11-10.

## Una sola lista de rutas

`zenith-backend/src/core/route-collection.ts` decide qué rutas sirve el motor:

- **Rutas de los traits:** cada trait expone las suyas bajo una capacidad cuya clave contiene
  `routes`. Vale cualquier forma: `crud-routes`, `user_routes`, `routes`…
- **Rutas fuera de los traits:** `GET /health` (`HEALTH_ROUTE`) y `/zen/api-keys`
  (`apiKeyRouteSpecs()` en `security/api-keys/routes.ts`, que sale de la misma función que crea los handlers).

Esa lista la usan tanto el router (`buildDynamicRouter`) como el generador
(`generateOpenApiFromState`). La prueba `tests/unit/openapi-parity.test.ts` compara lo que monta el
router con lo que documenta la spec: 372 rutas con las piezas por defecto y 717 rutas con todas las piezas.
Falla si sobra o falta una ruta, o si la seguridad documentada no coincide con la exigida.

## Seguridad documentada = seguridad aplicada

Cada operación toma su `security` del `access` de la ruta, igual que la aplica el pipeline ([ADR-013](../investigations/adr/13-composition-and-access.md)):

| `access`                | `security` en la spec                                                                                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public`                | `[]`                                                                                                                                                                                                                 |
| `user`                  | sesión (`sessionToken`, `jwtRs256`); API key (`apiKeyBearer`, `apiKeyHeader`) solo si la ruta declara `scope`, que aparece en la lista del esquema. Si es `per-operation`, lo explica la extensión `x-api-key-scope` |
| `master` o sin declarar | `masterKey` (solo se acepta desde localhost)                                                                                                                                                                         |

Una ruta puede sobrescribirla con `_openapi.security`.

## El cuerpo de cada ruta

Toda ruta POST, PUT o PATCH dice qué lee, con una entrada en `describeBodies` (`src/core/openapi-body.ts`) junto a la
lista de rutas de su trait:

```ts
describeBodies(thing_routes, {
  "POST /zen/things": ruled(THING_RULES, ["title"]), // the rules pickFields checks in the handler
  "PUT /zen/things/:objectId": ruled(THING_RULES),
  "POST /zen/things/:objectId/share": object({ userId: "string! Con quién", role: oneOf(ROLES) }),
  "POST /zen/things/:objectId/archive": null, // reads no body
});
```

- **`ruled(reglas, obligatorios)`:** para una ruta que comprueba su cuerpo con `pickFields`. El esquema sale de las
  mismas reglas, así que el documento y la comprobación no se separan.
- **`object(campos)`:** para las demás. Un campo es su tipo, con `!` si es obligatorio y su descripción después de un
  espacio, o un JSON Schema.
- **`free(descripción)`:** un objeto cuyos campos elige quien llama, como los parámetros de una función.
- **`null`:** no lee cuerpo. La spec lo dice con `x-zenith-no-body`, para no confundirlo con un cuerpo sin describir.
- **`_openapi.sameAs`:** `"POST /tenants"` en una ruta que ejecuta otra, como las de `/admin`: hereda su cuerpo.

`describeBodies` falla al arrancar si nombra una ruta que no existe, y `tests/unit/openapi-body.test.ts` falla si una
ruta que escribe no dice qué lee, con todas las piezas del catálogo encendidas.

## Lo que responde cada ruta

`describeAnswers`, en el mismo archivo, dice lo que responde una ruta cuando funciona:

```ts
const thing = stored(THING_SCHEMAS.Thing); // the fields the class declares
describeAnswers(thing_routes, {
  "GET /zen/things": results(thing), // 200: { results: [...] }
  "POST /zen/things": { 201: thing },
  "DELETE /zen/things/:objectId": null, // 204
  "GET /zen/things/:objectId/file": content("text/csv"),
});
```

- **Solo un esquema:** es el del 200. Con otro estado, o con varios, `{ 201: …, 202: … }`.
- **`stored(campos)`:** un objeto de una clase del motor: sus campos, que pueden faltar o ser `null`, y `objectId`,
  `createdAt`, `updatedAt` y `ACL`.
- **`empty`:** `{}`, como responde Parse a un borrado.
- **`?`:** un campo que puede ser `null`: `"string?"`. Con `!`, el campo está siempre.
- **`mapOf(valor)`:** un objeto cuyas claves pone el dato, todas con el mismo valor.
- **`refused`:** el error de una ruta que está solo para decir que no: `{ 405: refused }`.

Los errores los pone el generador, iguales en todas; el que tenga otro cuerpo se declara con su estado. La misma prueba
falla si una ruta no describe lo que responde cuando funciona. Las que no tienen cuerpo que describir (un WebSocket, una
subida que contesta en cabeceras, una ruta que siempre rechaza) están en su lista `NO_ANSWER`, cada una con su razón.

Que lo descrito sea verdad lo comprueba `tests/integration/openapi-answers-mongo.test.ts`: arranca un motor sobre
MongoDB, llama a más de cien rutas y compara cada respuesta con el documento de ese mismo motor. Falla con un campo que
falta, uno de otro tipo o uno que el documento no nombra. Si añades una ruta, llámala también ahí.

## Dónde se genera

| Qué                         | Cómo                                                                       | Contenido                                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Servidor en marcha          | `GET /openapi.json` y `GET /swagger` (públicas, salvo `apiDocs: "master"`) | Las rutas montadas, más `POST /functions/<fn>` y `POST /jobs/<job>` por cada función y job registrados en `cloud/`                   |
| Un proyecto, sin arrancarlo | `zen generate openapi` (o `docs`)                                          | Compone los traits que eligen `features` y `topology` de `zen.config.ts`, sin base de datos. Termina con error si la spec sale vacía |
| Desde código                | `generateProjectOpenApi(config)` de `@zuccadev-labs/zenith/openapi`        | Lo mismo que `zen generate openapi`                                                                                                  |
| La referencia publicada     | `zen generate docs` con las opciones de la sección siguiente               | La [referencia de la API](../referencia/README.md), `site/static/reference/openapi.json` y la colección de Postman                   |

`zenith-backend/swagger.json` y el script que lo escribía (`scripts/generate-openapi.ts`) ya no existen: lo
regeneraba alguien a mano, nada lo leía (ni el Dockerfile, ni la CI, ni la documentación) y se había quedado
atrás, con rutas `/roles` que ya no se montan. Lo quité en vez de añadirlo a las comprobaciones porque
`site/static/reference/openapi.json` ya es la spec canónica y sí se comprueba; dos copias de lo mismo solo
sirven para que una se quede vieja.

Con `zen dev` las rutas cuelgan de la raíz (`/swagger`). En el arranque multi-app de
`apps.config.ts` cuelgan del `mountPath` de cada app (por ejemplo `/parse/swagger`). Un binario hecho
con `zen compile` sirve la misma spec, porque se genera en memoria a partir del código enlazado.

## La referencia del sitio

`zen generate docs` escribe la spec y la colección de Postman en `--out`, y la referencia en Markdown en
`--md-out`: un `README.md` y una página por etiqueta, con front matter de zudocs (`tipo: referencia`,
`sidebar_position`) y la marca `generado: zen generate docs`. La salida no lleva fechas: las mismas rutas dan los
mismos bytes, y el Markdown sale ya con el formato de `deno fmt --config deno.docs.json`. El código está en
`zenith-cli/commands/_api-reference.ts`.

Por cada operación, la página da su título (el `summary` hasta la primera frase), el método y la ruta, el acceso
según su `security`, los parámetros, los campos del cuerpo en una tabla (también los de dentro: `trigger.type`), las respuestas y un ejemplo con curl. Las
rutas master llevan el aviso de que la master key solo vale desde localhost. Cada operación tiene un ancla fija que
sale del método y la ruta (`#post-zen-crm-contacts`), así que no cambia si cambia el `summary`.

Con `--all-features` documenta todas las piezas: compone el motor con las piezas por defecto, después con cada
pieza opcional encendida (la lista `OPTIONAL_FEATURES`), y marca cada ruta que solo existe con una de ellas con
`x-zenith-feature` en la spec y con un aviso en su página. `/healthz` y `/readyz` no son rutas de ninguna app (las
responde el proceso antes de elegir app, en `zenith-backend/src/mod.ts`), así que no están en la spec.

La del sitio se regenera con el motor y la CLI de este repositorio, sin instalar nada:

```bash
deno run -A --unstable-kv --config zenith-backend/deno.json tools/docs-coverage.ts --write
```

Escribe lo mismo que esta orden de `zen`, lanzada desde una carpeta sin `zen.config.ts`:

```bash
zen generate docs --out site/static/reference --md-out docs/referencia --app-id miapp --all-features \
  --assets-url pathname:///reference --errors-url ../users/18-errores.md
```

`tools/docs-coverage.ts` reconstruye la referencia con el mismo código (`buildApiReference`) y las mismas opciones, y
falla si `docs/referencia/`, `openapi.json` o `zenith.postman.json` no coinciden byte a byte con lo versionado, si
sobra una página o si `OPTIONAL_FEATURES` no es la lista de piezas apagadas por defecto del catálogo. Lo ejecuta la
CI en el trabajo del CLI.

## barrits y OpenAPI

Desde barrits 0.3.1, `generateOpenApiFromState` delega el documento en `generateOpenApiFromRoutes`
(`@zuccadev-labs/barrits/schema/openapi`), el generador por rutas de barrits. Zenith le pasa:

- **Las rutas:** las de `route-collection.ts`, más `extraRoutes`. Son las mismas que monta el router.
- **Los valores por defecto de Zenith,** como metadatos de cada ruta: ejemplos de parámetros de ruta y
  respuestas con `ZenithError`.
- **La seguridad, los esquemas y las etiquetas:** `securityFor` (tabla anterior), los esquemas
  `Zenith*`, los esquemas de seguridad y `providerToTag`.

Después añade lo que barrits no cubre: `info.x-app-id`, `x-api-key-scope` y las rutas de `/openapi.json`
y `/swagger`.

barrits falla si dos rutas tienen el mismo método y ruta, o el mismo `operationId`, en vez de
documentar solo una. Así apareció `/health` montado dos veces, y `/zen/apikeys` (workspace) y
`/zen/api-keys` compartiendo un `operationId`. Los `operationId` usan el formato de barrits
(`get_users_By_id`, `get_zen_api_keys`). El anterior (`getusersid`) quitaba la puntuación y podía
repetirse. Lo cambié antes de publicar Zenith, así que ningún cliente generado depende del formato
anterior.

El generador antiguo de barrits (`generateOpenApiSchema`) sigue sin servir a Zenith: documenta un
endpoint por trait.
