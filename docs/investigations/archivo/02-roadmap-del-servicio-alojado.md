---
description: "La hoja de ruta que escribí para un servicio alojado de Zenith que nunca existió: temas, trimestres y lo que descartaba."
tipo: investigacion
estado: histórica
fecha: 2026-06-06
---

# Hoja de ruta del servicio alojado

> **Archivado el 2026-11-26.** El roadmap de un servicio alojado (`zenith.io`, regiones, planes, certificaciones)
> que no existe. Lo que viene, por prioridad, está en [Lo que falta](../../development/10-lo-que-falta.md).

La escribí el 2026-06-06 pensando en actualizarla cada mes y publicarla en `zenith.io/roadmap`. Las casillas
marcadas eran documentos y diseños escritos, no un servicio en marcha; las auditorías, certificaciones y
proveedores que aparecen nunca se contrataron.

## Temas de 2026

- **H1: preparar producción** (entregado en el segundo trimestre)
- **H2: multirregión y madurez de los SDK** (en curso)
- **H3: marketplace y ecosistema** (tercer trimestre)
- **H4: IA y datos** (cuarto trimestre)

## Ahora (en curso, segundo trimestre de 2026)

- [x] Auditoría de cobertura de pruebas (H-8)
- [x] Auditoría de paridad con Parse Server
- [x] Benchmarks de rendimiento con k6
- [x] Runbooks de operación (8)
- [x] Auditoría de seguridad y centro de confianza
- [x] Chart de Helm
- [x] Módulo de Terraform para AWS
- [x] Paneles de Grafana y Prometheus
- [x] Definición de SLI y SLO
- [x] Política de seguridad de imágenes de contenedor
- [x] Política pública de divulgación de vulnerabilidades
- [x] Diagramas de arquitectura C4
- [x] Guía de alta de clientes
- [x] Automatización del simulacro de recuperación ante desastres
- [x] Chuleta de SRE
- [x] Política de versionado de la API
- [x] Diseño del marketplace de plugins
- [x] Diseño multirregión activo-activo

## Después (tercer trimestre de 2026)

- [ ] **Fase 4.0: batch, jobs y cloud_code/jobs** (ADR-009)
- [ ] **Pentest externo** (NCC Group)
- [ ] **Bug bounty público** (HackerOne)
- [ ] **Auditoría SOC 2 Tipo I** (Schellman)
- [ ] **Publicar la plantilla de DPA del RGPD**
- [ ] **Auditoría ISO 27001, fase 1** (BSI)
- [ ] **Marketplace interno de plugins** (5 plugins)
- [ ] **SDK generados desde OpenAPI** (TypeScript, Python, Swift, Kotlin)
- [ ] **Alta de tenants por autoservicio** (registro desde el panel)
- [ ] **Multirregión: us-east-1 y us-west-2** en activo-activo
- [ ] **Webhooks v2** (con reintentos y DLQ)
- [ ] **Suscripciones de GraphQL**
- [ ] **Dominio propio por tenant** (por ejemplo, api.acme.com)
- [ ] **Rate limits propios por tenant** (autoservicio)
- [ ] **Exportar la auditoría a un SIEM** (Splunk, Datadog, Sumo)
- [ ] **Listas de IP permitidas por tenant**
- [ ] **Programa de chaos engineering** (un game day al mes)

## Más adelante (cuarto trimestre de 2026)

- [ ] **Fase 4.1: SDK para el resto de lenguajes** (Java, Go, Ruby, PHP, .NET, Flutter)
- [ ] **Fase 4.1: marketplace público de plugins** (más de 20 plugins revisados)
- [ ] **Fase 4.1: plugins de pago con reparto de ingresos**
- [ ] **Se abre la ventana de auditoría SOC 2 Tipo II**
- [ ] **Auditoría ISO 27001, fase 2**
- [ ] **Multirregión: añadir eu-west-1** (residencia de datos por el RGPD)
- [ ] **Evaluación de riesgos HIPAA** (fase 1)
- [ ] **AI Gateway** (OpenAI, Anthropic, Cohere, modelos propios)
- [ ] **Base vectorial estable** (adaptadores para Qdrant, Pinecone, Weaviate)
- [ ] **Difusión por WebSocket en tiempo real** (millones de conexiones simultáneas)
- [ ] **Base de series temporales estable** (adaptadores para TimescaleDB, InfluxDB, ScyllaDB)
- [ ] **Motor de workflows estable** (orquestación al estilo BPMN)
- [ ] **Funciones en el edge** (Cloudflare Workers, Fastly Compute)
- [ ] **WebRTC estable** (servidor de medios, E2EE, grabación)
- [ ] **Puente MQTT para IoT estable** (millones de dispositivos)

## En estudio (2027 en adelante)

- [ ] **Multirregión: añadir ap-southeast-1**
- [ ] **Certificación PCI-DSS SAQ-D**
- [ ] **Certificación FedRAMP Moderate**
- [ ] **Certificación HIPAA**
- [ ] **Plantilla de BAA** para clientes sanitarios
- [ ] **Migración a criptografía poscuántica** (Dilithium, Kyber)
- [ ] **Edición local** (Zenith en una caja para despliegues aislados)
- [ ] **Panel de administración de marca blanca**
- [ ] **Marketplace de agentes de IA**
- [ ] **Anclaje en blockchain** para que la auditoría delate cualquier manipulación

## Entregado recientemente

La lista completa está en `CHANGELOG.md`.

## Cómo pedir cambios en la hoja de ruta

- **Peticiones de funciones:** una issue en https://github.com/zuccadev-labs/Zenith/issues
- **Peticiones de clientes:** a través del gestor de cuenta (plan Enterprise) o del soporte del servicio
- **Encuesta trimestral:** cada cliente la recibiría en marzo, junio, septiembre y diciembre
- **Horario de consultas:** cada martes a las 14:00 UTC

## Lo que no iba a hacer

Para fijar expectativas, esto lo había **descartado a propósito**:

- SDK móviles nativos para plataformas sin soporte (se usan los SDK oficiales de Parse)
- Instalación local de un solo tenant (en su lugar, una región dedicada)
- Frameworks de servidor a medida (en su lugar, Cloud Code)
- Mezclar el esquema GraphQL con REST (o uno o el otro)
- SDK de PHP (en su lugar, la API REST con Guzzle)
- Proveedores de autenticación más allá de OIDC y SAML (en su lugar, federación con Keycloak)
- KMS propio del cliente (en su lugar, HashiCorp Vault con AWS KMS o GCP KMS)
