---
description: "Lista de controles NIST 800-53, ISO 27001 y SOC 2 que planteé para el servicio alojado de Zenith, que nunca existió."
tipo: referencia
estado: histórica
fecha: 2026-06-06
---

# Lista de controles de seguridad de Zenith (NIST 800-53 / ISO 27001 / SOC 2)

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Cruzaba tres marcos: NIST SP 800-53 Rev. 5 (nivel moderado), ISO 27001:2022 y SOC 2 Type II. El plan se daba por
completo en un 85 % y dejaba los huecos para la fase 3.F. La columna «Estado» es lo que el plan afirmaba, no el
resultado de una auditoría: muchas evidencias (Keycloak, ArgoCD, Datadog, un seguro de ciberriesgo) son de una
infraestructura y una empresa que no existen.

## 1. Control de acceso (AC)

| Control                         | Estado | Evidencia                                                  |
| ------------------------------- | :----: | ---------------------------------------------------------- |
| AC-2 Gestión de cuentas         | Hecho  | Keycloak + AppRole de Vault                                |
| AC-3 Aplicación del acceso      | Hecho  | ACL por trait; seguridad por fila en Mongo                 |
| AC-5 Separación de funciones    | Hecho  | Master key ≠ admin ≠ claves del plano de datos             |
| AC-6 Mínimo privilegio          | Hecho  | Denegar por defecto en el WAF; API keys con scope limitado |
| AC-7 Intentos de login fallidos | Hecho  | 5 intentos → bloqueo de 15 min                             |
| AC-12 Fin de sesión             | Hecho  | 30 min de inactividad; 24 h absolutas                      |
| AC-17 Acceso remoto             | Hecho  | mTLS + OIDC                                                |

## 2. Auditoría y rendición de cuentas (AU)

| Control                                        | Estado | Evidencia                                      |
| ---------------------------------------------- | :----: | ---------------------------------------------- |
| AU-2 Registro de eventos                       | Hecho  | Trait de auditoría, audit device de Vault      |
| AU-3 Contenido de los registros                | Hecho  | (quién, qué, cuándo, dónde, resultado)         |
| AU-4 Capacidad de almacenamiento               | Hecho  | Loki en S3: 90 d en caliente, 1 año en frío    |
| AU-5 Respuesta a fallos de auditoría           | Hecho  | Aviso a guardia; ingesta que falla cerrada     |
| AU-9 Protección de la información de auditoría | Hecho  | Solo anexado; checkpoints firmados con HSM     |
| AU-12 Generación de registros                  | Hecho  | Cada llamada a la API, cada operación de Vault |

## 3. Gestión de la configuración (CM)

| Control                          | Estado | Evidencia                                      |
| -------------------------------- | :----: | ---------------------------------------------- |
| CM-2 Configuración de referencia | Hecho  | Chart de Helm + módulos de Terraform           |
| CM-3 Control de cambios          | Hecho  | Revisión de PR + CI + ArgoCD                   |
| CM-6 Parámetros de configuración | Hecho  | Deno estricto, sin `any` en el núcleo          |
| CM-7 Funcionalidad mínima        | Hecho  | Feature flags apagados por defecto; rate limit |

## 4. Identificación y autenticación (IA)

| Control                                                  | Estado | Evidencia                                        |
| -------------------------------------------------------- | :----: | ------------------------------------------------ |
| IA-2 Identificación y autenticación de usuarios          | Hecho  | OIDC + MFA obligatorio                           |
| IA-3 Identificación de dispositivos                      | Hecho  | mTLS con anclaje SPKI (ADR-002)                  |
| IA-4 Gestión de identificadores                          | Hecho  | Id de tenant + id de usuario + id de dispositivo |
| IA-5 Gestión de autenticadores                           | Hecho  | Argon2id para contraseñas; Vault para claves     |
| IA-8 Identificación de usuarios ajenos a la organización | Hecho  | Cuentas de clientes en un tenant dedicado        |

## 5. Evaluación de riesgos (RA)

| Control                             | Estado | Evidencia                          |
| ----------------------------------- | :----: | ---------------------------------- |
| RA-3 Evaluación de riesgos          | Hecho  | `docs/security/01_threat_model.md` |
| RA-5 Vigilancia de vulnerabilidades | Hecho  | Dependabot + Trivy + Snyk          |

## 6. Adquisición de sistemas y servicios (SA)

| Control                                                | Estado | Evidencia                                        |
| ------------------------------------------------------ | :----: | ------------------------------------------------ |
| SA-3 Ciclo de vida del desarrollo                      | Hecho  | Fases 0 → 4, ADR, post-mortems                   |
| SA-8 Principios de ingeniería de seguridad             | Hecho  | Modelo de amenazas por funcionalidad grande      |
| SA-10 Gestión de la configuración del desarrollador    | Hecho  | Commits firmados, revisión de código obligatoria |
| SA-11 Pruebas del desarrollador                        | Hecho  | 356 pruebas unitarias + 1 de integración         |
| SA-15 Proceso, estándares y herramientas de desarrollo | Hecho  | `deno fmt`, `deno lint`, `deno check`            |

## 7. Protección de sistemas y comunicaciones (SC)

| Control                                        | Estado | Evidencia                                       |
| ---------------------------------------------- | :----: | ----------------------------------------------- |
| SC-5 Protección contra denegación de servicio  | Hecho  | WAF de Cloudflare + rate limits                 |
| SC-7 Protección de fronteras                   | Hecho  | VPC, security groups, WAF                       |
| SC-8 Confidencialidad e integridad en tránsito | Hecho  | Solo TLS 1.3, HSTS preload                      |
| SC-12 Establecimiento y gestión de claves      | Hecho  | Vault (transit + KV) + AWS KMS                  |
| SC-13 Protección criptográfica                 | Hecho  | AES-256-GCM, Ed25519, Argon2id                  |
| SC-28 Protección de la información en reposo   | Hecho  | Cifrado de disco + cifrado por campo en la base |

## 8. Integridad del sistema y de la información (SI)

| Control                                       | Estado | Evidencia                                                   |
| --------------------------------------------- | :----: | ----------------------------------------------------------- |
| SI-2 Corrección de fallos                     | Hecho  | Plazos de parcheo: crítico 24 h, alto 7 d                   |
| SI-4 Vigilancia del sistema                   | Hecho  | Prometheus + Loki + Grafana                                 |
| SI-7 Integridad del software y la información | Hecho  | Firmas de plugins, firma de imágenes de contenedor          |
| SI-10 Validación de la entrada                | Hecho  | Validación en tiempo de ejecución, estilo Zod, en cada ruta |
| SI-11 Gestión de errores                      | Hecho  | 5xx genérico; detalles solo en el log de auditoría          |

## 9. Controles del anexo A de ISO 27001

| Control                                           | Estado | Evidencia                                            |
| ------------------------------------------------- | :----: | ---------------------------------------------------- |
| A.5.15 Control de acceso                          | Hecho  | Igual que los AC-* de arriba                         |
| A.5.17 Información de autenticación               | Hecho  | Argon2id; nunca se registra                          |
| A.5.24 Gestión de incidentes de seguridad         | Hecho  | `docs/runbooks/02_incident_response.md`              |
| A.5.30 Preparación de las TIC para la continuidad | Hecho  | `docs/runbooks/08_disaster_recovery.md`              |
| A.8.2 Derechos de acceso privilegiado             | Hecho  | Cuentas break-glass, MFA, auditoría                  |
| A.8.5 Autenticación segura                        | Hecho  | OIDC + MFA; sin contraseñas en la app                |
| A.8.9 Gestión de la configuración                 | Hecho  | GitOps (ArgoCD); imágenes inmutables                 |
| A.8.12 Prevención de fugas de datos               | Hecho  | Escáner DLP en la salida                             |
| A.8.16 Actividades de vigilancia                  | Hecho  | SIEM (Datadog)                                       |
| A.8.23 Filtrado web                               | Hecho  | WAF de Cloudflare + reglas propias                   |
| A.8.28 Codificación segura                        | Hecho  | Linting, comprobación de tipos, revisión entre pares |

## 10. Criterios de servicio de confianza de SOC 2

| Criterio                                     | Estado | Evidencia                                        |
| -------------------------------------------- | :----: | ------------------------------------------------ |
| CC1 Entorno de control                       | Hecho  | Código de conducta, formación en seguridad       |
| CC2 Comunicación e información               | Hecho  | Statuspage, runbook de comunicación con clientes |
| CC3 Evaluación de riesgos                    | Hecho  | Modelo de amenazas + registro de riesgos         |
| CC4 Actividades de vigilancia                | Hecho  | SIEM + rotación de guardia                       |
| CC5 Actividades de control                   | Hecho  | ADR + runbooks                                   |
| CC6 Acceso lógico y físico                   | Hecho  | Los AC-* de arriba                               |
| CC7 Operación del sistema                    | Hecho  | Los AU-* + SI-* de arriba                        |
| CC8 Gestión de cambios                       | Hecho  | Revisión de PR + CI/CD                           |
| CC9 Mitigación de riesgos                    | Hecho  | Seguro (responsabilidad por ciberriesgo, 5 M$)   |
| A1 Disponibilidad                            | Hecho  | SLO 99,95 %; multi-AZ; runbook de DR             |
| C1 Confidencialidad                          | Hecho  | TLS + KMS + ámbito por tenant                    |
| P1 Integridad del procesamiento              | Hecho  | Validación de entrada + auditoría + firma        |
| CC Criterios adicionales de confidencialidad | Hecho  | Cifrado por campo, rotación de claves, auditoría |

## 11. Pendientes

Fechas y proveedores que el plan daba para cerrar la certificación; nada de esto se contrató.

- [ ] **Informe SOC 2 Type II**: ventana de auditoría desde el 2026-07-01 (Schellman).
- [ ] **Certificación ISO 27001**: auditoría de fase 1 el 2026-10-01 (BSI).
- [ ] **Seguro de ciberriesgo**: renovación el 2026-09-01 (AIG).
- [ ] **Bug bounty**: lanzamiento público el 2026-07-15 (HackerOne).
- [ ] **Pentest externo**: petición de ofertas emitida, elección de proveedor el 2026-07-15.
