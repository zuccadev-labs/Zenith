---
description: "Cada concepto del monorepo (CLI, plugins, pruebas, ejemplos) tiene una sola carpeta canónica."
tipo: adr
estado: aceptada
fecha: 2026-06-06
---

# ADR-001 — Una sola carpeta por concepto en el monorepo

> **Nota del 2026-11-26.** La decisión se aplicó, pero las rutas de carpetas que cita ya no son las del repositorio.

## Contexto

El monorepo tenía cuatro conceptos repartidos en varias carpetas, y no había forma de saber cuál era la oficial:

| # | Concepto       | Ubicaciones encontradas                                                                                   | Estado antes                                  |
| - | -------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 1 | CLI            | `zenith-cli/`, `cli/`, `zenith-backend/src/cli/`                                                          | 3 copias distintas                            |
| 2 | Plugins        | `zenith-backend/src/plugins/`, `zenith-backend/plugins/`                                                  | 2 copias (distinto contenido)                 |
| 3 | Tests          | `zenith-backend/tests/`, `zenith-backend/src/test/`                                                       | 2 copias (test runner duplicado)              |
| 4 | Examples/Cloud | `zenith-backend/example/zenith-backend-boilerplate/`, `zenith-backend/examples/`, `zenith-backend/cloud/` | 3 ubicaciones con responsabilidades mezcladas |

Lo que eso rompía:

- **Dónde va cada cosa:** no había respuesta única a «¿dónde agrego un comando del CLI?» o «¿dónde van las
  pruebas?», ni para una persona ni para un LLM.
- **Imports:** `tests/integration/*.test.ts` importaba `../../src/test/zenith-test-runner.ts`, una ruta que
  desaparecía con la unificación.
- **Descubrimiento de barrits:** `barrits.config.ts` escaneaba `plugins/**/*.ts` en la raíz, pero los plugins
  reales vivían en `src/plugins/`.
- **Compilación doble:** `cli/` y `zenith-cli/` no compartían estado ni `deno.json`.

## Decisión

Cada concepto tiene una sola carpeta. El layout canónico queda así:

```
Zenith/
├── zenith-cli/                          # CLI unificado (single entrypoint)
│   ├── deno.json                        # Configuración propia del CLI
│   ├── mod.ts                           # Dispatcher unificado (init/dev/compile/agent/plugins:lock)
│   ├── ai_harness.ts                    # LLM Function Calling
│   ├── commands/
│   │   ├── zen.ts                       # init / dev / compile (developer)
│   │   ├── agent.ts                     # AI Agent (interactive / daemon)
│   │   └── plugins-lock.ts              # Integridad SHA-256 de plugins
│   └── README.md
│
├── zenith-backend/                      # Core backend
│   ├── deno.json
│   ├── src/
│   │   ├── core/                        # Pipeline, Router, Cloud, Errores, OpenAPI
│   │   ├── traits/                      # 28 traits (auth, billing, security, etc.)
│   │   ├── adapters/                    # ★ AHORA incluye git, vault, lux-cache
│   │   ├── plugins/                     # ★ BIZ plugins: CRM, ERP, Ecommerce
│   │   ├── migrations/
│   │   └── mod.ts
│   ├── cloud/                           # User's own Cloud Code (runtime)
│   ├── tests/                           # ★ UNIFIED — unit/, integration/, load/
│   │   ├── unit/zenith-test-runner.ts
│   │   ├── integration/
│   │   │   ├── engine.test.ts           # (ex src/test/integration.test.ts)
│   │   │   ├── erp.test.ts
│   │   │   └── security.test.ts
│   │   └── load/api_load.js
│   ├── example/zenith-backend-boilerplate/  # ★ ÚNICO ejemplo
│   │   ├── cloud/
│   │   │   ├── main.ts
│   │   │   ├── functions.ts, jobs.ts, webhooks.ts
│   │   │   ├── triggers/
│   │   │   ├── examples/01..09-*.ts     # Ejemplos por capacidad
│   │   │   └── ubb_main.example.ts      # (movido desde examples/)
│   │   ├── plugins/
│   │   └── zen.config.ts
│   ├── docs/, scripts/, bin/
│   └── zenith-cluster/, zenith-sfu/     # Subbinarios
```

### Reglas para lo que venga

| Concepto                       | Ubicación canónica                                   | Prohibido                           |
| ------------------------------ | ---------------------------------------------------- | ----------------------------------- |
| CLI                            | `zenith-cli/`                                        | Crear otro `cli/`, `bin/cli/`, etc. |
| Test runner                    | `zenith-backend/tests/unit/`                         | Crear `src/test/`                   |
| Adaptadores de infraestructura | `zenith-backend/src/adapters/`                       | Crear `plugins/*adapter*`           |
| Plugins de negocio             | `zenith-backend/src/plugins/`                        | Crear `plugins/` en raíz            |
| Cloud Code del usuario         | `zenith-backend/cloud/` o `<proyecto>/cloud/`        | Mezclar con examples                |
| Ejemplos                       | `zenith-backend/example/zenith-backend-boilerplate/` | Crear carpeta `examples/` (plural)  |

### Movimientos de archivos

| Origen                           | Destino                                                        | Motivo                                     |
| -------------------------------- | -------------------------------------------------------------- | ------------------------------------------ |
| `src/test/zenith-test-runner.ts` | `tests/unit/zenith-test-runner.ts`                             | El test runner no es código fuente         |
| `src/test/integration.test.ts`   | `tests/integration/engine.test.ts`                             | Renombrado para evitar colisión conceptual |
| `plugins/git.adapter.ts`         | `src/adapters/git.adapter.ts`                                  | Es un adaptador, no un plugin              |
| `plugins/vault.adapter.ts`       | `src/adapters/vault.adapter.ts`                                | Es un adaptador, no un plugin              |
| `plugins/lux-cache.adapter.ts`   | `src/adapters/lux-cache.adapter.ts`                            | Es un adaptador, no un plugin              |
| `src/cli/lockfile.ts`            | `zenith-cli/commands/plugins-lock.ts`                          | Es un comando del CLI                      |
| `cli/zenith-cli.ts`              | `zenith-cli/commands/agent.ts`                                 | Renombrado: era el agente de IA            |
| `examples/ubb_main.example.ts`   | `example/zenith-backend-boilerplate/cloud/ubb_main.example.ts` | Ejemplos en un solo lugar                  |

### Imports actualizados

- `src/adapters/*.ts` (3 archivos): `from "../src/core/cloud.ts"` → `from "../core/cloud.ts"`.
- `tests/integration/erp.test.ts`, `security.test.ts`: `from "../../src/test/..."` → `from "../unit/..."`.
- `tests/integration/security.test.ts`: quité 6 imports de traits que aún no existían (CircuitBreaker, JobQueue,
  etc.); eran deuda de `implementation_plan.md`.

### Configuración

- `zenith-backend/barrits.config.ts`: el descubrimiento pasa de `plugins/**/*.ts` (raíz) a `src/plugins/**/*.ts`.
- `zenith-cli/deno.json`: nuevo, con la tarea `compile` apuntando a `../bin/zenith.exe`.
- `zenith-cli/zen.ts`: exporta `run(command)` para que lo llame el dispatcher.
- `zenith-cli/mod.ts`: el dispatcher unificado, nuevo.

### Carpetas eliminadas

- `zenith-backend/plugins/` (raíz)
- `zenith-backend/examples/` (plural)
- `zenith-backend/src/test/`
- `zenith-backend/src/cli/`
- `cli/` (raíz del monorepo)

## Consecuencias

- Cada cosa tiene un sitio y la pregunta «¿dónde agrego un comando del CLI?» tiene una sola respuesta.
- `deno compile` del CLI produce un único binario con los tres grupos de comandos.
- Un solo workflow de GitHub Actions para pruebas, lint y build.
- Los imports que rompía la mudanza eran 5 archivos, y los actualicé en el mismo cambio.

Quedó pendiente al cerrar este ADR:

1. `example/zenith-backend-boilerplate/cloud/main.ts` importaba `examples/01..09-*.ts` y
   `triggers/{database,files,auth,media}.ts`, que no existían. El boilerplate estaba roto: había que completarlo o
   simplificarlo.
2. Los adaptadores movidos a `src/adapters/` (git, vault, lux-cache) no se registraban solos en `mod.ts`; faltaba
   añadirlos a la composición.
3. `zenith-cli/mod.ts` importa `"./ai_harness.ts"`; la ruta relativa siguió siendo válida tras la mudanza.

## Verificación

Los comandos que usé al aplicar el cambio:

```bash
# 1. Verificar que Deno reconoce la nueva estructura
cd zenith-cli && deno check mod.ts

# 2. Verificar que los tests compilan
cd ../zenith-backend && deno check tests/integration/erp.test.ts

# 3. Verificar que no quedan carpetas duplicadas
ls -la zenith-backend/  # NO debe tener: plugins, examples, src/test, src/cli
ls -la /                # NO debe tener: cli
```

Hoy no valen tal cual: el layout cambió después (ver la nota del principio). Las carpetas eliminadas siguen sin
existir; el resto del árbol de arriba no lo he vuelto a contrastar con el repositorio.

## Referencias

- [La introducción previa](../previas/00-intro.md): la filosofía del monorepo.
- [La arquitectura previa](../previas/03-zenith-architecture.md): la arquitectura del núcleo.
- `implementation_plan.md`, sección «Lo que Tenemos»: el inventario de antes. No está versionado.
