---
description: "Cerrar la paridad con la API REST de Parse Server en la fase 4.0 con /batch, /jobs y /cloud_code/jobs."
tipo: adr
estado: sustituida
fecha: 2026-06-06
---

# ADR-009 — Cerrar la paridad con la API REST de Parse Server

> **Nota del 2026-11-26.** Superada: `/batch` y `/jobs`, que aquí figuran como pendientes, ya existen, y varias rutas
> que da por hechas (`/config`, `/serverInfo`) llegaron después. Lo vigente: [Migrar desde Parse Server](../../users/16-migrar-desde-parse-server.md).

Me comprometí a cerrar en la fase 4.0 los tres huecos que quedaban para igualar la API REST de Parse Server:
`/batch`, `/jobs` y `/cloud_code/jobs`.

## Contexto

La auditoría de paridad de la fase 3.C (`03_api_parity_audit.md`) situaba a Zenith en un **90 %** de paridad con
la API REST de Parse Server. El hueco se concentraba en tres funciones:

1. **`POST /batch`**: varias operaciones atómicas en una petición (hasta 50 por llamada).
2. **`POST /jobs`** y **`POST /jobs/<name>`**: lanzar trabajos en segundo plano a demanda.
3. **`GET/POST /cloud_code/jobs`**: gestión de la programación (CRUD de trabajos de tipo cron).

Los SDK oficiales de Parse las usan en algunos flujos de varios pasos (registro y permiso ACL, registro y
asignación de rol…), y también las herramientas de backend que dependen del programador de trabajos.

## Decisión

Cierro los tres huecos en la **fase 4.0** (objetivo: T3 de 2026):

1. **`/batch`:** en `core/pipeline.ts`, que ya admite secuencias transaccionales. Un trait nuevo,
   `traits/rest/batch.trait.ts`, llama al pipeline con `atomic=true`.
2. **`/jobs`:** una ruta `POST /jobs` en `traits/queue/job-queue.trait.ts` que encola el trabajo en la
   infraestructura de `queue.trait.ts`.
3. **`/cloud_code/jobs`:** un sub-trait nuevo, `traits/cloud/scheduler.trait.ts`, sobre una colección `cron` de
   MongoDB que vigila un único líder.

Cada función lleva:

- Un trait nuevo con sus metadatos OpenAPI completos.
- Pruebas de integración en `tests/integration/`.
- Un runbook en `docs/runbooks/`.
- Una entrada en `CHANGELOG.md`.

## Consecuencias

- Se alcanzaría la paridad completa con la API REST de Parse Server.
- Los SDK oficiales funcionarían sin cambios en los flujos con `batch` y con trabajos programados.
- Queda la base para programaciones más avanzadas (por ejemplo, exportaciones periódicas).
- La fase 4.0 se alarga unas 3 semanas.
- Superficie de ataque nueva: las expresiones cron que lleguen de usuarios sin confianza hay que validarlas.
- Es solo añadir: quien ya usa Zenith no se ve afectado.

## Verificación

En 2026-12 comprobé en el código cómo quedó: `POST /batch` está en `traits/rest/crud.trait.ts` y `/jobs/:jobName`
en `traits/cloud/cloudcode.trait.ts`, no en los traits nuevos que preveía esta decisión. Ni `/config`, ni
`/serverInfo`, ni `/cloud_code/jobs` existen.

**Nota del 2027-01-01:** `/config`, `/serverInfo` y la programación de jobs ya existen.

## Lo que no he comprobado

- La cifra del 90 % (y el 7 % de hueco, que no cuadra con ella) salía de una auditoría que ya no está en el
  repositorio.

## Referencias

- [Migrar desde Parse Server](../../users/16-migrar-desde-parse-server.md): lo vigente.
- `docs/development/03_api_parity_audit.md`: la auditoría de paridad; ya no existe.
