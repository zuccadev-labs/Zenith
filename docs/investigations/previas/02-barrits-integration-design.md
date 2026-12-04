---
description: "Investigación previa al código actual: cómo pensaba usar los traits y la composición determinista de barrits para que ni un LLM ni una persona conecten piezas a mano."
tipo: investigacion
estado: histórica
fecha: 2026-05-21
---

# ¿Cómo encajan los traits de barrits en Zenith?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).

Cada pieza de Zenith es un trait de `@zuccadev-labs/barrits` que declara qué ofrece, qué consume, qué estado maneja
y con qué choca; barrits compone los traits y falla antes de arrancar si un contrato no se cumple. Así ni un LLM ni
yo conectamos módulos a mano. Sigue a [qué tomo de Parse Server](./01-parse-server-architecture-analysis.md).

## Lo que me planteé

Cuando un LLM ayuda a programar, se inventa conexiones entre módulos: si le pido que conecte la autenticación con
la base de datos, supone clases, inyecta dependencias que no existen o llama a métodos `save()` o `find()` que no
son los de la API real del proyecto. Lo llamo el «impuesto de alucinación».

La pregunta era cómo quitarle a quien escribe el código (un agente o una persona) la decisión de cómo se conectan
los componentes, y dejarle solo la de qué componentes usa.

## Qué comparé

Parse Server resuelve la conexión con herencia: una clase base `AdaptableController` de la que cuelgan los
controladores. Barrits propone composición pura con contratos declarativos. Un trait define:

1. **Qué ofrece** (`provides`).
2. **Qué consume** (`consumes`).
3. **Qué estado maneja** (`state`).
4. **Con qué entra en conflicto** (`conflicts`).

Quien escribe código no orquesta dependencias: define traits. Barrits analiza el árbol sintáctico (AST), valida que
los contratos se cumplan y compone los traits al compilar o al arrancar.

## Qué decidí

### Todo módulo es un trait

Todo módulo de Zenith se exporta con `createTraitDescriptor`. Así barrits lee sus metadatos y construye el grafo de
descubrimiento antes de ejecutar nada.

Un trait de base de datos:

```typescript
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { MongoClient } from "npm:mongodb";

export const databaseTrait = createTraitDescriptor({
  name: "ZenithDatabase",
  provides: ["database-crud", "database-schema"],
  state: ["connectionPool"],
  runtime: "deno",
  create: (deps) => {
    // El estado interno y conexión
    let db: any = null;

    return {
      connect: async (uri: string) => {
        const client = new MongoClient(uri);
        await client.connect();
        db = client.db();
      },
      // Operaciones REST Puras
      find: async (className: string, query: any) => {
        return db.collection(className).find(query).toArray();
      },
      insert: async (className: string, data: any) => {
        return db.collection(className).insertOne(data);
      },
    };
  },
});
```

Y uno de autenticación que lo consume:

```typescript
import { createTraitDescriptor } from "@zuccadev-labs/barrits";

export const authTrait = createTraitDescriptor({
  name: "ZenithAuth",
  provides: ["auth-session"],
  consumes: ["database-crud"], // <- Contrato estricto
  conflicts: ["legacy-auth"],
  create: (deps) => {
    return {
      login: async (username, password) => {
        // La dependencia deps.database está garantizada por Barrits
        // Si no se provee en la composición, el servidor no arranca.
        const user = await deps["database-crud"].find("User", { username });
        if (!user) throw new Error("Not found");
        // ...validación de password
        return "session_token_jwt";
      },
    };
  },
});
```

### Un pipeline en lugar de Express

Parse Server encadena middlewares de Express. En Zenith el flujo HTTP es un `composePipeline` de barrits:

```typescript
import { composePipeline } from "@zuccadev-labs/barrits";

// Un pipeline funcional puro, sin dependencias de Express
export const requestPipeline = composePipeline(
  initialRequest,
  (req) => applyCORS(req),
  (req) => validateHeaders(req),
  (req) => resolveAuth(req),
  (req) => enforceRateLimit(req),
  (req) => dispatchToRouter(req),
);
```

### La resolución, antes de ejecutar

Al compilar Zenith con `deno compile`, el analizador de AST de barrits recorre el código buscando estas
definiciones. Si un agente añade un trait de IA (`AITrait`) que consume `vector-database` y nadie compone un trait
que lo ofrezca, barrits da un error de compilación explícito en lugar de un fallo en tiempo de ejecución.

### El motor es una función de composición

El orquestador no es una clase `Server` pesada como en Parse, sino una función que compone:

```typescript
import { composeTraitDescriptors } from "@zuccadev-labs/barrits";

export function createZenithServer(config: ZenithConfig) {
  // 1. Recolectar todos los traits base
  const baseTraits = [
    config.databaseAdapter || mongoDatabaseTrait,
    config.cacheAdapter || denoKVCacheTrait,
    authTrait,
    schemaTrait,
  ];

  // 2. Añadir plugins del usuario
  const allTraits = [...baseTraits, ...(config.plugins || [])];

  // 3. Barrits compone y valida
  // Si hay un conflicto (ej. dos adapters de DB proveen 'database-crud'), fallará rápido.
  const zenithEngine = composeTraitDescriptors({
    input: allTraits,
    conflictStrategy: "error",
  });

  // 4. Retornar el motor listo para escuchar (Deno.serve)
  return zenithEngine;
}
```

### Las reglas para los agentes

Para que la idea funcione, todo agente que trabaje en el código de Zenith debía cumplir cuatro reglas:

1. **Nada de instanciar clases globales.** No `const db = new DatabaseController()`, sino declarar
   `@barrits-consumes database-crud` y recibir la dependencia inyectada.
2. **El estado es del trait.** El estado mutable (cachés, conexiones) se declara en `state: []` del descriptor. No
   se exportan variables `let` o `var` de módulo.
3. **Transformaciones inmutables.** Cada paso del pipeline recibe un dato y devuelve un objeto nuevo; no muta la
   petición ni la respuesta.
4. **Metadatos en JSDoc** cuando el trait se define por programa:

   ```typescript
   /**
    * @barrits-trait
    * @barrits-provides cloud-functions
    * @barrits-consumes database-crud
    */
   ```

Lo siguiente era trazar el flujo de datos completo (petición → router → lógica → base de datos) con esta idea, en
[la arquitectura del núcleo](./03-zenith-architecture.md).

## Qué descarté

- **La herencia de Parse Server** (`AdaptableController` como clase base): jerarquía rígida y validación por
  reflexión.
- **Dejar que el agente orqueste las dependencias**: es justo lo que produce las conexiones inventadas.

## Lo que no he comprobado

- Los ejemplos de código son de diseño, no del motor: `ZenithDatabase`, `ZenithAuth` y `createZenithServer` no
  existen con esa forma. Las piezas de hoy están en `zenith-backend/src/traits/catalog.ts`.
- No medí cuánto reducen los contratos los errores de un LLM; es la hipótesis de partida, no un resultado.
