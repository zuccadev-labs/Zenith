---
description: "La especificación OpenAPI 3.1 se genera de las rutas que declaran los traits compuestos, no de un archivo escrito a mano."
tipo: adr
estado: aceptada
fecha: 2026-06-06
---

# ADR-005 — Generar la especificación OpenAPI 3.1 a partir de los traits compuestos

> **Nota del 2026-12-03.** La decisión sigue en pie, pero el mecanismo cambió dos veces. El 2026-11-10 el generador
> pasó a leer la lista de rutas de `src/core/route-collection.ts`, la misma que monta el router (antes perdía entre
> el 26 % y el 38 % de las rutas), y a delegar en `generateOpenApiFromRoutes` de barrits 0.3.1. La seguridad de cada
> operación sale ahora del `access` de la ruta (ADR-013), no de un valor por defecto con todos los esquemas. Cómo
> funciona hoy está en [¿Cómo se genera la especificación de la API?](../../development/03-openapi.md). Lo que sigue
> conserva el razonamiento del 2026-06-06.

## Contexto

El generador de OpenAPI (`src/core/openapi.ts`) estaba escrito a mano:

- Solo describía `/health`, `/metrics`, `/openapi.json` y `/swagger`.
- Tenía 7 esquemas básicos fijos.
- Cada trait nuevo obligaba a editar `openapi.ts` para que sus rutas aparecieran en la spec.
- Las más de 100 rutas compatibles con Parse Server (CRUD, autenticación, esquemas…) no estaban en la spec: quien
  usara la API no tenía documentación.
- No se podían generar clientes tipados a partir de la spec.
- Para revisar la superficie de ataque había que leer el código.

Así era:

```typescript
// src/core/openapi.ts:147-394
const ZENITH_SCHEMAS: Record<string, unknown> = {/* 7 schemas */};
const AUTH_HEADER_PARAMS = [/* ... */];
function routeSpec(method: string, path: string): RouteSpec {/* if-elseif */}
// 250+ LOC de if/else por path conocido
```

Cada `getRealtimeRoutes()` o `getWebhookRoutes()` que se añadía a un trait obligaba a tocar `openapi.ts`, y
olvidarlo dejaba la spec desfasada sin que nada fallara.

## Decisión

Genero la spec automáticamente leyendo la misma fuente que el router de barrits: los arrays `*_routes` del estado
compuesto.

### Arquitectura

```
composeTraitDescriptors([...descriptors], { initialState: {} })
  ↓
state con keys como:
  - crud_routes:       [{method, path, handler, _openapi?}, ...]
  - user_routes:       [...]
  - billing_routes:    [...]
  - webhook_routes:    [...]
  - 30+ más traits...
  - _openapi_schemas?: { CustomType: {...} }
        ↓
generateOpenApiFromState(state, options)
        ↓
OpenAPI 3.1 spec (paths, tags, components, security)
```

### Detección automática

```typescript
// src/core/openapi-generator.ts:397
for (const [key, value] of Object.entries(state)) {
  if (!key.endsWith("_routes")) continue;
  if (isRoutesArray(value)) {
    discovered.push({ provider: key, routes: value });
  }
}
```

No hay una lista fija de proveedores: si un trait expone `x_routes: [...]`, aparece en la spec. (Hoy la detección
vive en `route-collection.ts` y acepta cualquier capacidad cuya clave contenga `routes`.)

### Metadatos opcionales por ruta

Cada ruta puede llevar `_openapi: {...}` para enriquecer la spec:

```typescript
{
  method: "POST",
  path: "/users",
  handler: async (req, ctx) => ...,
  _openapi: {
    summary: "Registrar usuario",
    description: "Crea un usuario nuevo",
    tags: ["Authentication"],
    requestBody: {
      required: true,
      content: { "application/json": { schema: {...} } },
    },
    responses: {
      "201": { description: "Created", ... },
      "409": { description: "Username ya existe" },
    },
    security: [], // público
    deprecated: false,
  }
}
```

Sin `_openapi`, el generador aplica valores por defecto:

- `summary` a partir del método y la ruta;
- `tags` a partir del nombre del proveedor (`crud_routes` → `CRUD`);
- respuestas por método (GET → 200, POST → 201, DELETE → 204, etc.);
- `security`: bearer, API key, sesión y JWT, todos opcionales. (Sustituido: hoy sale del `access` de la ruta.)

### Esquemas reutilizables

Incluidos siempre:

- `ZenithObject`, `ZenithUser`, `ZenithSession`, `ZenithError`
- `CloudFunctionResult`, `BatchRequest`, `GraphQLRequest`
- `ApiKey` (ADR-003)
- `PluginManifest` (ADR-004)

Los traits añaden los suyos en `state._openapi_schemas`:

```typescript
return {
  _openapi_schemas: { Customer: {...}, Invoice: {...} },
  crud_routes: [...],
};
```

Y quien llama, con `additionalSchemas`:

```typescript
generateOpenApiFromState(state, {
  additionalSchemas: { Tenant: { type: "object", ... } },
});
```

### Esquemas de seguridad

| Esquema        | Tipo          | Uso                                                        |
| -------------- | ------------- | ---------------------------------------------------------- |
| `apiKeyBearer` | http + bearer | API keys de ADR-003: `sk_live_*`, `pk_live_*`, `rk_live_*` |
| `apiKeyHeader` | apiKey header | Alternativa a Bearer (`X-API-Key`)                         |
| `masterKey`    | apiKey header | Solo desde localhost; se salta las ACL                     |
| `sessionToken` | apiKey header | Compatibilidad con Parse Server                            |
| `jwtRs256`     | http + bearer | JWT interno RSA                                            |

### Compatibilidad con la API anterior

`generateOpenApiSchema(engine, options)` se queda como envoltorio, así que quien ya la llamaba no cambia nada:

```typescript
// src/core/openapi.ts:405
export function generateOpenApiSchema(engine, options) {
  const spec = generateOpenApiFromState(engine, options);
  // + meta routes (/openapi.json, /swagger)
  // + info.contact
  // + extra Parse-Server compat security schemes
  return spec;
}
```

### Archivos

| Archivo                                | LOC      | Función                           |
| -------------------------------------- | -------- | --------------------------------- |
| `src/core/openapi-generator.ts`        | ~500     | El generador                      |
| `src/core/openapi.ts`                  | refactor | Envoltorio de compatibilidad      |
| `tests/unit/openapi-generator.test.ts` | ~410     | 24 pruebas                        |
| `src/traits/cloud/webhook.trait.ts`    | +35      | Metadatos del webhook             |
| `src/traits/auth/user.trait.ts`        | +85      | Metadatos de `/users` y `/login`  |
| `src/traits/billing/billing.trait.ts`  | +35      | Metadatos de `/billing/subscribe` |

## Opciones consideradas

| Opción                                                       | A favor                                                                   | En contra                                                                                                                                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leer los `*_routes` del estado compuesto (elegida)           | Una sola fuente para router y spec; un trait nuevo aparece sin tocar nada | Los valores por defecto son pobres sin `_openapi`; no infiere esquemas de los handlers                                                                                                                               |
| Parsear el JSDoc en tiempo de ejecución con un parser de AST | Aprovecha los comentarios que ya hay                                      | Añade `deno_ast` (más de 300 KB) solo para esto; JSDoc no es OpenAPI (`@param foo` no es un query param sin reglas propias); no da el esquema de `requestBody`; hacerlo bien exige un lenguaje de anotaciones propio |
| Seguir con `openapi.ts` escrito a mano                       | Nada que construir                                                        | Ya eran más de 250 líneas de if/else; cada trait nuevo obliga a editarlo; el router puede tener 50 rutas y la spec 8                                                                                                 |
| Usar la API del compilador de TypeScript                     | Podría leer tipos                                                         | Es lenta (segundos por archivo), exige `tsc` o `@swc/core` y no aporta nada que no esté en `*_routes`                                                                                                                |
| Delegar en barrits (`generateOpenApiSchema(manifest)`)       | El generador vive con el router                                           | En JSR 0.1.7 ese export no existía; `openapi.ts:7-11` lo anunciaba para la v0.2                                                                                                                                      |

La última se resolvió el 2026-11-10 con barrits 0.3.1. Su `generateOpenApiSchema` documenta un endpoint por trait,
así que no servía; barrits 0.3.1 añade `generateOpenApiFromRoutes`, un generador por rutas, y
`generateOpenApiFromState` delega en él. Zenith solo aporta sus valores por defecto, su seguridad y sus extensiones.
El contrato público no cambió, salvo el formato de `operationId`, que pasó a ser el de barrits porque el anterior
repetía ids (ver [¿Cómo se genera la especificación de la API?](../../development/03-openapi.md)).

## Consecuencias

A favor:

- Añadir un trait no exige tocar `openapi.ts`: cualquier array que encaje con `*_routes` entra en la spec.
- Router y spec leen la misma lista. En junio di por hecho que con eso no podían desincronizarse; no era cierto
  hasta que ambos pasaron a `route-collection.ts` el 2026-11-10, y desde entonces lo comprueba
  `openapi-parity.test.ts`.
- Los traits que lo necesitan describen sus rutas con `_openapi`; el resto usa los valores por defecto.
- La spec es OpenAPI 3.1.0 sin extensiones obligatorias, así que la leen Swagger UI, Redoc, Stoplight Elements u
  openapi-generator. Con ella se genera un cliente tipado, por ejemplo con
  `openapi-generator-cli generate -i openapi.json -g typescript-fetch -o ./sdk`.
- `/openapi.json` describe la superficie de ataque, y el diff de un `openapi.json` versionado muestra qué endpoints
  se añadieron o cambiaron.

En contra:

- Sin `_openapi`, un endpoint sale con un `summary` como «POST /users» y respuestas genéricas: la spec es válida,
  pero pobre.
- No infiere esquemas de los handlers: un handler es una closure opaca, así que los metadatos se escriben a mano.
- No lee el JSDoc. En `webhook.trait.ts:24-33` hay JSDoc detallado (`@barrits-trait http-endpoint POST
  /webhooks/:hookName @description Webhook seguro...`), pero solo lo leen las personas.
- Cambiar un trait puede regenerar los paths en otro orden y producir diffs grandes. Lo mitigan las ordenaciones
  estables de los tags.
- La spec crece con cada trait.

Para quien escribe un trait: si quiere que un endpoint salga bien documentado, añade `_openapi` a la ruta; los tipos
propios de la respuesta se registran en `_openapi_schemas`.

### Plan de entonces

Hecho con este ADR: el generador, sus pruebas, la compatibilidad con `generateOpenApiSchema` y los metadatos de tres
traits (webhook, user, billing).

| Paso                                                                                                 | Estado                                                                                                    |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Delegar en barrits: `generateOpenApiFromRoutes` (barrits 0.3.1)                                      | Hecho el 2026-11-10                                                                                       |
| Versionar `openapi.json`                                                                             | Hecho: `site/static/reference/openapi.json`, que `tools/docs-coverage.ts` comprueba que no esté desfasada |
| Publicar la spec con Swagger UI estático                                                             | Hecho de otra forma: la referencia del sitio, en Redoc, generada con `zen generate docs`                  |
| Metadatos `_openapi` en los otros 37 traits                                                          | No lo he comprobado traza a traza                                                                         |
| Que el CI falle si la spec cambia sin justificación                                                  | Lo cubre en parte `tools/docs-coverage.ts`, que falla si la referencia publicada está desfasada           |
| `requestBody` inferido de los tipos de TypeScript (`tsc --noEmit --emitDeclarationOnly` y un parser) | Pendiente                                                                                                 |
| Extensión de VS Code que muestre la spec junto a cada array `*_routes`                               | Pendiente                                                                                                 |

## Verificación

- `tests/unit/openapi-generator.test.ts` cubrió con 24 pruebas: estado vacío, detección de `*_routes`, tags a
  partir del proveedor (con siglas como CRUD o API), parámetros de ruta con ejemplos, `_openapi` respetado,
  respuestas por método, seguridad por defecto, métodos HTTP inválidos descartados, arrays vacíos y no arrays
  descartados, esquemas y seguridad adicionales, `_openapi_schemas`, `includeBuiltinSchemas=false`, `serverURL`,
  `appId` en `x-app-id`, `operationId` generado y explícito, `deprecated`, un estado con varios traits,
  `extractAllRoutes`, spec OpenAPI 3.1 válida, generación determinista, la misma ruta en dos proveedores, seguridad
  explícita y un webhook con cuerpo propio. Hoy el archivo tiene 27 pruebas.
- `tests/unit/openapi-parity.test.ts` compara lo que monta el router con lo que documenta la spec, ruta a ruta y
  con su seguridad.

## Lo que no he comprobado

- El tamaño de la spec: en junio anoté unos 200 KB para un binario con todas las piezas, sin dejar cómo lo medí.
- Que el generador necesite Deno 2.x por WebCrypto y `Object.entries`, como anoté entonces.

## Referencias

- Especificación OpenAPI 3.1.0: https://spec.openapis.org/oas/v3.1.0
- `composeTraitDescriptors` de barrits, de donde sale el estado.
- La investigación previa: [previas/09-openapi-ast-generation.md](../previas/09-openapi-ast-generation.md).
- `zenith-backend/src/core/openapi-generator.ts`, `src/core/openapi.ts`, `src/core/route-collection.ts`
- [ADR-003](./03-api-keys.md): los scopes de las API keys en los esquemas de `security`.
- [ADR-004](./04-plugin-signing.md): el esquema `PluginManifest`.
- [ADR-013](./13-composition-and-access.md): el `access` de cada ruta, del que sale su `security`.

### Ejemplo completo

```typescript
// Estado compuesto después de composeTraitDescriptors:
const state = {
  crud_routes: [
    {
      method: "GET",
      path: "/classes/:className",
      handler: handleFind,
    },
  ],
  user_routes: [
    {
      method: "POST",
      path: "/users",
      handler: handleRegister,
      _openapi: {
        summary: "Registrar nuevo usuario",
        tags: ["Authentication"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["username", "password"],
                properties: {
                  username: { type: "string" },
                  password: { type: "string", format: "password" },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Created",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/ZenithUser" } },
            },
          },
          "409": { description: "Username ya existe" },
        },
      },
    },
  ],
  _openapi_schemas: {
    Tenant: {
      type: "object",
      properties: { id: { type: "string" }, plan: { type: "string" } },
    },
  },
};

const spec = generateOpenApiFromState(state, {
  title: "Acme CRM API",
  version: "2.0.0",
  serverURL: "https://api.acme.com",
  appId: "zen-acme",
});

// spec.paths["/users"].post.summary === "Registrar nuevo usuario"
// spec.paths["/classes/{className}"].get  ← path auto-converted
// spec.components.schemas.Tenant  ← from _openapi_schemas
```
