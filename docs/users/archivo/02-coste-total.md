---
description: "La calculadora de coste total que preparé para un servicio alojado de Zenith que no existe, con precios que nunca se fijaron."
tipo: referencia
estado: histórica
fecha: 2026-06-06
---

# Calculadora de coste total (TCO) del servicio alojado

> **Archivado el 2026-11-26.** Calcula el coste de un servicio alojado que no existe, con precios que nunca se
> fijaron.

La escribí el 2026-06-06 para finanzas, ventas y atención al cliente de ese servicio. Todas las cifras son
supuestos de entonces: ningún precio, descuento ni compromiso de servicio llegó a existir.

## 1. Modelo de precios

El plan era cobrar **por consumo**, con tres planes:

| Plan           | Base mensual | Por petición | Por GB guardado | Por GB de salida |
| -------------- | ------------ | ------------ | --------------- | ---------------- |
| **Starter**    | $0           | $0.50 / 1M   | $0.10           | $0.05            |
| **Growth**     | $499         | $0.30 / 1M   | $0.08           | $0.04            |
| **Enterprise** | $4 999       | $0.20 / 1M   | $0.05           | $0.03            |

Todos los planes incluirían:

- un SLA de disponibilidad del 99,95 %;
- soporte 24/7;
- replicación multirregión (en las regiones de pago);
- cumplimiento de SOC 2, ISO 27001 y RGPD;
- 30 días de retención de copias de seguridad.

## 2. Perfiles de carga

| Perfil       | Usuarios activos/mes | RPS (pico) | Almacenamiento | Salida / mes | Plan       | Coste mensual |
| ------------ | -------------------- | ---------- | -------------- | ------------ | ---------- | ------------- |
| MVP          | 1 000                | 50         | 10 GB          | 50 GB        | Starter    | $7            |
| Pyme         | 50 000               | 1 000      | 500 GB         | 2 TB         | Growth     | $1 099        |
| Mediana      | 500 000              | 10 000     | 5 TB           | 20 TB        | Growth     | $8 099        |
| Enterprise A | 5 000 000            | 100 000    | 50 TB          | 200 TB       | Enterprise | $49 999       |
| Enterprise B | 20 000 000           | 500 000    | 500 TB         | 2 PB         | Enterprise | $199 999      |

## 3. Cómo bajar el coste

1. **Caché en el edge:** reducir la salida entre un 50 y un 80 % con Cloudflare.
2. **Claves `pk` en el navegador:** pasan por la capa de caché del WAF, no por el plano de datos.
3. **Agrupar escrituras:** las inserciones por lotes cuestan 5 veces menos.
4. **Ajustar la retención:** menos retención de series temporales, menos almacenamiento.
5. **Reservar capacidad:** los contratos anuales llevan un 20 % de descuento.

## 4. Fórmula de la calculadora

```text
monthly_cost = base
            + (requests_per_month / 1_000_000) * per_million_requests
            + storage_gb * per_gb_storage
            + egress_gb  * per_gb_egress
```

## 5. Comparación con Parse Server en servidores propios

| Componente de coste                          | Parse Server propio | Zenith (Enterprise) |
| -------------------------------------------- | ------------------- | ------------------- |
| EC2 (3 × m5.2xlarge)                         | $1 200              | incluido            |
| DocumentDB (3 nodos)                         | $4 200              | incluido            |
| ElastiCache Redis                            | $400                | incluido            |
| S3 y transferencia                           | $1 000              | incluido            |
| CloudFront / WAF                             | $500                | incluido            |
| Vault (HA)                                   | $300                | incluido            |
| Datadog / monitorización                     | $1 200              | incluido            |
| Guardia de SRE (1 persona a tiempo completo) | $12 000             | incluido            |
| **Total / mes**                              | **$20 800**         | **$4 999+**         |
| **Anual**                                    | **$249 600**        | **$60 000+**        |

Con esos supuestos, mantener Parse Server en servidores propios salía **4 veces más caro** a escala, sin contar el
coste de oportunidad de operar la plataforma en lugar del producto.

## 6. Descuentos por volumen

Los contratos anuales incluirían:

| Compromiso anual | Descuento  |
| ---------------- | ---------- |
| $50 K            | 5 %        |
| $100 K           | 10 %       |
| $250 K           | 15 %       |
| $500 K           | 20 %       |
| $1 M o más       | a negociar |

Los compromisos de 2 o 3 años sumarían un 5 % al descuento anual.
