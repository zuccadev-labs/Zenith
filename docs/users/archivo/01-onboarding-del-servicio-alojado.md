---
description: "El proceso de alta de clientes que diseñé para un servicio alojado de Zenith que no existe: tenant, claves, entrega y seguimiento."
tipo: guia
estado: histórica
---

# Alta de clientes en el servicio alojado

> **Archivado el 2026-11-26.** Describe el alta en un servicio alojado (`*.zenith.io`, regiones, planes) que no
> existe. Lo vigente: [Primeros pasos](../01-primeros-pasos.mdx).

Lo escribí para el equipo de atención al cliente y ventas que ese servicio habría tenido, con el objetivo de que un
cliente hiciera su primera petición en menos de 30 minutos. Ni el CLI `zenith-cli` ni sus comandos existen.

## 1. Antes de la venta

Antes de crear un tenant nuevo había que confirmar:

- [ ] El cliente ha firmado el contrato marco (MSA) y el DPA.
- [ ] Los requisitos de cumplimiento están anotados (SOC 2, HIPAA, RGPD, CCPA).
- [ ] La región elegida: `us-east-1`, `us-west-2`, `eu-west-1` o `ap-southeast-1`.
- [ ] El nombre del tenant: kebab-case, 32 caracteres como máximo, único.
- [ ] Los correos del primer superusuario.
- [ ] Los requisitos de SSO (OIDC / SAML).
- [ ] Los requisitos de residencia de datos.
- [ ] Las RPS, el almacenamiento y los usuarios activos al mes previstos.

## 2. Aprovisionamiento

### 2.1 Crear el tenant

```bash
zenith-cli tenants create \
  --name acme-corp \
  --region us-east-1 \
  --plan enterprise \
  --admin-email admin@acme.com
```

Salida:

```json
{
  "tenantId": "tnt_acme-corp",
  "appId": "acme-corp-prod",
  "masterKey": "zenith_master_***REDACTED***",
  "apiEndpoint": "https://api.zenith.io/v1/acme-corp",
  "vaultPath": "secret/tenants/tnt_acme-corp/",
  "createdAt": "2026-06-06T12:00:00Z"
}
```

La master key se muestra **una sola vez**. El cliente la guarda en su 1Password o su Vault; perderla obliga a
rotarla, con un SLA de 24 h.

### 2.2 Crear el usuario administrador

```bash
zenith-cli users create \
  --tenant acme-corp \
  --email admin@acme.com \
  --role super-admin \
  --mfa-required
```

### 2.3 Emitir las API keys

Se emiten tres tipos de clave (ver ADR-003):

```bash
# Publishable key (browser-safe, low rate limit)
zenith-cli keys create --tenant acme-corp --type pk --name "web"
# → pk_live_***

# Server key (server-side, high rate limit)
zenith-cli keys create --tenant acme-corp --type sk --name "api-server"
# → sk_live_***

# Restricted key (least privilege)
zenith-cli keys create --tenant acme-corp --type rk --name "ci-cd" --scopes "data:read,files:read,functions:invoke"
# → rk_live_***
```

### 2.4 Configurar el webhook de avisos de facturación

```bash
zenith-cli webhooks create \
  --tenant acme-corp \
  --url https://acme.com/webhooks/zenith \
  --events billing.alert,tenant.quota
```

## 3. Entrega al cliente

La plantilla del correo de bienvenida (asunto: «Welcome to Zenith — Your API Keys & Quickstart»), en inglés como
la escribí:

```
Hi {{admin_name}},

Your Zenith tenant is ready!

Tenant:    acme-corp
Region:    us-east-1
Endpoint:  https://api.zenith.io/v1/acme-corp
Master key: zenith_master_***REDACTED*** (see 1Password vault "Acme - Zenith")
API keys:  pk_live_***, sk_live_***, rk_live_*** (see 1Password)

Quickstart (5 min):
  https://docs.zenith.io/tutorials/quickstart

SDKs:
  TypeScript:  https://docs.zenith.io/sdk/typescript
  Python:      https://docs.zenith.io/sdk/python
  Swift:       https://docs.zenith.io/sdk/swift
  Kotlin:      https://docs.zenith.io/sdk/kotlin

Status page:  https://status.zenith.io
Support:      support@zenith.io
Slack (Enterprise only):  https://acme.slack.com/archives/zenith

Office hours:  every Tuesday 14:00 UTC — https://zenith.io/office-hours

Welcome aboard!
— The Zenith Team
```

## 4. Primer día

- [ ] El cliente tiene un almacén de 1Password con la master key y las API keys.
- [ ] El cliente ha emitido una clave `rk` para su CI/CD.
- [ ] La primera app del cliente está desplegada y ha hecho más de 1.000 peticiones.
- [ ] El equipo de SRE del cliente tiene la página de estado en marcadores.
- [ ] Está creado el canal de Slack (solo plan Enterprise).
- [ ] Se ha enviado la invitación al horario de consultas.
- [ ] Está agendada la revisión de los 7 días.

## 5. Revisión a los 7 días

Preguntas:

- ¿Funcionó el quickstart de principio a fin? ¿Dónde se atascó?
- ¿Qué tal los SDK?
- ¿Son adecuados los rate limits?
- ¿Hay preguntas de cumplimiento o de auditoría?
- ¿Falta algo en la documentación?

Cada punto de fricción abre un ticket de seguimiento.

## 6. Revisión a los 30 días

- [ ] El cliente está en las RPS y los usuarios activos previstos.
- [ ] Su tenant no ha tenido incidentes SEV-1 ni SEV-2.
- [ ] No ha consumido más del 80 % de ninguna cuota.
- [ ] Ha empezado la conversación de renovación (si el contrato es anual).
- [ ] Se ha recogido su NPS.

## 7. Errores habituales en el alta

| Error                                               | Cómo se evita                                                                                |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| El cliente guarda la master key en claro            | Documentar el flujo con 1Password; detectarlo al emitir claves                               |
| El cliente usa una clave `sk` en el navegador       | El WAF la rechaza; se le da una `pk`                                                         |
| El cliente quiere quitar el MFA del administrador   | El MFA es obligatorio por defecto y no se puede desactivar                                   |
| El cliente elige mal la región                      | Confirmarla con ventas; migrar es un servicio de pago                                        |
| El cliente espera los casos límite de Parse Server  | Enlazar la auditoría de paridad (`docs/development/03_api_parity_audit.md`, 90 % de paridad) |
| El cliente intenta subir un archivo de más de 50 MB | Es el límite por defecto; se sube con un ticket de soporte                                   |
