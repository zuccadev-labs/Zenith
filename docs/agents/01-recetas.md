---
description: "Los cambios frecuentes en Zenith paso a paso: rutas, acceso, piezas, comandos de zen, códigos de error, migraciones, la referencia de la API, el SDK y la documentación, con sus archivos y sus comprobaciones."
tipo: agente
---

# ¿Cómo hago cada cambio frecuente en Zenith?

Con la receta de su caso: toca los archivos de su tabla, en ese orden, y pasa sus comprobaciones. Los números de
«Comprueba» son las filas de la [tabla de verificación](./README.md#verificación). Las reglas que cita cada paso
están en la [guía de agentes](./README.md#reglas).

## Añadir una ruta

| Archivo                                                    | Qué cambias                                                                                    |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `zenith-backend/src/traits/<área>/<nombre>.trait.ts`       | La ruta, en la capacidad de rutas del trait (una clave que contiene `routes`: `<área>_routes`) |
| `zenith-backend/tests/unit/<área>-access.test.ts`          | Una prueba por cada caller: dueño, otro usuario, anónimo, API key, master key                  |
| `docs/users/…` o `docs/development/11-acceso-por-pieza.md` | Lo que hace la ruta para quien la usa; si abre algo a usuarios, su fila en Acceso por pieza    |
| `docs/referencia/`, `site/static/reference/`               | Se regeneran ([Regenerar la referencia](#regenerar-la-referencia-de-la-api)); nunca a mano     |
| `CHANGELOG.md`                                             | `Added` en `Unreleased`, en inglés                                                             |

```ts
// In the trait's routes capability: deps.traits["db"] is `db`; helpers from core/trait-utils.ts and core/fields.ts.
{
  method: "PUT" as const,
  path: "/zen/things/:objectId",
  access: "user" as const, // without access: master
  _openapi: { summary: "Update one of my things", tags: ["Things"] },
  handler: async (req: Request, ctx: any) => {
    try {
      if (!ctx.user) return errRes(ZenithErrors.unauthorized());
      const { objectId } = pathParams("/zen/things/:objectId", req.url) ?? {};
      const thing = await db.read("Thing", objectId);
      if (thing?.owner?.objectId !== ctx.user.objectId) {
        return errRes(ZenithErrors.notFound("Thing", objectId)); // 404, not 403
      }
      const patch = pickFields(await req.json(), { title: { type: "string", max: 200 } });
      return jsonRes(await db.update("Thing", objectId, patch));
    } catch (e) {
      return errRes(e); // generic message to the client, detail to the log
    }
  },
}
```

1. Elige `access`: `master` si no sabes; `user` con control por objeto; `public` solo para lo que es de cualquiera
   (salud, documentación, registro e inicio de sesión) o para lo que pasa por el CRUD.
2. Declara `scope` (`data:read`, `files:write`…, tipo `ApiKeyScope` en `security/api-keys/types.ts`) solo si una API
   key debe llegar; `"per-operation"` solo si el handler comprueba cada operación, como `/batch`.
3. Si la ruta lee más de 1 MiB, declara `maxBodyBytes: <bytes>`; si lee en streaming con su propio límite, `"own"`.
4. Todo `GET` declara `readOnly` (`security/read-only.ts`): `true` si no escribe, no pasa a la base de datos un `where`
   u `order` sin comprobar y no devuelve un secreto con otro nombre; si dudas, `false`.
5. Para un registro de otra clase, usa `canReadRecord` (`traits/rest/record-access.ts`) en lugar de leerlo sin
   comprobar el CLP y el ACL.
6. Si es POST, PUT o PATCH, describe su cuerpo en el `describeBodies` del trait, o `null` si no lee ninguno. Lo que
   responde, siempre, en su `describeAnswers` ([La especificación OpenAPI](../development/03-openapi.md#el-cuerpo-de-cada-ruta)).
7. Prueba la ruta por el router real con `routerFor`, `memDb`, `user`, `master`, `anon` y `keyOnly` de
   `tests/unit/_route_harness.ts`.

**Comprueba:** 1, 2, 3 (incluye `openapi-parity.test.ts` y `openapi-body.test.ts`), 5, 7 con `--write` antes, 8, 9. Si la ruta toca la base
de datos de verdad, 4.

## Cambiar el acceso de una ruta

1. Cambia `access` o `scope` en la definición de la ruta. Si la abres, añade antes el control por objeto y la lista
   de campos (reglas 1 y 2).
2. Cambia o añade las pruebas de acceso: lo que antes daba 401 o 403 y ahora no, y lo ajeno, que sigue en 404.
3. Actualiza [Acceso por pieza](../development/11-acceso-por-pieza.md) y, si cambia lo que cuenta la guía de uso,
   [Seguridad](../users/05-seguridad.md).
4. Regenera la referencia. Corrige la frase «N son `master`, N son `user` y N son públicas» de
   `docs/users/17-referencia-rapida.md` con las cifras que dé `tools/docs-coverage.ts`.
5. Anótalo en `CHANGELOG.md`: `Security` si cierra algo, `Changed` si abre algo.

**Comprueba:** 1, 2, 3, 4 si la ruta tiene prueba de integración, 5, 7 con `--write` antes, 8, 9.

## Añadir una pieza

| Archivo                                              | Qué cambias                                                                                                                                     |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `zenith-backend/src/traits/<área>/<nombre>.trait.ts` | El trait, con `createTraitDescriptor`, `consumes` y lo opcional como `uses:<capacidad>` en `tags`, y el JSDoc `@barrits-*` en su `export const` |
| `zenith-backend/src/traits/catalog.ts`               | Su entrada: `id` en camelCase, `group`, `summary`, `traits`, `default` (obligatorio fuera del núcleo) y `requires` si no compone sin otra       |
| `zenith-cli/commands/_api-reference.ts`              | Si `default: false`, su clave en `OPTIONAL_FEATURES`                                                                                            |
| `docs/users/10-piezas.md`                            | Su fila en la tabla que empieza por «Pieza», con el `id` entre comillas invertidas                                                              |
| `zenith-backend/tests/unit/`                         | Sus pruebas; `feature-catalog.test.ts` comprueba que compone con y sin ella                                                                     |
| `CHANGELOG.md`                                       | `Added` en `Unreleased`                                                                                                                         |

Sigue [Piezas por dentro](../development/01-piezas-por-dentro.md#añadir-una-pieza). Sus rutas siguen
[Añadir una ruta](#añadir-una-ruta); sus clases, `defineTraitClasses` de `core/trait-utils.ts`.

**Comprueba:** 1, 2, 3, 5, 7 con `--write` antes, 8, 9. `deno task barrits build .` en `zenith-backend/` no debe
añadir avisos a los 6 que explica [Piezas por dentro](../development/01-piezas-por-dentro.md#barrits-build).

## Engancharse a cada petición

Una pieza que necesita actuar antes o después de cada ruta (cuotas, licencias, medición) publica una compuerta; no
edites `server.trait.ts` ni el router.

| Archivo                      | Qué cambias                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| El trait de la pieza         | Una capacidad `<nombre>-gate` en `provides` y en lo que devuelve: `{ order, before?, after? }` (`core/gates.ts`) |
| `zenith-backend/tests/unit/` | La prueba sobre `buildDynamicRouter`, como `micro-apps.test.ts`                                                  |

- `before(g)` devuelve una `Response` para cortar la petición, o nada. Corre después del `access` de la ruta: solo
  puede rechazar, nunca abrir.
- `after(g, outcome)` no lanza ni espera: la respuesta ya está decidida.
- `order`: el cliente 10, las licencias 100, las cuotas 200. Elige un hueco según lo que necesites que esté ya en
  `g.ctx` (`tenantId`, `microApp`, `license`, `principal`).
- Si tu ruta mide su propio trabajo, pon `ctx.skipMetering = true`; si su resultado es una denegación que no se ve en
  el estado HTTP, pon `ctx.outcome = "denied"`.

**Comprueba:** 1, 2, 3, 5, 7, 8.

## Montar una micro-app

Una micro-app no es una pieza: es Cloud Code sobre las piezas `multiTenant`, `licenses`, `metering`, `mcp` y
`externalStores` ([Micro-apps](../users/20-micro-apps.md)). No le hagas rutas propias en el motor.

- Declárala con `Zen.Apps.define({ id, functions, routes, plans, keyPolicy })`.
- Sus funciones leen `req.tenantId`, `req.principal` y `req.license`, y responden 119 sin `tenantId`.
- Las herramientas para agentes llevan `mcp: { description, inputSchema, annotations }` en el validador.
- Sus límites propios (`maxRecords`…) los aplica ella con `req.license.limits`.
- Lanza `new Zen.Error(119, …)` para una denegación: se mide como `denied` y MCP la devuelve como resultado.

**Comprueba:** las pruebas de la micro-app contra un Zenith local con esas piezas encendidas.

## Añadir un comando de zen

| Archivo                           | Qué cambias                                                                             |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| `zenith-cli/commands/<nombre>.ts` | El módulo, que exporta `run(args: string[])` con los argumentos que siguen al nombre    |
| `zenith-cli/commands/registry.ts` | Su `command(name, group, summary, load, aliases?)` en `COMMANDS`; la ayuda sale de aquí |
| `zenith-cli/tests/cli.test.ts`    | Su prueba                                                                               |
| `docs/users/19-cli-zen.md`        | Su fila, con el nombre entre comillas invertidas en la primera columna, y su uso        |
| `CHANGELOG.md`                    | `Added` en `Unreleased`                                                                 |

Un comando que habla con el servidor usa rutas que ya existen con su acceso; no abras una ruta para que el comando
funcione sin master key.

**Comprueba:** 5, 7, 8, 9.

## Añadir un código de error

| Archivo                                         | Qué cambias                                                                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `zenith-backend/src/core/errors.ts`             | El valor en `ZenithErrorCode`, en su rango; un constructor en `ZenithErrors` si se usa en más de un sitio                                        |
| `docs/users/18-errores.md`                      | Su fila en la sección de su rango: el nombre entre comillas invertidas y el código                                                               |
| `sdk/Typescript/src/core/ZenithError.ts`        | El mismo valor, si el cliente puede recibirlo. Ninguna prueba compara los dos enums: hoy el SDK no tiene los 600 a 602, que solo usa el servidor |
| `zenith-backend/tests/unit/core-errors.test.ts` | Su valor y su estado HTTP                                                                                                                        |
| `CHANGELOG.md`                                  | `Added` en `Unreleased`                                                                                                                          |

Del 1 al 299 son los códigos de Parse: usa el que Parse da para ese caso, con el mismo significado, y no inventes
uno en ese rango. Los de Zenith van del 300 en adelante, por áreas.

**Comprueba:** 1, 2, 3, 6 si tocaste el SDK, 7, 8, 9.

## Añadir una migración

| Dónde                                                   | Cuándo                                 | Cómo se registra                                                                  |
| ------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------- |
| `zenith-backend/src/migrations/NNN_<nombre>.ts`         | Cambia cómo guarda los datos el motor  | `migrations.register(…)` en `createZenithApp` (`src/mod.ts`), tras las anteriores |
| `zenith-backend/src/traits/<área>/<área>-migrations.ts` | Cambia cómo guarda los datos una pieza | `deps.traits["migrations"]?.register?.(…)` al crear el trait (CRM, favtags)       |

1. Exporta un `ZenithMigration` (`traits/migration/migration.trait.ts`): `name`, `up(db, schema)` y
   `down(db, schema)`. Se aplican por orden de nombre: `NNN_…` en el motor, `<área>_NNN_…` en una pieza.
   Añade el nombre a `ENGINE_MIGRATIONS`, en ese mismo archivo: `zen migrate rollback` no revierte las del motor.
2. Haz `up` idempotente: puede correr sobre datos ya migrados. Que el código lea las dos formas, la de antes y la de
   después, hasta que la migración corra.
3. Si `down` no puede deshacer, déjalo vacío y di por qué en un comentario.
4. Prueba `up`, una segunda ejecución y `down` con `memDb` o `fakeDb` (`*-migrations.test.ts`), y contra MongoDB si
   toca tipos BSON o índices.
5. Anótalo en `CHANGELOG.md` con el nombre de la migración y lo que cambia en los datos.

**Comprueba:** 1, 2, 3, 4.

## Regenerar la referencia de la API

Después de cualquier cambio en rutas, `access`, `scope`, `_openapi`, piezas u `OPTIONAL_FEATURES`, desde la raíz:

```bash
deno run -A --unstable-kv --frozen --config zenith-backend/deno.json tools/docs-coverage.ts --write
deno fmt --check --config deno.docs.json
```

`--write` reescribe `docs/referencia/`, `site/static/reference/openapi.json` y `zenith.postman.json`, borra las
páginas que ya no existen y después hace todas las comprobaciones. Si alguna falla por una cifra («N rutas» en un
documento, el reparto de accesos de la referencia rápida), corrige el documento con la cifra que da el mensaje. No
edites el resultado a mano: el siguiente `--write` lo deshace y la comprobación sin `--write` falla.

## Tocar el SDK de cliente

| Archivo                                     | Qué cambias                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `sdk/Typescript/src/…`                      | El código; lo público se exporta desde `src/index.ts` (o `src/react/mod.ts`)                                |
| `sdk/Typescript/test/*.test.mjs`            | La prueba, con `node --test` sobre la compilación de `dist/`                                                |
| `sdk/Typescript/README.md` y `README.es.md` | Lo que cambia para quien lo usa, en los dos idiomas. Una exportación nueva de `package.json` se nombra aquí |
| `docs/users/…`                              | La guía de uso que lo cuenta                                                                                |
| `CHANGELOG.md`                              | En `Unreleased`, nombrando el SDK                                                                           |

El SDK llama a rutas del motor: si cambias una ruta que usa, cambia el SDK en el mismo commit. No mandes la master
key desde el SDK salvo con `useMasterKey: true` explícito, y no guardes contraseñas en el objeto ni en el
almacenamiento. `dist/` no se versiona.

**Comprueba:** 6, y 7 si cambiaste exportaciones o `package.json`.

## Cambiar la documentación

1. Lee el [estándar de zuix](https://github.com/zuccadev-labs/zuix/blob/main/docs/agents/03-documentacion.md) y la
   plantilla de su tipo (`zudocs/templates/` en zuix).
2. Pon el documento en su área (`users`, `development`, `investigations`, `package`, `agents`) con nombre
   `NN-nombre.md` y una fila en el `README.md` del área. `docs/referencia/` no es de nadie: se regenera.
3. Cada afirmación sale del código o del `CHANGELOG.md`. Comprueba rutas, nombres de archivo, variables y cifras
   contra el código antes de escribirlas.
4. Enlaces relativos dentro de `docs/`; a un archivo de fuera, su nombre entre comillas invertidas. Si cambias un
   título `##`, busca los enlaces a su ancla (`grep -rn "<archivo>#" docs/ README*.md AGENTS.md`) y cámbialos.
5. Formatea con `deno fmt --config deno.docs.json`.

**Comprueba:** 7, 8, 9.
