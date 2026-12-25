---
description: "Las decisiones de arquitectura de Zenith (ADR) y las investigaciones que las precedieron."
---

# Investigación y decisiones

Aquí están las decisiones de arquitectura (ADR) y las notas de investigación de antes de escribir el código. Un ADR
no se reescribe: si la decisión cambia, escribo otro y el anterior pasa a sustituido.

## Notas de investigación

| Nota                                                                  | Pregunta que responde                                       |
| --------------------------------------------------------------------- | ----------------------------------------------------------- |
| [La documentación, contrastada](./01-la-documentacion-contrastada.md) | ¿Cuánto se parecía la documentación al código? (2026-11-26) |

## Decisiones (ADR)

Las de 012 en adelante están escritas contra el código actual. Las anteriores son de otra etapa del proyecto; el
estado dice cuánto se sostienen hoy.

| ADR                                                  | Decisión                                                            | Estado                                                                                                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [001](./adr/01-folder-unification.md)                | Unificar las carpetas duplicadas del monorepo                       | Aceptada; las rutas que cita ya no son las del repositorio                                                                                                    |
| [002](./adr/02-mtls.md)                              | mTLS con pinning de SPKI entre nodos                                | Aceptada e implementada: la pieza `grpc` compone `mtls` y el arranque exige certificados y pines en producción                                                |
| [003](./adr/03-api-keys.md)                          | API keys al estilo de Stripe con Argon2id                           | Aceptada; ampliada por 015 y 016. Desde el 2026-12-03 el secreto se guarda con SHA-256, no con Argon2id ([defensas](../development/12-defensas-del-motor.md)) |
| [004](./adr/04-plugin-signing.md)                    | Firma de manifiestos de plugins con Ed25519                         | Aceptada                                                                                                                                                      |
| [005](./adr/05-openapi-ast-generation.md)            | OpenAPI 3.1 generada a partir de los traits compuestos              | Aceptada                                                                                                                                                      |
| [006](./adr/06-prometheus-remote-write-loki.md)      | Prometheus `remote_write` y envío de logs a Loki                    | Aceptada y conectada: `PROMETHEUS_REMOTE_WRITE_URL` y `LOKI_URL`; remote_write en protobuf con snappy, probado contra Prometheus                              |
| [007](./adr/07-production-readiness.md)              | Limpieza para producción                                            | Aceptada; no la he verificado a fondo contra el código                                                                                                        |
| [008](./adr/08-hashicorp-vault.md)                   | HashiCorp Vault para los secretos                                   | Aceptada                                                                                                                                                      |
| [009](./adr/09-api-parity-closure.md)                | Cerrar la paridad con la API de Parse Server                        | Sustituida: `/batch` y `/jobs` ya existen                                                                                                                     |
| [010](./adr/10-backup-strategy.md)                   | Copias de seguridad y recuperación                                  | No aplicada: servicio alojado que no existe                                                                                                                   |
| [011](./adr/11-security-hardening.md)                | Endurecimiento y cumplimiento                                       | No aplicada: servicio alojado que no existe                                                                                                                   |
| [012](./adr/12-engine-auth.md)                       | Usuarios y sesiones delegados en engine-auth                        | Aceptada                                                                                                                                                      |
| [013](./adr/13-composition-and-access.md)            | Composición por capacidades y acceso denegado por defecto           | Aceptada                                                                                                                                                      |
| [014](./adr/14-classes-for-users.md)                 | `/classes` abierto a usuarios                                       | Aceptada; el acceso de la ruta lo sustituye 020                                                                                                               |
| [015](./adr/15-api-key-access-policy.md)             | Scopes y política de IP de las API keys                             | Aceptada; ampliada por 016 y 024                                                                                                                              |
| [016](./adr/16-shared-crypto-and-single-api-keys.md) | Primitivas criptográficas compartidas y un solo sistema de API keys | Aceptada; la firma de webhooks la sustituye 017                                                                                                               |
| [017](./adr/17-webhooks-hooks-event-bus.md)          | Standard Webhooks, Cloud Code Hooks y bus de eventos en el núcleo   | Aceptada                                                                                                                                                      |
| [018](./adr/18-engine-push.md)                       | Los avisos a personas salen por engine-push                         | Aceptada                                                                                                                                                      |
| [019](./adr/19-cells.md)                             | La celda (Durable Object) como unidad de trabajo con estado         | Aceptada; el proveedor `celld` lo sustituye 025                                                                                                               |
| [020](./adr/20-anonymous-reads.md)                   | Lecturas sin sesión en `/classes`, como en Parse                    | Aceptada                                                                                                                                                      |
| [021](./adr/21-master-key-off-in-production.md)      | La master key apagada por defecto en producción                     | Aceptada                                                                                                                                                      |
| [022](./adr/22-micro-apps-on-one-zenith.md)          | Micro-apps vendibles sobre un solo Zenith                           | Aceptada                                                                                                                                                      |
| [023](./adr/23-admin-role-over-the-network.md)       | Administrar con una sesión de administrador                         | Aceptada                                                                                                                                                      |
| [024](./adr/24-api-keys-that-manage-keys.md)         | API keys que gestionan keys (`keys:manage`)                         | Aceptada; en Zenith 0.3.6                                                                                                                                     |
| [025](./adr/25-cells-on-workerd.md)                  | Las celdas distribuidas corren en workerd, no en celld              | Aceptada                                                                                                                                                      |
| [026](./adr/26-large-calls-livekit.md)               | Las llamadas grandes pasan por un LiveKit del cliente               | Aceptada                                                                                                                                                      |

## Investigaciones previas

Las escribí antes del código actual. Describen lo que pensaba construir, no lo que hay; las dejo porque explican de
dónde salen varias decisiones.

| Investigación                                            | Pregunta que responde                                      |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| [00](./previas/00-intro.md)                              | ¿Qué quería que fuera Zenith al empezar?                   |
| [01](./previas/01-parse-server-architecture-analysis.md) | ¿Qué tomo de Parse Server y qué cambio en Zenith?          |
| [02](./previas/02-barrits-integration-design.md)         | ¿Cómo encajan los traits de barrits en Zenith?             |
| [03](./previas/03-zenith-architecture.md)                | ¿Cómo pensaba la arquitectura del núcleo?                  |
| [04](./previas/04-schema-and-blockchain-design.md)       | ¿Cómo pensaba los esquemas y los tipos para blockchain?    |
| [05](./previas/05-observability-and-openapi.md)          | ¿Por qué OpenTelemetry y una OpenAPI generada?             |
| [06](./previas/06-security-microservices-audit.md)       | ¿Cómo endurecí la seguridad y partí el router por traits?  |
| [07](./previas/07-business-models.md)                    | ¿Qué modelos de negocio miré para Zenith?                  |
| [08](./previas/08-plugin-signing-supply-chain.md)        | ¿Cómo sé quién escribió un plugin antes de cargarlo?       |
| [09](./previas/09-openapi-ast-generation.md)             | ¿Cómo genero la OpenAPI a partir de los traits compuestos? |
| [10](./previas/10-observability-remote-write.md)         | ¿Cómo envío las métricas y los logs a Prometheus y Loki?   |
| [11](./previas/11-hashicorp-vault-secrets.md)            | ¿Por qué HashiCorp Vault para los secretos?                |

## Archivo

[Decisiones de arquitectura originales](./archivo/01-decisiones-de-arquitectura-originales.md): el primer documento
de decisiones. `ZENITH_TOPOLOGY` y el CLI `zenith-agent`, que aparecen en él, no existen; lo real es
`config.topology` y `zen agent`.

[Roadmap del servicio alojado](./archivo/02-roadmap-del-servicio-alojado.md): el roadmap público que tenía en la
raíz, con fechas y planes de un servicio que no existe.
