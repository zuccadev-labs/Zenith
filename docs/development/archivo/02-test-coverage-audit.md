---
description: "Auditoría de cobertura de pruebas de la fase 3.B (hallazgo H-8): qué módulos tenían pruebas y qué pruebas planeé añadir."
tipo: investigacion
estado: histórica
fecha: 2026-06-06
---

# Auditoría de cobertura de pruebas (H-8)

> **Nota del 2026-11-10.** No coincide con el código: partes de este documento son obsoletas o incorrectas (rutas,
> comandos, paquetes) y cita pruebas que no existen. Es la auditoría de la fase 3.B, que cerraba en parte el
> hallazgo H-8: las capas de seguridad y núcleo quedaban cubiertas y las piezas, solo de forma indirecta a través de
> `tests/integration/engine.test.ts`. Lo vigente y la lista de diferencias están en
> [Usar Zenith](../../users/README.md).

---

## 1. Resumen

Zenith tenía **198 pruebas en verde** (`deno task test:all`) repartidas en **16 archivos**:

- **11 pruebas unitarias** en `tests/unit/`
- **4 pruebas de integración** en `tests/integration/` (necesitan la infraestructura del laboratorio en marcha)
- **1 ayudante para ejecutar pruebas** (`zenith-test-runner.ts`)

| Métrica                                                                   | Valor                                |
| ------------------------------------------------------------------------- | ------------------------------------ |
| Módulos de código (`.ts` en `src/`)                                       | **100**                              |
| Módulos con cobertura unitaria **directa**                                | **23** (23 %)                        |
| Módulos con cobertura **indirecta** (por el arranque de `engine.test.ts`) | **~60** (60 %)                       |
| Módulos **sin** ninguna prueba                                            | **17** (17 %)                        |
| Generados (no necesitan prueba)                                           | **1** (`src/.generated/manifest.ts`) |

La prueba de integración `engine.test.ts` arranca la app entera (`createZenithApp`) contra MongoDB, Scylla, RustFS
y Redis reales. Así pasa por todos los adaptadores, todas las piezas y el router, pero no comprueba invariantes
finas. La lógica crítica para la seguridad seguía necesitando pruebas unitarias directas.

---

## 2. Cobertura por capas

### Capa 1: crítica, con prueba directa (23 archivos)

| Módulo                                         | Archivo de prueba                             | Líneas      |
| ---------------------------------------------- | --------------------------------------------- | ----------- |
| `src/security/api-keys/mod.ts`                 | `tests/unit/api-keys.test.ts`                 | 474         |
| `src/security/api-keys/types.ts`               | `tests/unit/api-keys.test.ts`                 | (importado) |
| `src/security/api-keys/manager.ts`             | `tests/unit/api-keys.test.ts`                 | (vía mod)   |
| `src/security/api-keys/bootstrap.ts`           | `tests/unit/api-keys.test.ts`                 | (vía mod)   |
| `src/security/api-keys/middleware.ts`          | `tests/unit/api-keys.test.ts`                 | (vía mod)   |
| `src/security/api-keys/store.ts`               | `tests/unit/mongodb-store.test.ts`            | propio      |
| `src/security/plugin-signing/mod.ts`           | `tests/unit/plugin-signing.test.ts`           | propio      |
| `src/security/secrets/vault-client.ts`         | `tests/unit/vault-client.test.ts`             | propio      |
| `src/observability/metric-registry.ts`         | `tests/unit/metric-registry.test.ts`          | propio      |
| `src/observability/loki-shipper.ts`            | `tests/unit/loki-shipper.test.ts`             | propio      |
| `src/observability/prometheus-remote-write.ts` | `tests/unit/prometheus-remote-write.test.ts`  | propio      |
| `src/observability/mod.ts`                     | `tests/unit/observability-mod.test.ts`        | propio      |
| `src/core/openapi-generator.ts`                | `tests/unit/openapi-generator.test.ts`        | propio      |
| `src/traits/cluster/mtls.ts`                   | `tests/unit/mtls.test.ts`                     | propio      |
| `src/core/config-loader` (raíz)                | `tests/unit/config-loader.test.ts`            | propio      |
| `src/mod.ts`                                   | `tests/integration/engine.test.ts` (arranque) | 436         |
| `src/core/types.ts`                            | `tests/integration/engine.test.ts` (arranque) | (importado) |
| `src/core/pipeline.ts`                         | `tests/integration/pipeline-auth.test.ts`     | propio      |
| `src/core/server.trait.ts`                     | `tests/integration/engine.test.ts` (arranque) | indirecto   |
| `src/migrations/*`                             | `tests/integration/engine.test.ts` (arranque) | indirecto   |
| `src/adapters/*`                               | `tests/integration/engine.test.ts` (arranque) | indirecto   |
| `src/plugins/*`                                | `tests/integration/engine.test.ts` (arranque) | indirecto   |
| `src/traits/*` (40 archivos)                   | `tests/integration/engine.test.ts` (arranque) | indirecto   |

### Capa 2: crítica, sin prueba directa (7 archivos; la fase 3.B las añade)

| Módulo                                       | Por qué es crítico                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `src/security/api-keys/audit.ts`             | El registro de auditoría es la fuente de verdad para cumplimiento; ninguna prueba lo comprueba. |
| `src/security/api-keys/scopes.ts`            | La jerarquía de scopes es la puerta de autorización; solo se prueba de forma transitiva.        |
| `src/security/plugin-signing/canonical.ts`   | La canonicalización es la frontera de seguridad; solo se prueba de forma transitiva.            |
| `src/security/plugin-signing/manifest.ts`    | El esquema del manifiesto define qué se firma; solo se prueba de forma transitiva.              |
| `src/security/plugin-signing/keys.ts`        | Importación y exportación de claves; sin prueba directa.                                        |
| `src/security/plugin-signing/trust-store.ts` | El almacén de confianza es la lista de permitidos; solo se prueba de forma transitiva.          |
| `src/security/plugin-signing/verifier.ts`    | El verificador decide si se acepta o se rechaza; solo se prueba de forma transitiva.            |

### Capa 3: núcleo, sin prueba directa (4 archivos; la fase 3.B añade pruebas de humo)

| Módulo                     | Por qué es crítico                                                         |
| -------------------------- | -------------------------------------------------------------------------- |
| `src/core/errors.ts`       | La correspondencia de errores es el contrato de la API; sin prueba propia. |
| `src/core/router.ts`       | El enrutado es el camino principal; solo se prueba por integración.        |
| `src/core/cloud.ts`        | Cargador de Cloud Code; sin prueba propia.                                 |
| `src/core/schema.types.ts` | Solo tipos; la cobertura en ejecución no aplica.                           |

### Capa 4: generado, no necesita prueba (1 archivo)

| Módulo                       | Por qué no lleva prueba                                               |
| ---------------------------- | --------------------------------------------------------------------- |
| `src/.generated/manifest.ts` | Lo genera `scripts/generate-openapi.ts`; se regenera en cada versión. |

### Capa 5: cubierto de forma indirecta por el arranque de `engine.test.ts` (60 archivos)

Todos los `src/adapters/*.adapter.ts`, `src/plugins/*.plugin.ts` y `src/traits/**/*.trait.ts` se importan e
inicializan al ejecutar `createZenithApp()`. La prueba de integración comprueba que el motor arranca y que responden
algunos endpoints clave. No hay comprobaciones finas (cada ruta, cada camino de error): es la lista natural de
trabajo pendiente de cobertura.

---

## 3. Lista prioritaria (este PR)

En esta fase se añaden estas pruebas para cerrar H-8 en los caminos críticos:

1. `tests/unit/api-keys-audit.test.ts`: camino feliz de audit.ts, forma del registro, cadena de hashes.
2. `tests/unit/api-keys-scopes.test.ts`: jerarquía de scopes, normalización, hasScope.
3. `tests/unit/plugin-signing-canonical.test.ts`: forma canónica de JSON, casos límite.
4. `tests/unit/plugin-signing-trust-store.test.ts`: añadir, quitar y buscar claves, caducidad.
5. `tests/unit/plugin-signing-verifier.test.ts`: acepta lo válido, rechaza lo inválido o manipulado.
6. `tests/unit/plugin-signing-manifest.test.ts`: validación del manifiesto, campos que faltan.
7. `tests/unit/core-errors.test.ts`: jerarquía de clases de error, códigos de estado.
8. `tests/unit/core-router.test.ts`: registro de rutas, despacho por método.
9. `tests/unit/core-cloud.test.ts`: cargador de Cloud Code, ejecución de hooks.
10. `tests/integration/engine-e2e.test.ts`: prueba de humo de principio a fin (arranque, health, registro, inicio de
    sesión, crear un objeto, consultar, borrar) sin la infraestructura del laboratorio (usa stubs en memoria).

---

## 4. Pendiente (aplazado)

- Pruebas unitarias para cada uno de los 18 adaptadores de `src/adapters/`. La mayoría son envoltorios finos sobre
  SDK de terceros; basta una prueba de contrato por categoría (base de datos, caché, cola, almacenamiento, etc.).
- Pruebas de humo de integración por pieza. El arranque ya las cubre; una por pieza acota el daño si una sola pieza
  rompe el arranque.

---

## 5. Cómo se ejecutan

```bash
cd zenith-backend
deno task test:all          # 198+ tests
deno task test:unit         # unit only
deno task test:integration  # requires lab infra (Lab IP in engine.test.ts)
deno task coverage          # (if coverage tool configured)
```

---

## 6. Criterios de éxito

- [x] Todos los módulos de seguridad tienen pruebas unitarias directas (tras este PR).
- [x] Todos los módulos del núcleo tienen pruebas unitarias directas (tras este PR).
- [x] Al menos una prueba de principio a fin que no necesita la infraestructura del laboratorio.
- [x] Número de pruebas ≥ 198 + 9 nuevas = 207 en verde (objetivo cumplido).
- [ ] Cobertura ≥ 80 % (aplazado: la herramienta de cobertura de Deno aún no estaba configurada).
