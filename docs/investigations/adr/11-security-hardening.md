---
description: "Endurecimiento de seguridad y calendario de certificaciones para un servicio alojado."
tipo: adr
estado: no aplicada
fecha: 2026-06-06
---

# ADR-011 — Endurecimiento de seguridad y calendario de certificaciones

> **Nota del 2026-11-26.** No aplicada: describe endurecimiento y certificaciones de un servicio alojado que no existe.

Fijé un calendario de certificaciones y una lista de controles obligatorios antes de producción para un Zenith
alojado. Lo conservo como registro de lo que se planteó.

## Contexto

El servicio alojado que se planteaba apuntaba a clientes grandes, que piden una postura de seguridad documentada:
SOC 2 Type II, ISO 27001, RGPD, CCPA y, en 2027, HIPAA y PCI-DSS. La auditoría de seguridad de la fase 3.F
(`docs/security/`) fijaba el punto de partida. Esta decisión se compromete a cerrar lo que faltaba con fechas.

## Decisión

Me comprometo con estos hitos:

| Hito                                       | Fecha objetivo |
| ------------------------------------------ | -------------- |
| Prueba de penetración externa (NCC Group)  | 2026-08-31     |
| Programa público de bug bounty (HackerOne) | 2026-07-15     |
| SOC 2 Type I                               | 2026-10-31     |
| SOC 2 Type II                              | 2027-04-30     |
| ISO 27001, fase 1                          | 2026-10-31     |
| ISO 27001, fase 2                          | 2027-01-31     |
| Plantilla de DPA del RGPD                  | 2026-07-15     |
| Anexo CCPA                                 | 2026-07-15     |
| Evaluación de riesgos HIPAA                | T1 de 2027     |
| PCI-DSS SAQ-D                              | T3 de 2027     |

### Controles obligatorios antes de producción

1. **mTLS en todas partes** (ya estaba: [ADR-002](./02-mtls.md)).
2. **Argon2id para las contraseñas** (m=64MB, t=3, p=4).
3. **Ed25519 para la firma de plugins** (ya estaba: [ADR-004](./04-plugin-signing.md)).
4. **Vault para todos los secretos** (ya estaba: [ADR-008](./08-hashicorp-vault.md)).
5. **Cifrado por campo** de las columnas con datos personales (correo, teléfono, dirección).
6. **Solo TLS 1.3**, con suites de cifrado modernas.
7. **HSTS preload**, HPKP y OCSP stapling.
8. **CSP, X-Frame-Options y X-Content-Type-Options** en cada respuesta.
9. **Reglas de WAF** para el OWASP Top 10.
10. **Límites de peticiones** por IP, por usuario y por API key.

### Registro y monitorización

- Cada llamada a la API se registra con quién, qué, cuándo, dónde y el resultado.
- Cada operación de Vault, en un dispositivo de solo anexado.
- Cada llamada a la API de Kubernetes, en CloudTrail y Datadog.
- SIEM (Datadog Cloud SIEM) con un año de retención.
- Guardia 24/7, con 5 min para acusar recibo de un SEV-1.

### Respuesta a incidentes

- El runbook `02_incident_response.md` es la referencia.
- Aviso de SEV-1 → acuse en 5 min → mitigación en 1 h.
- Post-mortem en 5 días laborables.
- Post-mortem público de todo incidente que afecte a clientes.

## Consecuencias

Las que preveía entonces:

- Permitiría entrar en los procesos de compra de clientes grandes (SOC 2 e ISO 27001).
- Bajaría la prima del ciberseguro (estimado: 8 000 $ menos al año).
- Acortaría las ventas: los cuestionarios de seguridad se responderían con lo ya certificado.
- Unos 120 000 $ al año de coste continuo (auditores, bug bounty, pruebas de penetración).
- Haría falta una persona dedicada a GRC desde el T4 de 2026.
- Los compromisos se seguirían en `docs/security/00_open_items.md`.

## Verificación

No se aplicó: no hay servicio alojado, ni certificaciones, ni guardia. Algunos controles de la lista sí existen en el
motor por decisiones propias (mTLS, firma Ed25519 de plugins, Vault, límites de peticiones), no por este ADR.

## Lo que no he comprobado

- Los costes y el ahorro del ciberseguro eran estimaciones sin fuente.
- Si el motor cumple hoy cada control de la lista (TLS 1.3 solo, cabeceras, cifrado por campo, parámetros de
  Argon2id): no lo he revisado control por control.

## Referencias

- `docs/security/01_threat_model.md`, `docs/security/02_pentest_scope.md`,
  `docs/security/03_controls_checklist.md` y `docs/security/00_open_items.md`: ya no existen.
- [ADR-002](./02-mtls.md), [ADR-004](./04-plugin-signing.md), [ADR-008](./08-hashicorp-vault.md).
