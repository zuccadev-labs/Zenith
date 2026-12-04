---
description: "Modelo de amenazas STRIDE que planteé para el servicio alojado de Zenith, que nunca existió."
tipo: explicacion
estado: histórica
fecha: 2026-06-06
---

# Modelo de amenazas de Zenith

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Lo escribí con STRIDE (suplantación, manipulación, repudio, revelación de información, denegación de servicio y
elevación de privilegios). El alcance era la plataforma BaaS alojada: plano de control, plano de datos y plugins.
Quedaban fuera las aplicaciones de los clientes, su infraestructura y los SaaS de terceros.

La columna «Estado» de las tablas recoge lo que el plan daba por hecho en su momento. No es una auditoría: buena parte
de esas mitigaciones (Cloudflare, Vault con auto-unseal, IRSA, cifrado por campo) pertenecen a una infraestructura que
no se montó.

## 1. Visión general del sistema

```
                                 ┌──────────────┐
                                 │ Customer SDK │
                                 └──────┬───────┘
                                        │ HTTPS / WSS
                                        ▼
┌────────────────────────────────────────────────────────────┐
│                      Zenith Edge Plane                     │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐   │
│  │CloudFlare│→ │  API GW  │→ │  WAF     │→ │  LB      │   │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘   │
└────────────────────┬───────────────────────────────────────┘
                     │
                     ▼
┌────────────────────────────────────────────────────────────┐
│                      Zenith Control Plane                  │
│   ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐  │
│   │  Auth    │  │ Tenant   │  │ API Keys │  │  Audit   │  │
│   └──────────┘  └──────────┘  └──────────┘  └──────────┘  │
└────────────────────┬───────────────────────────────────────┘
                     │
                     ▼
┌────────────────────────────────────────────────────────────┐
│                      Zenith Data Plane                      │
│   ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐  │
│   │  CRUD    │  │  Files   │  │  Push    │  │Functions │  │
│   └──────────┘  └──────────┘  └──────────┘  └──────────┘  │
└─────┬──────────┬──────────┬──────────┬──────────┬──────────┘
      │          │          │          │          │
      ▼          ▼          ▼          ▼          ▼
   MongoDB      S3/GCS    Postal    Vault    Plugin Runtime
                                              (signed)
```

## 2. Fronteras de confianza

| Frontera                    | Confianza a un lado        | Confianza al otro    |
| --------------------------- | -------------------------- | -------------------- |
| Internet ↔ Cloudflare       | No confiable               | Confiable (TLS, WAF) |
| Cloudflare ↔ API GW         | Confiable                  | Confiable (mTLS)     |
| API GW ↔ backend Zenith     | Confiable                  | Confiable (mTLS)     |
| Backend ↔ MongoDB           | Confiable (mTLS + auth)    | Confiable            |
| Backend ↔ Vault             | Confiable (AppRole + mTLS) | Confiable            |
| Runtime de plugins ↔ host   | No confiable (sandbox)     | Confiable            |
| Cliente ↔ datos del cliente | ACL/CLP                    | Otros tenants        |

## 3. Análisis STRIDE

### 3.1 Suplantación

| Amenaza                                      | Mitigación                                                       | Estado      |
| -------------------------------------------- | ---------------------------------------------------------------- | ----------- |
| JWT falsificado en la cabecera Authorization | JWT firmado con claves Ed25519 de Vault; rotación cada 24 h      | Hecho       |
| API key falsificada (`pk_*`, `sk_*`, `rk_*`) | Hash Argon2id (m=64MB, t=3, p=4); se comprueban id y hash        | Hecho       |
| Token de sesión falsificado                  | Guardado en la colección `sessions`; se compara en cada petición | Hecho       |
| Manifiesto de plugin falsificado             | Firma Ed25519 + JSON canónico JCS (RFC 8785)                     | Hecho (H-5) |
| Identidad de par gRPC falsificada            | mTLS con anclaje SPKI (fase 0.C, ADR-002)                        | Hecho (H-3) |
| Repetición de un JWT firmado                 | Claim `jti` + rotación de 24 h                                   | Hecho       |

### 3.2 Manipulación

| Amenaza                              | Mitigación                                                      | Estado      |
| ------------------------------------ | --------------------------------------------------------------- | ----------- |
| Fila de MongoDB manipulada           | Cifrado por campo de `password`, `token`, `secret`              | Hecho       |
| Archivo de S3 manipulado             | Cifrado en servidor (SSE-KMS); el cliente no puede desactivarlo | Hecho       |
| Payload de plugin manipulado         | La firma cubre todos los bytes; la carga falla si no coincide   | Hecho (H-5) |
| Log de auditoría de Vault manipulado | Almacenamiento solo de anexado; checkpoints firmados con HSM    | Hecho       |
| Log de Loki manipulado               | Solo anexado; hash de integridad por chunk                      | Hecho       |
| Paquete manipulado en tránsito       | Solo TLS 1.3; HSTS preload; HPKP                                | Hecho       |

### 3.3 Repudio

| Amenaza                                           | Mitigación                                                    | Estado |
| ------------------------------------------------- | ------------------------------------------------------------- | ------ |
| Un usuario niega una escritura                    | Log de auditoría (petición, usuario, IP, UA, hash del cuerpo) | Hecho  |
| Un administrador niega un cambio de configuración | Log de auditoría de Vault (firmado)                           | Hecho  |
| El autor de un plugin niega un despliegue         | Manifiesto firmado guardado en S3 inmutable                   | Hecho  |
| Un cliente niega una brecha                       | Todo acceso registrado con retención de más de un año         | Hecho  |

### 3.4 Revelación de información

| Amenaza                                           | Mitigación                                                         | Estado          |
| ------------------------------------------------- | ------------------------------------------------------------------ | --------------- |
| Fuga de datos entre tenants                       | Id de tenant en cada consulta; seguridad por fila; herencia de ACL | Hecho           |
| Datos sensibles en respuestas de error            | Sin stack traces en producción; `ZenithError` estructurado         | Hecho           |
| Datos sensibles en logs                           | Middleware de redacción de PII; los secretos nunca se registran    | Hecho           |
| Datos sensibles en métricas                       | Sin etiquetas de alta cardinalidad (userId, email)                 | Hecho (H-9)     |
| TLS mal configurado                               | Solo TLS 1.3, suites modernas, OCSP stapling                       | Hecho           |
| Fuga de un token de Vault                         | Vida corta (1 h), rotación automática, auditoría                   | Hecho           |
| Fuga de una copia de la base                      | AES-256-GCM + clave KMS del cliente                                | Hecho (ADR-010) |
| Fuga de un volcado de memoria                     | Swap cifrado; core dumps desactivados en producción                | Hecho           |
| Ataque de tiempo en la comparación de contraseñas | Argon2id en tiempo constante                                       | Hecho           |
| Ataque de tiempo en la comparación de firmas      | `crypto.subtle.verify` (tiempo constante)                          | Hecho           |

### 3.5 Denegación de servicio

| Amenaza                              | Mitigación                                                    | Estado |
| ------------------------------------ | ------------------------------------------------------------- | ------ |
| DDoS de capa 7                       | WAF de Cloudflare + rate limit por IP/CIDR                    | Hecho  |
| Fuerza bruta en el login             | Rate limit (10/min por IP, 60/min por usuario)                | Hecho  |
| Credential stuffing                  | Bot Management de Cloudflare + reglas WAF                     | Hecho  |
| Slowloris                            | Timeout de petición (10 s); tope de conexiones                | Hecho  |
| Cuerpo de petición grande            | Tope de 10 MB en el cuerpo y 1 MB en cabeceras                | Hecho  |
| Consulta cara                        | Timeout de consulta (5 s), analizador `explain()`, rate limit | Hecho  |
| Agotamiento de conexiones a MongoDB  | Pool de 100; circuit breaker ante errores de Mongo            | Hecho  |
| Tormenta de seal/unseal de Vault     | Auto-unseal con AWS KMS; alerta al detectar el sellado        | Hecho  |
| Bucle infinito en una cloud function | Timeout (10 s), tope de memoria (256 MB)                      | Hecho  |
| Inundación de WebSockets             | Máximo de conexiones por IP (10 000)                          | Hecho  |

### 3.6 Elevación de privilegios

| Amenaza                                        | Mitigación                                                                | Estado               |
| ---------------------------------------------- | ------------------------------------------------------------------------- | -------------------- |
| El tenant A lee datos del tenant B             | Ámbito de tenant en cada consulta a Mongo; seguridad por fila             | Hecho                |
| Un usuario lee datos de administración         | Comprobación de scope en cada API key                                     | Hecho                |
| Abuso de la master key                         | Rotación cada 30 días; alerta de auditoría en cada uso                    | Hecho                |
| Un plugin escapa del sandbox                   | Isolate de V8; sin global `Deno`; sin `fetch` fuera de la lista permitida | Hecho (H-1)          |
| RCE de un plugin por sus dependencias          | Se prohíben imports `npm:`; solo `jsr:` + `https://deno.land/x`           | Hecho                |
| Escape del contenedor                          | Sin root (UID 65532); FS raíz de solo lectura; sin cap-add                | Hecho                |
| Acceso a la API de K8s                         | OIDC + RBAC; sin kubeconfig estático                                      | Hecho                |
| Escalada de privilegios en AWS IAM             | IRSA (IAM Roles for Service Accounts); sin claves de larga vida           | Hecho                |
| Escalada de privilegios con una expresión cron | Validar el cron (máximo 1/min, máximo 100 jobs por tenant)                | Pendiente (fase 4.0) |

## 4. Riesgos residuales

La columna «Responsable» nombraba roles de un equipo que no existe; la dejo como estaba en el plan.

| Riesgo                                                 | Severidad   | Responsable   | Plan de mitigación                                                             |
| ------------------------------------------------------ | ----------- | ------------- | ------------------------------------------------------------------------------ |
| Zero-day en el runtime de Deno                         | alta        | Security lead | Suscribirse a los avisos de seguridad de Deno; política de parcheo automático  |
| Ataque a la cadena de suministro por el registro npm   | media       | Security lead | Bloquear `npm:` en el runtime de plugins; seguimiento con SBOM                 |
| Amenaza interna (empleado)                             | media       | Security lead | Comprobación de antecedentes; mínimo privilegio; revisión del log de auditoría |
| La computación cuántica rompe Ed25519                  | baja (2030) | Crypto lead   | Plan de migración a Dilithium (NIST PQC)                                       |
| Escape del runtime de plugins por un fallo nuevo de V8 | baja        | Security lead | Suscribirse al feed de CVE de V8; kill-switch rápido de plugins                |

## 5. Pendientes

El plan preveía estas auditorías y programas externos; ninguno llegó a contratarse.

- [ ] **Test de penetración** con NCC Group (T3 2026).
- [ ] **SOC 2 Type II** con Schellman (T4 2026).
- [ ] **Certificación ISO 27001** con BSI (T1 2027).
- [ ] **Programa de bug bounty** en HackerOne (T2 2026).
