---
description: "Diseño de una arquitectura multirregión activa-activa para el servicio alojado (fase 4.0 en adelante): topología, residencia de datos, conflictos, failover y coste."
tipo: explicacion
estado: histórica
---

# Arquitectura multirregión activa-activa

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../users/README.md).
> Era un diseño para la fase 4.0 en adelante y nunca se construyó.

El objetivo era una latencia p95 por debajo de 100 ms para el 95 % de los clientes, con RPO < 1 s y RTO < 30 s.

## 1. Topología

```
            Global Anycast IP
                    │
                    ▼
    ┌────────────────────────────────┐
    │  Cloudflare / Route53 Geolocation │
    └────────────────────────────────┘
         │              │              │
         ▼              ▼              ▼
   us-east-1     eu-west-1      ap-southeast-1
    ┌─────┐         ┌─────┐           ┌─────┐
    │ EKS │         │ EKS │           │ EKS │
    │     │         │     │           │     │
    │  Z  │         │  Z  │           │  Z  │
    └──┬──┘         └──┬──┘           └──┬──┘
       │              │                 │
       ▼              ▼                 ▼
┌──────────┐  ┌──────────┐       ┌──────────┐
│ MongoDB  │  │ MongoDB  │       │ MongoDB  │
│ (primary │  │ (primary │       │ (primary │
│  in us-1)│  │  in eu-1)│       │  in ap-1)│
└────┬─────┘  └────┬─────┘       └────┬─────┘
     │             │                  │
     ▼             ▼                  ▼
┌──────────────────────────────────────────┐
│  Cross-region async replication          │
│  (Stream + change streams)              │
└──────────────────────────────────────────┘
```

Cada región está **activa** (acepta escrituras) para su zona geográfica. Los datos se replican de forma asíncrona
entre regiones en ~1 s.

## 2. Residencia de los datos

| Región         | Residencia principal          | Se replica a                        |
| -------------- | ----------------------------- | ----------------------------------- |
| us-east-1      | Clientes de EE. UU.           | us-west-2 (DR), eu-west-1 (lectura) |
| us-west-2      | Clientes del oeste de EE. UU. | us-east-1 (DR)                      |
| eu-west-1      | Clientes de la UE (RGPD)      | us-east-1 (DR, cifrada)             |
| ap-southeast-1 | Clientes de Asia-Pacífico     | us-east-1 (DR, cifrada)             |

**RGPD:** los datos de clientes de la UE se quedan por defecto en eu-west-1. La réplica de us-east-1 va cifrada con
claves KMS controladas desde la UE; si se niega el acceso desde EE. UU. (por una acción legal), la réplica no se
puede recuperar.

## 3. Resolución de conflictos

Los conflictos se resuelven con **gana la última escritura (LWW) por campo**, con un **reloj vectorial** para
desempatar.

Cada escritura lleva:

```typescript
{
  "data": { ... },
  "_metadata": {
    "updatedAt": "2026-06-06T12:00:00.123Z",
    "updatedBy": "user_abc",
    "region": "eu-west-1",
    "version": 42
  }
}
```

Al leer gana el `updatedAt` más reciente; los empates se deciden por `region` (orden lexicográfico).

En colecciones sensibles (por ejemplo, `Order` o `Payment`) el conflicto se evita mandando todas las escrituras a
una sola región (sesión fija por tenant).

## 4. Afinidad de sesión

Las sesiones van a la **región más cercana** según la geolocalización de la IP. Si no está disponible, a la
siguiente más cercana. Las sesiones se guardan en una caché distribuida (Redis Cluster multirregión), así que
cualquier región puede validarlas.

## 5. Activo-activo en el plano de datos

| Servicio                | ¿Activo-activo? | Cómo                                                   |
| ----------------------- | :-------------: | ------------------------------------------------------ |
| API                     |       Sí        | Geolocalización de Cloudflare + anycast                |
| WebSocket               |       Sí        | Geolocalización de Cloudflare + sesión fija            |
| Push                    |       Sí        | APNs y FCM son globales                                |
| Funciones de Cloud Code |       Sí        | Todas las regiones ejecutan el mismo código            |
| MongoDB                 |     Parcial     | Particionado por tenant; primario por tenant           |
| Redis                   |       Sí        | CRDT multirregión (Redis Enterprise Active-Active)     |
| S3                      |       Sí        | Replicación entre regiones                             |
| Vault                   |       No        | Una región por clúster; standby de rendimiento en otra |

## 6. Failover

### 6.1 Cae una región

- Cloudflare quita la región caída del DNS.
- Cloudflare Workers resuelven la autenticación en el borde (JWKS en caché): las peticiones cortas salen bien.
- Las regiones que quedan validan las sesiones (acierto de caché con la firma del JWT y el JTI en el Redis local).
- Los datos se sirven desde la réplica más cercana, con menos de 1 s de retraso.
- RTO: 30 s (propagación del DNS).
- RPO: 1 s (la última escritura replicada).

### 6.2 Caen varias regiones

- Todas las peticiones van a las regiones que quedan.
- Baja el rendimiento y sube la latencia.
- Modo degradado: solo lectura si el primario de MongoDB estaba en la región caída.
- RTO: 1 h (cambio manual o promoción automática de la réplica de otra región).
- RPO: 1 s.

## 7. Observabilidad

Cada región tiene su Prometheus y su Grafana. Las consultas entre regiones van por Thanos o Grafana Cloud.

SLO principales entre regiones:

- **Latencia p95 global:** < 100 ms (medida en el borde).
- **Retraso de replicación:** < 1 s (p99).
- **Salud de las regiones:** todas deben estar sanas para mostrar «All systems operational».

## 8. Coste

El activo-activo **duplica**, más o menos, el coste de infraestructura. Para un despliegue Enterprise:

| Región         | EKS     | MongoDB | Redis  | S3   | Total             |
| -------------- | ------- | ------- | ------ | ---- | ----------------- |
| us-east-1      | $3 500  | $4 200  | $1 100 | $40  | $8 840            |
| us-west-2      | $3 500  | $4 200  | $1 100 | $40  | $8 840            |
| eu-west-1      | $3 500  | $4 200  | $1 100 | $40  | $8 840            |
| ap-southeast-1 | $3 500  | $4 200  | $1 100 | $40  | $8 840            |
| **Total**      | $14 000 | $16 800 | $4 400 | $160 | **$35 360 / mes** |

Correspondía al **plan Enterprise+**, incluido en el precio base de $4 999 o más, más el uso. Las cifras eran
estimaciones del plan, no costes medidos.

## 9. Despliegue por fases

| Fase | Regiones activas       | Notas                        |
| ---- | ---------------------- | ---------------------------- |
| 4.0  | Solo us-east-1         | Lanzamiento en una región    |
| 4.1  | us-east-1 + us-west-2  | Multirregión en EE. UU.      |
| 4.2  | + eu-west-1            | Multirregión en la UE (RGPD) |
| 4.3  | + ap-southeast-1       | Cobertura de Asia-Pacífico   |
| 5.0  | Activo-activo completo | Todas las regiones activas   |
