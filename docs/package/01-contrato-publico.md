---
description: "Qué exporta cada paquete publicado de Zenith y qué cuenta como cambio incompatible."
tipo: referencia
---

# ¿Qué exporta cada paquete y qué cuenta como cambio incompatible?

Lo que está en `exports` de su manifiesto y nada más: un archivo que no aparece ahí no es parte del paquete aunque
se pueda importar desde el repositorio.

## Resumen

| Paquete | Entrada | Contenido |
|---|---|---|
| `@zuccadev-labs/zenith` | `.` | `Zen` (Cloud, DB, Config, Logger, Shell, App…), `createZenithApp(config)`, `selectTraits`, `ZenithError` y `ZenithErrorCode`, los tipos de Cloud Code (`CloudFunctionHandler`, `CloudFunctionRequest`, `CloudFunctionResponse`, `CloudValidator`…), `signInternalToken` y `verifyInternalToken`, las celdas (`DurableObject`, `generateCelldProject`, `celldDeploy`…), los plugins (`installEcommercePlugin`, `installCRMPlugin`, `installERPPlugin`) y sus migraciones (`ecommerceOwnerIdMigration`, `erpOrderClassMigration`), los traits de negocio y los adaptadores |
| | `./openapi` | `generateProjectOpenApi(config)`: la especificación de un proyecto sin arrancarlo |
| | `./plugin-signing` | Firma Ed25519 de plugins y almacén de confianza, el que usa `zen plugin` |
| `@zuccadev-labs/zenith-cli` | `.` | `main(argv, binary)`, `VERSION` y la tabla de comandos (`COMMANDS`, `commandTable`, `helpText`), para incrustar el CLI |
| | `./zen` | El ejecutable `zen` |
| `@zuccadev-labs/zenith-client` | `.` | `Zenith`, `ZenithObject`, `ZenithQuery`, `ZenithUser`, `ZenithFile`, `ZenithAPIKey`, `ZenithCloud`, `ZenithError`, `ZenithErrorCode`; `ZenithStorage` y los adaptadores `WebStorageAdapter`, `MemoryStorageAdapter`, `CookieStorageAdapter`; `ZenithLiveQueryClient`, su instancia `LiveQueryClient` y `ZenithLiveQuerySubscription`; `ZenithMediaRoom`; `ZenithE2EE`, sus almacenes de claves (`MemoryE2EEKeyStore`, `IndexedDBE2EEKeyStore`) y `E2EE_ALGORITHMS`; los módulos de negocio (`ZenithCRM`, `ZenithERP`, `ZenithNotifications`, `ZenithFavoritesTags`, `ZenithWebhooks`, `ZenithCSV`, `ZenithEmail`, `ZenithCalendar`, `ZenithAutomation`) |
| | `./react` | `ZenithProvider`, `useZenithContext`, `useZenithUser`, `useZenithQuery`, `useZenithFile`, `useZenithMedia`, `userStore` |
| `@zuccadev-labs/create-zenith` | `bin` | `create-zenith`, que comprueba Deno y llama a `zen init` |

## Valores y restricciones

- Las cuatro versiones están por debajo de 1.0. Según SemVer, una versión menor (`0.2` → `0.3`) puede romper la
  compatibilidad; cuando lo haga, el `CHANGELOG.md` lo dice en «Changed» o «Removed».
- Además de los `exports`, son contrato la API HTTP que documenta la OpenAPI de cada servidor y los códigos de
  `ZenithErrorCode` ([Errores](../users/09-errores.md)): un cliente de Parse depende de ellos.
- `zen init` escribe `"@zuccadev-labs/zenith": "jsr:@zuccadev-labs/zenith@^<ENGINE_VERSION>"`. Subir la versión
  menor del motor sin subir `ENGINE_VERSION` en `zenith-cli/zen.ts` deja los proyectos nuevos en la anterior; un
  test de `zenith-cli/tests/cli.test.ts` falla si `ENGINE_VERSION` no es la de `zenith-backend/deno.json`.
- `GET /version` responde la versión de `zenith-backend/src/version.ts`; `tests/unit/version.test.ts` (en
  `zenith-backend/`) falla si no coincide con la de `deno.json`.

## Ver también

- [Publicación](./README.md).
- `tools/docs-coverage.ts` falla si una entrada de `exports` no aparece en el README de su paquete ni en `docs/users`.
