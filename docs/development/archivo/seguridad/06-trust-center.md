---
description: "Contenido del centro de confianza (certificaciones, subencargados, residencia de datos, SLA) que planeé para el servicio alojado de Zenith, que nunca existió."
tipo: referencia
estado: histórica
---

# Centro de confianza de Zenith

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Era el texto de una página pública, `https://zenith.io/trust-center`, que nunca se publicó. Ninguna de las
certificaciones, subencargados, SLA ni contactos de abajo es real: es lo que el plan del servicio alojado pensaba
ofrecer.

## 1. Cumplimiento y certificaciones

| Marco             | Estado previsto | Ventana de auditoría | Auditor       | Informe           |
| ----------------- | --------------- | -------------------- | ------------- | ----------------- |
| **SOC 2 Type I**  | en curso        | T3 2026              | Schellman     | (por llegar)      |
| **SOC 2 Type II** | planificado     | T2 2027 (12 meses)   | Schellman     | (por llegar)      |
| **ISO 27001**     | en curso        | T4 2026              | BSI           | (por llegar)      |
| **GDPR**          | cumplido        | continua             | autodeclarado | DPA bajo petición |
| **CCPA**          | cumplido        | continua             | autodeclarado | anexo             |
| **HIPAA**         | planificado     | T1 2027              | (por decidir) | (por llegar)      |
| **PCI-DSS**       | planificado     | T3 2027              | (por decidir) | (por llegar)      |

## 2. Subencargados

Los subencargados con los que se prestaría el servicio. El plan prometía avisar a los clientes 30 días antes de
cualquier cambio.

| Subencargado    | Para qué                                  | Datos tratados                            | Regiones                                        |
| --------------- | ----------------------------------------- | ----------------------------------------- | ----------------------------------------------- |
| AWS             | infraestructura (cómputo, almacenamiento) | todos los datos de clientes               | us-east-1, us-west-2, eu-west-1, ap-southeast-1 |
| Cloudflare      | WAF, protección DDoS, caché en el borde   | metadatos HTTP (sin payload)              | borde global                                    |
| HashiCorp Cloud | Vault SaaS (solo en el plan Enterprise)   | secretos, claves KMS                      | us-east-1                                       |
| Datadog         | logs y monitorización                     | logs, métricas, trazas                    | us-east-1                                       |
| Statuspage.io   | página de estado                          | metadatos de incidentes                   | us-east-1                                       |
| Stripe          | facturación                               | datos de facturación, sin datos de la app | us-east-1                                       |
| Twilio (Postal) | correo transaccional                      | direcciones de correo, plantillas         | us-east-1                                       |
| APNs (Apple)    | push de iOS                               | tokens de dispositivo, payload            | global                                          |
| FCM (Google)    | push de Android                           | tokens de dispositivo, payload            | global                                          |
| PagerDuty       | alertas de incidentes                     | identidad de guardia, alertas             | us-east-1                                       |

## 3. Controles de seguridad

La matriz completa NIST 800-53 / ISO 27001 / SOC 2 estaba en `docs/security/03_controls_checklist.md` (hoy
[Lista de controles](./03-controls-checklist.md), también archivada).

Controles principales:

- Solo TLS 1.3; HSTS preload; OCSP stapling
- AES-256-GCM en reposo; claves KMS gestionadas por el cliente
- Firmas Ed25519 en todos los plugins (ADR-004)
- Hash de contraseñas con Argon2id (m=64MB, t=3, p=4)
- mTLS + anclaje SPKI entre servicios (ADR-002)
- Cifrado por campo en las columnas con PII
- Log de auditoría solo de anexado con checkpoints firmados con HSM
- SOC 24/7; respuesta a un SEV-1 en 5 minutos
- Pentest externo anual

## 4. Divulgación de vulnerabilidades

Estaba en `docs/security/04_vulnerability_disclosure.md` (hoy
[Política de divulgación](./04-vulnerability-disclosure.md), también archivada).

- **Correo:** `security@zenith.io`
- **Clave PGP:** `https://zenith.io/pgp-key.asc`
- **HackerOne:** `https://hackerone.com/zenith`
- **Bug bounty:** hasta 25 000 $ por hallazgo

## 5. Residencia de datos

El cliente elegiría la región donde se guardan sus datos:

- `us-east-1` (Virginia, EE. UU.), principal
- `us-west-2` (Oregón, EE. UU.), principal
- `eu-west-1` (Irlanda, UE), principal
- `ap-southeast-1` (Singapur), principal

Los datos no saldrían de la región elegida salvo en estos casos:

- Copias de seguridad (replicación entre regiones del mismo continente)
- Escaladas de soporte (solo logs anonimizados)
- Exportaciones que pide el propio cliente (bajo su control)

## 6. Borrado de datos

| Desencadenante                   | Plazo                          | Método                     |
| -------------------------------- | ------------------------------ | -------------------------- |
| Borrado que pide el cliente      | 24 h (inaccesible)             | borrado lógico + tombstone |
| Baja del tenant (purga completa) | 30 d (irrecuperable)           | crypto-shred (clave KMS)   |
| Fin de la retención de copias    | según el calendario de ADR-010 | ciclo de vida de S3        |
| Retención legal (orden judicial) | no aplica                      | se conserva                |

## 7. SLA de disponibilidad

| Plan       | SLA mensual | Crédito de servicio por cada 1 % por debajo |
| ---------- | ----------- | ------------------------------------------- |
| Starter    | 99,5 %      | 5 %                                         |
| Growth     | 99,9 %      | 10 %                                        |
| Enterprise | 99,95 %     | 25 %                                        |

Los créditos se calcularían cada mes y se aplicarían solos. Los términos completos irían en el MSA.

## 8. RPO / RTO

| Componente | RPO    | RTO    | Método                                    |
| ---------- | ------ | ------ | ----------------------------------------- |
| MongoDB    | 15 min | 1 h    | PITR + copia completa cada 4 h            |
| S3 / GCS   | 0      | 4 h    | Replicación entre regiones                |
| Vault      | 1 h    | 30 min | Snapshots de Raft + auto-unseal (AWS KMS) |
| Logs       | 0      | 24 h   | S3 CRR + Glacier                          |

## 9. Controles del cliente

El cliente podría configurar:

- Listas de IP permitidas (CIDR)
- SSO / OIDC / SAML
- MFA obligatorio
- Tiempo de expiración de la sesión
- Política de contraseñas (longitud mínima, complejidad, rotación)
- Scopes de las API keys
- Residencia de datos por tenant
- Exportación del log de auditoría a un SIEM
- Suscripciones a webhooks

## 10. Contacto

Direcciones del dominio ficticio del plan; ninguna existe.

- **Seguridad:** `security@zenith.io`
- **Privacidad / DPO:** `privacy@zenith.io`
- **Cumplimiento:** `compliance@zenith.io`
- **Ventas:** `sales@zenith.io`
- **Soporte:** `support@zenith.io`
- **Estado:** `https://status.zenith.io`
- **Postmaster:** `https://zenith.io/postmaster` (entregabilidad del correo)
