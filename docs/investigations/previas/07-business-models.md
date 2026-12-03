---
description: "Investigación previa al código actual: el repaso que hice de los modelos «as a service», de cómo cobran las plataformas y de lo que haría falta para vender una API por niveles."
tipo: investigacion
estado: histórica
---

# ¿Qué modelos de negocio miré para Zenith?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).

Antes de decidir qué ofrecer alrededor de Zenith repasé el mapa de modelos «as a service», cómo cobran las
plataformas de cada sector y qué piezas hacen falta para vender una API por niveles. No decidí ningún modelo de
negocio con esta nota: es el inventario de lo que miré. Lo que sí pide a un backend se repite en todos los casos:
control de acceso por roles, límites por cliente, medición del consumo y claves de API.

## Lo que me planteé

Qué se vende hoy como servicio, quién gestiona qué en cada modelo y cómo se cobra, para saber dónde encaja un BaaS
como Zenith y qué tendría que traer de serie si alguien quisiera montar encima un negocio de pago por uso.

## Qué comparé

### Los modelos «as a service»

| Grupo                   | Modelo            | Qué es                                                                    | Ejemplos                                         |
| ----------------------- | ----------------- | ------------------------------------------------------------------------- | ------------------------------------------------ |
| Infraestructura         | IaaS              | Servidores virtuales, cómputo y almacenamiento sin sistema preconfigurado | AWS EC2, Google Compute Engine                   |
|                         | NaaS              | Red virtualizada, enrutado y ancho de banda sin hardware propio           | Megaport, Cloudflare Magic WAN                   |
|                         | STaaS             | Almacenamiento escalable y redundante con acceso por API                  | Amazon S3, HPE GreenLake                         |
|                         | DRaaS             | Réplica de servidores en la nube para recuperarse de desastres            | Zerto, Azure Site Recovery                       |
| Desarrollo y despliegue | PaaS              | Entornos donde el proveedor gestiona el sistema y el servidor web         | Heroku, AWS Elastic Beanstalk                    |
|                         | CaaS              | Despliegue y orquestación de contenedores                                 | Amazon ECS, Google Kubernetes Engine             |
|                         | FaaS              | Funciones que se ejecutan por eventos, cobradas por tiempo de uso         | AWS Lambda, Google Cloud Functions               |
|                         | DBaaS             | Bases de datos gestionadas, con copias automáticas                        | MongoDB Atlas, Amazon DynamoDB                   |
|                         | iPaaS             | Conectar y automatizar datos entre aplicaciones                           | Zapier, Workato, MuleSoft                        |
|                         | IaC               | Gestionar servidores y redes con archivos de configuración                | Terraform                                        |
| IA y datos              | AaaS              | Agentes autónomos que ejecutan flujos completos llamando a APIs           | CrewAI, LangChain Cloud                          |
|                         | AIaaS             | Modelos de IA consumidos por API                                          | OpenAI API, Google Vertex AI                     |
|                         | MaaS (modelo)     | Un modelo fundacional concreto, por tokens o con ajuste fino              | Amazon Bedrock, Hugging Face Inference Endpoints |
|                         | DaaS (datos)      | Flujos de datos comerciales limpios y actualizados                        | Snowflake Marketplace, Bloomberg Data            |
| Seguridad e identidad   | SECaaS            | Mitigación de DDoS, filtrado y cortafuegos en la nube                     | Cloudflare, Zscaler                              |
|                         | IDaaS             | Identidad, autenticación, control de acceso y SSO                         | Okta, Auth0, Microsoft Entra ID                  |
| Comunicaciones          | BaaS              | APIs para autenticación, push y almacenamiento de una app                 | Supabase, Firebase                               |
|                         | UCaaS             | Chat, videoconferencia y telefonía en una suite                           | Zoom, Microsoft Teams                            |
|                         | CCaaS             | Centro de llamadas y soporte multicanal                                   | Twilio Flex, Genesys Cloud                       |
|                         | DaaS (escritorio) | Escritorios virtuales remotos                                             | Amazon WorkSpaces, Citrix DaaS                   |
| Negocio                 | SaaS              | Aplicaciones listas para el usuario final                                 | Salesforce, Microsoft 365, Slack                 |
|                         | BPaaS             | Un proceso entero (nóminas, facturación) tercerizado y automatizado       | ADP                                              |
|                         | MaaS (movilidad)  | Transporte de varios tipos bajo demanda en una app                        | Uber, Cabify                                     |
|                         | WaaS              | Hardware y software de puesto de trabajo por una tarifa por empleado      | —                                                |

### Quién gestiona qué

| Modelo      | Infraestructura | Sistema y base | Código de la app         | Datos y configuración  |
| ----------- | --------------- | -------------- | ------------------------ | ---------------------- |
| IaaS        | Proveedor       | Cliente        | Cliente                  | Cliente                |
| PaaS        | Proveedor       | Proveedor      | Cliente                  | Cliente                |
| FaaS        | Proveedor       | Proveedor      | Cliente (solo funciones) | Cliente                |
| BaaS / AaaS | Proveedor       | Proveedor      | Proveedor                | Cliente (solo integra) |
| SaaS        | Proveedor       | Proveedor      | Proveedor                | Proveedor              |

La regla que sale: cuanta más abstracción, menos control técnico y menos coste operativo. De más a menos control:
IaaS, PaaS, CaaS, FaaS, BaaS o AaaS, SaaS. Zenith está en la franja del BaaS: el cliente gestiona datos e
integraciones, no la infraestructura.

### Sectores que miré

| Sector               | Concepto                                                                                                    | Plataformas                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Arquitectura 3D      | Gemelos digitales y BIM en la nube: recorrer un edificio en 3D desde el navegador, medir, ver instalaciones | Autodesk Construction Cloud, Matterport, Cesium, Unreal Engine                      |
| Comercio todo en uno | Diseño, carrito, inventario y pagos sin programar                                                           | Shopify, BigCommerce                                                                |
| Comercio headless    | Solo el motor de venta por API; el diseño lo hace cada uno                                                  | Commercetools, Commerce Layer, Shopify Hydrogen                                     |
| Comercio visual      | Configurar un producto en 3D y comprarlo desde la vista previa                                              | Threekit                                                                            |
| Marketplace          | Plataforma donde otros venden y se cobra comisión                                                           | Mirakl, Sharetribe                                                                  |
| Contenido            | Publicaciones con suscripción y muro de pago                                                                | Ghost, Substack, Beehiiv                                                            |
| Foros                | Foros modernos con reputación y notificaciones                                                              | Discourse, Flarum, Invision Community                                               |
| Comunidades          | Foros con chat, vídeo en directo y membresías, o integrados en un producto                                  | Circle, Bettermode (antes Tribe)                                                    |
| Soporte              | Mesa de ayuda omnicanal, ITSM interno o autoalojado                                                         | Zendesk, Freshdesk, Intercom, Jira Service Management, ServiceNow, Zammad, osTicket |

Y dos casos de marketplace grandes, por cómo se parten por dentro en servicios:

|                         | MercadoLibre                            | Airbnb                                                                   |
| ----------------------- | --------------------------------------- | ------------------------------------------------------------------------ |
| Modelo base             | Marketplace de productos                | Marketplace de espacios y experiencias                                   |
| Cobro                   | Comisión por venta, publicidad y envíos | Comisión al huésped y al anfitrión                                       |
| Servicio crítico        | Logística (Mercado Envíos)              | Calendario en tiempo real y geolocalización                              |
| Capa financiera         | Propia (Mercado Pago)                   | Pasarelas externas (Stripe, Adyen)                                       |
| Otros servicios propios | Mercado Shops, su nube interna (Fury)   | Seguro integrado (AirCover), API para sistemas de gestión de propiedades |

Por dentro, los dos usan lo mismo: contenedores, bases de datos gestionadas, identidad con verificación de
personas e IA para recomendaciones, fraude y soporte.

### Cómo se cobra una API

| Esquema                        | Cómo funciona                                                                      |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| Por consumo (pay-per-use)      | Se paga exactamente lo que se usa: por llamada o por token                         |
| Tarifa plana                   | Un pago fijo, único o recurrente, sin límite de uso                                |
| Por niveles (tiered)           | Paquetes con límites claros (por ejemplo, un plan de desarrollo y uno profesional) |
| Por volumen                    | El precio por petición baja al subir el volumen                                    |
| Híbrido con excedentes         | Tarifa base con un consumo incluido y cobro por lo que se pase                     |
| Contrato anual en cuotas       | Contrato de empresa cobrado mes a mes o por trimestre                              |
| Compra a plazos entre empresas | Un tercero financia el contrato anual y el proveedor cobra por adelantado          |
| Freemium                       | Un nivel gratis con cuota baja y lo avanzado tras un muro de pago                  |

En soporte, el cobro va por agente (Zendesk, Freshdesk), por ticket resuelto o, con agentes de IA, por resolución
sin intervención humana (Intercom Fin): el coste es predecible en el primer caso y variable en los otros.

## Qué decidí

No elegí un modelo de negocio. Lo que me llevé es la lista de piezas que pide cualquier API de pago, y que un
backend tiene que traer o dejar enchufar:

- **Control de acceso por roles** (`free`, `premium`, `enterprise`), comprobado antes de responder.
- **Feature flags**, para encender una función solo para un grupo de clientes sin desplegar de nuevo
  (LaunchDarkly, GrowthBook).
- **Gestión de derechos de uso**, que controla a qué tiene derecho cada cliente según su contrato.
- **Facturación medida**: contar cada petición o acción para facturar al cierre del ciclo, y una pasarela que corte
  el acceso si no se paga (Stripe Billing, Lago, Togai, Octane).
- **Un API gateway** delante (Kong, Apigee, AWS API Gateway) que autentique las claves, aplique el rate limit por
  plan y mida el consumo.
- **Coste por usuario (FinOps)**, para saber cuánto cuesta servir a un usuario gratuito frente a uno de pago.
- **Analítica de producto** (Mixpanel, Amplitude), para avisar al usuario que está cerca de su cuota.

```
[Usuario gratuito] → API → el gateway comprueba el rol → límite de peticiones por segundo
[Usuario de pago]  → API → el gateway comprueba el rol → sin ese límite y con funciones beta
```

## Lo que no he comprobado

- Esta nota es un repaso de lo que se ofrece en el mercado, sin fuentes enlazadas ni fecha: no he verificado los
  ejemplos de cada fila ni si siguen vigentes.
- Quité las cifras de precios que traía el borrador (por petición, por token, por resolución, por servidor), porque
  no tenían origen.
