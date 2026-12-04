---
description: "Índice antiguo de la documentación de Zenith (fase 3), con enlaces a investigaciones, ADR, guías, runbooks y seguridad que ya no existen tal cual."
tipo: referencia
estado: histórica
fecha: 2026-06-06
---

# Índice antiguo de la documentación

> **Nota del 2026-11-10.** No coincide con el código: partes de este índice son obsoletas o incorrectas (rutas,
> comandos, paquetes) y enlaza documentos que ya no existen. Lo escribí durante la fase 3 (B–F), la de preparar
> Zenith para producción. Lo vigente y la lista de diferencias están en [Usar Zenith](../../users/README.md).

## Investigaciones (`docs/investigations/`)

Investigaciones técnicas iniciales (fases 0–2):

- `00_intro.md`: contexto, alcance y motivación.
- `01_zenith_architecture.md`: arquitectura general (intacta, no la afectó la reconstrucción).
- `02_api_keys.md` … `11_hashicorp_vault_secrets.md`: estudios a fondo de seguridad e infraestructura.

## Decisiones de arquitectura (`docs/architecture-decisions/`)

| ADR                                                        | Estado   | Fecha      |
| ---------------------------------------------------------- | -------- | ---------- |
| ADR-001 unificación de carpetas                            | Aceptada | 2026-05-10 |
| ADR-002 pinning SPKI en mTLS                               | Aceptada | 2026-05-15 |
| ADR-003 API keys al estilo de Stripe                       | Aceptada | 2026-05-20 |
| ADR-004 firma de plugins con Ed25519                       | Aceptada | 2026-05-22 |
| ADR-005 generación de OpenAPI desde el AST                 | Aceptada | 2026-05-25 |
| ADR-006 Prometheus + Loki                                  | Aceptada | 2026-05-28 |
| ADR-007 preparación para producción                        | Aceptada | 2026-05-30 |
| ADR-008 HashiCorp Vault                                    | Aceptada | 2026-06-01 |
| ADR-009 cierre de la paridad de API de la fase 4.0         | Aceptada | 2026-06-06 |
| ADR-010 estrategia de copias y recuperación ante desastres | Aceptada | 2026-06-06 |
| ADR-011 endurecimiento de seguridad                        | Aceptada | 2026-06-06 |

## Guías de desarrollo (`docs/development/`)

| Documento                                                                 | Para qué                                         |
| ------------------------------------------------------------------------- | ------------------------------------------------ |
| [00_index.md](./01-index.md)                                              | Este archivo                                     |
| 01_zenith_architecture.md                                                 | Visión general de la arquitectura (fase 0)       |
| [02_test_coverage_audit.md](./02-test-coverage-audit.md)                  | Auditoría H-8 de cobertura de pruebas (fase 3.B) |
| [03_api_parity_audit.md](./03-api-parity-audit.md)                        | Paridad con Parse Server (fase 3.C)              |
| [04_performance_benchmarks.md](../09-rendimiento.md)                      | Montaje de k6 y SLO (fase 3.D)                   |
| [`webrtc-media-sdk.md`](../../users/archivo/04-medios-webrtc-original.md) | Diseño del SDK de medios WebRTC                  |
| [`openapi-swagger.md`](../03-openapi.md)                                  | Arquitectura de OpenAPI                          |

## Runbooks de operación (`docs/runbooks/`)

La lista completa está en [00_index.md](./runbooks/00-index.md). Los principales:

- [01 — Despliegue en producción](./runbooks/01-production-deployment.md)
- [02 — Respuesta a incidentes](./runbooks/02-incident-response.md)
- [05 — Caída de la API](./runbooks/05-api-outage.md)
- [08 — Recuperación ante desastres](./runbooks/08-disaster-recovery.md)

## Seguridad (`docs/security/`)

| Documento                      | Para qué                                           |
| ------------------------------ | -------------------------------------------------- |
| 01_threat_model.md             | Modelo de amenazas STRIDE                          |
| 02_pentest_scope.md            | Alcance del pentest para la petición de ofertas    |
| 03_controls_checklist.md       | Correspondencia con NIST 800-53, ISO 27001 y SOC 2 |
| 04_vulnerability_disclosure.md | Política pública de divulgación                    |

## Arquitectura (`docs/architecture/`)

- `openapi-swagger.md`: pipeline de generación de OpenAPI 3.1.
- (Más en la fase 4.0.)

## Orden de lectura para quien empieza

1. [Investigaciones 00–01](../../investigations/previas/00-intro.md): qué es Zenith.
2. [ADR-001 – ADR-008](.): las decisiones de diseño.
3. 01_zenith_architecture.md: la arquitectura.
4. [02_test_coverage_audit.md](./02-test-coverage-audit.md): qué está probado.
5. [03_api_parity_audit.md](./03-api-parity-audit.md): qué está implementado.
6. [04_performance_benchmarks.md](../09-rendimiento.md): qué rendimiento tiene.
7. [runbooks/00_index.md](./runbooks/00-index.md): cómo se opera.
8. security/01_threat_model.md: cuáles son los riesgos.
