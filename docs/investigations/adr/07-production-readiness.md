---
description: "Cierro seis huecos antes de producción: MongoDBStore real, pruebas ERP y de seguridad que corren, adaptadores registrados y ejemplos que compilan."
tipo: adr
estado: aceptada
fecha: 2026-06-06
---

# ADR-007 — Limpieza para producción: almacén de API keys real, pruebas que corren y ejemplos que compilan

Cerré seis huecos concretos que quedaban después de las decisiones de arquitectura de las fases 0 y 1 (la fase 2.H
del plan de entonces). Cierra a medias el hallazgo H-8, el hueco de las pruebas ERP, los imports del boilerplate y
tres adaptadores sin registrar.

## Contexto

Con las decisiones grandes tomadas, Zenith todavía no se podía poner en producción por estos motivos:

| #   | Hueco                                                                                                                                    | Impacto                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| G-1 | `MongoDBStore` (ADR-003) era un stub que lanzaba `Error: not implemented`                                                                | Las API keys no funcionaban en producción con varios nodos                         |
| G-2 | `tests/integration/erp.test.ts` usaba el runner propio `ZenithTestSuite`, que **nunca ejecutaba** las pruebas al importarlo `deno test`  | 6 pruebas ERP daban "0 passed" en el CI                                            |
| G-3 | `tests/integration/security.test.ts` tenía el mismo problema                                                                             | 6 pruebas de seguridad daban "0 passed"                                            |
| G-4 | `src/adapters/{git,vault,lux-cache}.adapter.ts`, movidos en la fase 0.A, **no se importaban en `src/mod.ts`**                            | `Zen.Plugins.Git/Vault/CacheAdapter` no existían al arrancar, y fallaba sin avisar |
| G-5 | `example/zenith-backend-boilerplate/cloud/examples/*.ts` no pasaban `deno check` por tipos `unknown` y una API incorrecta                | Quien corría `deno check` sobre los ejemplos veía errores                          |
| G-6 | `09-custom-routes.ts` usaba `Zen.API.defineRoute("GET", path, handler)` (3 argumentos) y la API real es `defineRoute({...})` (un objeto) | El ejemplo no funcionaba al ejecutarlo                                             |

## Decisión

Arreglo los seis huecos así: un `MongoDBStore` real con import diferido y change streams, un puente de las suites
propias a `Deno.test`, el registro automático de los tres adaptadores en `src/mod.ts` y la corrección de los
ejemplos.

### MongoDBStore real con import diferido y change streams

En `src/security/api-keys/store.ts`:

- Implementación completa con el driver `npm:mongodb`, cargado con `await import()`.
- **Índices** idempotentes, creados en `init()`:
  - `id` UNIQUE (búsqueda O(log n));
  - `appId` (`listByApp` O(log n));
  - `expiresAt` TTL (`expireAfterSeconds: 0`): MongoDB borra las keys caducadas;
  - `rotationExpiresAt` TTL: lo mismo para el periodo de gracia de una rotación. **Nota del 2026-12-11:** ese
    índice nunca borró nada (la rotación guarda la fecha como cadena) y desde entonces `init()` lo quita: el registro
    de una key rotada se conserva para la revocación en cascada de [ADR-024](./24-api-keys-that-manage-keys.md).
- **Change streams** opcionales (`enableChangeStream: true`) que avisan a los otros nodos cuando una key se crea,
  se actualiza o se revoca. Necesitan un replica set.
- **Write concern** `majority` y **retryable writes** activados.
- **Patches saneados:** `update()` rechaza cambios en `id`, `hash`, `createdAt` y `createdBy`, como defensa en
  profundidad.
- **Serialización compatible con TTL:** `expiresAt` y `rotationExpiresAt` se convierten a `Date` antes de guardar;
  el TTL de MongoDB solo opera sobre `Date`, no sobre `string`.
- **Import diferido:** el driver `mongodb` (unos 5 MB) solo se carga si se instancia `MongoDBStore`. El desarrollo
  con un nodo y las pruebas no lo pagan.
- **Varias apps:** una sola colección para todas, filtrada por `appId` en las consultas.

Pruebas:

- **3 unitarias**, que corren siempre: validación del constructor, `init` obligatorio, configuración por defecto.
- **10 de integración**, que corren solo con `MONGO_TEST_URI`: ida y vuelta de `put`/`get`, filtro de `listByApp`,
  `update`, `delete`, comprobación del índice TTL y callback del change stream.

### Puente de las suites propias a `Deno.test`

En `tests/unit/zenith-test-runner.ts` añadí `ZenithTestSuite.getTests(): readonly TestCase[]`, que expone la lista
de pruebas al puente sin romper el encapsulado. El puente, en `erp.test.ts` y `security.test.ts`:

```ts
for (const [i, t] of suite.getTests().entries()) {
  Deno.test({
    name: `[erp] ${i + 1}. ${t.name}`,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const { ZenithTestHarness } = await import("../unit/zenith-test-runner.ts");
      const harness = await ZenithTestHarness.create(defaultOptions);
      try {
        await t.fn(harness);
      } catch (e) {
        throw new Error(`[erp] ${t.name} failed: ${(e as Error).message}`);
      }
    },
  });
}
```

- La ejecución suelta sigue funcionando: `if (import.meta.main) suite.run(...)`.
- `sanitizeOps: false, sanitizeResources: false` hace falta porque el harness crea timers y recursos que el runner
  de Deno limpiaría.

### Registro automático de los adaptadores en `src/mod.ts`

```ts
// Phase 0.A movió git/vault/lux-cache de plugins/ a src/adapters/.
// Como son plugins con side-effects (registran en ZenPlugins global),
// importarlos aquí garantiza que estén disponibles sin import manual.
import "./adapters/git.adapter.ts";
import "./adapters/vault.adapter.ts";
import "./adapters/lux-cache.adapter.ts";
```

- `git` y `vault` se registran siempre: solo añaden métodos a `ZenPlugins` y no hacen I/O.
- `lux-cache` comprueba `LUX_DB_URL` antes de activarse (`lux-cache.adapter.ts`).

### Ejemplos del boilerplate

- `01-user-auth.ts`, `02-rest-crud.ts`, `03-file-storage.ts`: `request.params` se convierte a un tipo explícito
  (`{ username?: string; ... }`) en lugar de `unknown`.
- `09-custom-routes.ts`: la llamada pasa de `(method, path, handler)` a `({ method, path, security, handler })`.

## Opciones consideradas

| Opción                                                                                                          | A favor                                                                                                           | En contra                                                                                         |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `MongoDBStore` con change streams (elegida)                                                                     | MongoDB ya es la base por defecto de Zenith (`databaseURI`); los change streams cubren varios nodos en una región | Necesita replica set para propagar cambios                                                        |
| Redis en lugar de MongoDB                                                                                       | Más rápido para búsquedas clave-valor                                                                             | No tiene change streams; replicar entre nodos pide Sentinel o Cluster, y es una dependencia nueva |
| Propagación de cambios propia en el cliente, portable a otras bases (PostgreSQL LISTEN/NOTIFY, binlog de MySQL) | Portable                                                                                                          | Cada base tiene su API: mucho código                                                              |
| Puente a `Deno.test` (elegida)                                                                                  | Conserva el patrón `suite.test(name, fn)` y se integra con el runner de Deno                                      | El puente usa algún `as any`                                                                      |
| `Deno.test.each()` o pruebas por tabla                                                                          | Idiomático en Deno                                                                                                | Obliga a reescribir todas las pruebas de la suite y rompe el patrón que se conoce de Jest/Mocha   |
| Registro automático de los adaptadores (elegida)                                                                | Simple; los tres son ligeros y `lux-cache` ya tiene su guarda                                                     | Se cargan aunque no se usen                                                                       |
| Adaptadores tras feature flags                                                                                  | Opt-in explícito                                                                                                  | Más complejidad para el desarrollador; la guarda `LUX_DB_URL` ya hace de flag                     |

Descarté Redis porque añadir una dependencia nueva no compensa teniendo MongoDB. Dejé para más adelante un
adaptador con LISTEN/NOTIFY de PostgreSQL.

## Consecuencias

- **G-1:** las API keys funcionan con varios nodos; los cambios se propagan por change streams.
- **G-2, G-3:** 12 pruebas más (6 ERP y 6 de seguridad) se ejecutan en el CI; antes, ninguna.
- **G-4:** `Zen.Plugins.Git/Vault/CacheAdapter` están disponibles al arrancar, sin errores silenciosos.
- **G-5, G-6:** `deno check example/...` pasa.
- `MongoDBStore` depende del driver `mongodb`; el import diferido evita cargarlo si no se usa.
- Los change streams necesitan un replica set. Con un solo nodo, `enableChangeStream: false` funciona y el TTL
  sigue operando.
- Sin `MONGO_TEST_URI`, las 10 pruebas de integración del almacén se saltan. Lo dice el propio archivo de prueba.
- Pendiente: el puente usa `as any` en algún punto porque los tipos del harness no están expuestos; quedó tiparlo
  entero.

### Cómo se pasa a `MongoDBStore`

1. **Desarrollo con un nodo:** `InMemoryStore` sigue siendo el valor por defecto; no hay que cambiar nada.
2. **Producción con varios nodos:** se cambia a `MongoDBStore` en el arranque:

```ts
// Antes
const apiKeyStore = new InMemoryStore();

// Después
const apiKeyStore = new MongoDBStore({
  uri: Deno.env.get("MONGO_URI")!,
  dbName: "zenith",
  enableChangeStream: true,
  onRemoteChange: (e) => {
    // Invalidar cache local cuando otra instancia modifica una key
    apiKeyCache.invalidate(e.appId);
  },
});
await apiKeyStore.init();
```

3. **Replica set de MongoDB:**

```bash
docker run -d --name zenith-mongo -p 27017:27017 mongo:7 --replSet rs0
docker exec zenith-mongo mongosh --eval 'rs.initiate()'
```

## Verificación

Los archivos que cambió la decisión:

| Archivo                                                                                                             | Cambio                                                  |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `src/security/api-keys/store.ts`                                                                                    | `MongoDBStore` real (unas 300 líneas más)               |
| `src/mod.ts`                                                                                                        | Los 3 imports de git, vault y lux-cache                 |
| `tests/unit/zenith-test-runner.ts`                                                                                  | Accesor `getTests()`                                    |
| `tests/integration/erp.test.ts`                                                                                     | Puente a `Deno.test`                                    |
| `tests/integration/security.test.ts`                                                                                | Puente a `Deno.test`                                    |
| `example/zenith-backend-boilerplate/cloud/examples/{01-user-auth,02-rest-crud,03-file-storage,09-custom-routes}.ts` | Tipos corregidos                                        |
| `tests/unit/mongodb-store.test.ts` (nuevo)                                                                          | 3 unitarias y 10 de integración; 1 ignorada sin MongoDB |

Entonces pasaban 178 pruebas (163 antes): 15 más, 3 unitarias de `MongoDBStore`, 6 ERP y 6 de seguridad. Las
ignoradas pasaron de 8 a 9, por la que explica cómo activar las de integración.

En 2026-12 comprobé en el código que siguen ahí: los índices, `w: "majority"`, `retryWrites` y el `await
import("mongodb")` de `store.ts`; `getTests()` y el puente de `erp.test.ts`; los tres imports de `src/mod.ts`; la
guarda `LUX_DB_URL`; y `tests/unit/mongodb-store.test.ts`.

> **Nota del 2027-01-01.** De esa lista ya no están `getTests()`, `zenith-test-runner.ts`, `erp.test.ts` ni
> `security.test.ts`: sus pruebas son hoy `Deno.test` normales. Tampoco `lux-cache.adapter.ts`, cuya caché lleva ahora la
> pieza `cache`; `src/mod.ts` importa solo los de git y vault.

## Lo que no he comprobado

- Las cifras de pruebas (178, 163, 9 ignoradas) son las de 2026-06-06; hoy el número es otro y no las he vuelto a
  contar.
- La latencia de propagación por change streams (el documento original decía menos de un segundo) no la he medido.
- El tamaño del driver `mongodb` (unos 5 MB) es aproximado.

## Referencias

- [ADR-003](./03-api-keys.md): define la interfaz `ApiKeyStore`.
- [ADR-001](./01-folder-unification.md): movió git, vault y lux-cache a `src/adapters/`.
- H-8 de `06_security_microservices_audit.md` (cierre parcial). Ese documento ya no está en el repositorio, y la
  [auditoría previa](../previas/06-security-microservices-audit.md) que sí está no tiene un H-8.
- https://www.mongodb.com/docs/drivers/node/current/fundamentals/connection/
- https://www.mongodb.com/docs/manual/changeStreams/
- https://www.mongodb.com/docs/manual/core/index-ttl/
