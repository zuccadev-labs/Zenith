---
description: "Investigación previa al código actual: por qué la especificación OpenAPI 3.1 sale de las rutas que declara cada trait compuesto y no de una lista escrita a mano."
tipo: investigacion
estado: histórica
fecha: 2026-06-06
---

# ¿Cómo genero la OpenAPI a partir de los traits compuestos?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).
>
> En esta, además: la idea sigue en `zenith-backend/src/core/openapi-generator.ts`, pero hoy qué rutas sirve el
> motor lo decide `core/route-collection.ts` (cualquier capacidad cuya clave contenga `routes`), y el router y el
> generador toman las rutas de ahí. La decisión quedó en el [ADR 005](../adr/05-openapi-ast-generation.md).

Recorriendo el estado compuesto de barrits: cada clave que termina en `_routes` es una lista de rutas, y el router
HTTP y el generador leen de la misma lista, así que no se pueden desincronizar. Cada ruta puede llevar un campo
`_openapi` opcional con su descripción. Sustituyó a un generador escrito a mano con un `if` por ruta, y cerraba el
hallazgo H-6 de la revisión de seguridad (OpenAPI incompleta y desincronizada del router).

## Lo que me planteé

El generador de OpenAPI (`src/core/openapi.ts`) estaba escrito a mano, con la especificación de cada ruta fija en
el código:

```typescript
// 250+ líneas de if/else por cada path conocido
function routeSpec(method: string, path: string): RouteSpec {
  if (method === "POST" && path === "/users") return { summary: "Registrar", ... };
  if (method === "POST" && path === "/login") return { summary: "Login", ... };
  // ... 30 paths más
}
```

Eso tenía consecuencias:

- **Deriva constante.** Cada ruta nueva en un trait (por ejemplo, `crm_routes` en `crm.plugin.ts`) no llegaba a la
  especificación. El SDK del cliente se generaba con rutas que no existían o sin otras importantes.
- **Una superficie de ataque que no se veía.** La especificación no servía para auditar qué estaba expuesto; había
  que hacer `grep` en más de 40 archivos de traits.
- **El SDK del cliente, a mano**, con muchos errores.
- **Tres archivos por ruta** (el trait, `openapi.ts` y la documentación).

## Qué comparé

### Detección dinámica frente a la lista fija

Con detección dinámica, cualquier clave del estado que termine en `_routes` y sea un array de `{method, path, ...}`
entra sola:

```typescript
// Cualquier key del state terminada en `_routes` que sea array de
// {method, path, ...} se incluye automáticamente.
for (const [key, value] of Object.entries(state)) {
  if (!key.endsWith("_routes")) continue;
  if (isRoutesArray(value)) discovered.push({ provider: key, routes: value });
}
```

1. **Sin configuración.** No hay que registrar el trait en ningún sitio: si sigue la convención `*_routes`,
   aparece en la especificación.
2. **No se puede romper la coherencia.** El router de barrits y la especificación leen del mismo array.
3. **Los plugins de terceros se documentan solos.** Uno que exporte `chatbot_routes` aparece sin más.

`isRoutesArray()` ignora en silencio los valores que no tienen la forma `{method, path, ...}`, sin romper nada al
ejecutar.

### Dónde poner la descripción de cada ruta

| Opción                             | A favor                                                | En contra                                                                  |
| ---------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------- |
| Leer el JSDoc del AST              | Sin código extra                                       | Necesita `deno_ast` (300 KB) y no infiere esquemas                         |
| Decorador `@openapi`               | Tipado, fácil de descubrir                             | Necesita un transformador en tiempo de ejecución y complica `deno compile` |
| Campo `_openapi: {...}` en la ruta | Sin dependencias; convención en lugar de configuración | Una clave «mágica»                                                         |

Elegí `_openapi`:

- La ruta ya es un literal de TypeScript; un campo más no cuesta nada.
- Quien lee el código ve `_openapi` y entiende qué es.
- Es opcional: los traits que ya existían siguen funcionando, solo que con menos detalle.
- El comprobador de tipos valida la forma, sin herramientas extra.

El guion bajo indica «metadatos, no parte de la ruta»: el handler no lo lee.

### OpenAPI 3.1 frente a 3.0 y Swagger 2.0

- **3.1 (2021):** admite `webhooks`, `oneOf` con discriminador, `const`, `examples` como mapa y está alineada con
  JSON Schema 2020-12.
- **3.0 (2017):** la más extendida; algunas herramientas aún no han pasado a 3.1.
- **Swagger 2.0:** sin `nullable` nativo, sin `$ref` recursivo ni uniones discriminadas.

Elegí 3.1.0. Swagger UI, Redoc, Stoplight Elements y openapi-generator la soportan, y al ser un proyecto nuevo no
arrastro nada de 3.0: empezar en 3.1 me ahorra una migración.

### Inferir los esquemas de los handlers

Lo pensé y lo descarté:

1. **El handler es opaco.** Es una closure `(req, ctx) => Response`; el cuerpo puede venir de un parser, de un
   adaptador o de un envoltorio. No hay una forma estándar de inferir su tipo.
2. **Los tipos de TypeScript desaparecen al ejecutar.** `deno compile` produce un binario sin tipos.
3. **No compensa.** Haría falta `@swc/core` o `typescript` como dependencia (más de 50 MB) para ahorrar unas veinte
   líneas de JSON Schema en `_openapi`.

Una alternativa más sencilla sería `ts-json-schema-generator` solo al compilar, pero eso cambia el modelo de «la
especificación se genera al arrancar» a «se genera en el CI». Lo dejé fuera.

### Leer el JSDoc al ejecutar

`webhook.trait.ts:24-33` tiene un JSDoc completo:

```typescript
/**
 * @barrits-trait http-endpoint POST /webhooks/:hookName
 * @description Webhook seguro con verificación de firma RSA-SHA256.
 * ...
 */
```

No lo leí porque:

1. Necesita `deno_ast` (más de 300 KB).
2. JSDoc no es OpenAPI: `@param foo` no se traduce sin más a un parámetro de query.
3. No se puede inferir el esquema de `requestBody` desde JSDoc.
4. Hacerlo bien exige un lenguaje de anotaciones propio.

El JSDoc es para las personas (las ayudas del editor); `_openapi`, para la especificación. Son canales separados;
si alguien quiere los dos, duplica la información. No es ideal, pero es explícito y se puede probar.

## Qué decidí

### El flujo completo

```
┌────────────────────────────────────────────────────────────┐
│  Trait files (user.trait.ts, billing.trait.ts, etc.)       │
│  Declaren routes como literales:                           │
│                                                            │
│    return {                                                │
│      crud_routes: [{                                       │
│        method: "POST",                                     │
│        path: "/users",                                     │
│        handler: ...,                                       │
│        _openapi: { ... }    ← metadata opcional            │
│      }]                                                    │
│    }                                                       │
└────────────────────────────────────────────────────────────┘
                          │
                          │ composeTraitDescriptors([...])
                          ▼
┌────────────────────────────────────────────────────────────┐
│  Barrits state:                                            │
│    {                                                       │
│      crud_routes: [...],                                   │
│      user_routes: [...],                                   │
│      billing_routes: [...],                                │
│      webhook_routes: [...],                                │
│      _openapi_schemas?: { ... }   ← schemas custom         │
│    }                                                       │
└────────────────────────────────────────────────────────────┘
                          │
                          │ generateOpenApiFromState(state, opts)
                          ▼
┌────────────────────────────────────────────────────────────┐
│  OpenAPI 3.1 spec:                                         │
│    {                                                       │
│      openapi: "3.1.0",                                     │
│      info: { title, version, ... },                        │
│      tags: [...],                                          │
│      paths: { "/users": { post: {...} } },                 │
│      components: { schemas, securitySchemes }              │
│    }                                                       │
└────────────────────────────────────────────────────────────┘
                          │
                          │ JSON.stringify
                          ▼
                    HTTP GET /openapi.json
                          │
                          │ Sirve a:
                          │ - Swagger UI
                          │ - Redoc
                          │ - openapi-generator → SDK
                          │ - SOC audit
```

### El contrato del estado

El generador supone una forma concreta del estado:

```typescript
// Cualquier key terminada en `_routes` que sea array:
type RoutesArray = Array<{
  method: string;            // "GET" | "POST" | "PUT" | ...
  path: string;              // "/users/:id" (Express-style)
  handler?: Function;        // ignorado por el generador
  _openapi?: {               // metadata opcional
    summary?: string;
    description?: string;
    tags?: string[];
    operationId?: string;
    deprecated?: boolean;
    requestBody?: { ... };
    responses?: { ... };
    parameters?: { ... }[];
    security?: { ... }[];
    tag?: string;            // override del default tag
  };
}>;

// Y opcionalmente, schemas custom registrados por traits:
type CustomSchemas = Record<string, OpenApiSchema>;
```

`isRoutesArray()` comprueba que `value[0].method` y `value[0].path` sean strings. Si no, ignora el valor.

### Las rutas en formato OpenAPI

Express usa `:param` para los parámetros de ruta; OpenAPI, `{param}`:

```typescript
function toOpenApiPath(path: string): string {
  return path.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, "{$1}");
}

// ":className/:objectId" → "{className}/{objectId}"
// "/users/:userId/posts" → "/users/{userId}/posts"
```

La expresión `:([a-zA-Z_][a-zA-Z0-9_]*)` solo acepta identificadores válidos (no `:` ni `-` en el nombre).

### Las etiquetas

Cada proveedor genera una etiqueta:

```typescript
// snake_case → Title Case
"crud_routes"      → "CRUD"     // acrónimo conocido
"user_routes"      → "User"     // Title case
"sframe_signaling_routes" → "Sframe Signaling"  // multi-word

// Lista de acrónimos preservados en mayúsculas:
const ACRONYMS = new Set([
  "crud", "api", "ui", "sdk", "iam", "iot", "graphql", "rest",
  "acl", "clp", "sso", "oidc", "oauth", "saml", "jwt", "csp",
  "http", "https", "tcp", "udp", "dns", "vpn", "cdn", "waf",
]);
```

Un trait que quiera otra usa `_openapi.tag` o `_openapi.tags`.

### Lo que sale por defecto

Para una ruta sin `_openapi`:

- **summary:** no aparece (la especificación sigue siendo válida).
- **operationId:** `${method}${path_sin_chars_especiales}` (por ejemplo, `getusersid`).
- **tags:** `[providerToTag(provider)]` (por ejemplo, `["User"]`).
- **parameters:** solo los parámetros de ruta, extraídos del path.
- **responses:** según el método:
  - GET → 200
  - POST → 201 con el esquema `ZenithObject`
  - PUT/PATCH → 200 con `ZenithObject`
  - DELETE → 204
  - Todos → 400, 401, 403, 404, 429 y 500 con `ZenithError`
- **security:** todos los esquemas incluidos (vale cualquiera).

### Los tipos

El generador exporta tipos que el trait puede importar:

```typescript
import type { RouteOpenApiMeta } from "../core/openapi-generator.ts";

const loginMeta: RouteOpenApiMeta = {
  summary: "Login",
  tags: ["Authentication"],
  // ...
};
```

Eso da autocompletado en el editor, comprobación de tipos al compilar y la documentación de la interfaz a mano.

### Los esquemas incluidos

| Esquema               | Uso                                  | Por qué                                       |
| --------------------- | ------------------------------------ | --------------------------------------------- |
| `ZenithObject`        | Todo objeto guardado                 | Base de cualquier respuesta de `find` o `get` |
| `ZenithUser`          | La clase `_User`                     | Login, registro, `getMe`                      |
| `ZenithSession`       | Respuesta del login                  | Autenticación por token                       |
| `ZenithError`         | Errores compatibles con Parse Server | Compatibilidad con los clientes de Parse      |
| `CloudFunctionResult` | Envoltorio genérico                  | Resultados de `Zen.Cloud.run()`               |
| `BatchRequest`        | La ruta `/batch`                     | Compatibilidad con Parse Server               |
| `GraphQLRequest`      | La ruta `/graphql`                   | Cuerpo de la consulta                         |
| `ApiKey`              | Listar y crear API keys              | Documenta las API keys                        |
| `PluginManifest`      | Firma de plugins                     | Documenta la firma de plugins                 |

Cada esquema lleva `description`, `example` y sus campos `required`. Swagger UI y Redoc los muestran.

Los incluyo por defecto porque quien abre `/openapi.json` espera ver `ZenithObject`, `ZenithUser` o `ZenithError`
sin configurar nada. Los nueve suman unos 5 KB de JSON. `includeBuiltinSchemas: false` los quita, para
especificaciones internas mínimas.

### Compatibilidad

`src/core/openapi.ts` mantiene la firma de antes:

```typescript
export function generateOpenApiSchema(
  engine: Record<string, unknown>,
  options: OpenApiOptions = {},
): Record<string, unknown> {
  // 1. Genera spec base con el nuevo motor
  const spec = generateOpenApiFromState(engine, options);

  // 2. Agrega Zenith-specific extras:
  //    - /openapi.json y /swagger meta routes
  //    - info.contact
  //    - Security schemes Parse-Server compat (SessionToken, etc.)
  //    - Tag descriptions específicos

  return spec;
}
```

El handler de `/openapi.json` sigue llamando a `generateOpenApiSchema(engine, ...)`, que por dentro delega en el
generador nuevo. Puse `_openapi` completo en tres traits de mucha visibilidad (`webhook.trait.ts` para
`POST /webhooks/:hookName`, `user.trait.ts` para `POST /users`, `GET /login` y `POST /login`, y `billing.trait.ts`
para `POST /billing/subscribe`). Los otros 37 salen con los valores por defecto y se pueden enriquecer poco a poco.

La salida es más rica que antes (más rutas, esquemas y esquemas de seguridad). Quien diera por hecho que solo había
cuatro rutas puede sorprenderse, pero el JSON es OpenAPI 3.1 válido.

Si barrits publicaba `generateOpenApiSchema(manifest)` en `jsr:@zuccadev-labs/barrits/schema`, la idea era decidir
entre delegar del todo en barrits (y romper si cambia su esquema) o mantener mi adaptador con pruebas de
compatibilidad. Como la firma pública no cambia, la migración no se notaría.

### El SDK del cliente

Con `/openapi.json` completo, el SDK se puede generar:

```bash
# TypeScript fetch client
npx openapi-generator-cli generate \
  -i http://localhost:23614/openapi.json \
  -g typescript-fetch \
  -o ./sdk/zenith-client

# O un client más moderno
npx @hey-api/openapi-ts -i http://localhost:23614/openapi.json -o ./sdk
```

### Cómo se añade una ruta

Antes, tres archivos; ahora uno, el trait:

```typescript
// Antes: 3 archivos a editar (trait, openapi.ts, docs)
// Después: 1 archivo (trait)
return {
  user_routes: [
    {
      method: "POST",
      path: "/users/forgot-password",
      handler: async (req, ctx) => {/* ... */},
      _openapi: {
        summary: "Solicitar reset de password",
        description: "Envía email con token de reset",
        tags: ["Authentication"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { email: { type: "string", format: "email" } },
                required: ["email"],
              },
            },
          },
        },
        responses: {
          "200": { description: "Email enviado" },
          "404": { description: "Email no registrado" },
        },
      },
    },
  ],
};
```

Y un esquema propio:

```typescript
return {
  _openapi_schemas: {
    Invoice: {
      type: "object",
      properties: {
        id: { type: "string" },
        amount: { type: "number" },
        currency: { type: "string", example: "USD" },
      },
      required: ["id", "amount", "currency"],
    },
  },
  billing_routes: [
    {
      method: "POST",
      path: "/invoices",
      handler: ...,
      _openapi: {
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Invoice" } } },
        },
      },
    },
  ],
};
```

Si el repositorio versiona una copia de `openapi.json` (lo recomiendo para los clientes generados), el diff de cada
PR muestra qué rutas se añadieron, cuáles cambiaron de resumen o respuestas y qué esquemas se tocaron. Es un buen
rastro para la revisión.

Las métricas que propuse:

- `zenith_openapi_spec_size_bytes`, gauge del tamaño de la especificación.
- `zenith_openapi_paths_total`, rutas generadas.
- `zenith_openapi_schemas_total`, esquemas registrados.
- `zenith_openapi_routes_missing_metadata`, rutas sin `_openapi` (debería tender a 0 en producción).

### Lo que no resuelve

| Limitación                                         | Mitigación posible                                    | Cuándo                         |
| -------------------------------------------------- | ----------------------------------------------------- | ------------------------------ |
| No infiere esquemas de los handlers                | `ts-json-schema-generator` en el CI                   | Más adelante                   |
| No lee el JSDoc                                    | Anotaciones `@openapi` propias o esquemas Zod         | Sin prioridad                  |
| La especificación pesa 200 KB con todos los traits | Generación perezosa y actualizaciones por diferencias | Fuera de alcance               |
| Sin `webhooks` (OpenAPI 3.1)                       | Añadir el campo `webhooks`                            | Cuando haya webhooks salientes |
| Sin discriminador ni `oneOf` automáticos           | A mano en `_openapi`                                  | A mano                         |

Y lo que acepté:

1. **Valores por defecto básicos.** Sin `_openapi`, las rutas salen con descripciones genéricas, pero la
   especificación es válida y se descubre sola.
2. **Sin esquemas generados desde los tipos.** Demasiado caro al ejecutar; en el CI con `ts-json-schema-generator`,
   más adelante.
3. **El generador corre en cada petición a `/openapi.json`, sin caché.** Con 50 traits y una especificación de
   200 KB, estimé unos 5 ms por petición. Para producción, una caché de 60 segundos.

## Qué medí

| Qué                                 | Antes                  | Después                                |
| ----------------------------------- | ---------------------- | -------------------------------------- |
| Rutas generadas de forma automática | 0 (fijas en el código) | Todas las de `*_routes` (más de 100)   |
| Líneas de `openapi.ts` que mantener | Más de 250             | Unas 50 (el envoltorio)                |
| Esquemas registrados                | 7                      | 9 incluidos y los que añada cada trait |
| Esquemas de seguridad               | 4                      | 5, más 3 compatibles con Parse Server  |
| Pruebas del generador               | 0                      | 24                                     |

Las 24 pruebas:

| Categoría                    | Pruebas | Qué cubren                                                                                   |
| ---------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| **Caso normal**              | 5       | Estado vacío, detección, rutas, `info`, rutas propias de la especificación                   |
| **Metadatos**                | 4       | El campo `_openapi`, etiquetas propias, `operationId`, `deprecated`                          |
| **Valores por defecto**      | 3       | Respuestas por método, esquemas de seguridad, etiquetas derivadas                            |
| **Casos límite**             | 4       | Métodos inválidos, arrays vacíos, rutas duplicadas                                           |
| **Personalización**          | 5       | `additionalSchemas`, `additionalSecurity`, `_openapi_schemas`, `includeBuiltin`, `serverURL` |
| **Estabilidad de la salida** | 3       | JSON válido, rutas estables, determinismo                                                    |

Los casos negativos:

- `skips invalid HTTP methods`: una ruta con `method: "FOO"` se ignora.
- `skips non-arrays and empty arrays`: `a_routes: "string"` no se incluye.
- `path with same name in two providers merges HTTP methods`: si dos traits exponen `/shared`, sus métodos se
  juntan en una sola entrada de path.

Y la de determinismo, para que los diffs en git sirvan:

```typescript
Deno.test("openapi-generator: paths and security schemes are alphabetically stable", () => {
  // Mismo state → mismo JSON
  const spec1 = generateOpenApiFromState(state);
  const spec2 = generateOpenApiFromState(state);
  assertEquals(JSON.stringify(spec1), JSON.stringify(spec2));
});
```

No probé contra Swagger UI: levantarlo necesita Node, npm y un build completo, y sería una prueba de integración, no
unitaria. Lo dejé como una comprobación manual.

### Lo que aprendí por el camino

**El método en minúsculas.** El código comparaba `if (method === "GET")`, pero `method` ya venía de
`route.method.toLowerCase()`. Cuatro pruebas fallaban porque no se aplicaban las respuestas por defecto. Si un
valor se normaliza arriba, se compara siempre con la forma normalizada.

**Los acrónimos.** La primera versión de `providerToTag` trataba como acrónimo todo lo de cuatro letras o menos:
`user` salía «USER» en lugar de «User». Una lista explícita de acrónimos (`CRUD`, `API`, `JWT`…) con título por
defecto es más fiable que una heurística de longitud.

**Las etiquetas de la operación y las del documento.** El generador añadía `defaultTag` al conjunto de etiquetas
pero usaba `meta.tags ?? [defaultTag]` en la operación. Con `meta.tags: ["Webhooks"]`, el conjunto quedaba con
«Webhook» y la operación con «Webhooks». El conjunto tiene que salir de las etiquetas que de verdad usan las
operaciones.

**Sin `x-generated-at`.** La especificación llevaba `"x-generated-at": new Date().toISOString()`: cada llamada daba
otra fecha, la salida no era determinista y los diffs no se leían. Un generador tiene que ser puro; fechas y UUID,
fuera o como extensión que controle quien llama.

## Qué descarté

- **La lista fija de rutas en el generador.**
- **Leer el JSDoc** y **un decorador `@openapi`**, por dependencias y complejidad.
- **Inferir esquemas de los handlers**, por coste.
- **OpenAPI 3.0 y Swagger 2.0.**

Lo que dejé para después: `_openapi` en los 37 traits restantes (empezando por esquemas, archivos, push y
analítica), versionar la copia de `openapi.json` y que el CI falle si la regenerada difiere, la caché de 60 segundos,
esquemas desde los tipos con `ts-json-schema-generator`, el campo `webhooks` cuando hubiera webhooks salientes y las
uniones discriminadas automáticas.

## Lo que no he comprobado

- Las cifras de la tabla de antes y después, los 200 KB y los 5 ms por petición son de entonces y no guardé cómo
  las obtuve. El 2026-11-26 el motor montaba 241 rutas por defecto (ver
  [la documentación, contrastada](../01-la-documentacion-contrastada.md)).
- Que `_openapi` siga en los tres traits que cito, con esos nombres de archivo.
- Las rutas de archivo (`src/core/openapi-generator.ts`, `tests/unit/openapi-generator.test.ts`, los traits) son de
  entonces.

## Fuentes

- OpenAPI 3.1.0: https://spec.openapis.org/oas/v3.1.0
- JSON Schema 2020-12: https://json-schema.org/draft/2020-12
- Swagger UI: https://swagger.io/tools/swagger-ui/
- Redoc: https://redocly.com/redoc/
- [ADR 003 — API keys](../adr/03-api-keys.md): los scopes y los esquemas de seguridad.
- [ADR 004 — Firma de plugins](../adr/04-plugin-signing.md): el esquema `PluginManifest`.
